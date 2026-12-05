// Run against Pollen's browser simulator. All geometry substitutions are local
// to the test page. The deployed simulator and its policy files stay untouched.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const reference = 'https://pollen-robotics-microduck-simulator.hf.space/';

function instrumentPage({variant, shapes, capsules}) {
  const schedule = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => schedule(time => {
    if (!window.pauseDuckFrames) callback(time);
  });

  const serialize = XMLSerializer.prototype.serializeToString;
  XMLSerializer.prototype.serializeToString = function (doc) {
    if (doc.documentElement?.tagName === 'mujoco' && doc.querySelector('key[name="STAND"]')) {
      if (variant === 'oceanCapsules') {
        for (const {body, ends, radius} of capsules) {
          const link = doc.querySelector('body[name="' + body + '"]');
          const geoms = [...link.querySelectorAll(':scope > geom:not([class="visual"])')];
          const geom = geoms.find(g => g.getAttribute('mesh') !== 'power_support');
          if (!geom) throw Error('Missing collision geometry on ' + body);
          for (const other of geoms) if (other !== geom) other.remove();
          for (const attr of ['mesh','pos','quat']) geom.removeAttribute(attr);
          geom.setAttribute('type','capsule');
          geom.setAttribute('fromto', ends.join(' '));
          geom.setAttribute('size', String(radius));
        }
      }
      if (variant === 'fitted') {
        for (const [index, shape] of shapes.entries()) {
          const body = doc.querySelector('body[name="' + shape.body + '"]');
          const geom = body.querySelector(':scope > geom[mesh="' + shape.mesh + '"]:not([class="visual"])');
          const site = shape.site && body.querySelector('site[name="' + shape.site + '"]');
          const mesh = doc.createElement('mesh');
          mesh.setAttribute('name', 'ocean_hull_' + index);
          mesh.setAttribute('vertex', shape.vertices.flat().join(' '));
          mesh.setAttribute('face', shape.faces.flat().join(' '));
          doc.querySelector('asset').appendChild(mesh);
          geom.setAttribute('mesh', mesh.getAttribute('name'));
          geom.setAttribute('pos', site ? site.getAttribute('pos') : '0 0 0');
          geom.setAttribute('quat', site ? site.getAttribute('quat') : '1 0 0 0');
        }
      }
      for (const side of ['left', 'right']) {
        if (variant === 'shins') {
          const segment = doc.querySelector('body[name="' + (side === 'left' ? 'leg' : 'leg_2') + '"]');
          const geom = segment.querySelector(':scope > geom[class="collision"][mesh="leg"]');
          geom.removeAttribute('mesh');
          geom.removeAttribute('quat');
          geom.setAttribute('type', 'sphere');
          geom.setAttribute('size', '.012');
          geom.setAttribute('pos', segment.querySelector(':scope > inertial').getAttribute('pos'));
        }
        if (variant === 'soles') {
          const sole = doc.querySelector('geom[name="' + side + '_foot_collision"]');
          const body = sole.parentElement;
          const site = body.querySelector('site[name="' + side + '_foot"]');
          const origin = site.getAttribute('pos').trim().split(/\s+/).map(Number);
          // Transform the four Modelica support points from the sole site
          // into its ankle body. The right and left site frames are mirrored.
          const sign = side === 'left' ? -1 : 1;
          for (const x of [-.035, .035]) {
            for (const y of [-.020, .020]) {
              const corner = sole.cloneNode(false);
              corner.removeAttribute('mesh');
              corner.removeAttribute('quat');
              corner.setAttribute('name', side + '_foot_' + (x < 0 && y < 0 ? 'collision' : 'corner_' + x + '_' + y));
              corner.setAttribute('type', 'sphere');
              corner.setAttribute('size', '.003');
              corner.setAttribute('pos', [origin[0] + sign * x, origin[1], origin[2] - sign * y].join(' '));
              body.appendChild(corner);
            }
          }
          sole.remove();
        }
      }
      window.inspectedStance = true;
    }
    return serialize.call(this, doc);
  };
}

