// The multiplayer network matrix. Each scenario starts the signal service and
// the client drivers, waits until every client receives every other's poses,
// then runs its timeline of network changes and expectations, and exits
// non-zero when one fails. Logs, pcaps and a summary are kept in --out.
//
//   node scripts/check-fleet-matrix.mjs --scenario NAME --engine chromium [--topology host|netns] [--out DIR]
//
// 'host' runs every process on this machine, so connections use host
// candidates; it proves the drivers, the timelines and the log collection.
// 'netns' (root) puts each client behind its own NAT router in a network
// namespace, with the signal, STUN and TURN services on a public network.
//
// A scenario marked knownGap is a failure the game has today. It passes when
// it fails in the recorded way, and fails if it starts to pass or fails
// differently, so the gap stays visible until it is fixed and the mark removed.
import {spawn, execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {randomBytes, randomUUID} from 'node:crypto';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {startMatrixSignal} from './fleet-matrix-signal.mjs';

const {values} = parseArgs({options: {
  scenario: {type: 'string', default: 'baseline'}, engine: {type: 'string', default: 'chromium'},
  topology: {type: 'string', default: 'host'}, out: {type: 'string', default: 'build/fleet-matrix'},
}});
const here = new URL('./', import.meta.url);
const driver = fileURLToPath(new URL('fleet-matrix-driver.mjs', here));
const signalScript = fileURLToPath(new URL('fleet-matrix-signal.mjs', here));

// Every scenario first waits until all clients see each other fresh.
// maxGapMs, where set, also bounds the largest gap between two poses from a
// peer inside a fresh run, which catches stalls shorter than the 1 s status period.
const fresh = {joinWithin: 30, freshFor: 10, maxAgeMs: 1000};
// The verdict of a scenario whose clients never saw each other fresh at all.
const neverMet = /^initial: not fresh .* consecutive fresh seconds per client: 0, 0$/;
const recover = within => ({expect: 'fresh', within});
const scenarios = {
  // Two clients meet, and each receives the other's poses within a second for ten seconds.
  baseline: {clients: 2, ...fresh},
  // Both routers allocate a new port per destination, so STUN's address is
  // useless to the peer and only a relay connects them. No TURN is configured
  // by default, so they never meet.
  'symmetric-nat': {clients: 2, ...fresh, symmetric: [1, 2], netnsOnly: true,
    knownGap: {reason: 'no default TURN relay', failure: neverMet}},
  // The same with a configured TURN relay: they meet through it.
  'symmetric-nat-turn': {clients: 2, ...fresh, symmetric: [1, 2], turn: true, expectRoute: /(^|\/)relay\//, netnsOnly: true},
  // Only TCP leaves either network. Without TURN, WebRTC has no path.
  'udp-blocked': {clients: 2, ...fresh, blockUdp: [1, 2], netnsOnly: true,
    knownGap: {reason: 'no default TURN relay over TCP', failure: neverMet}},
  // With TURN over TCP configured, both reach the relay.
  'udp-blocked-turn': {clients: 2, ...fresh, blockUdp: [1, 2], turn: true, expectRoute: /^relay\/[a-z]+\/tcp$/, netnsOnly: true},
  // Both clients use relayed candidates only, with nothing else in the way: the both-ends-relayed
  // path alone, which connects on loopback. Compared with udp-blocked-turn it separates that path
  // from the networks around it.
  // Firefox fails the direct attempt at once here, so it also covers the TURN retry when no
  // direct answer could be made.
  // Each side's own candidate must be relayed. The far side may be peer-reflexive: a client that receives the peer's
  // connectivity check before its relay candidate arrives by signaling labels that address prflx. So every far
  // address must be the TURN server's, which only a relayed peer can send from.
  'relay-only-turn': {clients: 2, ...fresh, turn: true, relayOnly: true, expectRoute: /^relay\/(relay|prflx)\//, farAtRelay: true,
    netnsOnly: true},
  // Corporate networks. Each router runs an HTTP proxy for its LAN, and the browsers are set to use it.
  // Proxy only: nothing leaves the LAN except through the proxy, which allows HTTPS-like ports only
  // (8443 for the signal service here, and 443). TURN is configured on 3478, which the proxy refuses.
  'proxy-only': {clients: 2, ...fresh, turn: true, proxy: {allowPorts: [8443, 443]}, netnsOnly: true,
    knownGap: {reason: 'the proxy refuses TURN on 3478, so no relay candidate is gathered and no path is left',
      failure: neverMet,
      evidence: {log: 'proxy', match: {event: 'refused-connect', port: 3478}}}},
  // The same with TURN over TLS on 443 offered too: the TURN transport a proxy can tunnel with CONNECT.
  // TURN over TLS is offered by name, as it would be in production: Firefox ignores a turns: URL on an IP address.
  'proxy-only-turn-tls': {clients: 2, ...fresh, turn: true, turnTls: true, proxy: {allowPorts: [8443, 443]},
    dns: {allow: ['signal', 'relay']},
    expectRoute: /(^|\/)relay\//, netnsOnly: true},
  // A TLS-inspecting proxy for web traffic, with UDP still allowed out, so only signaling is in its path.
  // It refuses WebSocket upgrades, as restrictive inspection policies do.
  'inspecting-proxy': {clients: 2, ...fresh, proxy: {egress: true, inspect: true, allowPorts: [8443, 443]}, netnsOnly: true,
    knownGap: {reason: 'the inspecting proxy refuses the WebSocket upgrade, so signaling never opens',
      failure: neverMet,
      evidence: {log: 'proxy', match: {event: 'refused-upgrade'}}}},
  // The common inspection policy: WebSocket upgrades pass, so signaling over WSS works through it.
  'inspecting-proxy-websocket': {clients: 2, ...fresh,
    proxy: {egress: true, inspect: true, allowUpgrades: true, allowPorts: [8443, 443]}, netnsOnly: true},
  // A filtering resolver: every name resolves through the LAN's resolver, which gives out the signal
  // service's name only. STUN and TURN are named but unresolvable, so neither reflexive nor relayed
  // candidates can be gathered.
  'dns-allow-list': {clients: 2, ...fresh, turn: true, dns: {allow: ['signal']}, netnsOnly: true,
    knownGap: {reason: 'the resolver gives out no STUN or TURN name, so only host candidates are gathered',
      failure: neverMet,
      evidence: {log: 'dns', match: {event: 'refused', name: 'relay'}}}},
  // Its control: the same resolver giving out every name, which must connect.
  'dns-names': {clients: 2, ...fresh, turn: true, dns: {allow: ['signal', 'relay']}, netnsOnly: true},
  // WebRTC disabled in the browser (Firefox's media.peerconnection.enabled, as a policy can set it).
  // The players go through the multiplayer menu, which must say why they cannot join.
  'webrtc-disabled': {clients: 2, joinWithin: 45, webrtc: 'off', ui: {shows: /^Multiplayer needs WebRTC, which is turned off in this browser/}},
  // Chromium's enterprise WebRTC policy that forbids UDP not sent through a proxy, with no proxy set:
  // WebRTC exists but gathers no usable candidate. The game must tell the player the connection failed.
  'webrtc-proxied-only': {clients: 2, joinWithin: 90, webrtc: 'proxied-only',
    ui: {shows: /Direct connection failed\. Add a TURN provider in Network settings\./}},
  // A mobile link on one side: 150 ms ± 40 ms each way, 1 % loss, 2 Mbit/s.
  'netem-mobile': {clients: 2, ...fresh, maxAgeMs: 1500, maxGapMs: 1000, netns: {netem: {1: ['delay', '150ms', '40ms', 'loss', '1%', 'rate', '2mbit']}},
    netnsOnly: true},
  // Lossy Wi-Fi on both sides: 30 ms ± 30 ms, 5 % loss, 1 % reordering.
  'netem-lossy': {clients: 2, ...fresh, maxAgeMs: 1500, maxGapMs: 1000,
    netns: {netem: {1: ['delay', '30ms', '30ms', 'loss', '5%', 'reorder', '1%'], 2: ['delay', '30ms', '30ms', 'loss', '5%', 'reorder', '1%']}},
    netnsOnly: true},
  // The first client's link drops for 15 s and comes back without a rejoin.
  'link-drop': {clients: 2, ...fresh, maxGapMs: 1000, netnsOnly: true,
    steps: [{do: 'uplink', router: 1, on: false}, {wait: 15}, {do: 'uplink', router: 1, on: true}, recover(20)]},
  // The first client moves to the other router's network mid-session, with a new address.
  'network-switch': {clients: 2, ...fresh, netnsOnly: true,
    steps: [{do: 'move', client: 1, router: 2}, recover(30)]},
  // A regression scenario: the second player's network changes while the game's page is still loading its
  // modules, as a phone leaving Wi-Fi for cellular does. Its driver holds one startup module until the move is
  // done, then lets it through. Both players join through the game's menu and must still see each other. The
  // timeline records whether the held module failed and which recovery ran; a module that simply arrives over
  // the new network passes too.
  // Not in CI yet: joining through the game's menu inside the namespaces stalled at 'Joining fleet…' for both
  // Firefox players, the unmoved host too, so the scenario cannot pass there for reasons of its own. Run it by
  // hand with --scenario network-switch-loading --topology netns.
  'network-switch-loading': {clients: 2, joinWithin: 150, ui: {shows: / · 2 online( · Host)?$/}, netnsOnly: true,
    loadHold: {client: 2, module: 'fleet-directory.mjs', router: 1}},
  // The same startup module is lost in transit (its request fails), as on a lossy link. The game must reload
  // itself once and then join: the scenario fails if the players never meet, or if they meet without the
  // game's own reload.
  'module-lost-loading': {clients: 2, joinWithin: 150, ui: {shows: / · 2 online( · Host)?$/},
    loadHold: {client: 2, module: 'fleet-directory.mjs', drop: true}, expectGameReload: true},
  // The signal service restarts; established links carry on, and a client that joins after it gets in.
  'signal-restart': {clients: 2, late: 1, ...fresh,
    steps: [{do: 'restart-signal'}, {wait: 5}, recover(10), {do: 'start', client: 3}, recover(30)]},
  // Six clients join one at a time, two leave and rejoin, then the host leaves for good.
  // A join past the 57 s lifetime of the first clients' pooled offers also exercises the
  // stale-offer path; scripts/check-fleet-stale-offer.mjs pins that case deterministically.
  churn: {clients: 2, late: 4, ...fresh,
    steps: [{do: 'start', client: 3}, recover(30), {do: 'start', client: 4}, recover(30), {do: 'start', client: 5}, recover(30),
      {do: 'start', client: 6}, recover(30), {do: 'leave', client: 2}, {do: 'leave', client: 4}, recover(30),
      {do: 'join', client: 2}, {do: 'join', client: 4}, recover(30), {do: 'leave', client: 1}, recover(30)]},
};

const scenario = scenarios[values.scenario];
if (!scenario) throw Error('Unknown scenario ' + values.scenario + '; known: ' + Object.keys(scenarios).join(', '));
if (scenario.netnsOnly && values.topology !== 'netns') throw Error(values.scenario + ' needs --topology netns');
const out = resolve(values.out, values.scenario + '-' + values.engine + '-' + values.topology);
mkdirSync(out, {recursive: true});
const timeline = join(out, 'timeline.jsonl');
writeFileSync(timeline, '');
const note = (event, data = {}) => appendFileSync(timeline, JSON.stringify({w: Date.now(), event, ...data}) + '\n');
const events = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const wait = ms => new Promise(done => setTimeout(done, ms));
const total = scenario.clients + (scenario.late ?? 0);

// Everything that creates namespaces, services or clients runs inside one try,
// so a harness exception still tears all of it down.
const services = [], cleanup = [], clients = new Map(), exits = [];
let base, stunServers = [], launch, startSignal, signal, turnProvider = null, failure = null, routes = {};
/** Resolve once `child` prints its {"event": marker} line; reject if it exits or takes over 15 s. */
function listening(child, marker, what) {
  return new Promise((ready, refused) => {
    const timer = setTimeout(() => refused(Error(what + ' did not report listening within 15 s')), 15000);
    let text = '';
    child.stdout.on('data', chunk => {
      text += chunk;
      if (text.includes('"' + marker + '"')) { clearTimeout(timer); ready(); }
    });
    child.on('exit', code => { clearTimeout(timer); refused(Error(what + ' exited with ' + code)); });
  });
}
const command = (n, text) => appendFileSync(clients.get(n).spec.commands, text + '\n');
try {
if (values.topology === 'host') {
  startSignal = async () => {
    const server = await startMatrixSignal();
    return {stop: () => server.stopNow(), port: server.address().port};
  };
  signal = await startSignal();
  base = 'http://127.0.0.1:' + signal.port + '/';
  // A restart must come back on the same port, as a real service would.
  startSignal = async () => {
    const server = await startMatrixSignal({port: Number(new URL(base).port)});
    return {stop: () => server.stopNow()};
  };
  launch = (_n, args) => spawn(process.execPath, args, {stdio: ['ignore', 'inherit', 'inherit']});
} else if (values.topology === 'netns') {
  const net = await import('./fleet-matrix-netns.mjs');
  net.buildTopology({routers: total, symmetric: scenario.symmetric ?? []});
  cleanup.push(() => net.teardown());
  for (const n of scenario.blockUdp ?? []) net.blockUdp(n);
  for (const [n, profile] of Object.entries(scenario.netns?.netem ?? {})) net.netemBoth(Number(n), profile);
  // A certificate for the public addresses: off loopback the client needs HTTPS and WSS.
  // The key and TURN's config with its secret stay in a private directory, out of the uploaded artifacts.
  const secrets = mkdtempSync(join(tmpdir(), 'fleet-matrix-'));
  cleanup.push(() => rmSync(secrets, {recursive: true, force: true}));
  const cert = join(out, 'matrix.crt'), key = join(secrets, 'matrix.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=' + net.SIGNAL_IP,
    '-addext', 'subjectAltName=IP:' + net.SIGNAL_IP + ',IP:' + net.RELAY_IP + ',DNS:' + net.SIGNAL_NAME + ',DNS:' + net.RELAY_NAME],
    {stdio: 'ignore'});
  // dns: the clients reach the services by name, through a resolver in each router that gives out only allowed names.
  const signalHost = scenario.dns ? net.SIGNAL_NAME : net.SIGNAL_IP, relayHost = scenario.dns ? net.RELAY_NAME : net.RELAY_IP;
  base = 'https://' + signalHost + ':8443/';
  if (scenario.turn) {
    const turn = net.startTurn({dir: secrets, logFile: join(out, 'turnserver.log'), origin: base.slice(0, -1), cert, key,
      randomHex: bytes => randomBytes(bytes).toString('hex'), tls: Boolean(scenario.turnTls), urlHost: relayHost});
    services.push(...turn.children);
    turnProvider = turn.provider;
  } else {
    services.push(spawn('sudo', ['ip', 'netns', 'exec', net.PUBLIC, net.networkTool('turnserver'), '-n', '--stun-only',
      '--listening-ip=' + net.RELAY_IP, '--listening-port=3478', '--no-tls', '--no-dtls', '--no-cli'], {stdio: 'ignore'}));
  }
  startSignal = async () => {
    const child = net.spawnIn(net.PUBLIC, process.execPath, [signalScript, '--host', net.SIGNAL_IP, '--port', '8443',
      '--cert', cert, '--key', key, '--origin', base.slice(0, -1), '--log', join(out, 'signal.jsonl')],
    {stdio: ['ignore', 'pipe', 'inherit'], env: {...process.env, OCEAN_MATRIX_TURN_PROVIDER: turnProvider ?? ''}});
    await listening(child, 'signal-listening', 'the signal service');
    // sudo passes the signal on to the service it started.
    return {stop: () => child.kill('SIGTERM')};
  };
  signal = await startSignal();
  for (let n = 1; n <= total; n++) services.push(net.capture(n, join(out, 'router-' + n + '.pcap')));
  // TURN over TLS: Firefox checks the relay's certificate against its own profile's database, which the
  // context's HTTPS setting does not reach. Each Firefox client gets a profile that trusts the matrix
  // certificate, as a browser trusts a public relay's certificate. Chromium's are covered by its flag.
  if (scenario.turnTls && values.engine === 'firefox') scenario.firefoxProfile = n => {
    const profile = mkdtempSync(join(secrets, 'firefox-' + n + '-'));
    execFileSync('certutil', ['-N', '-d', 'sql:' + profile, '--empty-password'], {stdio: 'ignore'});
    execFileSync('certutil', ['-A', '-n', 'matrix', '-t', 'P,,', '-i', cert, '-d', 'sql:' + profile], {stdio: 'ignore'});
    return profile;
  };
  if (scenario.dns) {
    const dnsArgs = ['--name', net.SIGNAL_NAME + '=' + net.SIGNAL_IP, '--name', net.RELAY_NAME + '=' + net.RELAY_IP,
      ...scenario.dns.allow.flatMap(service => ['--allow', {signal: net.SIGNAL_NAME, relay: net.RELAY_NAME}[service]])];
    for (let n = 1; n <= total; n++) {
      const child = net.startDns(n, [...dnsArgs, '--log', join(out, 'dns-' + n + '.jsonl')], {stdio: ['ignore', 'pipe', 'inherit']});
      services.push(child);
      await listening(child, 'dns-listening', 'the resolver of router ' + n);
    }
  }
  if (scenario.proxy) {
    // Each router runs the LAN's proxy. The inspection CA's key stays with the other secrets.
    const proxyArgs = ['--allow-ports', scenario.proxy.allowPorts.join(',')];
    if (scenario.proxy.inspect) {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-keyout', join(secrets, 'inspection-ca.key'), '-out', join(secrets, 'inspection-ca.crt'), '-days', '1',
        '-subj', '/CN=Matrix inspection CA'], {stdio: 'ignore'});
      proxyArgs.push('--inspect', '--ca-cert', join(secrets, 'inspection-ca.crt'), '--ca-key', join(secrets, 'inspection-ca.key'),
        '--origin-ca', cert, ...(scenario.proxy.allowUpgrades ? ['--allow-upgrades'] : []));
    }
    for (let n = 1; n <= total; n++) {
      if (!scenario.proxy.egress) net.blockEgress(n);
      const work = mkdtempSync(join(secrets, 'proxy-' + n + '-'));
      const child = net.startProxy(n, [...proxyArgs, '--work', work, '--log', join(out, 'proxy-' + n + '.jsonl')],
        {stdio: ['ignore', 'pipe', 'inherit']});
      services.push(child);
      await listening(child, 'proxy-listening', 'the proxy of router ' + n);
    }
  }
  stunServers = ['stun:' + relayHost + ':3478'];
  launch = (n, args) => net.spawnIn(net.clientNs(n), process.execPath, args, {stdio: ['ignore', 'inherit', 'inherit']});
  scenario.net = net;
} else throw Error('Unknown topology ' + values.topology);
cleanup.push(() => signal.stop());

// Clients.
const room = 'fleet-p-' + randomUUID().replaceAll('-', '');
const seconds = 600;
function startClient(n) {
  const name = 'client-' + n;
  const spec = {engine: values.engine, base, relay: base.replace(/^http/, 'ws') + 'signal', room, password: 'matrix',
    name: 'Matrix room', host: n === 1, stunServers, turnProvider: Boolean(scenario.turn), debug: Boolean(scenario.turn || scenario.proxy),
    relayOnly: Boolean(scenario.relayOnly), proxy: scenario.proxy ? scenario.net.proxyUrl(n) : undefined, seconds,
    firefoxProfile: scenario.firefoxProfile?.(n),
    holdModule: scenario.loadHold?.client === n ? scenario.loadHold.module : undefined,
    ui: Boolean(scenario.ui), serverName: 'Matrix ' + room.slice(-6), webrtc: scenario.webrtc,
    log: join(out, name + '.jsonl'), commands: join(out, name + '.commands')};
  writeFileSync(join(out, name + '.spec.json'), JSON.stringify(spec, null, 1));
  writeFileSync(spec.commands, '');
  const child = launch(n, [driver, '--spec', join(out, name + '.spec.json')]);
  exits.push(new Promise(done => child.on('exit', done)));
  clients.set(n, {name, spec, active: true, started: Date.now()});
  note('start', {client: n});
}

/**
 * Wait until every active client has seen every other active client with a
 * pose younger than maxAgeMs for freshFor consecutive statuses taken after
 * `since`. Returns null, or the failure.
 */
async function expectFresh(label, within, since = Date.now()) {
  const active = [...clients.values()].filter(client => client.active);
  for (;;) {
    await wait(1000);
    const runs = [];
    for (const client of active) {
      const log = events(client.spec.log);
      const broken = log.find(event => event.event === 'driver-error');
      if (broken) return label + ': a driver failed: ' + broken.text;
      let run = 0;
      for (const event of log)
        if (event.event === 'status' && client.started + event.t * 1000 >= since)
          run = event.peers.length === active.length - 1 &&
            event.peers.every(peer => peer.age !== null && peer.age < scenario.maxAgeMs &&
              (scenario.maxGapMs === undefined || run === 0 || peer.gap < scenario.maxGapMs)) ? run + 1 : 0;
      runs.push(run);
    }
    if (runs.every(run => run >= scenario.freshFor)) { note('fresh', {label, seconds: (Date.now() - since) / 1000}); return null; }
    // The run must start within `within` seconds and then last freshFor; 5 s covers status timing.
    const deadline = within + scenario.freshFor + 5;
    if ((Date.now() - since) / 1000 > deadline)
      return label + ': not fresh for ' + scenario.freshFor + ' s in a row by ' + deadline + ' s (join window ' + within +
        ' s); consecutive fresh seconds per client: ' + runs.join(', ');
  }
}

/**
 * Wait until every client's status shows the player a line matching scenario.ui.shows, within
 * `within` seconds. Returns null, or the failure with the last lines each client showed.
 */
async function expectShown(label, within) {
  const started = Date.now(), all = [...clients.values()];
  for (;;) {
    await wait(1000);
    const last = all.map(client => events(client.spec.log).filter(event => event.event === 'status').at(-1)?.shown ?? {});
    const broken = all.flatMap(client => events(client.spec.log)).find(event => event.event === 'driver-error');
    if (broken) return label + ': a driver failed: ' + broken.text;
    if (last.every(shown => Object.values(shown).some(line => line && scenario.ui.shows.test(line)))) {
      note('shown', {label, seconds: (Date.now() - started) / 1000, shown: last});
      return null;
    }
    if ((Date.now() - started) / 1000 > within)
      return label + ': ' + scenario.ui.shows + ' not shown by ' + within + ' s; last lines: ' + JSON.stringify(last);
  }
}

for (let n = 1; n <= scenario.clients; n++) startClient(n);
// While a client's driver holds one of the page's startup modules: change its network (router), then
// let the module through, or fail its request (drop). This runs while the initial join is awaited.
const held = scenario.loadHold && (async ({client, router, module, drop}) => {
  const log = () => events(clients.get(client).spec.log);
  const until = Date.now() + 120000;
  while (!log().some(event => event.event === 'holding')) {
    if (Date.now() > until) { note('hold-skipped', {client, reason: module + ' was never requested'}); return; }
    await wait(50);
  }
  try {
    if (router) {
      scenario.net.moveClient(client, router);
      note('moved-while-loading', {client, router, module});
    }
  } finally {
    // Always answer the held request, so a failed move is a readable failure rather than a stalled page.
    command(client, drop ? 'drop' : 'release');
  }
})(scenario.loadHold);
failure = scenario.ui ? await expectShown('initial', scenario.joinWithin) : await expectFresh('initial', scenario.joinWithin);
if (held) {
  await held;
  const {client, router} = scenario.loadHold, log = events(clients.get(client).spec.log);
  // Whether the held module failed, and which recovery ran: the game's own reload or the driver's retry of the page load.
  const gameReloads = log.filter(event => event.event === 'console' && /^Startup: could not load/.test(event.text)).map(event => event.text);
  note('load-recovery', {client, moduleFailures: log.filter(event => event.event === 'module-failed').map(event => event.error),
    gameReloads, driverRetries: log.filter(event => event.event === 'retry-load').length});
  if (!failure && !log.some(event => event.event === 'released' || event.event === 'dropped')) failure = 'the held module was never answered';
  if (!failure && router && !events(timeline).some(event => event.event === 'moved-while-loading')) failure = 'the network did not change during the load';
  if (!failure && scenario.expectGameReload && !gameReloads.length) failure = 'the players met without the game reloading after the lost module';
}
for (const [index, step] of (scenario.steps ?? []).entries()) {
  if (failure) break;
  const label = 'step ' + (index + 1) + ' (' + (step.do ?? step.expect ?? 'wait') + ')';
  note('step', {label, ...step});
  if (step.wait) await wait(step.wait * 1000);
  else if (step.do === 'uplink') scenario.net.uplink(step.router, step.on);
  else if (step.do === 'move') scenario.net.moveClient(step.client, step.router);
  else if (step.do === 'restart-signal') { signal.stop(); await wait(3000); signal = await startSignal(); }
  else if (step.do === 'start') startClient(step.client);
  else if (step.do === 'leave') { command(step.client, 'leave'); clients.get(step.client).active = false; }
  else if (step.do === 'join') { command(step.client, 'join'); clients.get(step.client).active = true; }
  else if (step.expect === 'fresh') failure = await expectFresh(label, step.within);
}

// The route each active client's connections took, for the relay scenarios and the TURN numbers.
const lastStatus = client => events(client.spec.log).filter(event => event.event === 'status').at(-1);
const active = [...clients.values()].filter(client => client.active);
routes = Object.fromEntries(active.map(client => [client.name, lastStatus(client)?.routes ?? []]));
if (!failure && scenario.expectRoute) {
  const wrong = Object.entries(routes).filter(([, list]) => !list.length || !list.every(route => scenario.expectRoute.test(route)));
  if (wrong.length) failure = 'route: expected ' + scenario.expectRoute + ', got ' + JSON.stringify(Object.fromEntries(wrong));
}
if (!failure && scenario.farAtRelay) {
  const far = Object.fromEntries(active.map(client => [client.name, lastStatus(client)?.remoteAddresses ?? []]));
  const wrong = Object.entries(far).filter(([, list]) => !list.length || !list.every(address => address === scenario.net.RELAY_IP));
  if (wrong.length) failure = 'route: expected every far address to be the TURN server ' + scenario.net.RELAY_IP + ', got ' + JSON.stringify(Object.fromEntries(wrong));
}

} catch (error) {
  failure = 'harness: ' + String(error?.stack ?? error).slice(0, 1000);
} finally {
  for (const n of clients.keys()) command(n, 'stop');
  await Promise.race([Promise.all(exits), wait(20000)]);
  for (const service of services) service.kill('SIGTERM');
  await wait(500);
  for (const step of cleanup.reverse()) try { step(); } catch (error) { console.error(String(error)); }
}

