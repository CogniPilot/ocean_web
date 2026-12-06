// The RDD2 drone can fly under ArduPilot on its own page, sitl/. That page alone is cross-origin isolated
// (its service worker's scope is the sitl/ folder), so the game and multiplayer keep running as before. The
// firmware is the pinned autopilot_wasm build: the page loads it only when its files match the SHA-256 in
// the builds list, and with it ArduPilot arms, takes the plant to 10 m and holds it level. The drone's
// panel offers the page as its flight controller.
// Run as `node scripts/check-sitl.mjs [engine] [directory]`. It fetches the firmware from autopilot_wasm's
// published builds, so it needs the network.
import assert from 'node:assert/strict';
import {withSite, vehiclePage} from './check-timing-panel.mjs';
import {vehicleCatalog} from '../viewer/vehicle-catalog.mjs';

/** The build CI flies. A new autopilot_wasm release changes nothing here until this pin is moved. */
export const pinnedBuild = {
  id: 'ardupilot-copter-master-2026-12-06',
  sha256: {
    'arducopter.js': 'b6f482953aed4f1ba6d835e1c5efd1a31a79e099e15611b1002c8ba1e5241b1a',
    'arducopter.wasm': 'c200f41f5eac480a0ccc242db346afc810fed0b7883d70470533e35a4ec02d8b',
  },
};
const buildsUrl = 'https://cognipilot.github.io/autopilot_wasm/builds.json';

async function main() {
  const [engine = 'chromium', directory = 'build/pages'] = process.argv.slice(2);
  const failures = [], report = message => { failures.push(message); console.error(message); };
  await withSite(directory, async (browser, site) => {
    const context = await browser.newContext({viewport: {width: 1100, height: 800}});
    try {
      const page = await context.newPage();
      const state = () => page.evaluate(() => ({...window.sitlState, log: document.getElementById('log').textContent}));

      // The pinned build flies. The first visit installs the service worker and loads the page once more.
      await page.goto(new URL('sitl/?speedup=100&auto=1&build=' + pinnedBuild.id, site).href);
      await page.waitForFunction(() => crossOriginIsolated && window.sitlState?.build, null, {timeout: 120000});
      let seen = await state();
      if (seen.build !== pinnedBuild.id) report('the page loaded ' + seen.build + ', not the pinned ' + pinnedBuild.id);
      assert.deepEqual(seen.sha256, pinnedBuild.sha256, 'the builds list no longer gives the pinned files');
      const end = Date.now() + 360000;
      while (Date.now() < end && !(seen.time > 90) && !/worker error|Crash/.test(seen.log)) { await page.waitForTimeout(2000); seen = await state(); }
      console.log('sitl/: ' + JSON.stringify({time: seen.time?.toFixed(1), armed: seen.armed, mode: seen.mode, height: seen.height?.toFixed(2), tilt: seen.tilt?.toFixed(1), repeats: seen.repeats}));
      if (!(seen.time > 90)) report('the flight stopped at ' + seen.time + ' s: ' + seen.log.split('\n').slice(-4).join(' | '));
      else {
        if (!seen.armed) report('ArduPilot did not arm');
        if (!(seen.height > 8 && seen.height < 12)) report('the drone is at ' + seen.height + ' m, not near 10 m');
        if (!(seen.tilt < 30)) report('the drone is tilted ' + seen.tilt + '°');
      }

      // A file that does not match its SHA-256 is refused by name. Only the hash differs from the real list.
      const index = await (await fetch(buildsUrl)).json();
      const entry = index.builds.find(build => build.id === pinnedBuild.id);
      const tampered = {...index, builds: [{...entry, path: new URL(entry.path, buildsUrl).href,
        files: {...entry.files, 'arducopter.wasm': {...entry.files['arducopter.wasm'], sha256: '0'.repeat(64)}}}]};
      const refused = await context.newPage();
      await refused.goto(new URL('sitl/?build=' + pinnedBuild.id + '&builds=' + encodeURIComponent('data:application/json,' + JSON.stringify(tampered)), site).href);
      const refusal = await refused.waitForFunction(() => /arducopter\.wasm does not match its SHA-256/.test(document.getElementById('log').textContent), null, {timeout: 60000})
        .then(() => true, () => false);
      if (!refusal || await refused.evaluate(() => Boolean(window.sitlState.build))) report('a build whose hash does not match was not refused');
      await refused.close();

      // Isolation stays in sitl/: the game, opened in the same browser after the worker is installed, is not under it.
      const game = await context.newPage();
      await game.goto(vehiclePage(site, vehicleCatalog.drone));
      const outside = await game.evaluate(() => ({isolated: crossOriginIsolated, controlled: Boolean(navigator.serviceWorker?.controller)}));
      if (outside.isolated || outside.controlled) report('the game page is under the sitl/ service worker: ' + JSON.stringify(outside));

      // The drone's panel offers ArduPilot, which opens sitl/ and leaves the built-in controller selected.
      await game.locator('#startupScreen').waitFor({state: 'hidden', timeout: 240000});
      const [popup] = await Promise.all([context.waitForEvent('page', {timeout: 30000}), game.locator('#flightController').selectOption('ardupilot')]);
      if (new URL(popup.url()).pathname !== new URL('sitl/', site).pathname) report('the ArduPilot option opened ' + popup.url());
      if (await game.locator('#flightController').inputValue() !== 'builtin') report('the drone panel did not go back to the built-in controller');
    } finally {
      await context.close();
    }
  }, engine);
  assert.deepEqual(failures, [], failures.join('; '));
  console.log('ArduPilot ' + pinnedBuild.id + ' flew RDD2 on sitl/, a tampered build was refused, and the game page stayed outside the isolation.');
}

await main();