async function measureActions() {
  const { data, model, mujoco, sessions, ort, lastAction } = window.rl;
  const home = Float32Array.from(model.key('STAND').ctrl).slice(0, 14);
  const output = {};
  const contacts = {};
  const floor = model.geom('floor').id;
  const root = model.body('trunk_base').id;
  const duckBody = Array.from(model.geom_bodyid, id =>
    model.body_rootid[id] === root ? model.body(id).name : null);
  for (const action of ['sit', 'kickL', 'kickR']) {
    mujoco.mj_resetDataKeyframe(model, data, model.key('STAND').id);
    mujoco.mj_forward(model, data);
    lastAction.fill(0);
    const samples = [];
    const floorLinks = new Set(), selfPairs = new Set();
    for (let tick = 0; tick < (action === 'sit' ? 235 : 100); tick++) {
      const obs = Float32Array.from(window.rl.buildObs());
      obs.fill(0, 48);
      let policy = sessions.walk;
      if (action === 'sit' && tick >= 40) {
        policy = sessions.sitstand;
        if (tick === 40) obs.fill(0, 34, 48);
        obs[48] = Number(tick >= 80 && tick < 180);
      } else if (tick >= 40 && tick < 65) {
        policy = sessions[action];
      }
      const tensor = new ort.Tensor('float32', obs, [1, 61]);
      const prediction = await policy.run({ [policy.inputNames[0]]: tensor });
      const angles = prediction[policy.outputNames[0]].data;
      lastAction.set(angles);
      for (let j = 0; j < 14; j++) data.ctrl[j] = home[j] + angles[j];
      const height = name => data.body(model.body(name).id).xpos[2];
      samples.push({ trunk: height('trunk_base'), left: height('ankle_left'), right: height('ankle_right') });
      for (let substep = 0; substep < 4; substep++) {
        mujoco.mj_step(model, data);
        for (let i = 0; i < data.ncon; i++) {
          const {geom1, geom2} = data.contact.get(i);
          const a = duckBody[geom1], b = duckBody[geom2];
          if (geom1 === floor && b) floorLinks.add(b);
          if (geom2 === floor && a) floorLinks.add(a);
          if (a && b) selfPairs.add([a,b].sort().join(' / '));
        }
      }
    }
    contacts[action] = {floorLinks: [...floorLinks].sort(), selfPairs: [...selfPairs].sort()};
    if (action === 'sit') {
      output.sitDropMm = 1000 * (samples[79].trunk - samples[179].trunk);
      output.trunkAfterRiseMm = 1000 * samples[230].trunk;
    } else {
      const foot = action === 'kickL' ? 'left' : 'right';
      const peak = Math.max(...samples.slice(40, 66).map(sample => sample[foot]));
      output[foot + 'LiftMm'] = 1000 * (peak - samples[39][foot]);
    }
  }
  return {metrics: output, contacts};
}

// Replay identical joint configurations in the air. The policies normally avoid
// self-collision, so ordinary walking and sitting cannot exercise these pairs.
function foldedContacts() {
  const {model, data, mujoco} = window.rl;
  const root = model.body('trunk_base').id;
  const belongs = id => model.body_rootid[id] === root;
  const joints = Array.from({length: model.njnt}, (_, i) => i).filter(i =>
    belongs(model.jnt_bodyid[i]) && model.jnt_range[2*i] < model.jnt_range[2*i+1] &&
    model.jnt_type[i] === mujoco.mjtJoint.mjJNT_HINGE.value);
  const bodies = Array.from(model.geom_bodyid, id => belongs(id) ? model.body(id).name : null);
  const poses = [];
  let seed = 235;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  mujoco.mj_resetDataKeyframe(model, data, model.key('STAND').id);
  data.qpos[2] += 1;
  for (let i = 0; i < 512; i++) {
    for (const j of joints) {
      const lo = model.jnt_range[2*j], hi = model.jnt_range[2*j+1];
      data.qpos[model.jnt_qposadr[j]] = lo + (hi-lo)*random();
    }
    mujoco.mj_forward(model, data);
    const depths = {};
    for (let k = 0; k < data.ncon; k++) {
      const c = data.contact.get(k), a = bodies[c.geom1], b = bodies[c.geom2];
      if (!a || !b || c.dist >= 0) continue;
      const pair = [a,b].sort().join(' / ');
      depths[pair] = Math.max(depths[pair] ?? 0, -c.dist);
    }
    poses.push(depths);
  }
  return poses;
}

