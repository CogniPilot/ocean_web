// The RDD2 drone can fly under ArduPilot on its own page, sitl/. That page alone is cross-origin isolated
// (its service worker's scope is the sitl/ folder), so the game and multiplayer keep running as before. The
// firmware is the pinned autopilot_wasm build: the page loads it only when its files match the SHA-256 in
// the builds list, and with it ArduPilot arms, takes the plant to 10 m and holds it level. The pinned Betaflight
// build, checked the same way, arms, holds 2 m level under the page's pilot, and lands; the pinned PX4 build takes
// off to 2.5 m from the page's ground station, holds level, and lands. The drone's
// panel offers the page as its flight controller.
// Run as `node scripts/check-sitl.mjs [engine] [directory]`. It fetches the firmware from autopilot_wasm's
// published builds, so it needs the network.
// On the published site the builds list is on the page's own origin, so sitl/'s service worker fetches the firmware,
// and Playwright routes a service worker's requests only with this switch: without it the tampered .wasm below
// never reaches the page, and its refusal row fails however the page checks the pin.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= '1';
import assert from 'node:assert/strict';
import {worldOrigin} from '../viewer/geo-origin.mjs';
import {withSite, vehiclePage} from './check-timing-panel.mjs';
import {vehicleCatalog} from '../viewer/vehicle-catalog.mjs';

