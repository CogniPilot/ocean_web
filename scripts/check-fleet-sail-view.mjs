// Another player's Hobie 16 is drawn with the mast and sails of the boat it stands for. This check
// sails the model, packs the solver's mast and cloth as the fleet sends them, and requires that what
// arrives is the solver's shape to within the packet's resolution. If the model's rig or cloth ever
// changes size, packing fails here instead of every copy falling back silently to the pose alone.
// With an engine named it then checks the same end to end in the game, as described further down.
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

// With an engine named, the same is checked end to end in the game: two tabs of one browser join a
// room, and the copy one tab draws of the other's boat is compared with that boat, in the boat's frame.
// A second pair repeats it with a receiver that never announces the sail shape, as an older client
// would not, and requires that the sender sends it none.
// Run as `node scripts/check-fleet-sail-view.mjs [engine] [directory]`.
const [engine, directory = 'viewer'] = process.argv.slice(2);

// Runs in the page. The mast and the mainsail of this page's own boat, or of its copy of the other player's.
function measureRig(own) {
  const peer = own ? null : [...(globalThis.oceanFleetPeers?.values() ?? [])].find(entry => entry.mesh && entry.cat);
  const boat = own ? globalThis.oceanOwnBoat : peer?.mesh;
  if (!boat) return null;
  boat.group.updateMatrixWorld(true);
  const Vector = boat.group.position.constructor, point = new Vector(), meshes = [];
  boat.group.traverse(node => { if (node.isMesh && node.geometry?.attributes?.position) meshes.push(node); });
  const parts = meshes.map(mesh => {
    const positions = mesh.geometry.attributes.position, points = [];
    for (let i = 0; i < positions.count; i++) { point.fromBufferAttribute(positions, i); mesh.localToWorld(point); boat.group.worldToLocal(point); points.push([point.x, point.y, point.z]); }
    return {points, size: [0, 1, 2].map(k => Math.max(...points.map(p => p[k])) - Math.min(...points.map(p => p[k])))};
  });
  // The mast is the tall thin part with the most vertices. The sails are the large sheets of 24 to 60.
  const mast = parts.filter(part => part.size[2] > 6 && part.size[0] < 1.2 && part.size[1] < 1.2).sort((a, b) => b.points.length - a.points.length)[0];
  if (!mast) return null;
  const mean = list => list[0].map((_, k) => list.reduce((sum, p) => sum + p[k], 0) / list.length);
  const heights = mast.points.map(p => p[2]), top = mean(mast.points.filter(p => p[2] > Math.max(...heights) - .05)), foot = mean(mast.points.filter(p => p[2] < Math.min(...heights) + .05));
  const gaps = parts.filter(part => part !== mast && Math.max(...part.size) > 3 && part.points.length >= 24 && part.points.length <= 60).map(sail => [1.5, 3, 4.5, 6, 7.5].map(z => {
    const ring = mast.points.filter(p => Math.abs(p[2] - z) < .25), near = sail.points.filter(p => Math.abs(p[2] - z) < .4);
    if (!ring.length || !near.length) return Infinity;
    const centre = mean(ring);
    return Math.min(...near.map(p => Math.hypot(p[0] - centre[0], p[1] - centre[1])));
  }));
  // The mainsail is the sheet that lies along the mast.
  const luff = gaps.sort((a, b) => Math.max(...a) - Math.max(...b))[0] ?? [];
  return {top, lean: Math.atan2(top[1] - foot[1], top[2] - foot[2]) * 180 / Math.PI, luff: luff.map(gap => Number.isFinite(gap) ? gap : null),
    cut: Boolean(peer?.sailPanels), shapes: Boolean(peer?.sailView)};
}

