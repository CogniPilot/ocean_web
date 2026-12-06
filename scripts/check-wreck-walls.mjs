// The wall that the wreck flow is solved around follows the whole surveyed hull, and the current the
// game plays is solid where that wall is. An earlier wall kept only the largest shell of the survey
// and so lost each wreck's lower hull: the water then ran through the space where the hull is. For
// each wreck this compares the shipped wall with the survey it was fitted to (how far down it
// reaches, and how much of the survey's area it follows) and the packaged current with the wall
// (whether it is solid well inside the wall and water well outside it). It also holds the current
// to two things the seabed fit has to leave true: every wet cell is joined to open water by a chain
// of shared faces, since water that is cut off cannot flow, and the point stored for every cell lies
// inside that cell.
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
/** The share of the points well inside the wall where the current has to be solid, and of those well outside it where it has to be water. */
const agrees = .99;
/**
 * `follows` is the share of each survey's area that the wall has to follow; pieces that stand clear
 * of the hull are left out of the wall. `current` says whether the packaged current is held to the
 * wall and to the seabed fit. Satil's is still the one solved on the harbor grid before its wall had
 * the lower hull, so what it would fail is printed and not yet required.
 */
const wrecks = {yatush: {follows: .99, current: true}, satil: {follows: .97, current: false}};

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

// Wet cells of a packaged mesh that no chain of shared faces joins to a face on the sides or the top of its box.
function cutOffCells(packed, {lo, hi}) {
  const [points, faces, cornerCount, cells] = new Uint32Array(packed, 0, 4), xyz = new Float32Array(packed, 16, 3 * points);
  let at = 16 + 12 * points;
  // Each list is stored as the differences between its successive entries.
  const list = length => { const values = new Uint32Array(packed.slice(at, at + 4 * length)); at += 4 * length; for (let i = 1; i < length; i++) values[i] += values[i - 1]; return values; };
  const first = list(faces + 1), owner = list(faces), other = list(faces), corners = list(cornerCount);
  const root = Uint32Array.from({length: cells + 1}, (_, cell) => cell), find = cell => { while (root[cell] !== cell) cell = root[cell] = root[root[cell]]; return cell; };
  const planes = [[0, lo[0]], [0, hi[0]], [1, lo[1]], [1, hi[1]], [2, hi[2]]].map(([axis, value]) => [axis, Math.fround(value)]), open = [];
  for (let f = 0; f < faces; f++) {
    if (other[f]) { root[find(owner[f])] = find(other[f]); continue; }
    const onPlane = ([axis, value]) => { for (let j = first[f]; j < first[f + 1]; j++) if (xyz[3 * corners[j] + axis] !== value) return false; return true; };
    if (planes.some(onPlane)) open.push(owner[f]);
  }
  const reached = new Uint8Array(cells + 1);
  for (const cell of open) reached[find(cell)] = 1;
  let cutOff = 0;
  for (let cell = 1; cell <= cells; cell++) if (!reached[find(cell)]) cutOff++;
  return cutOff;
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
  const stored = new Int16Array(await bytes(meta.velocityFile)), patch = wreckPatch(meta, await bytes(meta.file), stored);
  // Each cell's record starts with a point of that cell in millimetres.
  let misplaced = 0;
  for (let cell = 0; cell < meta.cells; cell++)
    if (patch.locate(stored[6 * cell] / 1000, stored[6 * cell + 1] / 1000, stored[6 * cell + 2] / 1000) !== cell + 1) misplaced++;
  const cutOff = cutOffCells(await bytes(site + '-face-deltas.bin.gz'), meta);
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
  return {site, share: covered / area, area, surveyLow: low(survey), wallLow: low(wall.points), inside, outside, cells: meta.cells, misplaced, cutOff};
}

const [directory = 'viewer'] = process.argv.slice(2), lines = [], percent = share => (100 * share).toFixed(1) + '%';
for (const [site, {follows, current}] of Object.entries(wrecks)) {
  const found = await compare(directory, site), {inside, outside} = found;
  assert(found.wallLow <= found.surveyLow + .02 && found.wallLow >= found.surveyLow - reach,
    site + ': the wall reaches down to ' + found.wallLow.toFixed(2) + ' m and the survey to ' + found.surveyLow.toFixed(2) + ' m');
  assert(found.share >= follows, site + ': the wall follows ' + percent(found.share) + ' of the survey\'s ' + found.area.toFixed(0) + ' m², under ' + 100 * follows + '%');
  assert(inside.points >= 100 && outside.points >= 100, site + ': ' + inside.points + ' points well inside the wall and ' + outside.points + ' well outside it');
  const solid = inside.solid / inside.points, water = outside.water / outside.points;
  const rows = [
    [solid >= agrees, 'the current is solid at ' + percent(solid) + ' of ' + inside.points + ' points well inside the wall'],
    [water >= agrees, 'it is water at ' + percent(water) + ' of ' + outside.points + ' well outside it'],
    [found.cutOff === 0, found.cutOff + ' of its ' + found.cells + ' cells are cut off from open water'],
    [found.misplaced === 0, 'the stored point of ' + found.misplaced + ' cells is outside the cell'],
  ];
  if (current) for (const [holds, text] of rows) assert(holds, site + ': ' + text);
  lines.push(site + ': the wall follows ' + percent(found.share) + ' of the survey\'s ' + found.area.toFixed(0) + ' m² and reaches down to ' + found.wallLow.toFixed(2) +
    ' m (survey ' + found.surveyLow.toFixed(2) + ' m); ' + rows.map(([holds, text]) => text + (holds || current ? '' : ' (not yet required)')).join('; '));
}
console.log(lines.join('\n'));
