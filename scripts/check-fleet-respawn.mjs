// Exercise both respawn paths for each player-selectable system in Solo and Multiplayer.
import assert from 'node:assert/strict';
import {oceanVehicles} from '../viewer/vehicle-catalog.mjs';
import {withSite,vehiclePage} from './check-timing-panel.mjs';

const [site] = process.argv.slice(2);
assert(site, 'Usage: node scripts/check-fleet-respawn.mjs SITE');
const [startingVehicle] = oceanVehicles;

async function ready(page) {
  await page.waitForFunction(() => document.querySelector('#startupScreen').hidden &&
    Number(document.body.dataset.simTime) > 0, null, {timeout: 120000});
}

async function respawn(page, vehicle) {
  await page.evaluate(() => {
    globalThis.respawnStarted = false;
    const observer = new MutationObserver(() => {
      if (document.body.dataset.runtime) return;
      globalThis.respawnStarted = true;
      observer.disconnect();
    });
    observer.observe(document.body, {attributes: true, attributeFilter: ['data-runtime']});
    document.querySelector('#resetSimulation').click();
  });
  await page.locator('#respawnVehicle').selectOption(vehicle.id);
  const button = page.locator('#spawnForm button').first();
  assert.equal(await button.isEnabled(), true, vehicle.label + ' offers a spawn point');
  await button.click();
  await page.waitForFunction(() => globalThis.respawnStarted, null, {timeout: 15000});
  await ready(page);
  const url = new URL(page.url());
  assert.equal(url.searchParams.get(vehicle.launchBoat ? 'boat' : 'control'), vehicle.launchBoat ?? vehicle.id);
}

await withSite(site, async (browser, address) => {
  for (const multiplayer of [false, true]) {
    const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 650, height: 420}});
    try {
      await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1',
        JSON.stringify({discoveryRelays: [], stunServers: []})));
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const url = new URL(vehiclePage(address, startingVehicle));
      if (multiplayer) {
        url.searchParams.set('join', '1');
        url.searchParams.set('room', 'respawn-check');
      }
      await page.goto(url.href);
      await ready(page);
      for (const vehicle of [...oceanVehicles.slice(1), startingVehicle]) {
        await respawn(page, vehicle);
        await respawn(page, vehicle);
        if (multiplayer) assert.match(await page.locator('#online').textContent(), /respawn-check/);
        assert.deepEqual(errors, [], vehicle.label);
        console.log((multiplayer ? 'Multiplayer' : 'Solo') + ' switch and respawn passed for ' + vehicle.label);
      }
    } finally {
      await context.close();
    }
  }
});