async function copies() {
  const {withSite} = await import('./check-timing-panel.mjs');
  // An older client is stood in for by a page whose fleet module does not announce the sail shape.
  const announce = "      sailViewProtocol.send(sailViewFormat,{target:id}).catch(()=>{});\n";
  const report = [];
  await withSite(directory, async (browser, site) => {
    for (const current of [true, false]) {
      const context = await browser.newContext({viewport: {width: 480, height: 320}}), room = 'sail-copy-' + Number(current);
      // No public relay is contacted: tabs of one browser reach each other directly.
      await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
      const open = async older => {
        const page = await context.newPage();
        if (older) await page.route(/\/fleet\.mjs/, async route => {
          const response = await route.fetch(), text = await response.text();
          assert(text.includes(announce), 'The fleet module announces the sail shape where this check removes it');
          await route.fulfill({response, body: text.replace(announce, '')});
        });
        await page.goto(site + 'index.html?boat=Hobie16&room=' + room + '&join=1&quality=fast&mpdebug=1');
        return page;
      };
      const sender = await open(false), receiver = await open(!current), sent = /sail shape sent to (\d+) of (\d+) peers/;
      await Promise.all([sender, receiver].map(page => page.waitForFunction(() => /\b2 online/.test(document.querySelector('#online')?.textContent ?? ''), null, {timeout: 360000})));
      await receiver.waitForFunction(() => [...(globalThis.oceanFleetPeers?.values() ?? [])].some(entry => entry.mesh && entry.cat), null, {timeout: 240000});
      await sender.waitForFunction(pattern => oceanMultiplayerLog.some(line => new RegExp(pattern).test(line)), sent.source, {timeout: 240000});
      if (current) await receiver.waitForFunction(() => [...oceanFleetPeers.values()].some(entry => entry.sailPanels && entry.sailShape), null, {timeout: 240000});
      else await sender.waitForTimeout(8000);
      const [own, copy, lines] = [await sender.evaluate(measureRig, true), await receiver.evaluate(measureRig, false),
        (await sender.evaluate(() => oceanMultiplayerLog)).map(line => sent.exec(line)).filter(Boolean).map(([, to, of]) => to + ' of ' + of)];
      assert(own && copy, 'Both pages draw the sender\'s boat');
      assert(own.luff.length === 5 && own.luff.every(gap => gap !== null && gap < .15), 'The sender\'s own mainsail lies along its mast: ' + JSON.stringify(own.luff));
      if (current) {
        assert.deepEqual([...new Set(lines)].filter(line => line !== '0 of 1'), ['1 of 1'], 'The sender sends its shape to the one player who announced it');
        assert(copy.cut && copy.shapes, 'The copy is cut in the model\'s panels and has the sender\'s shape');
        const apart = Math.hypot(...copy.top.map((value, k) => value - own.top[k]));
        assert(Math.abs(copy.lean - own.lean) < .5 && apart < .15, 'The copy\'s mast stands where the sender\'s does: lean ' + copy.lean.toFixed(2) + '° against ' + own.lean.toFixed(2) + '°, mastheads ' + apart.toFixed(3) + ' m apart');
        assert(copy.luff.length === 5 && copy.luff.every(gap => gap !== null && gap < .15), 'The copy\'s mainsail lies along its mast: ' + JSON.stringify(copy.luff));
        report.push('the copy\'s mast leans ' + copy.lean.toFixed(2) + '° against the sender\'s ' + own.lean.toFixed(2) + '°, with the mastheads ' + apart.toFixed(2) + ' m apart and its mainsail within ' + Math.max(...copy.luff).toFixed(2) + ' m of its mast');
      } else {
        assert.deepEqual([...new Set(lines)], ['0 of 1'], 'A player who does not announce the sail shape is sent none');
        assert(!copy.cut && !copy.shapes, 'That player draws the boat from the pose alone');
        report.push('a player who does not announce the shape is sent none');
      }
      await context.close();
    }
  }, engine);
  console.log('In ' + engine + ', with two players in one room, ' + report.join('; ') + '.');
}

if (engine) await copies();
