// Another player's Hobie 16 is drawn with the mast and sails of the boat it stands for. This check
// sails the model, packs the solver's mast and cloth as the fleet sends them, and requires that what
// arrives is the solver's shape to within the packet's resolution. If the model's rig or cloth ever
// changes size, packing fails here instead of every copy falling back silently to the pose alone.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';
import {geometryScale} from '../viewer/sail-contact-data.mjs';
import {packSailView, unpackSailView, blendSailView, sailViewBytes, sailViewParts, sailViewPeriod} from '../viewer/fleet-sail-view.mjs';

// The fields the game reads for its own boat: sailingRigFields in board/boat.mjs and the cloth vertices
// named by sailPanelFields in board/sail-battens.mjs. Those modules need a browser, so the names are repeated.
const rigFields = ['mastStations', 'mainGooseneck', 'mainBlockPins'], clothFields = ['cloth[1].vertex', 'cloth[2].vertex'];
const read = async url => new Response(await readFile(url));
const model = await loadInstance('Hobie16', {windEast: 0, windNorth: 8}, read);
const shapes = [];
try {
  for (const name of [...rigFields, ...clothFields]) assert(model.has(name), 'The Hobie 16 model gives ' + name);
  for (let step = 0; step < 300; step++) {
    model.advance(.01);
    if (step % 100 === 99) shapes.push({rig: model.getMany(rigFields).map(part => Array.from(part)), cloth: model.getMany(clothFields).map(part => Array.from(part))});
  }
} finally { model.close(); }

const [first, , last] = shapes, parts = shape => [...shape.rig, ...shape.cloth];
assert.deepEqual(parts(last).map(part => part.length), sailViewParts, 'The solver gives the parts the packet is laid out for');
const moved = Math.max(...parts(last).flatMap((part, index) => part.map((value, i) => Math.abs(value - parts(first)[index][i]))));
assert(moved > .01, 'The sails changed shape while sailing (' + moved.toFixed(3) + ' m), so the comparison is not of a rig at rest');

// One step of the 16-bit scale, plus what a 32-bit float adds at mast height.
const resolution = .5 / geometryScale + 1e-6;
const bytes = packSailView(12.5, last.rig, last.cloth);
assert.equal(bytes?.byteLength, sailViewBytes, 'A shape packs into one packet of ' + sailViewBytes + ' bytes');
const arrived = unpackSailView(bytes);
assert.equal(arrived.stamp, 12.5);
let worst = 0;
for (const [index, part] of parts(arrived).entries()) for (const [i, value] of part.entries()) worst = Math.max(worst, Math.abs(value - parts(last)[index][i]));
assert(worst <= resolution, 'Every value arrives within ' + (1000 * resolution).toFixed(2) + ' mm of the solver (worst ' + (1000 * worst).toFixed(3) + ' mm)');
// The masthead is the last mast station. A copy drawn from the pose alone had it a third of a metre to one side.
const top = shape => shape.rig[0].slice(-3), offset = Math.hypot(...top(arrived).map((value, k) => value - top(last)[k]));
assert(offset <= 2 * resolution, 'The masthead arrives where the solver has it (' + (1000 * offset).toFixed(3) + ' mm away)');
// A packet is read from a larger buffer as a network layer hands it over.
const framed = new Uint8Array(sailViewBytes + 16); framed.set(bytes, 8);
assert.deepEqual(unpackSailView(framed.subarray(8, 8 + sailViewBytes)), arrived);

// Nothing is sent or accepted that is not a whole shape.
assert.equal(packSailView(1, last.rig.slice(0, 2), last.cloth), undefined, 'A missing part is not packed');
assert.equal(packSailView(1, last.rig, [last.cloth[0], last.cloth[1].slice(1)]), undefined, 'A part of another length is not packed');
assert.equal(packSailView(1, last.rig, undefined), undefined, 'A boat with no cloth sends nothing');
for (const bad of [NaN, Infinity, 21]) {
  const rig = last.rig.map(part => part.slice()); rig[0][5] = bad;
  assert.equal(packSailView(1, rig, last.cloth), undefined, 'A value of ' + bad + ' is not packed');
}
assert.equal(unpackSailView(bytes.subarray(1)), undefined, 'A packet of another length is refused');
assert.equal(unpackSailView(Array.from(bytes)), undefined, 'Only bytes are read');
const stale = bytes.slice(); new DataView(stale.buffer).setFloat32(0, NaN, true);
assert.equal(unpackSailView(stale), undefined, 'A packet without a time is refused');

// Between two shapes the copy moves evenly, and it never runs past the newer one.
const before = unpackSailView(packSailView(12.3, first.rig, first.cloth)), halfway = blendSailView(before, arrived, .5);
for (const [index, part] of parts(halfway).entries()) for (const [i, value] of part.entries())
  assert(Math.abs(value - (parts(before)[index][i] + parts(arrived)[index][i]) / 2) < 1e-6, 'Halfway is the mean of the two shapes');
assert.deepEqual(blendSailView(before, arrived, 3), {rig: arrived.rig, cloth: arrived.cloth}, 'Past the newer shape the copy holds it');
assert.deepEqual(blendSailView(undefined, arrived, 0), {rig: arrived.rig, cloth: arrived.cloth}, 'A first shape is shown as it is');
const shown = blendSailView(before, arrived, .25);
assert.equal(blendSailView(before, arrived, .75, shown), shown, 'The shown shape is updated in place');

const fleet = 10, bytesPerSecond = sailViewBytes * 1000 / sailViewPeriod;
console.log('A Hobie 16 sends its mast and sails in ' + sailViewBytes + ' bytes, ' + (1000 / sailViewPeriod) + ' times a second (' + (bytesPerSecond / 1000).toFixed(2) +
  ' kB/s to each other boat, ' + ((fleet - 1) * bytesPerSecond / 1000).toFixed(1) + ' kB/s each way in a fleet of ' + fleet + '). The shape arrives within ' +
  (1000 * worst).toFixed(2) + ' mm of the solver.');
