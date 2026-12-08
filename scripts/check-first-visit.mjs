// What a first visitor sees.
// - With the timing panel closed, a long frame shows no 'Frame stalled' overlay, but it is still recorded: the
//   responsiveness log the panel saves lists it. With the panel open, the overlay shows.
// - A MicroDuck visitor sees no regatta: no race panel (countdown, course, lap boards) and no race clock.
// Run as `node scripts/check-first-visit.mjs [chromium] [site directory]`.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {vehiclePage, withSite} from './check-timing-panel.mjs';
import {oceanVehicles} from '../viewer/vehicle-catalog.mjs';

const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2);
const started = page => page.waitForFunction(() => document.querySelector('#startupScreen')?.hidden && Number(document.body.dataset.simTime) > 0,
  null, {timeout: 240000});
// Hold the page's main thread for 400 ms inside a frame, then let a few frames run.
const stall = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
  const until = performance.now() + 400;
  while (performance.now() < until);
  setTimeout(resolve, 500);
})));
const overlayHidden = page => page.evaluate(() => document.querySelector('#stallWarning').hidden);

await withSite(directory, async (browser, site) => {
  const context = await browser.newContext({acceptDownloads: true, viewport: {width: 1280, height: 800}});
  const page = await context.newPage();
  await page.goto(new URL('?boat=Hobie16&quality=fast', site).href);
  await started(page);
  await stall(page);
  assert.equal(await overlayHidden(page), true, 'with the timing panel closed, a long frame still shows the stall overlay');
  const [download] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => document.querySelector('#saveResponsiveness').click())]);
  const log = JSON.parse(await readFile(await download.path(), 'utf8'));
  const gaps = log.events.filter(event => event.type === 'render-gap' && event.gapMs >= 300);
  assert(gaps.length, 'the long frame is missing from the saved responsiveness log: ' + JSON.stringify(log.events.map(event => event.type)));
  await page.evaluate(() => document.querySelector('#performanceInstrument').click());
  await stall(page);
  assert.equal(await overlayHidden(page), false, 'with the timing panel open, a long frame shows no stall overlay');
  await page.close();

  const duck = await context.newPage();
  await duck.goto(vehiclePage(site, oceanVehicles.find(vehicle => vehicle.id === 'microduck')));
  // The habitat has no regatta clock to advance; its start screen closing is the start.
  await duck.waitForFunction(() => document.querySelector('#startupScreen')?.hidden, null, {timeout: 240000});
  const seen = await duck.evaluate(() => ({racePanel: document.querySelector('#racePanel').hidden,
    raceClock: document.querySelector('#hudRaceClock').hidden, countdownShown: Boolean(document.querySelector('#countdown')?.offsetParent)}));
  assert(seen.racePanel && seen.raceClock && !seen.countdownShown, 'a MicroDuck visitor sees the regatta: ' + JSON.stringify(seen));
  console.log('A closed timing panel records a ' + Math.round(gaps[0].gapMs) + ' ms frame without the stall overlay, an open one shows it, and a MicroDuck visitor sees no regatta.');
}, engine);
