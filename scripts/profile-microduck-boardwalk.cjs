// Replay the same boardwalk walk through the production physics worker.
const assert = require('node:assert/strict');
const {open} = require('node:fs/promises');
const {constants} = require('node:fs');
const {setTimeout: delay} = require('node:timers/promises');
const {parseArgs} = require('node:util');
const {chromium} = require('playwright');
const terrain = require('./fixtures/microduck-boardwalk.json');

async function walk({terrain, positionServo, boardwalk, profile, phases}) {
  const updates = 279, warmup = 50;
  const {boardwalkSurfaceFromLayout} = await import('./microduck-ground.mjs');
  const deck = boardwalkSurfaceFromLayout(terrain.layout, terrain.roof);
  const worker = new Worker('./microduck-worker.mjs', {type: 'module'});
  // Match the performance panel's worker telemetry. End messages and physics
  // frames travel on different ports, so wait for the final job explicitly.
  const jobs = [];
  let channel, finishJobs;
  const allJobs = new Promise(resolve => { finishJobs = resolve; });
  if (phases) {
    channel = new MessageChannel();
    channel.port1.onmessage = ({data}) => {
      if (data.id !== '' || data.change.type !== 'end') return;
      jobs.push(data.change.job);
      if (jobs.length === updates) finishJobs();
    };
    worker.postMessage({oceanWorkerTelemetry: 1, enabled: true}, [channel.port2]);
  }
  const samples = [];
  const hashes = [];
  const poses = [];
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
    poses.push(new Uint8Array(frame.rig.buffer, frame.rig.byteOffset, frame.rig.byteLength));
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
    const initial = await request({terrain, rollers: false, positionServo, boardwalk, warmAlternate: false});
    await record(initial);
    let x, y;
    for (let i = 0; i < updates; i++) {
      if (profile && i === warmup) await window.setPerfRecording('enable');
      const frame = await request({motion: 'walk', twist: [i < 9 ? 0 : 0.3, 0, 0], steps: 1});
      x = frame.rig[0] - initial.rig[0];
      y = frame.rig[1] - initial.rig[1];
      if (deck.heightAt(terrain.site.x + x, terrain.site.y + y) == null || frame.fallen ||
          Math.abs(frame.time - initial.time - (i + 1) * 0.02) > 1e-8 || !Number.isFinite(frame.serviceMs)) {
        throw Error('Invalid boardwalk frame at update ' + (i + 1));
      }
      await record(frame);
      if (i >= warmup) samples.push(frame.serviceMs);
    }
    if (profile) await window.setPerfRecording('disable');
    async function digest(frames) {
      const bytes = new Uint8Array(frames.length * frames[0].length);
      frames.forEach((frame, i) => bytes.set(frame, i * frames[0].length));
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    }
    const [traceSha256, rigSha256] = await Promise.all([digest(hashes), digest(poses)]);
    const meanMs = samples.reduce((sum, ms) => sum + ms, 0) / samples.length;
    samples.sort((a,b) => a - b);
    let phaseMeanMs;
    if (phases) {
      let timer;
      try {
        await Promise.race([allJobs, new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Missing walking telemetry: received ' + jobs.length + ' jobs')), 5000);
        })]);
      } finally { clearTimeout(timer); }
      phaseMeanMs = {};
      for (const job of jobs.slice(warmup)) {
        if (job.operation !== 'walk' || job.budgetMs !== 20) throw Error('Unexpected worker job');
        for (const [name, ms] of job.phases) phaseMeanMs[name] = (phaseMeanMs[name] ?? 0) + ms / samples.length;
      }
    }
    return {samples: samples.length, meanMs, p95Ms: samples[Math.ceil(.95 * samples.length) - 1], phaseMeanMs,
      realTimeFactor: 20 / meanMs, eastM: x, northM: y, traceSha256, rigSha256};
  } finally {
    channel?.port1.close();
    worker.terminate();
  }
}

// perf record owns the other ends of the FIFOs. Wait for its acknowledgement
// so startup and teardown samples cannot leak into the walking profile.
async function openPerfControl(controlPath, ackPath) {
  async function openPipe(path, mode) {
    const pipe = await open(path, mode | constants.O_NONBLOCK);
    if ((await pipe.stat()).isFIFO()) return pipe;
    await pipe.close();
    throw Error('Expected a perf control FIFO at ' + path);
  }
  const control = await openPipe(controlPath, constants.O_WRONLY);
  let ack;
  try {
    ack = await openPipe(ackPath, constants.O_RDONLY);
  } catch (error) {
    await control.close();
    throw error;
  }
  return {
    async set(command) {
      assert(['enable', 'disable'].includes(command));
      await control.write(command + '\n');
      const packet = Buffer.alloc(32);
      const deadline = performance.now() + 5000;
      let response = '';
      while (performance.now() < deadline) {
        try {
          const {bytesRead} = await ack.read(packet);
          response += packet.toString('ascii', 0, bytesRead);
          if (response.includes('\n')) {
            assert.equal(response.replaceAll('\0', '').trim(), 'ack');
            return;
          }
        } catch (error) {
          if (error.code !== 'EAGAIN') throw error;
        }
        await delay(5);
      }
      throw Error('Timed out waiting for perf to ' + command);
    },
    close: () => Promise.all([control.close(), ack.close()]),
  };
}

async function main() {
  const {values, positionals: sites} = parseArgs({
    options: {actuator: {type: 'string', default: 'position'}, boardwalk: {type: 'boolean'},
      'perf-control': {type: 'string'}, 'perf-ack': {type: 'string'}, phases: {type: 'boolean'}}, allowPositionals: true,
  });
  assert(['position', 'electrical'].includes(values.actuator), 'Use --actuator position or electrical');
  assert(!values.boardwalk || values.actuator==='position', 'The articulated boardwalk FMU uses position servos');
  assert(sites.length, 'Pass one or more local Ocean site URLs');
  const profile = Boolean(values['perf-control']);
  assert.equal(profile, Boolean(values['perf-ack']), 'Pass --perf-control and --perf-ack together');
  const perf = profile ? await openPerfControl(values['perf-control'], values['perf-ack']) : null;
  let browser;
  try {
    browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: profile ? ['--js-flags=--perf-basic-prof'] : []});
    for (const site of sites) {
      const page = await browser.newPage();
      try {
        // A same-origin document loads the real worker without starting a renderer or a second plant.
        const url = new URL('microduck-profile.html', site.endsWith('/') ? site : site + '/').href;
        await page.route(url, route => route.fulfill({contentType: 'text/html', body: '<title>Boardwalk replay</title>'}));
        if (perf) await page.exposeFunction('setPerfRecording', command => perf.set(command));
        await page.goto(url);
        const result = await page.evaluate(walk, {terrain, positionServo: values.actuator === 'position', boardwalk:values.boardwalk, profile, phases: values.phases});
        console.log(JSON.stringify({site, actuator: values.actuator, boardwalk:values.boardwalk, ...result}));
      } finally {
        await page.close();
      }
    }
  } finally {
    try { await browser?.close(); } finally { await perf?.close(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
