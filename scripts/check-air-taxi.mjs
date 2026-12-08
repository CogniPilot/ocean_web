// The RDD2 air taxi comes only when called. A MicroDuck player spawns two NPC MicroDucks and an NPC RDD2: for a
// minute the RDD2 must not go for any duck (its roster status never reaches 'Offering rope' or a later taxi phase).
// Then the player presses 'Call RDD2 taxi', and the RDD2 comes and offers its rope.
// Run as `node scripts/check-air-taxi.mjs [chromium] [site directory]` on a packaged site (build/pages): the
// MicroDuck runs in the packaged habitat.
import assert from 'node:assert/strict';
import {vehiclePage, withSite} from './check-timing-panel.mjs';
import {oceanVehicles} from '../viewer/vehicle-catalog.mjs';

const [engine = 'chromium', directory = 'build/pages'] = process.argv.slice(2);
const taxiPhases = ['Offering rope', 'Taxi to committee boat', 'Lowering passenger'];

await withSite(directory, async (browser, site) => {
  const page = await (await browser.newContext({viewport: {width: 1280, height: 800}})).newPage();
  await page.goto(vehiclePage(site, oceanVehicles.find(vehicle => vehicle.id === 'microduck')));
  await page.waitForFunction(() => document.querySelector('#startupScreen')?.hidden, null, {timeout: 240000});
  const spawn = async kind => page.evaluate(kind => {
    const select = document.getElementById('spawnKind');
    select.value = kind; select.dispatchEvent(new Event('change', {bubbles: true}));
    document.getElementById('spawnAnimal').click();
  }, kind);
  await spawn('microduck'); await spawn('microduck'); await spawn('drone');
  // The NPC RDD2's status, as the Players & NPCs list shows it.
  const droneStatus = () => page.evaluate(() => [...document.querySelectorAll('#fleetRoster tr')]
    .map(row => row.innerText).find(text => /RDD2/.test(text) && !/\(you\)/.test(text)) ?? '');
  await page.waitForFunction(() => [...document.querySelectorAll('#fleetRoster tr')].some(row => /RDD2/.test(row.innerText)), null, {timeout: 60000});
  const seen = new Set();
  for (const until = Date.now() + 60000; Date.now() < until;) {
    seen.add((await droneStatus()).replace(/\s+/g, ' ').trim());
    await page.waitForTimeout(2000);
  }
  const uncalled = [...seen].filter(text => taxiPhases.some(phase => text.includes(phase)));
  assert.deepEqual(uncalled, [], 'the RDD2 went for a MicroDuck nobody called it to: ' + JSON.stringify([...seen]));
  // The player calls the taxi (the button's own handler; the open Players & NPCs list can cover it at this size).
  await page.evaluate(() => document.getElementById('duckTaxiCall').click());
  await page.waitForFunction(phases => [...document.querySelectorAll('#fleetRoster tr')].some(row => /RDD2/.test(row.innerText) &&
    phases.some(phase => row.innerText.includes(phase))), taxiPhases, {timeout: 120000})
    .catch(async () => assert.fail('after the call, the RDD2 never offered its rope: ' + await droneStatus()));
  console.log('With two NPC MicroDucks around, the RDD2 stayed on patrol (' + [...seen].join('; ') + ') until the player called it, then offered its rope.');
}, engine);
