// Compare the packaged contact hulls with the active meshes in Pollen's running simulator.
const assert = require('node:assert/strict');
const {shapes} = require('../viewer/assets/microduck-collision/hulls.json');

function readCollisionMeshes() {
  const {model, data, mujoco} = window.rl;
  mujoco.mj_resetDataKeyframe(model, data, model.key('STAND').id);
  mujoco.mj_forward(model, data);
  const name = (type, id) => mujoco.mj_id2name(model, mujoco.mjtObj['mjOBJ_' + type].value, id);
  const meshes = [];
  const robot = model.body('trunk_base').id;
  for (let g = 0; g < model.ngeom; g++) {
    const body = model.geom_bodyid[g];
    if (model.body_rootid[body] !== robot || !(model.geom_contype[g] || model.geom_conaffinity[g])) continue;
    if (model.geom_type[g] !== mujoco.mjtGeom.mjGEOM_MESH.value) {
      throw Error('Unhandled reference collision primitive on ' + name('BODY', body));
    }
    const mesh = model.geom_dataid[g];
    const start = model.mesh_vertadr[mesh];
    const vertices = [];
    const ids = new Set();
    for (let i = model.mesh_polyadr[mesh]; i < model.mesh_polyadr[mesh] + model.mesh_polynum[mesh]; i++) {
      const first = model.mesh_polyvertadr[i];
      for (const index of model.mesh_polyvert.subarray(first, first + model.mesh_polyvertnum[i])) {
        if (!ids.has(index)) {
          ids.add(index);
          const local = model.mesh_vert.subarray(3 * (start + index), 3 * (start + index + 1));
          vertices.push([0, 1, 2].map(axis => data.geom_xpos[g*3 + axis] +
            local.reduce((sum, x, j) => sum + x * data.geom_xmat[9*g + 3*axis + j], 0)));
        }
      }
    }
    const bodyName = name('BODY', body);
    const sites = {};
    for (let site = 0; site < model.nsite; site++) {
      if (model.site_bodyid[site] === body) sites[name('SITE', site)] = {
        origin: Array.from(data.site_xpos.subarray(3*site, 3*site+3)),
        basis: Array.from(data.site_xmat.subarray(9*site, 9*site+9)),
      };
    }
    meshes.push({body: bodyName, mesh: name('MESH', mesh), vertices, sites,
      contype: model.geom_contype[g], conaffinity: model.geom_conaffinity[g],
      origin: Array.from(data.xpos.subarray(3*body, 3*body+3)),
      basis: Array.from(data.xmat.subarray(9*body, 9*body+9))});
  }
  return meshes;
}

