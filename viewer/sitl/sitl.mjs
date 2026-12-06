// The software-in-the-loop page: unmodified ArduPilot or Betaflight flies the rumoca RDD2 plant. Both
// WebAssembly builds run on threads, so they need a cross-origin isolated page; sw.js isolates this folder only, so on a first visit the page
// installs it and loads once more under it.
import {pilotSlots} from './pilot.mjs';
import {buildsUrl} from './pinned.mjs';
const $ = id => document.getElementById(id), state = {isolated: crossOriginIsolated};
const log = text => { const t = state.time ? state.time.toFixed(1) + ' s  ' : ''; $('log').textContent += t + text + '\n'; $('log').scrollTop = 1e9; };
window.sitlState = state;
// Betaflight's own CLI commands for the RDD2: ARM on AUX1, ANGLE on AUX2 (declared before the start below runs).
const betaflightConfig = 'aux 0 0 0 1700 2100 0 0\naux 1 1 1 1700 2100 0 0\nsave\n';
async function isolate() {
  if (crossOriginIsolated) { sessionStorage.removeItem('sitl-isolating'); return true; }
  if (!('serviceWorker' in navigator)) { log('This browser cannot run ArduPilot here: it has no service workers.'); return false; }
  if (sessionStorage.getItem('sitl-isolating')) {
    sessionStorage.removeItem('sitl-isolating');
    log('This page could not be isolated, so ArduPilot (which runs on threads) cannot start. A private window can block service workers.');
    return false;
  }
  await navigator.serviceWorker.register(new URL('sw.js', import.meta.url), {scope: './'});
  await navigator.serviceWorker.ready;
  sessionStorage.setItem('sitl-isolating', '1');
  location.reload();
  return false;
}
// Which firmware runs: the build the address names among the fixed builds list (by default the pinned ArduPilot
// build). A Betaflight build there runs under Betaflight; anything else goes to ArduPilot, which checks it.
if (await isolate()) {
  const id = new URLSearchParams(location.search).get('build');
  const firmware = id && await fetch(buildsUrl).then(r => r.json()).then(index => index.builds.find(b => b.id === id)?.firmware).catch(() => undefined);
  if (firmware === 'betaflight') startBetaflight(id); else start();
}

