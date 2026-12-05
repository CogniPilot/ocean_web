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
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, appendFileSync} from 'node:fs';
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
// The TURN fallback starts only once a direct offer has been answered and has not connected
// within 7.5 s. When the direct attempt fails at once, as in Firefox with no usable candidate,
// no answer comes and the fallback does not start; the peers re-announce until one attempt
// happens to go out with TURN, about 40 s in, past the join window.
const bothRelayedGap = {reason: 'the TURN fallback does not start when the direct attempt fails at once',
  failure: /^initial: not fresh .* consecutive fresh seconds per client: 0, 0$/};
const recover = within => ({expect: 'fresh', within});
const scenarios = {
  // Two clients meet, and each receives the other's poses within a second for ten seconds.
  baseline: {clients: 2, ...fresh},
  // Both routers allocate a new port per destination, so STUN's address is
  // useless to the peer and only a relay connects them. No TURN is configured
  // by default, so they never meet.
  'symmetric-nat': {clients: 2, ...fresh, symmetric: [1, 2], netnsOnly: true,
    knownGap: {reason: 'no default TURN relay', failure: /^initial: not fresh .* consecutive fresh seconds per client: 0, 0$/}},
  // The same with a configured TURN relay: they meet through it.
  'symmetric-nat-turn': {clients: 2, ...fresh, symmetric: [1, 2], turn: true, expectRoute: /(^|\/)relay\//, netnsOnly: true,
    // Chromium connects with one relayed end. Firefox needs both ends relayed, which today fails.
    knownGap: {engines: ['firefox'], ...bothRelayedGap}},
  // Only TCP leaves either network. Without TURN, WebRTC has no path.
  'udp-blocked': {clients: 2, ...fresh, blockUdp: [1, 2], netnsOnly: true,
    knownGap: {reason: 'no default TURN relay over TCP', failure: /^initial: not fresh .* consecutive fresh seconds per client: 0, 0$/}},
  // With TURN over TCP configured, both reach the relay.
  'udp-blocked-turn': {clients: 2, ...fresh, blockUdp: [1, 2], turn: true, expectRoute: /^relay\/[a-z]+\/tcp$/, netnsOnly: true,
    knownGap: bothRelayedGap},
  // Both clients use relayed candidates only, with nothing else in the way: the both-ends-relayed
  // path alone, which connects on loopback. Compared with udp-blocked-turn it separates that path
  // from the networks around it.
  'relay-only-turn': {clients: 2, ...fresh, turn: true, relayOnly: true, expectRoute: /^relay\/relay\//, netnsOnly: true,
    // Firefox's direct attempt fails at once without a relay, so its fallback starts late.
    knownGap: {engines: ['firefox'], ...bothRelayedGap}},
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
    '-addext', 'subjectAltName=IP:' + net.SIGNAL_IP + ',IP:' + net.RELAY_IP], {stdio: 'ignore'});
  base = 'https://' + net.SIGNAL_IP + ':8443/';
  if (scenario.turn) {
    const turn = net.startTurn({dir: secrets, logFile: join(out, 'turnserver.log'), origin: base.slice(0, -1), cert, key,
      randomHex: bytes => randomBytes(bytes).toString('hex')});
    services.push(...turn.children);
    turnProvider = turn.provider;
  } else {
    services.push(spawn('sudo', ['ip', 'netns', 'exec', net.PUBLIC, 'turnserver', '-n', '--stun-only',
      '--listening-ip=' + net.RELAY_IP, '--listening-port=3478', '--no-tls', '--no-dtls', '--no-cli'], {stdio: 'ignore'}));
  }
  startSignal = async () => {
    const child = net.spawnIn(net.PUBLIC, process.execPath, [signalScript, '--host', net.SIGNAL_IP, '--port', '8443',
      '--cert', cert, '--key', key, '--origin', base.slice(0, -1)],
    {stdio: ['ignore', 'pipe', 'inherit'], env: {...process.env, OCEAN_MATRIX_TURN_PROVIDER: turnProvider ?? ''}});
    await new Promise((ready, refused) => {
      const timer = setTimeout(() => refused(Error('the signal service did not report listening within 15 s')), 15000);
      let text = '';
      child.stdout.on('data', chunk => {
        text += chunk;
        if (text.includes('\"signal-listening\"')) { clearTimeout(timer); ready(); }
      });
      child.on('exit', code => { clearTimeout(timer); refused(Error('the signal service exited with ' + code)); });
    });
    // sudo passes the signal on to the service it started.
    return {stop: () => child.kill('SIGTERM')};
  };
  signal = await startSignal();
  for (let n = 1; n <= total; n++) services.push(net.capture(n, join(out, 'router-' + n + '.pcap')));
  stunServers = ['stun:' + net.RELAY_IP + ':3478'];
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
    name: 'Matrix room', host: n === 1, stunServers, turnProvider: Boolean(scenario.turn), debug: Boolean(scenario.turn),
    relayOnly: Boolean(scenario.relayOnly), seconds,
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

for (let n = 1; n <= scenario.clients; n++) startClient(n);
failure = await expectFresh('initial', scenario.joinWithin);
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
routes = Object.fromEntries([...clients.values()].filter(client => client.active).map(client => {
  const statuses = events(client.spec.log).filter(event => event.event === 'status');
  return [client.name, statuses.at(-1)?.routes ?? []];
}));
if (!failure && scenario.expectRoute) {
  const wrong = Object.entries(routes).filter(([, list]) => !list.length || !list.every(route => scenario.expectRoute.test(route)));
  if (wrong.length) failure = 'route: expected ' + scenario.expectRoute + ', got ' + JSON.stringify(Object.fromEntries(wrong));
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

const gap = scenario.knownGap && (!scenario.knownGap.engines || scenario.knownGap.engines.includes(values.engine))
  ? scenario.knownGap : null;
const passed = gap ? Boolean(failure && gap.failure.test(failure)) : !failure;
const verdict = gap ? (passed ? 'known gap, failing as recorded: ' + gap.reason :
  failure ? 'known gap failed differently: ' + failure : 'known gap now passes; remove its mark') : failure;
const summary = {scenario: values.scenario, engine: values.engine, topology: values.topology, passed,
  knownGap: gap?.reason ?? null, verdict: verdict ?? 'passed', routes};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
process.exit(passed ? 0 : 1);
