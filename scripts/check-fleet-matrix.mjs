// The multiplayer network matrix. Each scenario starts the signal service and
// the client drivers, waits on their event logs against deadlines and exits
// non-zero when an assertion fails. Logs, pcaps and a summary are kept in
// --out.
//
//   node scripts/check-fleet-matrix.mjs --scenario NAME --engine chromium [--topology host|netns] [--out DIR]
//
// 'host' runs every process on this machine, so connections use host
// candidates; it proves the driver, the deadlines and the log collection.
// 'netns' (root) puts each client behind its own NAT router in a network
// namespace, with the signal and STUN services on a public network.
//
// A scenario marked knownGap is a failure the game has today. It passes when
// it fails in the recorded way, and fails if it starts to pass or fails
// differently, so the gap stays visible until it is fixed and the mark removed.
import {spawn, execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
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

const fresh = {joinWithin: 30, freshFor: 10, maxAgeMs: 1000};
const scenarios = {
  // Two clients meet, and each receives the other's poses within a second for ten seconds.
  baseline: {clients: 2, ...fresh},
  // Both routers allocate a new port per destination, so STUN's address is
  // useless to the peer and only a relay connects them. No TURN is configured
  // by default, so they never meet.
  'symmetric-nat': {clients: 2, ...fresh, symmetric: [1, 2], netnsOnly: true,
    knownGap: {reason: 'no default TURN relay', failure: /not fresh .* consecutive fresh seconds per client: 0, 0$/}},
};

const scenario = scenarios[values.scenario];
if (!scenario) throw Error('Unknown scenario ' + values.scenario + '; known: ' + Object.keys(scenarios).join(', '));
if (scenario.netnsOnly && values.topology !== 'netns') throw Error(values.scenario + ' needs --topology netns');
const out = resolve(values.out, values.scenario + '-' + values.engine + '-' + values.topology);
mkdirSync(out, {recursive: true});
const events = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const wait = ms => new Promise(done => setTimeout(done, ms));

const services = [], cleanup = [];
let base, relay, stunServers = [], launch;
if (values.topology === 'host') {
  const signal = await startMatrixSignal();
  cleanup.push(() => signal.close());
  base = 'http://127.0.0.1:' + signal.address().port + '/';
  launch = (_index, args) => spawn(process.execPath, args, {stdio: ['ignore', 'inherit', 'inherit']});
} else if (values.topology === 'netns') {
  const net = await import('./fleet-matrix-netns.mjs');
  net.buildTopology({routers: scenario.clients, symmetric: scenario.symmetric ?? []});
  cleanup.push(() => net.teardown());
  // A certificate for the signal address: off loopback the client needs HTTPS and WSS.
  const cert = join(out, 'signal.crt'), key = join(out, 'signal.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=' + net.SIGNAL_IP,
    '-addext', 'subjectAltName=IP:' + net.SIGNAL_IP], {stdio: 'ignore'});
  services.push(net.spawnIn(net.PUBLIC, process.execPath, [signalScript, '--host', net.SIGNAL_IP, '--port', '8443',
    '--cert', cert, '--key', key], {stdio: ['ignore', 'inherit', 'inherit']}));
  services.push(spawn('sudo', ['ip', 'netns', 'exec', net.PUBLIC, 'turnserver', '-n', '--stun-only',
    '--listening-ip=' + net.RELAY_IP, '--listening-port=3478', '--no-tls', '--no-dtls', '--no-cli',
    '--log-file=stdout'], {stdio: ['ignore', 'ignore', 'ignore']}));
  for (let n = 1; n <= scenario.clients; n++) services.push(net.capture(n, join(out, 'router-' + n + '.pcap')));
  base = 'https://' + net.SIGNAL_IP + ':8443/';
  stunServers = ['stun:' + net.RELAY_IP + ':3478'];
  launch = (index, args) => net.spawnIn(net.clientNs(index + 1), process.execPath, args, {stdio: ['ignore', 'inherit', 'inherit']});
  await wait(1000);
} else throw Error('Unknown topology ' + values.topology);
relay = base.replace(/^http/, 'ws') + 'signal';

const room = 'fleet-p-' + randomUUID().replaceAll('-', '');
const clients = [], exits = [];
const seconds = scenario.joinWithin + scenario.freshFor + 15;
for (let index = 0; index < scenario.clients; index++) {
  const name = 'client-' + String.fromCharCode(97 + index);
  const spec = {engine: values.engine, base, relay, room, password: 'matrix', name: 'Matrix room',
    host: index === 0, stunServers, seconds, log: join(out, name + '.jsonl'), commands: join(out, name + '.commands')};
  writeFileSync(join(out, name + '.spec.json'), JSON.stringify(spec, null, 1));
  const child = launch(index, [driver, '--spec', join(out, name + '.spec.json')]);
  exits.push(new Promise(done => child.on('exit', done)));
  clients.push({name, spec, child});
}

// A client is fresh at a status when it sees every other client with a pose younger than maxAgeMs.
const isFresh = status => status.peers.length === scenario.clients - 1 &&
  status.peers.every(peer => peer.age !== null && peer.age < scenario.maxAgeMs);
let failure = null;
const begin = Date.now();
for (;;) {
  await wait(1000);
  const logs = clients.map(client => events(client.spec.log));
  const broken = logs.flat().find(event => event.event === 'driver-error');
  if (broken) { failure = 'a driver failed: ' + broken.text; break; }
  const runs = logs.map(log => {
    let run = 0;
    for (const event of log.filter(event => event.event === 'status')) run = isFresh(event) ? run + 1 : 0;
    return run;
  });
  if (runs.every(run => run >= scenario.freshFor)) break;
  if ((Date.now() - begin) / 1000 > scenario.joinWithin + scenario.freshFor + 5) {
    failure = 'clients were not fresh for ' + scenario.freshFor + ' s within ' + scenario.joinWithin +
      ' s; consecutive fresh seconds per client: ' + runs.join(', ');
    break;
  }
}
for (const client of clients) writeFileSync(client.spec.commands, 'stop\n');
await Promise.race([Promise.all(exits), wait(20000)]);
for (const service of services) service.kill('SIGTERM');
await wait(500);
for (const step of cleanup.reverse()) try { step(); } catch (error) { console.error(String(error)); }

const gap = scenario.knownGap;
const passed = gap ? Boolean(failure && gap.failure.test(failure)) : !failure;
const verdict = gap ? (passed ? 'known gap, failing as recorded: ' + gap.reason :
  failure ? 'known gap failed differently: ' + failure : 'known gap now passes; remove its mark') : failure;
const summary = {scenario: values.scenario, engine: values.engine, topology: values.topology, passed,
  knownGap: gap?.reason ?? null, verdict: verdict ?? 'passed'};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
process.exit(passed ? 0 : 1);
