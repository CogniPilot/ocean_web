// A MicroDuck walking straight at the boardwalk's edge stays on the deck: the curb stops it wherever the ground
// beside the deck is too low or too steep to walk on, which on this island is everywhere but the helipad spur.
// It drives the island physics worker with the keys' forward command. Without the curb, the same walk leaves
// the deck, so the walk reaches the edge. Run as `node scripts/check-microduck-curb.mjs SITE_DIR_OR_URL`.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withSite} from './check-timing-panel.mjs';

const [target] = process.argv.slice(2);
assert(target, 'Usage: node scripts/check-microduck-curb.mjs SITE_DIR_OR_URL');
const terrain = JSON.parse(await readFile(new URL('fixtures/microduck-boardwalk.json', import.meta.url), 'utf8'));

// Runs in the page: turn in place to `turn` degrees from the starting heading, then hold W, steering straight.
async function walk({terrain, site, turn, seconds, curb}) {
  await import('./bathymetry.js');
  const {boardwalkSurfaceFromLayout} = await import('./microduck-ground.mjs');
  const {boardwalkCurbs, boardwalkRectangles} = await import('./island-obstacles.mjs');
  const {microduckPace} = await import('./microduck-training.mjs');
  const ground = (x, y, slope) => globalThis.harborBed.surfaceHeight(x, y, slope);
  const t = {...structuredClone(terrain), site};
  const deck = boardwalkSurfaceFromLayout(t.layout, t.roof);
  if (curb) t.obstacles.boxes.push(...boardwalkCurbs(deck, ground, {rectangles: boardwalkRectangles(t.layout, t.roof)}));
  const worker = new Worker('./microduck-worker.mjs', {type: 'module'});
  let onFrame, onError;
  worker.onmessage = ({data}) => data.error ? onError(Error(data.error)) : onFrame(data);
  worker.onerror = event => onError(Error(event.message));
  const request = command => new Promise((resolve, reject) => { onFrame = resolve; onError = reject; worker.postMessage(command); });
  try {
    const initial = await request({terrain: t, rollers: false, positionServo: false, warmAlternate: false});
    const heading = rig => Math.atan2(rig[6], rig[3]);
    const target = heading(initial.rig) + turn * Math.PI / 180;
    let frame = initial, turning = Boolean(turn), offDeckAt = null, minUp = 1;
    for (let i = 0; i < seconds * 50; i++) {
      const error = Math.atan2(Math.sin(target - heading(frame.rig)), Math.cos(target - heading(frame.rig)));
      if (turning && Math.abs(error) < .05) turning = false;
      const steer = Math.max(-1.4, Math.min(1.4, (turning ? 3 : 2) * error));
      frame = await request({motion: 'walk', twist: i < 9 ? [0, 0, 0] : turning ? [0, 0, steer] : [microduckPace(1), 0, steer], steps: 1});
      minUp = Math.min(minUp, frame.rig[11]);
      const x = site.x + frame.rig[0] - initial.rig[0], y = site.y + frame.rig[1] - initial.rig[1];
      if (offDeckAt === null && deck.heightAt(x, y) == null) offDeckAt = (i + 1) / 50;
    }
    return {offDeckAt, minUp};
  } finally {
    worker.terminate();
  }
}

// Deck sites beside the steep hillside: the north and south edges, the helipad spur and roof, and the north
// side where the ground is level with the deck but steep.
const rows = [
  {name: 'north edge', site: {x: 36.4, y: 36.91}, turn: 90, stays: true},
  {name: 'south edge', site: {x: 37.2, y: 36.95}, turn: -90, stays: true},
  {name: 'down the spur onto the helipad roof', site: {x: 36.0, y: 36.91}, turn: -90, stays: true},
  {name: 'north edge without the curb', site: {x: 36.4, y: 36.91}, turn: 90, stays: false, curb: false},
  // Here the ground meets the deck, but it climbs 16 to 25 degrees, past what the walking policy holds.
  {name: 'the north side, where the ground meets the deck', site: {x: 38.88, y: 42.8}, turn: -90, stays: true},
];
const problems = [];
await withSite(target, async (browser, site) => {
  const page = await browser.newPage();
  const url = new URL('microduck-curb-check.html', site).href;
  await page.route(url, route => route.fulfill({contentType: 'text/html', body: '<title>MicroDuck curb check</title>'}));
  await page.goto(url);
  for (const row of rows) {
    const {offDeckAt, minUp} = await page.evaluate(walk, {terrain, site: row.site, turn: row.turn, seconds: row.stays ? 30 : 15, curb: row.curb ?? true});
    console.log(JSON.stringify({walk: row.name, offDeckAt, minUp: +minUp.toFixed(3)}));
    if (row.stays && offDeckAt !== null) problems.push(row.name + ': left the deck at ' + offDeckAt + ' s');
    if (row.stays && minUp < .85) problems.push(row.name + ': tipped (up ' + minUp.toFixed(2) + ')');
    if (!row.stays && offDeckAt === null) problems.push(row.name + ': never left the deck');
  }
});
assert.deepEqual(problems, [], 'A MicroDuck walking straight at the edge stays on the boardwalk');
console.log('A MicroDuck holding W into the edges, down the spur and across the helipad roof stays on the deck for 30 s; without the curb it leaves the north edge.');