// The build CI flies is the page's own pin: one definition, read by both.
import {buildsUrl, firmwareChoices, pinnedBetaflight, pinnedBuild, pinnedPx4} from '../viewer/sitl/pinned.mjs';
const angle = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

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
      let seen = await state(), settled;
      if (seen.build !== pinnedBuild.id) report('the page loaded ' + seen.build + ', not the pinned ' + pinnedBuild.id);
      assert.deepEqual(seen.sha256, pinnedBuild.sha256, 'the builds list no longer gives the pinned files');
      const end = Date.now() + 360000;
      while (Date.now() < end && !(seen.time > 90) && !/worker error|Crash/.test(seen.log)) {
        await page.waitForTimeout(2000); seen = await state();
        if (!settled && seen.time > 60) settled = seen;
      }
      console.log('sitl/: ' + JSON.stringify({time: seen.time?.toFixed(1), armed: seen.armed, mode: seen.mode, height: seen.height?.toFixed(2), tilt: seen.tilt?.toFixed(1), repeats: seen.repeats, held: seen.held, backlog: seen.backlog}));
      if (!(seen.time > 90)) report('the flight stopped at ' + seen.time + ' s: ' + seen.log.split('\n').slice(-4).join(' | '));
      else {
        if (!seen.armed) report('ArduPilot did not arm');
        if (!(seen.height > 8 && seen.height < 12)) report('the drone is at ' + seen.height + ' m, not near 10 m');
        if (!(seen.tilt < 30)) report('the drone is tilted ' + seen.tilt + '°');
        // A second reply to one frame waits in ArduPilot's socket, and every later reading is a frame older; enough of
        // them flip the copter. Only frame 0's repeats may add to the count, so it stays small and never grows in flight,
        // which turns a return of double replies red even while the copter still flies.
        if (!(seen.backlog <= 2) || seen.backlog !== settled?.backlog)
          report('the plant has sent ' + seen.backlog + ' replies beyond one per frame (at 60 s: ' + settled?.backlog + '), so ArduPilot reads that many frames late');
        // ArduPilot's home is the world's origin on the Earth, where the map's imagery is.
        if (!(Math.abs(seen.latitude - worldOrigin.latitude) < 1e-4 && Math.abs(seen.longitude - worldOrigin.longitude) < 1e-4))
          report('ArduPilot is at ' + seen.latitude + ', ' + seen.longitude + ', not the world origin');
        // A wrong yaw sign anywhere in the coupling shows as a spin that the height and tilt rows miss.
        if (!(Math.abs(seen.yawRate) < 10) || !settled || !(angle(seen.heading, settled.heading) < 20))
          report('the drone does not hold its heading: ' + JSON.stringify({yawRate: seen.yawRate, from: settled?.heading, to: seen.heading}));
      }

      // The pinned Betaflight build flies too: it arms, the page's pilot holds 2 m level on throttle (Betaflight has
      // no altitude hold), and Land puts it down disarmed. The pitch and roll of that hover would expose a wrong
      // motor map or frame.
      const bf = await context.newPage();
      await bf.goto(new URL('sitl/?auto=1&build=' + pinnedBetaflight.id, site).href);
      const bfState = () => bf.evaluate(() => ({...window.sitlState, log: document.getElementById('log').textContent}));
      await bf.waitForFunction(() => window.sitlState?.build, null, {timeout: 120000});
      let flown = await bfState();
      if (!flown.pinned || flown.build !== pinnedBetaflight.id) report('the page loaded Betaflight ' + flown.build + ', not the pinned ' + pinnedBetaflight.id);
      assert.deepEqual(flown.sha256, pinnedBetaflight.sha256, 'the builds list no longer gives the pinned Betaflight files');
      const bfEnd = Date.now() + 240000;
      while (Date.now() < bfEnd && !(flown.time > 30) && !/worker error/.test(flown.log)) { await bf.waitForTimeout(2000); flown = await bfState(); }
      console.log('sitl/ Betaflight: ' + JSON.stringify({time: flown.time?.toFixed(1), armed: flown.armed, height: flown.height?.toFixed(2), tilt: flown.tilt?.toFixed(1)}));
      if (!(flown.time > 30)) report('the Betaflight flight stopped at ' + flown.time + ' s: ' + flown.log.split('\n').slice(-4).join(' | '));
      else {
        if (!flown.armed) report('Betaflight did not arm');
        if (!(Math.abs(flown.height - 2) < 0.3)) report('the Betaflight drone is at ' + flown.height + ' m, not near 2 m');
        if (!(flown.tilt < 10)) report('the Betaflight drone is tilted ' + flown.tilt + '°');
        if (!(Math.abs(flown.yawRate) < 10)) report('the Betaflight drone spins at ' + flown.yawRate + '°/s');
        await bf.click('#land');
        await bf.waitForFunction(() => !window.sitlState.armed && window.sitlState.height < 0.3, null, {timeout: 60000})
          .catch(async () => { const after = await bfState(); report('Betaflight did not land and disarm: ' + JSON.stringify({armed: after.armed, height: after.height})); });
      }
      await bf.close();

      // Betaflight refuses to arm in its boot grace, and an arm switch that is already on then keeps it disarmed until
      // it is toggled. A takeoff asked for inside the grace (a slow tab can still be in it when the button opens) must
      // still arm and climb: the page's pilot toggles the switch when Betaflight has not armed.
      const early = await context.newPage();
      await early.goto(new URL('sitl/?build=' + pinnedBetaflight.id, site).href);
      await early.waitForFunction(() => window.sitlState?.time > 0.5 && window.takeoff, null, {timeout: 120000});
      await early.evaluate(() => window.takeoff());
      await early.waitForFunction(() => window.sitlState.time > 30, null, {timeout: 120000}).catch(() => {});
      const grace = await early.evaluate(() => ({...window.sitlState}));
      console.log('sitl/ Betaflight, takeoff in boot grace: ' + JSON.stringify({time: grace.time?.toFixed(1), armed: grace.armed, height: grace.height?.toFixed(2), toggles: grace.armToggles}));
      if (!grace.armed || !(Math.abs(grace.height - 2) < 0.3))
        report('a takeoff asked for in Betaflight\'s boot grace did not arm and climb: ' + JSON.stringify({armed: grace.armed, height: grace.height, toggles: grace.armToggles}));
      await early.close();

      // The pinned PX4 build flies too, with the page as its ground station: PX4 says it is ready, takes off to its
      // default 2.5 m on the page's takeoff, holds there level, and lands and disarms on Land. Its simulator replies
      // must not fall behind: lag is how many steps older than the plant's newest sensor message a taken reply is.
      const px = await context.newPage();
      await px.goto(new URL('sitl/?auto=1&build=' + pinnedPx4.id, site).href);
      const pxState = () => px.evaluate(() => ({...window.sitlState, log: document.getElementById('log').textContent}));
      await px.waitForFunction(() => window.sitlState?.build, null, {timeout: 120000});
      let hover = await pxState();
      if (!hover.pinned || hover.build !== pinnedPx4.id) report('the page loaded PX4 ' + hover.build + ', not the pinned ' + pinnedPx4.id);
      assert.deepEqual(hover.sha256, pinnedPx4.sha256, 'the builds list no longer gives the pinned PX4 files');
      const pxEnd = Date.now() + 240000;
      while (Date.now() < pxEnd && !(hover.time > 40) && !/worker error/.test(hover.log)) { await px.waitForTimeout(2000); hover = await pxState(); }
      console.log('sitl/ PX4: ' + JSON.stringify({time: hover.time?.toFixed(1), armed: hover.fcArmed, mode: hover.modeName, height: hover.height?.toFixed(2), tilt: hover.tilt?.toFixed(1), stalls: hover.stalls, lag: hover.lag, maxLag: hover.maxLag}));
      if (!(hover.time > 40)) report('the PX4 flight stopped at ' + hover.time + ' s: ' + hover.log.split('\n').slice(-4).join(' | '));
      else {
        if (!hover.ready) report('PX4 never said it was ready for takeoff');
        if (!hover.fcArmed) report('PX4 did not arm');
        if (!(Math.abs(hover.height - 2.5) < 0.3)) report('the PX4 drone is at ' + hover.height + ' m, not near 2.5 m');
        if (!(hover.tilt < 10)) report('the PX4 drone is tilted ' + hover.tilt + '°');
        if (!(hover.maxLag <= 4)) report('PX4\'s simulator replies fell ' + hover.maxLag + ' steps behind');
        await px.click('#land');
        await px.waitForFunction(() => !window.sitlState.fcArmed && window.sitlState.height < 0.3, null, {timeout: 60000})
          .catch(async () => { const after = await pxState(); report('PX4 did not land and disarm: ' + JSON.stringify({armed: after.fcArmed, mode: after.modeName, height: after.height})); });
      }
      await px.close();

      // A .wasm that is not the pinned one is refused by name: its bytes are changed on the way, at the real address.
      const index = await (await fetch(buildsUrl)).json();
      const entry = index.builds.find(build => build.id === pinnedBuild.id);
      assert(entry, 'the builds list no longer has ' + pinnedBuild.id);
      const wasmUrl = new URL(entry.path + entry.wasm, buildsUrl).href;
      await context.route(wasmUrl, async route => {
        const body = Buffer.from(await (await route.fetch()).body()); body[body.length - 1] ^= 1;
        await route.fulfill({body, headers: {'content-type': 'application/wasm', 'access-control-allow-origin': '*'}});
      });
      const refused = await context.newPage();
      await refused.goto(new URL('sitl/', site).href);
      const refusal = await refused.waitForFunction(() => /arducopter\.wasm does not match its SHA-256/.test(document.getElementById('log').textContent), null, {timeout: 60000})
        .then(() => true, () => false);
      if (!refusal || await refused.evaluate(() => Boolean(window.sitlState.build))) report('a .wasm that does not match the pin was not refused');
      await refused.close();
      await context.unroute(wasmUrl);

      // The page takes no builds list from its address: a list in ?builds= naming another module is ignored.
      const probes = [];
      context.on('request', request => { if (request.url().startsWith('https://probe.invalid/')) probes.push(request.url()); });
      const foreign = {schema: 1, builds: [{...entry, path: 'https://probe.invalid/', module: 'probe.js', wasm: 'probe.wasm',
        files: {'probe.js': {sha256: '0'.repeat(64)}, 'probe.wasm': {sha256: '0'.repeat(64)}}}]};
      const linked = await context.newPage();
      await linked.goto(new URL('sitl/?builds=' + encodeURIComponent('data:application/json,' + JSON.stringify(foreign)), site).href);
      // A page that followed the list never loads a build; read its state either way.
      const took = await linked.waitForFunction(() => window.sitlState?.build, null, {timeout: 120000}).catch(() => {}).then(() => linked.evaluate(() => window.sitlState));
      if (took.build !== pinnedBuild.id || probes.length) report('the page followed a builds list from its address: ' + JSON.stringify({build: took.build, probes}));
      await linked.close();

      // Isolation stays in sitl/: the game, opened in the same browser after the worker is installed, is not under it.
      const game = await context.newPage();
      await game.goto(vehiclePage(site, vehicleCatalog.drone));
      const outside = await game.evaluate(() => ({isolated: crossOriginIsolated, controlled: Boolean(navigator.serviceWorker?.controller)}));
      if (outside.isolated || outside.controlled) report('the game page is under the sitl/ service worker: ' + JSON.stringify(outside));

      // The drone's panel offers every pinned firmware. Each opens sitl/ with its own build and leaves the Modelica controller selected.
      await game.locator('#startupScreen').waitFor({state: 'hidden', timeout: 240000});
      const offered = await game.locator('#flightController option').evaluateAll(options => options.map(option => option.value));
      const expected = ['modelica', ...firmwareChoices().map(([, build]) => build)];
      if (JSON.stringify(offered) !== JSON.stringify(expected)) report('the drone panel offers ' + JSON.stringify(offered) + ', not ' + JSON.stringify(expected));
      for (const [name, build] of firmwareChoices()) {
        const [popup] = await Promise.all([context.waitForEvent('page', {timeout: 30000}), game.locator('#flightController').selectOption(build)]).catch(() => [null]);
        const opened = popup && new URL(popup.url());
        if (!opened || opened.pathname !== new URL('sitl/', site).pathname || opened.searchParams.get('build') !== build) report('the ' + name + ' option opened ' + popup?.url());
        if (await game.locator('#flightController').inputValue() !== 'modelica') report('after ' + name + ' the drone panel did not go back to the Modelica controller');
        await popup?.close();
      }
    } finally {
      await context.close();
    }
  }, engine);
  assert.deepEqual(failures, [], failures.join('; '));
  console.log('ArduPilot ' + pinnedBuild.id + ' flew RDD2 on sitl/, a tampered build was refused, and the game page stayed outside the isolation.');
}

await main();
