// The SITL page's link to Electrode Web, without a browser: what it sends, which commands it takes, and when a
// route advances. The page opens Electrode in its own window and the two talk over a BroadcastChannel named for
// the session; here a second channel of the same name stands in for Electrode.
// Run as `node scripts/check-sitl-ground.mjs`.
import assert from 'node:assert/strict';
import {electrodeAddress, groundStation} from '../viewer/sitl/ground.mjs';

globalThis.location = new URL('https://cognipilot.github.io/ocean_web/sitl/?build=x');
assert.equal(electrodeAddress(location).href, 'https://cognipilot.github.io/ocean_web/electrode/');
assert.equal(electrodeAddress(new URL('https://cognipilot.github.io/ocean_web/sitl/?electrode=https://elsewhere.example/')).href,
  'https://cognipilot.github.io/ocean_web/electrode/', 'Only a loopback host may name another ground station');
assert.equal(electrodeAddress(new URL('http://127.0.0.1:8080/sitl/?electrode=/gcs/')).href, 'http://127.0.0.1:8080/gcs/');

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
async function session(pilot, reason) {
  const vehicle = {time: 0, position: [0, 0, 10], velocity: [0, 0, 0], attitude: [0, 0, 0], armed: true}, sent = [], gotos = [];
  let opened;
  const link = groundStation({state: () => vehicle, reason, open: url => { opened = new URL(url); },
    pilot: pilot && {goto(point) { gotos.push(point); }}});
  const name = link.open(), electrode = new BroadcastChannel(name);
  electrode.onmessage = ({data}) => sent.push(data);
  let id = 0;
  const ask = async (command, waypoints) => { electrode.postMessage({type: 'command', id: ++id, command, waypoints}); await settle(); return sent.findLast(m => m.type === 'commandResult' && m.id === id); };
  const at = async (time, position, velocity = [0, 0, 0]) => { Object.assign(vehicle, {time, position, velocity}); link.update(); await settle(); };
  return {name, opened, sent, gotos, vehicle, ask, at, close() { electrode.close(); link.close(); }};
}

// A firmware with position control: a route is uploaded, started, flown and completed.
const a = await session(true);
assert.match(a.name, /^ocean-gcs-[0-9a-f]{24}$/);
assert.deepEqual([...a.opened.searchParams], [['airframe', 'drone'], ['connect', '0'], ['oceanChannel', a.name]]);
assert.equal((await a.ask('start')).ok, false, 'Nothing to start before an upload');
for (const bad of [[], [[0, 0]], [[0, 0, 0.5]], [[2000, 0, 10]], Array.from({length: 8}, () => [0, 0, 10]), [[0, NaN, 10]], 'x'])
  assert.equal((await a.ask('upload', bad)).ok, false, 'Refused route ' + JSON.stringify(bad));
assert.equal((await a.ask('upload', [[8, 6, 10], [8, -6, 12]])).ok, true);
a.vehicle.armed = false;
assert.match((await a.ask('start')).message, /Take off/);
a.vehicle.armed = true;
assert.equal((await a.ask('start')).ok, true);
assert.deepEqual(a.gotos, [[8, 6, 10]]);
await a.at(1, [8, 5, 10], [0, 1, 0]);
assert.equal(a.gotos.length, 1, 'Not there yet: one metre short');
await a.at(2, [8, 6.2, 10.1], [0, 0.2, 0]);
assert.deepEqual(a.gotos.at(-1), [8, -6, 12], 'At the first waypoint, on to the second');
await a.at(3, [8, -6, 12]);
const last = a.sent.findLast(m => m.type === 'telemetry');
assert.deepEqual(last.mission, {state: 'complete', sequence: 1, waypoints: [[8, 6, 10], [8, -6, 12]]});
assert.deepEqual(Object.keys(last), ['type', 'time', 'position', 'velocity', 'attitude', 'armed', 'mission']);
// Telemetry goes at most ten times a second of sim time.
const before = a.sent.filter(m => m.type === 'telemetry').length;
for (let t = 3.01; t < 3.1; t += 0.01) await a.at(t, [8, -6, 12]);
assert.equal(a.sent.filter(m => m.type === 'telemetry').length, before, 'No telemetry within a tenth of a second');
assert.equal((await a.ask('hold')).ok, true);
assert.deepEqual(a.gotos.at(-1), [8, -6, 12], 'Hold flies to where the vehicle is');
assert.equal((await a.ask('land-island')).ok, false);
a.close();

// A firmware without position control (Betaflight): telemetry, and every mission command refused with the reason.
const b = await session(false, 'Betaflight has no position control.');
await b.at(1, [0, 0, 2]);
assert.equal(b.sent.filter(m => m.type === 'telemetry').length, 1);
for (const command of ['upload', 'start', 'hold']) assert.deepEqual(await b.ask(command, [[1, 1, 2]]),
  {type: 'commandResult', id: b.sent.findLast(m => m.type === 'commandResult').id, ok: false, message: 'Betaflight has no position control.'});
assert.deepEqual(b.gotos, []);
b.close();

console.log('The SITL ground station link opens Electrode on its own channel, flies an uploaded route to completion, refuses bad routes and, without position control, every mission command.');