function checkGroundModels() {
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../models/MicroduckPollenContact.mo'), 'utf8');
  const bindings = {
    leftSoleHull: ['ankle_left', 'sole_left'], rightSoleHull: ['ankle_right', 'sole_right'],
    leftLowerLegHull: ['leg', 'leg'], rightLowerLegHull: ['leg_2', 'leg'],
    leftHipRollLinkHull: ['hip_l', 'hip_l'], rightHipRollLinkHull: ['hip_l_2', 'hip_l'],
    trunkHull: ['trunk_base', 'np_f970'], Head1: ['jaw_soft', 'top_head_shell'],
    Head2: ['jaw_soft', 'jaw'], Head3: ['jaw_soft', 'bottom_head_shell'],
  };
  const models = [...source.matchAll(/model (\w+)(?: "[^"]*")?\s+extends Ground\((?:redeclare function patchFunction = \w+, final )?n=(\d+), (?:final )?ends=\{([^}]+)\}, vertices=\{([^;]+)\}\);/g)];
  assert.equal(models.length, shapes.filter(shape => (shape.contype & 1) !== 0).length);
  const regionsByShape = new Map();
  for (const [, name, count, regions, rows] of models) {
    const [body, mesh] = bindings[name];
    const shape = shapes.find(s => s.body === body && s.mesh === mesh);
    const vertices = [...rows.matchAll(/\{([^}]+)\}/g)].map(row => row[1].split(',').map(Number));
    const ends = regions.split(',').map(Number);
    assert.equal(ends.length, 4);
    assert(ends.every((end, i) => end > (ends[i-1] ?? 0)), name + ' has an empty support region');
    assert.equal(ends[3], Number(count));
    assert.equal(vertices.length, Number(count));
    assert.deepEqual(vertices.map(String).sort(), shape.vertices.map(String).sort(), name);
    regionsByShape.set(shape, ends.map((end, i) => vertices.slice(ends[i-1] ?? 0, end)));
    if (shape.site) {
      const groups = soleQuadrants(shape.vertices);
      const patchName = name.replace('Hull', 'Patch');
      const body = source.split('  function ' + patchName + '\n')[1]?.split('  end ' + patchName + ';')[0];
      assert(body, 'Missing sole contact function ' + patchName);
      const slices = [...body.matchAll(/patch\[(\d+),:\] := softContactPoint\(vertices\[(\d+):(\d+),:\]/g)]
        .map(match => match.slice(1).map(Number));
      assert.deepEqual(slices, ends.map((end, i) => [i + 1, 1 + (ends[i - 1] ?? 0), end]),
        patchName + ' must evaluate the same four regions as the hull model');
      for (let i = 0; i < 4; i++) {
        assert.deepEqual(vertices.slice(ends[i-1] ?? 0, ends[i]).map(String).sort(),
          groups[i].map(String).sort(), name + ' support region ' + i);
      }
    }
  }
  return regionsByShape;
}

// Ocean applies a separate ground reaction to each sole quadrant. A good fit of
// the undivided surface alone cannot bound the support height of each quadrant.
function soleQuadrants(points, reference = points) {
  const midpoint = [0, 1].map(axis => {
    const coordinates = reference.map(p => p[axis]);
    return (Math.min(...coordinates) + Math.max(...coordinates)) / 2;
  });
  const groups = [[], [], [], []];
  for (const p of points) {
    groups[2 * Number(p[0] >= midpoint[0]) + Number(p[1] >= midpoint[1])].push(p);
  }
  return groups;
}

function checkSoleHeights(shape, local) {
  const original = soleQuadrants(local, shape.vertices);
  const fitted = soleQuadrants(shape.vertices);
  const lowest = (vertices, normal) => Math.min(...vertices.map(p =>
    normal[0]*p[0] + normal[1]*p[1] + normal[2]*p[2]));
  for (let pitch = -50; pitch <= 50; pitch += 5) {
    for (let roll = -35; roll <= 35; roll += 5) {
      const p = pitch * Math.PI / 180, r = roll * Math.PI / 180;
      const normal = [Math.sin(p), Math.sin(r)*Math.cos(p), Math.cos(r)*Math.cos(p)];
      const tolerance = pitch === 0 && roll === 0 ? 1e-8 : 0.000251;
      for (let i = 0; i < 4; i++) {
        const error = Math.abs(lowest(original[i], normal) - lowest(fitted[i], normal));
        assert(error <= tolerance, shape.mesh + ' quadrant ' + i + ' support error ' + error +
          ' m at pitch ' + pitch + ' and roll ' + roll);
      }
    }
  }
}

// Compare every independent load-bearing patch to its own source surface.
function checkBodyRegions(shape, local, regions) {
  const range = (points, axis) => {
    const xs = points.map(p => p[axis]);
    return [Math.min(...xs), Math.max(...xs)];
  };
  const midpoint = ([low, high]) => (low + high) / 2;
  const bounds = [0, 1, 2].map(j => range(local, j));
  const widths = bounds.map(([lo, hi]) => hi - lo);
  const [first, second] = [0, 1, 2].sort((a, b) => widths[b] - widths[a]);
  const firstCut = midpoint(bounds[first]);
  const half = p => Number(p[first] >= firstCut);
  const secondCuts = [0, 1].map(h => midpoint(range(local.filter(p => half(p) === h), second)));
  const region = p => 2 * half(p) + Number(p[second] >= secondCuts[half(p)]);
  const normals = [[1,0,0], [-1,0,0], [0,1,0], [0,-1,0], [0,0,1], [0,0,-1]];
  for (let i = 0; i < 512; i++) {
    const z = 1 - 2 * (i + 0.5) / 512, radius = Math.sqrt(1 - z*z);
    const azimuth = i * Math.PI * (3 - Math.sqrt(5));
    normals.push([radius*Math.cos(azimuth), radius*Math.sin(azimuth), z]);
  }
  for (const [i, fitted] of regions.entries()) {
    const source = local.filter(p => region(p) === i);
    assert(source.length && fitted.every(p => region(p) === i), shape.mesh + ' region ' + i);
    for (const [x,y,z] of normals) {
      const lowest = points => Math.min(...points.map(p => x*p[0] + y*p[1] + z*p[2]));
      const error = Math.abs(lowest(source) - lowest(fitted));
      assert(error <= .000501, shape.body + '/' + shape.mesh + ' region ' + i + ' support error ' + error);
    }
  }
}

async function checkHulls(page) {
  const regions = checkGroundModels();
  const {Vector3, Triangle} = await import('../viewer/vendor/three.module.mjs');
  const reference = await page.evaluate(readCollisionMeshes);
  assert.equal(reference.length, shapes.length, 'Pollen collision mesh count');
  const seen = new Set();
  for (const shape of shapes) {
    const source = reference.find(m => m.mesh === shape.mesh && m.body === shape.body);
    assert(source && !seen.has(source), 'Missing or duplicate collider ' + shape.body + '/' + shape.mesh);
    seen.add(source);
    assert.deepEqual([shape.contype, shape.conaffinity], [source.contype, source.conaffinity]);
    const frame = shape.site ? source.sites[shape.site] : source;
    assert(frame, 'Unknown collision frame ' + shape.site);
    const local = source.vertices.map(p => [0, 1, 2].map(j => Number(p.reduce((sum, x, i) =>
      sum + (x - frame.origin[i]) * frame.basis[3*i+j], 0).toFixed(9))));
    if (shape.site) checkSoleHeights(shape, local);
    else if (regions.has(shape)) checkBodyRegions(shape, local, regions.get(shape));
    const fitted = shape.vertices.map(p => new Vector3(...frame.origin.map((o, i) =>
      o + p.reduce((v, x, j) => v + frame.basis[3*i+j]*x, 0))));
    const original = source.vertices.map(p => new Vector3(...p));
    // The fit is an inner hull. Matching each retained vertex to an original vertex
    // checks containment and frame placement, including the mirrored sole sites.
    for (const p of fitted) assert(original.some(q => p.distanceToSquared(q) < 1e-16),
      'Fitted vertex is missing from ' + shape.mesh);
    const triangles = shape.faces.map(face => new Triangle(...face.map(i => fitted[i])));
    const nearest = new Vector3();
    for (const p of original) {
      assert(triangles.some(tri => tri.closestPointToPoint(p, nearest).distanceToSquared(p) <= 0.0005**2),
        'Surface error exceeds 0.5 mm on ' + shape.body + '/' + shape.mesh);
    }
  }
}

module.exports = {checkHulls};
