// The wall that the wreck flow is solved around follows the whole surveyed hull, and the current the
// game plays is solid where that wall is. An earlier wall kept only the largest shell of the survey
// and so lost each wreck's lower hull: the water then ran through the space where the hull is. For
// each wreck this compares the shipped wall with the survey it was fitted to (how far down it
// reaches, and how much of the survey's area it follows) and the packaged current with the wall
// (whether it is solid well inside the wall and water well outside it).
// Run as `node scripts/check-wreck-walls.mjs [directory]`.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

/** Metres between a survey point and the nearest wall vertex for the wall to count as following it there. */
const reach = .25;
/** Metres from every wall vertex for a point to count as well inside the wall or well outside it. */
const clear = .15;
/** Metres between the points at which the current is compared with the wall. */
const spacing = .25;
/**
 * `follows` is the share of each survey's area that the wall has to follow; pieces that stand clear
 * of the hull are left out of the wall. `solid` is the share of the points well inside the wall
 * where the packaged current has to be solid, and `water` the share of those well outside it where
 * it has to be water. Satil's current is still the one solved on the harbor grid before its wall had
 * the lower hull, so its two shares are printed and not yet required.
 */
const wrecks = {yatush: {follows: .99, solid: .99, water: .99}, satil: {follows: .97}};

// Positions and triangles of a binary glTF, in east, north, up. The walls are Y-up with no node transforms.
function wallMesh(glb) {
  const length = glb.readUInt32LE(12), doc = JSON.parse(glb.subarray(20, 20 + length).toString()), bin = glb.subarray(20 + length + 8);
  assert(doc.nodes.every(node => !node.matrix && !node.rotation && !node.scale && !node.translation), 'The wall has no node transforms');
  const points = [], triangles = [];
  const start = accessor => (doc.bufferViews[accessor.bufferView].byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  for (const mesh of doc.meshes) for (const {attributes, indices, mode = 4} of mesh.primitives) {
    const position = doc.accessors[attributes.POSITION], stride = doc.bufferViews[position.bufferView].byteStride ?? 12, base = points.length;
    for (let i = 0; i < position.count; i++) {
      const at = start(position) + stride * i;
      points.push([bin.readFloatLE(at), -bin.readFloatLE(at + 8), bin.readFloatLE(at + 4)]);
    }
    const index = doc.accessors[indices];
    assert(mode === 4 && index && [5123, 5125].includes(index.componentType), 'The wall is indexed triangles');
    const wide = index.componentType === 5125;
    for (let i = 0; i < index.count; i++) triangles.push(base + (wide ? bin.readUInt32LE(start(index) + 4 * i) : bin.readUInt16LE(start(index) + 2 * i)));
  }
  return {points, triangles};
}

// Points by cell of side `reach`, so a query looks only at its own cell and the 26 around it.
function nearness(points) {
  const cells = new Map(), key = (i, j, k) => i + ',' + j + ',' + k, cell = value => Math.floor(value / reach);
  for (const point of points) { const name = key(...point.map(cell)); (cells.get(name) ?? cells.set(name, []).get(name)).push(point); }
  return (point, distance) => {
    const [i, j, k] = point.map(cell);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (let c = k - 1; c <= k + 1; c++)
      for (const near of cells.get(key(a, b, c)) ?? []) if (Math.hypot(near[0] - point[0], near[1] - point[1], near[2] - point[2]) <= distance) return true;
    return false;
  };
}

// The heights at which a vertical line through (east, north) crosses the closed wall, by column of side `spacing`.
function wallCrossings({points, triangles}) {
  const columns = new Map(), column = value => Math.floor(value / spacing);
  for (let f = 0; f < triangles.length; f += 3) {
    const corners = [0, 1, 2].map(n => points[triangles[f + n]]);
    const [east, north] = [0, 1].map(axis => corners.map(corner => column(corner[axis])));
    for (let i = Math.min(...east); i <= Math.max(...east); i++) for (let j = Math.min(...north); j <= Math.max(...north); j++) {
      const name = i + ',' + j;
      (columns.get(name) ?? columns.set(name, []).get(name)).push(corners);
    }
  }
  return (east, north) => {
    const heights = [];
    for (const [a, b, c] of columns.get(column(east) + ',' + column(north)) ?? []) {
      const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      const u = ((east - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (north - a[1])) / det, v = ((b[0] - a[0]) * (north - a[1]) - (east - a[0]) * (b[1] - a[1])) / det;
      if (Number.isFinite(u) && u >= 0 && v >= 0 && u + v < 1) heights.push(a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]));
    }
    return heights.sort((low, high) => low - high);
  };
}

