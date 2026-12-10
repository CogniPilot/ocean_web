// Every vehicle must show its physics worker in the Performance timeline with a deadline, with
// input, solve and readback phases, and with its time attributed.
//
//   node scripts/check-timing-panel.mjs SITE [VEHICLE...]
//
// SITE is a packaged site directory or the address of a running one. With no VEHICLE, every
// vehicle of the ocean world in the catalog is checked.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {appendFileSync, mkdirSync} from 'node:fs';
import {basename, join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {oceanVehicles} from '../viewer/vehicle-catalog.mjs';

/** The page address that starts the simulation as `vehicle`. */
export const vehiclePage = (site, vehicle) =>
  new URL((vehicle.launchBoat ? '?boat=' + vehicle.launchBoat : '?control=' + vehicle.id) + '&quality=fast', site).href;

/** The name of the worker bar that carries `vehicle`'s physics. */
export const physicsBar = vehicle => vehicle.runtime === 'habitat' ? 'Ocean habitat' : vehicle.label;

// Runs in the page. Returns what the panel shows and why it falls short, if it does.
async function readPanel(expected) {
  const {workerSnapshot} = await import('./worker-profile.mjs');
  const panel = document.querySelector('#performanceTimeline');
  const bars = [...panel.querySelectorAll('[data-worker-rows] .frame-budget')].map(bar => ({
    name: bar.querySelector('header strong').textContent, timing: bar.querySelector('header').lastChild.textContent}));
  const rows = workerSnapshot(undefined, 2000), row = rows.find(row => row.name === expected);
  const job = row?.job, elapsed = job ? job.end - job.start : 0;
  const categories = [...new Set((job?.phases ?? []).map(phase => phase[2]))];
  const unattributed = job ? elapsed - job.phases.reduce((sum, phase) => sum + phase[1], 0) : 0;
  const problems = [];
  if (/Waiting/.test(panel.querySelector('[data-frame-total]').textContent)) problems.push('the main thread bar has no completed draw');
  if (!job) problems.push('no finished task for "' + expected + '" in the last 2 s');
  else {
    if (!(job.budgetMs > 0)) problems.push('"' + expected + '" has no deadline');
    for (const category of ['input', 'solve', 'io'])
      if (!categories.includes(category)) problems.push('"' + expected + '" reports no ' + category + ' phase');
    if (unattributed > Math.max(1, .1 * elapsed)) problems.push(unattributed.toFixed(1) + ' of ' + elapsed.toFixed(1) + ' ms is unattributed');
  }
  const bar = bars.find(bar => bar.name === expected);
  if (!bar) problems.push('the panel shows no bar named "' + expected + '"');
  else if (!/^\d+(\.\d+)? \/ \d+(\.\d+)? ms$/.test(bar.timing)) problems.push('the bar reads "' + bar.timing + '", not time / deadline');
  // A worker that has neither finished nor started a task must have no bar.
  const live = workerSnapshot();
  for (const {name} of bars) {
    const worker = live.find(row => row.name === name);
    if (worker && !worker.last && !worker.running) problems.push('a worker that has run no task has a bar: "' + name + '"');
  }
  return {bars, phases: (job?.phases ?? []).map(([name, , category]) => name + ' [' + category + ']'),
    budgetMs: job?.budgetMs, elapsedMs: elapsed, unattributedMs: unattributed, problems};
}

/** The vehicle's simulation did not start in time. The panel was never examined. */
export class StartTimeout extends Error {}

/** Open `vehicle` in `page`, open the Performance timeline and require a complete bar for its physics. */
export async function expectTimingPanel(page, site, vehicle, {startMs = 240000, settleMs = 90000} = {}) {
  await page.goto(vehiclePage(site, vehicle), {waitUntil: 'domcontentloaded', timeout: 60000});
  try {
    await page.waitForFunction(() => document.querySelector('#startupScreen')?.hidden && Number(document.body.dataset.simTime) > 0,
      null, {timeout: startMs});
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    throw new StartTimeout(vehicle.label + ' did not start within ' + startMs / 1000 + ' s');
  }
  await page.evaluate(() => document.querySelector('#performanceInstrument').click());
  const expected = physicsBar(vehicle), deadline = Date.now() + settleMs;
  let panel;
  do {
    await page.waitForTimeout(2000);
    panel = await page.evaluate(readPanel, expected);
  } while (panel.problems.length && Date.now() < deadline);
  assert.deepEqual(panel.problems, [], vehicle.label + ': ' + panel.problems.join('; ') + '. Bars: ' + JSON.stringify(panel.bars));
  return panel;
}

/**
 * With BROWSER_CONSOLE_DIR set, each page's console, page errors, navigations, workers and crashes go to a file of its
 * own (<script>-<n>.log), appended as they happen: a page that hangs until its step times out still leaves its log,
 * which CI uploads when a check fails.
 */
function recordConsoles(browser, log) {
  const dir = process.env.BROWSER_CONSOLE_DIR;
  if (!dir) return;
  mkdirSync(dir, {recursive: true});
  const script = basename(process.argv[1] ?? 'check').replace(/\.[cm]?js$/, ''), watched = new WeakSet();
  const watch = page => {
    if (watched.has(page)) return;
    watched.add(page);
    const file = join(dir, script + '-' + ++log.pages + '.log');
    const write = text => appendFileSync(file, '[' + ((Date.now() - log.started) / 1000).toFixed(1) + ' s] ' + text + '\n');
    write('page opened');
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) write('navigated to ' + frame.url()); });
    page.on('console', message => write(message.type() + ': ' + message.text()));
    page.on('pageerror', error => write('page error: ' + (error.stack ?? error)));
    page.on('worker', worker => write('worker started: ' + worker.url()));
    page.on('crash', () => write('page crashed'));
    page.on('close', () => write('page closed'));
  };
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    const context = await newContext(...options);
    context.pages().forEach(watch);
    context.on('page', watch);
    return context;
  };
}

