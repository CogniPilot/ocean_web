// The basin, wind tunnel and wreck flow pages must show the Performance timeline behind their
// Timing button: a main thread bar from the page's own draws, and a bar for the page's worker
// once that worker has run a task.
//
//   node scripts/check-timing-pages.mjs SITE
//
// SITE is a packaged site directory or the address of a running one.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {withSite} from './check-timing-panel.mjs';

/**
 * Each page with the worker whose bar it must show. `start` uses the page's own controls to make
 * a worker run that otherwise waits for the visitor. A worker with a `deadline` runs on its own.
 */
export const timingPages = [
  {path: 'onrt.html', label: 'Model basin', worker: 'Wave basin', deadline: true},
  {path: 'yru-tunnel.html', label: 'Wind tunnel', worker: 'Sail pressure', async start(page) {
    await page.waitForSelector('#paper-case:not([disabled])', {timeout: 120000});
    await page.click('#paper-streams');
    await page.click('#paper-streams');
  }},
  {path: 'wreck-volume.html', label: 'Wreck flow', worker: 'Wreck current', async start(page) {
    await page.waitForSelector('#compute:not([disabled])', {timeout: 120000});
    await page.click('#compute');
  }},
];

// Runs in the page. Returns what the panel shows and why it falls short, if it does.
async function readPanel({worker, deadline}) {
  const {workerSnapshot} = await import('./worker-profile.mjs');
  const panel = document.querySelector('#performanceTimeline');
  const bars = [...panel.querySelectorAll('[data-worker-rows] .frame-budget')].map(bar => ({
    name: bar.querySelector('header strong').textContent, timing: bar.querySelector('header').lastChild.textContent}));
  const frame = panel.querySelector('[data-frame-total]').textContent, workers = workerSnapshot();
  const named = row => row.name.startsWith(worker + ' #');
  const problems = [];
  if (panel.hidden) problems.push('the panel stayed hidden');
  if (!/^\d+(\.\d+)? ms \/ \d+(\.\d+)? ms/.test(frame)) problems.push('the main thread bar reads "' + frame + '", not the time of a draw');
  const task = workers.find(named)?.last;
  if (!task) problems.push('the ' + worker + ' worker has finished no task');
  else if (!task.phases.length) problems.push('the last ' + worker + ' task reports no phase');
  const bar = bars.find(named);
  if (!bar) problems.push('the panel shows no bar for the ' + worker + ' worker');
  else if (!(deadline ? /^\d+(\.\d+)? \/ \d+(\.\d+)? ms$/ : /^\d+(\.\d+)? ms · on demand$/).test(bar.timing))
    problems.push('the ' + worker + ' bar reads "' + bar.timing + '", not ' + (deadline ? 'time / deadline' : 'the time of a task on demand'));
  // A worker that has neither finished nor started a task must have no bar.
  for (const {name} of bars) {
    const row = workers.find(row => row.name === name);
    if (row && !row.last && !row.running) problems.push('a worker that has run no task has a bar: "' + name + '"');
  }
  return {frame, bars, phases: (task?.phases ?? []).map(([name, , category]) => name + ' [' + category + ']'), problems};
}

/** Open the page, press Timing, start its worker and require a drawn main thread bar and the worker's bar. */
export async function expectPagePanel(page, site, spec, {settleMs = 240000} = {}) {
  await page.goto(new URL(spec.path, site).href, {waitUntil: 'domcontentloaded', timeout: 60000});
  try {
    await page.waitForSelector('#performanceInstrument', {timeout: 60000});
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    assert.fail(spec.label + ': the page has no Timing button');
  }
  await page.click('#performanceInstrument');
  await spec.start?.(page);
  const deadline = Date.now() + settleMs;
  let panel;
  do {
    await page.waitForTimeout(2000);
    panel = await page.evaluate(readPanel, {worker: spec.worker, deadline: Boolean(spec.deadline)});
  } while (panel.problems.length && Date.now() < deadline);
  assert.deepEqual(panel.problems, [], spec.label + ': ' + panel.problems.join('; ') + '. Bars: ' + JSON.stringify(panel.bars));
  return panel;
}

async function main() {
  const [target] = process.argv.slice(2);
  assert(target, 'Usage: node scripts/check-timing-pages.mjs SITE');
  const failures = [];
  await withSite(target, async (browser, site) => {
    for (const spec of timingPages) {
      const context = await browser.newContext({viewport: {width: 1280, height: 900}});
      try {
        const panel = await expectPagePanel(await context.newPage(), site, spec);
        const bar = panel.bars.find(bar => bar.name.startsWith(spec.worker + ' #'));
        console.log(spec.label + ': main thread ' + panel.frame + ' · ' + bar.name + ' ' + bar.timing + ' · ' + panel.phases.join(', '));
      } catch (error) {
        console.error(String(error.message ?? error).split('\n')[0]);
        failures.push(spec.label);
      } finally {
        await context.close();
      }
    }
  });
  assert.deepEqual(failures, [], 'Timing panel incomplete on: ' + failures.join(', '));
  console.log('The Performance timeline showed its main thread bar and the page\'s worker on ' + timingPages.length + ' pages.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch(error => { console.error(error.message ?? error); process.exitCode = 1; });
