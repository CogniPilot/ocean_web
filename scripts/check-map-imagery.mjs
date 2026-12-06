// The map's satellite imagery and the player's own overlay. The world is pinned to open Atlantic at 30 N 40 W;
// zoomed out, Sentinel-2 cloudless tiles show under the chart, and the island chart stays drawn over them. A player
// may lay an image over any metres of the world, kept in the browser. Without an engine only the geometry is
// checked; with one, the page is opened and the imagery service is stood in for, so no outside host is contacted.
// Run as `node scripts/check-map-imagery.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {geodetic, geodeticText, local, satelliteImagery, viewTiles, worldOrigin} from '../viewer/geo-origin.mjs';
import {overlayBounds} from '../viewer/map-overlay.mjs';

const [engine, directory = 'viewer'] = process.argv.slice(2);

// A one-pixel PNG of one colour.
function png(rgb) {
  const crc = bytes => { let c = ~0; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const chunk = (type, data) => { const head = Buffer.alloc(8), tail = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]);
    head.writeUInt32BE(data.length); head.write(type, 4); tail.writeUInt32BE(crc(body)); return Buffer.concat([head.subarray(0, 4), body, tail]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, ...rgb]))), chunk('IEND', Buffer.alloc(0))]);
}

// The origin, and the local plane both ways.
assert.deepEqual(worldOrigin, {latitude: 30, longitude: -40});
assert.equal(geodeticText(geodetic(0, 0)), '30.0000° N 40.0000° W');
for (const [e, n] of [[0, 0], [1234.5, -987.6], [-5000, 5000]]) {
  const g = geodetic(e, n), [e2, n2] = local(g.latitude, g.longitude);
  assert(Math.hypot(e2 - e, n2 - n) < 1e-6, 'local(geodetic(' + e + ', ' + n + '))');
}
// One minute of latitude is a nautical mile, 1852 m, to within the sphere's 0.4%.
assert(Math.abs(local(30 + 1 / 60, -40)[1] - 1852) < 8);

// Tiles: they cover the view without gaps, and the zoom has pixels no larger than the map's.
const view = {west: -3000, east: 3000, south: -2000, north: 2000};
for (const metresPerPixel of [400, 40, 8]) {
  const {z, tiles} = viewTiles(view, metresPerPixel), tilePixel = tiles[0] && (tiles[0].east - tiles[0].west) / 256;
  assert(tiles.length > 0 && tiles.length <= 400);
  assert(z === satelliteImagery.maxZoom || tilePixel <= metresPerPixel * 1.0001, 'zoom ' + z + ' has ' + tilePixel + ' m pixels for ' + metresPerPixel);
  assert(Math.min(...tiles.map(t => t.west)) <= view.west && Math.max(...tiles.map(t => t.east)) >= view.east);
  assert(Math.min(...tiles.map(t => t.south)) <= view.south && Math.max(...tiles.map(t => t.north)) >= view.north);
  for (const t of tiles) assert.match(t.url, /^https:\/\/tiles\.maps\.eox\.at\/wmts\/1\.0\.0\/s2cloudless_3857\/default\/g\/\d+\/\d+\/\d+\.jpg$/);
}

// The player's overlay bounds.
assert.deepEqual(overlayBounds({west: '7', east: '65', south: '17', north: '63', opacity: '0.85'}), {west: 7, east: 65, south: 17, north: 63, opacity: 0.85});
for (const bad of [{west: 5, east: 5, south: 0, north: 1, opacity: 1}, {west: 0, east: 1, south: 2, north: 1, opacity: 1},
  {west: 0, east: 1, south: 0, north: 1, opacity: 0}, {west: 'x', east: 1, south: 0, north: 1, opacity: 1}, {west: -2e6, east: 1, south: 0, north: 1, opacity: 1}])
  assert.equal(overlayBounds(bad), undefined, JSON.stringify(bad));
console.log('The world origin, the local plane, the tiles over a view and the overlay bounds behave as specified.');

