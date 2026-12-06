// The SITL page's plant answers ArduPilot's servo packets the way ArduPilot's JSON backend reads them: one sensor
// line per frame it steps. ArduPilot reads one line per frame and parses the line between the last two line ends,
// so the first line it ever reads only starts its buffer: a repeat of frame 0 must be answered again, or it stalls
// at start. Once it has moved on, a repeated frame only means a reply is late. That reply still arrives, and a
// second one would wait in its socket and leave every later reading a frame old (the double-reply hypothesis,
// measured: the lag grew with each repeat until the copter flipped). Runs the page's plant Worker unchanged in a
// node worker thread and feeds it servo packets.
//   node scripts/check-sitl-plant.mjs [directory]
import assert from 'node:assert/strict';
import {MessageChannel, Worker} from 'node:worker_threads';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// The page's MAVLink framing (mavlink.mjs): a ground station's HEARTBEAT is byte for byte the frame seen in a real
// exchange with PX4, and the parser rebuilds frames that arrive split across messages.
{
  const {framer, gcsHeartbeat, parser} = await import(pathToFileURL(resolve(process.argv[2] ?? 'viewer', 'sitl/mavlink.mjs')).href);
  const heartbeat = framer(255, 190)(0, gcsHeartbeat());
  assert.equal(Buffer.from(heartbeat).toString('hex'), 'fd09000000ffbe0000000000000006080000035c2b', 'a ground station HEARTBEAT');
  const frames = [], receive = parser(frame => frames.push(frame)), two = new Uint8Array([...heartbeat, ...framer(255, 190)(0, gcsHeartbeat())]);
  receive(two.subarray(0, 7)); receive(two.subarray(7, 30)); receive(two.subarray(30));
  assert.deepEqual(frames.map(frame => [frame.msgid, frame.system, frame.component, frame.body[4]]), [[0, 255, 190, 6], [0, 255, 190, 6]], 'frames split across messages');
  assert.throws(() => framer(255, 190)(12345, new Uint8Array(4)), /no CRC_EXTRA/, 'a message without a CRC_EXTRA is refused');
}

const directory = process.argv[2] ?? 'viewer';
const module = pathToFileURL(resolve(directory, 'sitl/plant-worker.mjs')).href;
// The browser Worker globals the plant uses, mapped onto worker_threads; its model files are read from disk.
const shim = `
const {parentPort, workerData} = require('node:worker_threads');
const {readFileSync} = require('node:fs');
globalThis.onmessage = null;
globalThis.postMessage = message => parentPort.postMessage(message);
const networkFetch = fetch;
globalThis.fetch = async (url, options) => String(url).startsWith('file:') ? new Response(readFileSync(new URL(url))) : networkFetch(url, options);
parentPort.on('message', data => globalThis.onmessage?.({data}));
import(workerData.module);`;
const worker = new Worker(shim, {eval: true, workerData: {module}});
const link = new MessageChannel(), lines = [], reports = [];
worker.on('message', message => { if (message.type === 'state') reports.push(message); });
link.port1.on('message', bytes => lines.push(JSON.parse(new TextDecoder().decode(bytes))));
worker.postMessage({type: 'start', physics: link.port2}, [link.port2]);

// A servo packet as ArduPilot sends it: magic, loop rate, frame count, 16 PWM channels (motors off).
const servo = frame => {
  const view = new DataView(new ArrayBuffer(40));
  view.setUint16(0, 18458, true); view.setUint16(2, 400, true); view.setUint32(4, frame, true);
  for (let k = 0; k < 16; k++) view.setUint16(8 + 2 * k, 1000, true);
  return new Uint8Array(view.buffer);
};
const settle = ms => new Promise(done => setTimeout(done, ms));
async function send(frame, expected, what) {
  const before = lines.length;
  link.port1.postMessage(servo(frame));
  const until = Date.now() + (before === 0 ? 60000 : 2000); // the first packet waits for the model to load
  while (lines.length - before < expected && Date.now() < until) await settle(20);
  await settle(300); // nothing more may follow
  assert.equal(lines.length - before, expected, what + ': ' + (lines.length - before) + ' replies, expected ' + expected);
  return lines.slice(before);
}

try {
  // Frames 0, 0, 0, 1: three replies to frame 0 (its repeats prime ArduPilot's buffer, so start cannot stall), one to 1.
  const [first] = await send(0, 1, 'frame 0');
  await send(0, 1, 'a repeat of frame 0, before ArduPilot has read a full line');
  await send(0, 1, 'a second repeat of frame 0');
  const [second] = await send(1, 1, 'frame 1');
  // Frames 1, 1, 1, 2: one reply per frame; the repeats of 1 are held, not answered and not stepped.
  await send(1, 0, 'a repeat of frame 1, whose reply is only late');
  await send(1, 0, 'a second repeat of frame 1');
  const [third] = await send(2, 1, 'frame 2');
  assert(first.timestamp < second.timestamp && second.timestamp < third.timestamp, 'each frame steps the plant once');
  assert(Math.abs(third.timestamp - second.timestamp - 1 / 400) < 1e-9, 'a held repeat does not step the plant');
  // The plant reports its counters every 120 frames stepped: step on to frame 119 and read them.
  for (let frame = 3; frame < 120; frame++) link.port1.postMessage(servo(frame));
  const until = Date.now() + 10000;
  while (!reports.length && Date.now() < until) await settle(20);
  assert(reports.length, 'the plant reported no counters after 120 frames');
  const {held, backlog} = reports[0];
  assert.equal(held, 2, 'repeats held');
  assert.equal(backlog, 2, 'replies beyond one per frame (the two repeats of frame 0)');
  // A plant that pauses (a busy or hidden tab) must still answer in order: ArduPilot treats a sensor line older than
  // one it has read as a physics reset and disarms in flight. Frames up to 125, a 3 s pause, then more; every line comes
  // back in frame order, and only frame 0's repeats may repeat a timestamp.
  for (let frame = 120; frame < 126; frame++) link.port1.postMessage(servo(frame));
  await settle(3000);
  for (let frame = 126; frame < 132; frame++) link.port1.postMessage(servo(frame));
  const all = Date.now() + 10000;
  while (lines.length < 3 + 131 && Date.now() < all) await settle(20);
  assert.equal(lines.length, 3 + 131, 'one line per frame stepped, plus the two repeats of frame 0');
  const times = lines.map(line => line.timestamp);
  assert(times.every((time, i) => i === 0 || time > times[i - 1] || (i <= 2 && time === times[i - 1])), 'lines come back in order, across a 3 s pause');
  console.log('The SITL plant answers frame 0 three times and each later frame once, holds 2 repeats of frame 1 (backlog 2), and answers in order across a 3 s pause.');
} finally {
  await worker.terminate();
}