async function compare(directory, site) {
  const folder = directory + '/assets/red-sea/' + site + '/', flow = directory + '/assets/wreck-flow/mesh-inspection/';
  const {positions, indices} = JSON.parse(await readFile(folder + 'collision.json', 'utf8'));
  // The survey is stored east, north, up.
  const survey = Array.from({length: positions.length / 3}, (_, i) => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]);
  const wall = wallMesh(await readFile(folder + 'cfd-wall.glb')), nearWall = nearness(wall.points);
  let area = 0, covered = 0;
  for (let f = 0; f < indices.length; f += 3) {
    const [a, b, c] = [0, 1, 2].map(corner => survey[indices[f + corner]]), u = b.map((value, n) => value - a[n]), v = c.map((value, n) => value - a[n]);
    const size = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    area += size;
    if ([a, b, c, a.map((value, n) => (value + b[n] + c[n]) / 3)].every(point => nearWall(point, reach))) covered += size;
  }
  const low = list => list.reduce((least, point) => Math.min(least, point[2]), Infinity);

  // The current the game plays, read the way the game reads it. Cell 0 is solid.
  const {wreckPatch} = await import(pathToFileURL(resolve(directory, 'wreck-game-current.mjs')));
  const meta = JSON.parse(await readFile(flow + site + '-game.json', 'utf8'));
  const bytes = async file => { const raw = gunzipSync(await readFile(flow + file)); return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length); };
  const patch = wreckPatch(meta, await bytes(meta.file), new Int16Array(await bytes(meta.velocityFile)));
  const crossings = wallCrossings(wall), inside = {points: 0, solid: 0}, outside = {points: 0, water: 0};
  const least = [0, 1, 2].map(axis => wall.points.reduce((value, point) => Math.min(value, point[axis]), Infinity));
  const most = [0, 1, 2].map(axis => wall.points.reduce((value, point) => Math.max(value, point[axis]), -Infinity));
  // Half a spacing off the grid the wall was cut on, so no line runs along an edge of it.
  for (let east = least[0] + spacing * .37; east < most[0]; east += spacing) for (let north = least[1] + spacing * .37; north < most[1]; north += spacing) {
    const heights = crossings(east, north);
    assert(heights.length % 2 === 0, site + ': the wall is closed above ' + east.toFixed(2) + ' m east, ' + north.toFixed(2) + ' m north');
    for (let up = Math.max(least[2], meta.lo[2]) + spacing * .37; up < most[2]; up += spacing) {
      const point = [east, north, up];
      if (nearWall(point, clear)) continue;
      const cell = patch.locate(east, north, up);
      if (cell < 0) continue;
      if (heights.filter(height => height < up).length % 2) { inside.points++; if (cell === 0) inside.solid++; }
      else { outside.points++; if (cell > 0) outside.water++; }
    }
  }
  return {site, share: covered / area, area, surveyLow: low(survey), wallLow: low(wall.points), inside, outside};
}

const [directory = 'viewer'] = process.argv.slice(2), lines = [], percent = share => (100 * share).toFixed(1) + '%';
for (const [site, {follows, solid, water}] of Object.entries(wrecks)) {
  const found = await compare(directory, site), {inside, outside} = found;
  assert(found.wallLow <= found.surveyLow + .02 && found.wallLow >= found.surveyLow - reach,
    site + ': the wall reaches down to ' + found.wallLow.toFixed(2) + ' m and the survey to ' + found.surveyLow.toFixed(2) + ' m');
  assert(found.share >= follows, site + ': the wall follows ' + percent(found.share) + ' of the survey\'s ' + found.area.toFixed(0) + ' m², under ' + 100 * follows + '%');
  assert(inside.points >= 100 && outside.points >= 100, site + ': ' + inside.points + ' points well inside the wall and ' + outside.points + ' well outside it');
  const solidShare = inside.solid / inside.points, waterShare = outside.water / outside.points;
  if (solid) assert(solidShare >= solid, site + ': the current is solid at ' + percent(solidShare) + ' of ' + inside.points + ' points well inside the wall, under ' + 100 * solid + '%');
  if (water) assert(waterShare >= water, site + ': the current is water at ' + percent(waterShare) + ' of ' + outside.points + ' points well outside the wall, under ' + 100 * water + '%');
  lines.push(site + ': the wall follows ' + percent(found.share) + ' of the survey\'s ' + found.area.toFixed(0) + ' m² and reaches down to ' + found.wallLow.toFixed(2) +
    ' m (survey ' + found.surveyLow.toFixed(2) + ' m); the current is solid at ' + percent(solidShare) + ' of ' + inside.points + ' points well inside the wall' +
    (solid ? '' : ' (not yet required)') + ' and water at ' + percent(waterShare) + ' of ' + outside.points + ' well outside it' + (water ? '' : ' (not yet required)'));
}
console.log(lines.join('\n'));