// Read the collision layout from the compiled walking plant. Match each
// contact frame to its articulated body at two different joint poses.
async function readOceanLinks() {
  const {prepareMicroduckDirect} = await import('./microduck-direct.mjs');
  const {modelOptions} = await import('./microduck/simulation-options.js');
  const {PAGE_FIXED_VALUES, wholeModelOptions, scalarNames} = await import('./microduck/fmu-page-contract.js');
  const base = new URL('./microduck/island/', location.href);
  const offer = await (await fetch(new URL('manifest.json', base))).json();
  const create = await prepareMicroduckDirect(base, offer.positionServo);
  const plant = await create({...wholeModelOptions(modelOptions('MicroduckJawLocked')), fixedValues: PAGE_FIXED_VALUES});
  const names = ['trunk_base','yaw2roll','hip_l','upper_leg_left','leg','ankle_left','neck','neck_pitch',
    'yaw_roll_motion','jaw_soft','bearing_roll','hip_l_2','upper_leg_right','leg_2','ankle_right'];
  try {
    const read = name => plant.read_bound(plant.bind_outputs(JSON.stringify(scalarNames(name, plant.dimensions(name)))));
    const [count] = plant.dimensions('selfShapes');
    const candidates = Array.from({length: count}, () => names.map((_, i) => i));
    for (const time of [0, .02]) {
      if (time) plant.advance_to(time);
      const positions = read('bodyPosition'), origins = read('selfOrigins');
      candidates.forEach((ids,i) => {
        candidates[i] = ids.filter(j => [0,1,2].every(k => Math.abs(positions[3*j+k]-origins[3*i+k]) < 1e-9));
      });
    }
    if (candidates.some(ids => ids.length !== 1)) throw Error('Ambiguous Ocean self-contact frame ' + JSON.stringify(candidates));
    const bodies = candidates.map(([i]) => names[i]);
    const indices = read('selfPairs'), pairs = [];
    for (let i = 0; i < indices.length; i += 2) pairs.push([bodies[indices[i]-1], bodies[indices[i+1]-1]].sort().join('/'));
    const positions = read('bodyPosition'), rotations = read('bodyRotation'), shapes = read('selfShapes');
    const capsules = bodies.map((body,i) => {
      const j = names.indexOf(body);
      const ends = [0,3].flatMap(start => [0,1,2].map(axis =>
        [0,1,2].reduce((sum,k) => sum + rotations[9*j+3*k+axis] *
          (shapes[7*i+start+k]-positions[3*j+k]),0)));
      return {body,ends,radius:shapes[7*i+6]};
    });
    return {bodies: bodies.sort(), pairs: pairs.sort(), capsules};
  } finally { plant.free(); }
}

function referenceLinks() {
  const {model} = window.rl;
  const root = model.body('trunk_base').id;
  const bodies = [...new Set(Array.from(model.geom_bodyid).filter((id,g) =>
    model.body_rootid[id] === root && (model.geom_contype[g] || model.geom_conaffinity[g])))];
  const name = id => model.body(id).name;
  // The current walking MJCF uses ordinary contact masks and parent filtering.
  if (model.npair || model.nexclude) throw Error('Reference has explicit contact pairs or exclusions');
  const masks = bodies.map(body => Array.from(model.geom_bodyid).flatMap((id,g) =>
    id === body ? [[model.geom_contype[g],model.geom_conaffinity[g]]] : []));
  const pairs = [];
  bodies.forEach((a,i) => bodies.slice(i+1).forEach((b,j) => {
    if (model.body_parentid[a] === b || model.body_parentid[b] === a) return;
    if (masks[i].some(([ta,aa]) => masks[i+1+j].some(([tb,ab]) => (ta&ab) || (tb&aa)))) {
      pairs.push([name(a),name(b)].sort().join('/'));
    }
  }));
  return {bodies: bodies.map(name).sort(), pairs: pairs.sort()};
}

function compareFolds(referenceFolds, fittedFolds) {
  let worstDepthError = 0, missed = 0, added = 0;
  const pairs = new Set();
  referenceFolds.forEach((ref, i) => {
    const fit = fittedFolds[i];
    for (const pair of new Set([...Object.keys(ref), ...Object.keys(fit)])) {
      pairs.add(pair);
      worstDepthError = Math.max(worstDepthError, Math.abs((fit[pair] ?? 0) - (ref[pair] ?? 0)));
      if (!fit[pair] && ref[pair] > .001) missed++;
      if (!ref[pair] && fit[pair] > .001) added++;
    }
  });
  assert(pairs.size > 0, 'Folded poses must exercise self-contact');
  return {foldedPoses: referenceFolds.length, selfPairs: pairs.size, worstDepthErrorMm: 1000*worstDepthError, missed, added};
}

