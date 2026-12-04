// Run against Pollen's browser simulator. All geometry substitutions are local
// to the test page. The deployed simulator and its policy files stay untouched.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const reference = 'https://pollen-robotics-microduck-simulator.hf.space/';

function instrumentPage(variant) {
  const schedule = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => schedule(time => {
    if (!window.pauseDuckFrames) callback(time);
  });

  const serialize = XMLSerializer.prototype.serializeToString;
  XMLSerializer.prototype.serializeToString = function (doc) {
    if (doc.documentElement?.tagName === 'mujoco' && doc.querySelector('key[name="STAND"]')) {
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
  for (const action of ['sit', 'kickL', 'kickR']) {
    mujoco.mj_resetDataKeyframe(model, data, model.key('STAND').id);
    mujoco.mj_forward(model, data);
    lastAction.fill(0);
    const samples = [];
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
      for (let substep = 0; substep < 4; substep++) mujoco.mj_step(model, data);
    }
    if (action === 'sit') {
      output.sitDropMm = 1000 * (samples[79].trunk - samples[179].trunk);
      output.trunkAfterRiseMm = 1000 * samples[230].trunk;
    } else {
      const foot = action === 'kickL' ? 'left' : 'right';
      const peak = Math.max(...samples.slice(40, 66).map(sample => sample[foot]));
      output[foot + 'LiftMm'] = 1000 * (peak - samples[39][foot]);
    }
  }
  return output;
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const results = {};
    for (const variant of ['reference', 'soles', 'shins']) {
      const page = await browser.newPage();
      try {
        await page.addInitScript(instrumentPage, variant);
        await page.goto(reference, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.rl?.data && window.inspectedStance, null, { timeout: 90000 });
        await page.evaluate(() => { window.pauseDuckFrames = true; });
        // Let any outstanding async inference finish before resetting the plant.
        await page.waitForFunction(async () => {
          const t = window.rl.data.time;
          await new Promise(resolve => setTimeout(resolve, 100));
          return window.rl.data.time === t;
        }, null, { polling: 20 });
        results[variant] = await page.evaluate(measureActions);
        assert(Object.values(results[variant]).every(Number.isFinite));
      } finally {
        await page.close();
      }
    }
    console.table(results);
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
