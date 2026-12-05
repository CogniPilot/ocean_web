// Replay the same boardwalk walk through the production physics worker.
const assert = require('node:assert/strict');
const {parseArgs} = require('node:util');
const {chromium} = require('playwright');
const terrain = require('./fixtures/microduck-boardwalk.json');

async function walk({terrain, positionServo}) {
  const {boardwalkSurfaceFromLayout} = await import('./microduck-ground.mjs');
  const deck = boardwalkSurfaceFromLayout(terrain.layout, terrain.roof);
  const worker = new Worker('./microduck-worker.mjs', {type: 'module'});
  const samples = [];
  const hashes = [];
  let onFrame, onError;
  worker.onmessage = ({data}) => data.error ? onError(Error(data.error)) : onFrame(data);
  worker.onerror = event => onError(Error(event.message));
  function request(command) {
    return new Promise((resolve, reject) => {
      onFrame = resolve;
      onError = reject;
      worker.postMessage(command);
    });
  }
  async function record(frame) {
    const arrays = Object.keys(frame).sort().map(key => frame[key]).filter(ArrayBuffer.isView);
    const bytes = new Uint8Array(arrays.reduce((size, array) => size + array.byteLength, 0));
    let offset = 0;
    for (const array of arrays) {
      bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), offset);
      offset += array.byteLength;
    }
    hashes.push(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }
  try {
    const initial = await request({terrain, rollers: false, positionServo, warmAlternate: false});
    await record(initial);
    let x, y;
    for (let i = 0; i < 279; i++) {
      const frame = await request({motion: 'walk', twist: [i < 9 ? 0 : 0.3, 0, 0], steps: 1});
      x = frame.rig[0] - initial.rig[0];
      y = frame.rig[1] - initial.rig[1];
      if (deck.heightAt(terrain.site.x + x, terrain.site.y + y) == null || frame.fallen ||
          Math.abs(frame.time - initial.time - (i + 1) * 0.02) > 1e-8 || !Number.isFinite(frame.serviceMs)) {
        throw Error('Invalid boardwalk frame at update ' + (i + 1));
      }
      await record(frame);
      if (i >= 50) samples.push(frame.serviceMs);
    }
    const trace = new Uint8Array(hashes.length * 32);
    hashes.forEach((hash, i) => trace.set(hash, 32 * i));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', trace));
    const traceSha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    const meanMs = samples.reduce((sum, ms) => sum + ms, 0) / samples.length;
    samples.sort((a,b) => a - b);
    return {samples: samples.length, meanMs, p95Ms: samples[Math.ceil(.95 * samples.length) - 1],
      realTimeFactor: 20 / meanMs, eastM: x, northM: y, traceSha256};
  } finally {
    worker.terminate();
  }
}

async function main() {
  const {values, positionals: sites} = parseArgs({
    options: {actuator: {type: 'string', default: 'position'}}, allowPositionals: true,
  });
  assert(['position', 'electrical'].includes(values.actuator), 'Use --actuator position or electrical');
  assert(sites.length, 'Pass one or more local Ocean site URLs');
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    for (const site of sites) {
      const page = await browser.newPage();
      try {
        // A same-origin document loads the real worker without starting a renderer or a second plant.
        const url = new URL('microduck-profile.html', site.endsWith('/') ? site : site + '/').href;
        await page.route(url, route => route.fulfill({contentType: 'text/html', body: '<title>Boardwalk replay</title>'}));
        await page.goto(url);
        const result = await page.evaluate(walk, {terrain, positionServo: values.actuator === 'position'});
        console.log(JSON.stringify({site, actuator: values.actuator, ...result}));
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
