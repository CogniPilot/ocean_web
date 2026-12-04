// Compare the packaged contact hulls with the active meshes in Pollen's running simulator.
const assert = require('node:assert/strict');
const {shapes} = require('../viewer/assets/microduck-collision/hulls.json');

function readCollisionMeshes() {
  const {model, data, mujoco} = window.rl;
  mujoco.mj_resetDataKeyframe(model, data, model.key('STAND').id);
  mujoco.mj_forward(model, data);
  const name = (type, id) => mujoco.mj_id2name(model, mujoco.mjtObj['mjOBJ_' + type].value, id);
  const meshes = [];
  for (let g = 0; g < model.ngeom; g++) {
    const body = model.geom_bodyid[g];
    if (!body || model.geom_type[g] !== mujoco.mjtGeom.mjGEOM_MESH.value ||
        !(model.geom_contype[g] || model.geom_conaffinity[g])) continue;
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
  const models = [...source.matchAll(/model (\w+)(?: "[^"]*")?\s+extends Ground\(n=(\d+), ends=\{([^}]+)\}, vertices=\{([^;]+)\}\);/g)];
  assert.equal(models.length, shapes.filter(shape => (shape.contype & 1) !== 0).length);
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
  }
}

async function checkHulls(page) {
  checkGroundModels();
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
