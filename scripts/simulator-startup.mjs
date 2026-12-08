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

// Where the Start button is and whether a tap at its centre reaches it: the dialog grows while the vehicle loads, so
// a tap aimed at the button's first position can land on the vehicle picker instead.
function startButtonTarget() {
  const button = document.querySelector('#launchFleet');
  if (!button || button.disabled) return null;
  const rect = button.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  return {rect: [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(','),
    reachable: rect.width > 0 && button.contains(document.elementFromPoint(x, y))};
}

// Wait until the Start button is reachable at its centre and has kept the same place for half a second.
async function waitForSettledStartButton(evaluate) {
  const deadline = Date.now() + 60000;
  let previous = null, target = null;
  while (Date.now() < deadline) {
    target = await evaluate(startButtonTarget);
    if (target?.reachable && target.rect === previous) return;
    previous = target?.reachable ? target.rect : null;
    await delay(500);
  }
  throw Error('Start button did not settle · ' + JSON.stringify(target));
}

async function waitForPage(evaluate, label, predicate) {
  const deadline = Date.now() + 120000;
  let page;
  do {
    try {
      page = await evaluate(sampleStartup);
    } catch (error) {
      throw Error(label + ' · ' + error.message + ' · last page ' + JSON.stringify(page), {cause: error});
    }
    if (page.title?.includes('Unable to start')) break;
    if (predicate(page)) return page;
    await delay(500);
  } while (Date.now() < deadline);
  throw Error(label + ' · ' + JSON.stringify(page));
}

async function muteStartupAudio(site, {navigate, evaluate}) {
  // Set audio preferences on the site origin before a trusted Start click.
  await navigate(new URL('favicon.svg', site).href);
  await evaluate(muteSound);
}

export async function checkSimulatorStartup(site, browser, withVehicleSession) {
  if (!withVehicleSession) await muteStartupAudio(site, browser);
  const vehicles = [
    ['Hobie 16', '?menu=1&quality=fast', 'sailing'],
    ['RDD2', '?control=drone&quality=fast', 'flight'],
    ['Piccard', '?control=sub&quality=fast', 'submarine'],
    ['MicroDuck', '?control=microduck&quality=fast', 'habitat'],
  ];
  const failures = [];
  for (const [label, query, runtime] of vehicles) {
    const target = new URL(query, site);
    const check = async ({navigate, evaluate, click, freshPage}) => {
      try {
        if (withVehicleSession) await muteStartupAudio(site, {navigate, evaluate});
        // Keep the desktop flow for the interactive picker: leave the audio
        // preference page behind before sending a trusted tap to Start.
        if (!withVehicleSession || runtime === 'sailing') await freshPage?.();
        await navigate(target.href);
        if (withVehicleSession) {
          // Check the requested page before looking for simulation readiness.
          // The sailing entry dialog can change the query after Start.
          await waitForPage(evaluate, label + ' did not navigate to ' + target.href, page =>
            page.url === target.href);
        }
        await evaluate(captureErrors);
        if (runtime === 'sailing') {
          await waitForPage(evaluate, 'Opening dialog did not appear', page => page.picker);
          await waitForSettledStartButton(evaluate);
          await click('#launchFleet');
        }
        const page = await waitForPage(evaluate, label + ' did not start', page =>
          !page.picker && !page.loading && page.runtime === runtime && page.time >= .5);
        console.log(label + ' started and advanced to ' + page.time.toFixed(2) + ' s');
      } catch (error) {
        try {
          console.error(label + ' diagnostics · ' + JSON.stringify(await evaluate(startupDiagnostics)));
        } catch (diagnosticError) {
          console.error(label + ' diagnostics unavailable · ' + diagnosticError.message);
        }
        throw error;
      }
    };
    try {
      if (withVehicleSession) await withVehicleSession(check);
      else await check(browser);
    } catch (error) {
      console.error(label + ' · ' + error.message);
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, failures.length + ' simulator startup checks failed');
}