if (engine) {
  const {withSite} = await import('./check-timing-panel.mjs');
  const problems = [];
  // A tile and an overlay of known colours: imagery red, overlay green.
  const red = png([255, 0, 0]), green = png([0, 255, 0]);
  await withSite(directory, async (browser, site) => {
    const context = await browser.newContext({viewport: {width: 1100, height: 800}});
    await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
    const fetched = [];
    await context.route(/^https:\/\/tiles\.maps\.eox\.at\//, route => { fetched.push(route.request().url()); return route.fulfill({body: red, contentType: 'image/png', headers: {'access-control-allow-origin': '*'}}); });
    const page = await context.newPage();
    await page.goto(new URL('?boat=Hobie16&quality=fast', site).href);
    await page.locator('#startupScreen').waitFor({state: 'hidden', timeout: 300000});
    await page.locator('#harborMapButton').click();
    await page.locator('#harborMap[open]').waitFor({timeout: 30000});
    // Colour of the canvas at a point, 0 to 1 per channel.
    const at = (x, y) => page.evaluate(([x, y]) => {
      const canvas = document.getElementById('harborMapCanvas'), scale = canvas.width / canvas.clientWidth;
      const [r, g, b] = canvas.getContext('2d').getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data;
      return [r, g, b];
    }, [x, y]);
    const box = await page.locator('#harborMapCanvas').boundingBox(), corner = [20, 40];
    // The chart is drawn by the game's frames; wait for it, then a second more for any tile it would ask for.
    await page.waitForFunction(() => { const c = document.getElementById('harborMapCanvas'); return c.getContext('2d').getImageData(10, 10, 1, 1).data[3] > 0; }, null, {timeout: 60000});
    await page.waitForTimeout(1500);
    const before = await at(...corner);
    if (fetched.length) problems.push('imagery fetched at the fitted scale');
    for (let i = 0; i < 12; i++) await page.locator('#mapZoomOut').click();
    await page.waitForTimeout(1500);
    const out = await at(...corner);
    if (!fetched.length) problems.push('no imagery tile was asked for when zoomed out');
    if (!(out[0] > 200 && out[1] < 60)) problems.push('zoomed out, the map corner is ' + JSON.stringify(out) + ', not the imagery (red); fitted it was ' + JSON.stringify(before));
    if (!(await page.locator('#harborMapRoster').textContent()).includes('° N')) problems.push('the coordinates line has no latitude');
    // The overlay: a green image over the whole view's centre region.
    await page.locator('#mapFit').click();
    await page.locator('#mapOverlayButton').click();
    const prefilled = await page.locator('#mapOverlayForm input[type=number]').evaluateAll(inputs => inputs.map(input => Number(input.value)));
    if (JSON.stringify(prefilled) !== JSON.stringify([7, 65, 17, 63])) problems.push('the overlay form starts at ' + JSON.stringify(prefilled) + ', not the island chart');
    await page.locator('#mapOverlayFile').setInputFiles({name: 'island.png', mimeType: 'image/png', buffer: green});
    for (const [id, value] of [['West', -2000], ['East', 2000], ['South', -2000], ['North', 2000]]) await page.locator('#mapOverlay' + id).fill(String(value));
    await page.locator('#mapOverlayOpacity').fill('1');
    await page.locator('#mapOverlayForm button[type=submit]').click();
    await page.waitForFunction(() => /Overlay shown/.test(document.getElementById('mapOverlayStatus').textContent), null, {timeout: 10000}).catch(() => {});
    const covered = await at(20, box.height - 60);
    if (!(covered[1] > 200 && covered[0] < 60)) problems.push('the overlay is not drawn: the map shows ' + JSON.stringify(covered));
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('ocean-map-overlay-v1') ?? 'null'));
    if (!kept || kept.west !== -2000 || !kept.source?.startsWith('data:image/png')) problems.push('the overlay is not kept in the browser');
    await page.locator('#mapOverlayRemove').click();
    if (await page.evaluate(() => localStorage.getItem('ocean-map-overlay-v1'))) problems.push('Remove leaves the overlay kept');
    await context.close();
  }, engine);
  assert.deepEqual(problems, [], problems.join('; '));
  console.log('In ' + engine + ': zoomed out the imagery shows under the chart, and an overlay chosen on the map is drawn, kept and removed.');
}