/**
 * Start a browser and call `run(browser, site, peer)`. With separatePeer, the
 * peer has its own browser process. `target` may be a packaged directory or an address.
 */
export async function withSite(target, run, engine = 'chromium', {separatePeer = false} = {}) {
  let site = target, server;
  if (!/^https?:/.test(target)) {
    server = spawn(process.execPath, [fileURLToPath(new URL('serve-viewer.mjs', import.meta.url)), target, '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(createInterface({input: server.stdout}), 'line');
    site = line.match(/https?:\S+/)[0] + '/';
  }
  const browsers = [], log = {started: Date.now(), pages: 0};
  try {
    const {default: playwright} = await import('playwright');
    for (let i = 0; i < (separatePeer ? 2 : 1); i++) {
      const browser = await playwright[engine].launch(engine === 'chromium' ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
        args: ['--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']} : {});
      browsers.push(browser);
      recordConsoles(browser, log);
    }
    const [browser, peer = browser] = browsers;
    return await run(browser, site, peer);
  } finally {
    try { await Promise.all(browsers.map(browser => browser.close())); }
    finally { server?.kill(); }
  }
}

async function main() {
  const [target, ...names] = process.argv.slice(2);
  assert(target, 'Usage: node scripts/check-timing-panel.mjs SITE [VEHICLE...]');
  const vehicles = names.length ? names.map(name => {
    const vehicle = oceanVehicles.find(vehicle => vehicle.id === name);
    assert(vehicle, 'Unknown vehicle ' + name + '. Known: ' + oceanVehicles.map(vehicle => vehicle.id).join(', '));
    return vehicle;
  }) : oceanVehicles;
  const failures = [];
  await withSite(target, async (browser, site) => {
    for (const vehicle of vehicles) {
      // A slow runner can miss the start limit. That alone earns one more try. A panel that was
      // read and found incomplete is a result and is never retried.
      for (let attempt = 1; ; attempt++) {
        const context = await browser.newContext({viewport: {width: 1280, height: 900}});
        try {
          const panel = await expectTimingPanel(await context.newPage(), site, vehicle);
          console.log(vehicle.label + ': ' + physicsBar(vehicle) + ' · ' + panel.elapsedMs.toFixed(1) + ' / ' + panel.budgetMs + ' ms · ' + panel.phases.join(', '));
        } catch (error) {
          console.error(String(error.message ?? error).split('\n')[0]);
          if (error instanceof StartTimeout && attempt === 1) { console.error('Trying ' + vehicle.label + ' once more.'); continue; }
          failures.push(vehicle.label);
        } finally {
          await context.close();
        }
        break;
      }
    }
  });
  assert.deepEqual(failures, [], 'Timing panel incomplete for: ' + failures.join(', '));
  console.log('The Performance timeline showed a complete physics bar for ' + vehicles.length + ' vehicle' + (vehicles.length === 1 ? '' : 's') + '.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch(error => { console.error(error.message ?? error); process.exitCode = 1; });