async function main() {
  const {values} = require('node:util').parseArgs({options: {ocean: {type: 'string'}}});
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const results = {};
    let oceanLinks;
    if (values.ocean) {
      const page = await browser.newPage();
      try {
        const url = new URL('microduck-check.html', values.ocean.endsWith('/') ? values.ocean : values.ocean + '/').href;
        await page.route(url, route => route.fulfill({contentType: 'text/html',body: '<title>MicroDuck contacts</title>'}));
        await page.goto(url);
        oceanLinks = await page.evaluate(readOceanLinks);
      } finally { await page.close(); }
    }
    for (const variant of ['reference', 'soles', 'shins', 'fitted', ...(oceanLinks ? ['oceanCapsules'] : [])]) {
      const page = await browser.newPage();
      try {
        const shapes = variant === 'fitted' ? require('../viewer/assets/microduck-collision/hulls.json').shapes : [];
        await page.addInitScript(instrumentPage, {variant, shapes, capsules: oceanLinks?.capsules});
        await page.goto(reference, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.rl?.data && window.inspectedStance, null, { timeout: 90000 });
        await page.evaluate(() => { window.pauseDuckFrames = true; });
        // Let any outstanding async inference finish before resetting the plant.
        await page.waitForFunction(async () => {
          const t = window.rl.data.time;
          await new Promise(resolve => setTimeout(resolve, 100));
          return window.rl.data.time === t;
        }, null, { polling: 20 });
        if (variant === 'reference') {
          await require('./check-microduck-hulls.cjs').checkHulls(page);
          if (oceanLinks) assert.deepEqual({bodies:oceanLinks.bodies, pairs:oceanLinks.pairs}, await page.evaluate(referenceLinks),
            'The compiled Ocean plant must apply self-contact to the same link pairs as Pollen');
        }
        if (variant === 'oceanCapsules') {
          results[variant] = {folded: await page.evaluate(foldedContacts)};
          continue;
        }
        results[variant] = await page.evaluate(measureActions);
        assert(Object.values(results[variant].metrics).every(Number.isFinite));
        if (variant === 'reference' || variant === 'fitted') {
          results[variant].folded = await page.evaluate(foldedContacts);
        }
      } finally {
        await page.close();
      }
    }
    console.table(Object.fromEntries(Object.entries(results).filter(([,run]) => run.metrics).map(([name, run]) => [name, run.metrics])));
    console.table(Object.entries(results.reference.contacts).map(([action, {floorLinks, selfPairs}]) =>
      ({action, floorLinks: floorLinks.join(', '), selfPairs: selfPairs.join(', ')})));
    const referenceFolds = results.reference.folded, fittedFolds = results.fitted.folded;
    const hulls = compareFolds(referenceFolds, fittedFolds);
    console.log({hulls});
    const {worstDepthErrorMm, missed, added} = hulls;
    if (oceanLinks) {
      const capsules = compareFolds(referenceFolds, results.oceanCapsules.folded);
      console.log({capsules});
      // Upper limits measured for the eight active links at 40db938. A closer
      // fit can pass with fewer errors. These are checks on shape substitution
      // in MuJoCo; the Ocean walking replay separately exercises the dynamics.
      assert(capsules.missed <= 185, 'Ocean shapes missed more reference contacts deeper than 1 mm');
      assert(capsules.added <= 2, 'Ocean shapes introduced more contacts deeper than 1 mm');
      assert(capsules.worstDepthErrorMm <= 23.28, 'Ocean self-contact penetration error exceeded the measured baseline');
    }
    assert(worstDepthErrorMm <= 1, 'Fitted pair penetration differs by more than 1 mm');
    assert.equal(missed, 0, 'Fitted geometry missed reference overlaps deeper than 1 mm');
    assert.equal(added, 0, 'Fitted geometry added overlaps deeper than 1 mm');
    for (const {floorLinks} of Object.values(results.reference.contacts)) {
      assert(floorLinks.length > 0, 'Expected MicroDuck floor contacts in every reference action');
    }
    assert.deepEqual(results.fitted.contacts, results.reference.contacts,
      'Fitting the meshes changed which links touched during the action replay');
    for (const [metric,toleranceMm] of Object.entries({
      sitDropMm: 1, trunkAfterRiseMm: 1, leftLiftMm: 2, rightLiftMm: 2,
    })) {
      assert(Math.abs(results.fitted.metrics[metric]-results.reference.metrics[metric]) <= toleranceMm,
        'Fitted hulls changed '+metric+' by more than '+toleranceMm+' mm');
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
