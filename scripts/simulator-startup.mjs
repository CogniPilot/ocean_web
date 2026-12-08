import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

export async function withStartupSite(directory, prefix, run) {
  const server = spawn(process.execPath, [
    fileURLToPath(new URL('./serve-viewer.mjs', import.meta.url)), directory, '0',
  ], {stdio: ['ignore', 'pipe', 'inherit']});
  const lines = createInterface({input: server.stdout});
  try {
    const [line] = await once(lines, 'line');
    const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    return await run(new URL(prefix, origin + '/'));
  } finally {
    lines.close();
    server.kill();
  }
}

function muteSound() {
  localStorage.setItem('ocean_web.audioMuted', 'on');
  localStorage.setItem('ocean_web.effectsVolume', '0');
  localStorage.setItem('ocean_web.musicVolume', '0');
}

function sampleStartup() {
  return {
    url: location.href,
    picker: Boolean(document.querySelector('#vehiclePicker[open]')),
    loading: document.querySelector('#startupScreen')?.hidden === false,
    title: document.querySelector('#startupTitle')?.textContent,
    status: document.querySelector('#startupStatus')?.textContent,
    runtime: document.body?.dataset.runtime,
    time: Number(document.body?.dataset.simTime) || 0,
  };
}

// Record page errors from the moment the check starts watching a vehicle.
function captureErrors() {
  window.__startupErrors = [];
  const record = message => window.__startupErrors.push(String(message).slice(0, 300));
  addEventListener('error', event => record(event.message || event.error));
  addEventListener('unhandledrejection', event => record(event.reason?.message || event.reason));
  // Which input reached the page, and on what: a scripted Start that never submits shows here.
  window.__startupEvents = [];
  for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'mouseup', 'click', 'submit']) {
    addEventListener(type, event => {
      if (window.__startupEvents.length < 40) {
        const target = event.target;
        window.__startupEvents.push(type + ':' + (target?.id || target?.tagName || '?'));
      }
    }, {capture: true});
  }
}

// What a failed start leaves behind: the opening dialog, its Start button and any page errors.
function startupDiagnostics() {
  const button = document.querySelector('#launchFleet');
  const rect = button?.getBoundingClientRect();
  return {
    dialogOpen: Boolean(document.querySelector('#vehiclePicker')?.open),
    button: button && {disabled: button.disabled, text: button.textContent,
      rect: [rect.left, rect.top, rect.width, rect.height].map(Math.round)},
    viewport: [innerWidth, innerHeight, visualViewport?.height ?? null].map(value => value && Math.round(value)),
    active: document.activeElement?.id || document.activeElement?.tagName,
    launchStatus: document.querySelector('#fleetLaunchStatus')?.textContent,
    errors: window.__startupErrors ?? null,
    events: window.__startupEvents ?? null,
    // The element a tap at the button's centre would hit (an overlay shows up here).
    atButton: rect ? (element => element && (element.id || element.tagName))(
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) : null,
  };
}

// Cold-start timeline (OCEAN_STARTUP_TIMELINE): wall seconds since navigation at which the startup screen cleared and
// the simulation first advanced, and the simulation time every 5 s, so a stall (time flat) differs from a slow load.
let timeline;
async function waitForPage(evaluate, label, predicate) {
  const deadline = Date.now() + (timeline ? 240000 : 120000);
  let page;
  do {
    page = await evaluate(sampleStartup);
    if (timeline) {
      const at = ((Date.now() - timeline.start) / 1000).toFixed(1);
      if (timeline.loaded === undefined && !page.loading && !page.picker) timeline.loaded = at;
      if (timeline.advanced === undefined && page.time > 0) timeline.advanced = at;
      if (Date.now() >= timeline.nextTrace) {
        timeline.trace.push(at + 's:' + page.time.toFixed(2) + (page.status ? ' ' + page.status.slice(0, 30) : ''));
        timeline.nextTrace = Date.now() + 5000;
      }
    }
    if (page.title?.includes('Unable to start')) break;
    if (predicate(page)) return page;
    await delay(500);
  } while (Date.now() < deadline);
  throw Error(label + ' · ' + JSON.stringify(page));
}

export async function checkSimulatorStartup(site, {navigate, evaluate, click, freshPage}) {
  // Set audio preferences on the site origin before a trusted Start click.
  await navigate(new URL('favicon.svg', site).href);
  await evaluate(muteSound);
  const vehicles = [
    ['Hobie 16', '?menu=1&quality=fast', 'sailing'],
    ['RDD2', '?control=drone&quality=fast', 'flight'],
    ['Piccard', '?control=sub&quality=fast', 'submarine'],
    ['MicroDuck', '?control=microduck&quality=fast', 'habitat'],
  ];
  const failures = [];
  const cycles = process.env.OCEAN_STARTUP_TIMELINE ? 2 : 1;
  const plan = Array.from({length: cycles}, (_, cycle) => vehicles.map(vehicle => [...vehicle, cycle])).flat();
  for (const [label, query, runtime, cycle] of plan) {
    if (process.env.OCEAN_STARTUP_TIMELINE) timeline = {start: Date.now(), trace: [], nextTrace: Date.now()};
    try {
      // Each vehicle starts in a new browsing context of its own (where the driver can give one), as a player
      // starts one vehicle per visit; the previous one is closed. Whether that also means a new content process
      // is up to the browser.
      await freshPage?.();
      await navigate(new URL(query, site).href);
      await evaluate(captureErrors);
      if (runtime === 'sailing') {
        await waitForPage(evaluate, 'Opening dialog did not appear', page => page.picker);
        await click('#launchFleet');
      }
      const page = await waitForPage(evaluate, label + ' did not start', page =>
        !page.picker && !page.loading && page.runtime === runtime && page.time >= .5);
      console.log(label + ' started and advanced to ' + page.time.toFixed(2) + ' s');
      if (timeline) console.log('  ' + (cycle ? 'warm' : 'cold') + ' timeline · loaded ' + timeline.loaded + ' s · first advance ' +
        timeline.advanced + ' s · passed ' + ((Date.now() - timeline.start) / 1000).toFixed(1) + ' s · trace ' + timeline.trace.join(', '));
    } catch (error) {
      console.error(label + ' · ' + error.message);
      if (timeline) console.error('  ' + (cycle ? 'warm' : 'cold') + ' timeline (failed) · loaded ' + timeline.loaded + ' s · first advance ' +
        timeline.advanced + ' s · trace ' + timeline.trace.join(', '));
      try {
        console.error(label + ' diagnostics · ' + JSON.stringify(await evaluate(startupDiagnostics)));
      } catch (diagnosticError) {
        console.error(label + ' diagnostics unavailable · ' + diagnosticError.message);
      }
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, failures.length + ' simulator startup checks failed');
}