function start() {
const modes = {0: 'STABILIZE', 2: 'ALT_HOLD', 3: 'AUTO', 4: 'GUIDED', 5: 'LOITER', 6: 'RTL', 9: 'LAND', 16: 'POSHOLD'};
const params = new URLSearchParams(location.search);
const ap = new Worker(new URL('ardupilot-worker.mjs', import.meta.url), {type: 'module'}), plant = new Worker(new URL('plant-worker.mjs', import.meta.url), {type: 'module'});
const link = new MessageChannel();
plant.postMessage({type: 'start', physics: link.port2}, [link.port2]);
ap.postMessage({type: 'start', physics: link.port1, speedup: params.get('speedup') ?? 1, build: params.get('build') ?? undefined}, [link.port1]);
log('Starting ArduPilot and the RDD2 plant…');

// Minimal MAVLink 2: SET_MODE and COMMAND_LONG out; HEARTBEAT and STATUSTEXT in.
const crcExtra = {11: 89, 76: 152}; let seq = 0;
const x25 = (bytes, crc = 0xffff) => { for (const b of bytes) { let t = b ^ (crc & 0xff); t = (t ^ (t << 4)) & 0xff; crc = ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff; } return crc; };
function send(id, payload) {
  const head = [0xfd, payload.length, 0, 0, seq++ & 255, 255, 190, id, 0, 0], crc = x25([crcExtra[id]], x25([...head.slice(1), ...payload]));
  ap.postMessage({type: 'mavlink', bytes: Uint8Array.from([...head, ...payload, crc & 255, crc >> 8])});
}
const commandLong = (c, p) => { const d = new DataView(new ArrayBuffer(33)); p.forEach((v, i) => d.setFloat32(4 * i, v, true)); d.setUint16(28, c, true); d.setUint8(30, 1); d.setUint8(31, 1); return new Uint8Array(d.buffer); };
const setMode = m => { const d = new DataView(new ArrayBuffer(6)); d.setUint32(0, m, true); d.setUint8(4, 1); d.setUint8(5, 1); return new Uint8Array(d.buffer); };
let pending = new Uint8Array(0);
ap.onmessage = ({data}) => {
  if (data.type === 'log') { log(data.text); return; }
  if (data.type === 'build') {
    state.build = data.id; state.sha256 = data.sha256; state.pinned = data.pinned;
    const a = document.createElement('a'); a.href = data.source; a.textContent = data.label;
    $('build').replaceChildren('ArduPilot: ', a, ' (' + data.license + ', unmodified upstream ' + data.commit.slice(0, 9) + ')' +
      (data.pinned ? '' : '. Not the build this page is tested with.'));
    return;
  }
  const all = new Uint8Array(pending.length + data.bytes.length); all.set(pending); all.set(data.bytes, pending.length); pending = all;
  let i = 0;
  while (i + 12 <= pending.length) {
    if (pending[i] !== 0xfd) { i++; continue; }
    const len = pending[i + 1], total = 12 + len + (pending[i + 2] & 1 ? 13 : 0);
    if (i + total > pending.length) break;
    const id = pending[i + 7] | pending[i + 8] << 8 | pending[i + 9] << 16, body = new Uint8Array(256); body.set(pending.subarray(i + 10, i + 10 + len));
    if (id === 0 && pending[i + 6] === 1) { state.mode = new DataView(body.buffer).getUint32(0, true); state.armed = !!(body[6] & 128); state.heartbeats = (state.heartbeats ?? 0) + 1; }
    if (id === 253) log('ArduPilot: ' + new TextDecoder().decode(body.subarray(1, 51)).replace(/\0.*$/s, ''));
    i += total;
  }
  pending = pending.slice(i); show();
};
plant.onmessage = ({data}) => { Object.assign(state, data); show(); };
function show() {
  window.sitlState = state;
  $('mode').textContent = state.mode === undefined ? '…' : modes[state.mode] ?? state.mode;
  $('armed').textContent = state.armed === undefined ? '…' : state.armed ? 'ARMED' : 'disarmed';
  $('armed').style.color = state.armed ? 'var(--warn)' : '';
  if (state.height !== undefined) $('height').textContent = state.height.toFixed(2) + ' m';
  if (state.tilt !== undefined) $('tilt').textContent = state.tilt.toFixed(1) + '°';
  if (state.time !== undefined) $('time').textContent = state.time.toFixed(0) + ' s';
  if (state.time && state.wall) $('rtf').textContent = (state.time / state.wall).toFixed(1) + '× real time';
  const ready = state.time > 20 && state.heartbeats;
  $('takeoff').disabled = !ready || state.armed; $('land').disabled = $('rtl').disabled = !state.armed;
}
let arming;
window.takeoff = () => {
  log('GUIDED, arming (ArduPilot arms once its EKF has a position)…');
  send(11, setMode(4)); clearInterval(arming);
  arming = setInterval(() => {
    if (state.armed) { clearInterval(arming); send(76, commandLong(22, [0, 0, 0, 0, 0, 0, 10])); state.takeoffSent = state.time; log('Armed; take off to 10 m.'); }
    else send(76, commandLong(400, [1, 0, 0, 0, 0, 0, 0]));
  }, 1000);
};
$('takeoff').onclick = window.takeoff;
$('land').onclick = () => { send(11, setMode(9)); log('LAND'); };
$('rtl').onclick = () => { send(11, setMode(6)); log('RTL'); };
if (params.get('auto')) { const t = setInterval(() => { if (state.time > 20 && !state.takeoffClicked) { state.takeoffClicked = true; window.takeoff(); clearInterval(t); } }, 500); }
show();
}