const gap = scenario.knownGap ?? null;
// evidence: a gap also names what its failure looks like in a service log (the proxy's or the resolver's),
// since many failures end in the same verdict. Without that entry the scenario failed some other way.
const evidenced = !gap?.evidence || readdirSync(out).filter(file => file.startsWith(gap.evidence.log + '-') && file.endsWith('.jsonl'))
  .some(file => events(join(out, file)).some(entry => Object.entries(gap.evidence.match)
    .every(([key, value]) => key === 'port' ? entry.target?.port === value :
      key === 'name' ? entry.name === ({signal: scenario.net?.SIGNAL_NAME, relay: scenario.net?.RELAY_NAME}[value] ?? value) :
      entry[key] === value)));
const passed = gap ? Boolean(failure && gap.failure.test(failure) && evidenced) : !failure;
const verdict = gap ? (passed ? 'known gap, failing as recorded: ' + gap.reason :
  failure ? 'known gap failed differently: ' + failure + (evidenced ? '' : '; no ' + JSON.stringify(gap.evidence) + ' in the logs') :
    'known gap now passes; remove its mark') : failure;
const summary = {scenario: values.scenario, engine: values.engine, topology: values.topology, passed,
  knownGap: gap?.reason ?? null, verdict: verdict ?? 'passed', routes};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
process.exit(passed ? 0 : 1);
