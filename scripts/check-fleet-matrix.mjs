// The multiplayer network matrix. Each scenario starts the signal service and
// the client drivers, waits on their event logs against deadlines and exits
// non-zero when an assertion fails. Logs are kept in --out.
//
//   node scripts/check-fleet-matrix.mjs --scenario baseline --engine chromium [--out DIR]
//
// The 'host' topology runs every process on this machine, so connections use
// host candidates; it proves the driver, the deadlines and the log collection.
// Router topologies add NAT, firewall and link rules around the same clients.
import {spawn} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';
import {startMatrixSignal} from './fleet-matrix-signal.mjs';

const {values} = parseArgs({options: {
  scenario: {type: 'string', default: 'baseline'}, engine: {type: 'string', default: 'chromium'},
  out: {type: 'string', default: 'build/fleet-matrix'},
}});
const driver = fileURLToPath(new URL('./fleet-matrix-driver.mjs', import.meta.url));

const scenarios = {
  // Two clients meet, and each receives the other's poses within a second for ten seconds.
  baseline: {clients: 2, seconds: 45, joinWithin: 30, freshFor: 10, maxAgeMs: 1000},
};

const scenario = scenarios[values.scenario];
if (!scenario) throw Error('Unknown scenario ' + values.scenario + '; known: ' + Object.keys(scenarios).join(', '));
const out = join(values.out, values.scenario + '-' + values.engine);
mkdirSync(out, {recursive: true});

const events = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];

const signal = await startMatrixSignal();
const base = 'http://127.0.0.1:' + signal.address().port + '/';
const room = 'fleet-p-' + randomUUID().replaceAll('-', '');
const clients = [], exits = [];
for (let index = 0; index < scenario.clients; index++) {
  const name = 'client-' + String.fromCharCode(97 + index);
  const spec = {engine: values.engine, base, relay: base.replace('http', 'ws') + 'signal', room,
    password: 'matrix', name: 'Matrix room', host: index === 0, stunServers: [], seconds: scenario.seconds,
    log: join(out, name + '.jsonl'), commands: join(out, name + '.commands')};
  writeFileSync(join(out, name + '.spec.json'), JSON.stringify(spec, null, 1));
  const child = spawn(process.execPath, [driver, '--spec', join(out, name + '.spec.json')],
    {stdio: ['ignore', 'inherit', 'inherit']});
  exits.push(new Promise(resolve => child.on('exit', resolve)));
  clients.push({name, spec, child});
}

// A client is fresh at a status when it sees every other client with a pose younger than maxAgeMs.
const fresh = status => status.peers.length === scenario.clients - 1 &&
  status.peers.every(peer => peer.age !== null && peer.age < scenario.maxAgeMs);
let failure = null;
const begin = Date.now();
for (;;) {
  await new Promise(resolve => setTimeout(resolve, 1000));
  const logs = clients.map(client => events(client.spec.log));
  const broken = logs.flat().find(event => event.event === 'driver-error');
  if (broken) { failure = 'a driver failed: ' + broken.text; break; }
  const runs = logs.map(log => {
    let run = 0;
    for (const event of log.filter(event => event.event === 'status')) run = fresh(event) ? run + 1 : 0;
    return run;
  });
  if (runs.every(run => run >= scenario.freshFor)) break;
  const elapsed = (Date.now() - begin) / 1000;
  if (elapsed > scenario.joinWithin + scenario.freshFor + 5) {
    failure = 'clients were not fresh for ' + scenario.freshFor + ' s within ' + scenario.joinWithin +
      ' s; consecutive fresh seconds per client: ' + runs.join(', ');
    break;
  }
}
for (const client of clients) writeFileSync(client.spec.commands, 'stop\n');
await Promise.all(exits);
signal.close();
const summary = {scenario: values.scenario, engine: values.engine, topology: 'host', passed: !failure, failure};
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
process.exit(failure ? 1 : 0);