// Betaflight: one Worker writes its EEPROM with Betaflight's own CLI (ARM on AUX1, ANGLE on AUX2), and is closed;
// a second flies with those bytes. The plant keeps the clock and holds the height the buttons ask for: Betaflight
// is a rate and attitude controller, with no altitude hold or autonomous modes.
async function startBetaflight(id) {
  document.querySelector('h1').textContent = 'RDD2 with Betaflight';
  const run = mode => new Worker(new URL('betaflight-worker.mjs', import.meta.url), {type: 'module', name: 'betaflight-' + mode});
  const onBuild = w => new Promise((done, fail) => {
    w.onmessage = ({data}) => {
      if (data.type === 'log') log(data.text);
      if (data.type === 'eeprom') done(data.bytes);
      if (data.type === 'build') {
        Object.assign(state, {build: data.id, sha256: data.sha256, pinned: data.pinned, firmware: 'betaflight'});
        const a = document.createElement('a'); a.href = data.source; a.textContent = data.label;
        $('build').replaceChildren('Betaflight: ', a, ' (' + data.license + ', unmodified upstream ' + data.commit.slice(0, 9) +
          (data.pinned ? ')' : '). Not the build this page is tested with.'));
      }
    };
    w.onerror = e => fail(new Error(e.message));
  });
  log('Configuring Betaflight (ARM on AUX1, ANGLE on AUX2)…');
  const setup = run('config'), saved = onBuild(setup);
  setup.postMessage({type: 'start', mode: 'config', build: id, config: betaflightConfig});
  const eeprom = await saved;
  setup.terminate();
  const motors = new SharedArrayBuffer(16), pilotBuffer = new SharedArrayBuffer(4 * pilotSlots.length), pilot = new Int32Array(pilotBuffer);
  const bf = run('fly'), plant = new Worker(new URL('plant-worker.mjs', import.meta.url), {type: 'module'}), link = new MessageChannel();
  onBuild(bf).catch(error => log('Betaflight could not start: ' + error.message));
  plant.postMessage({type: 'start', protocol: 'betaflight', physics: link.port2, motors, pilot: pilotBuffer}, [link.port2]);
  bf.postMessage({type: 'start', mode: 'fly', build: id, eeprom, physics: link.port1, motors}, [link.port1, eeprom.buffer]);
  log('Starting Betaflight and the RDD2 plant…');
  $('takeoff').textContent = 'Take off to 2 m'; $('land').textContent = 'Land'; $('rtl').hidden = true;
  $('mode').textContent = 'ANGLE';
  let landing;
  const fly = height => { clearInterval(landing); Atomics.store(pilot, pilotSlots.heightCm, height); Atomics.store(pilot, pilotSlots.command, 1); };
  window.takeoff = () => { fly(200); state.takeoffSent = state.time; log('Armed (AUX1); climbing to 2 m in ANGLE mode.'); };
  $('takeoff').onclick = window.takeoff;
  $('land').onclick = () => {
    log('Landing');
    // Down at 0.5 m/s, then disarm on the ground.
    clearInterval(landing);
    landing = setInterval(() => {
      const h = Atomics.load(pilot, pilotSlots.heightCm) - 10;
      Atomics.store(pilot, pilotSlots.heightCm, Math.max(-50, h));
      if (h <= -50 && state.height < 0.15) { clearInterval(landing); Atomics.store(pilot, pilotSlots.command, 0); log('Disarmed'); }
    }, 200);
  };
  const params = new URLSearchParams(location.search);
  plant.onmessage = ({data}) => {
    Object.assign(state, data);
    $('armed').textContent = state.armed ? 'ARMED' : 'disarmed'; $('armed').style.color = state.armed ? 'var(--warn)' : '';
    $('height').textContent = state.height.toFixed(2) + ' m'; $('tilt').textContent = state.tilt.toFixed(1) + '°';
    $('time').textContent = state.time.toFixed(0) + ' s'; $('rtf').textContent = (state.time / state.wall).toFixed(1) + '× real time';
    // Betaflight refuses to arm in its boot grace, and an arm switch already on then blocks arming until toggled.
    $('takeoff').disabled = state.time < 8 || Atomics.load(pilot, pilotSlots.command) === 1; $('land').disabled = !state.armed;
    if (params.get('auto') && !state.takeoffClicked && state.time > 8) { state.takeoffClicked = true; window.takeoff(); }
  };
}
