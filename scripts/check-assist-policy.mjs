// The race host decides which assists the room allows: automatic sail trim (travelers, jib, tack assist), the helm
// autopilot, and automatic crew weight. Every player sees the policy in the race panel. A forbidden assist is off
// and cannot be turned back on: forcing its checkbox leaves the boat trimmed by hand (its readout is not 'Auto').
// A player who arrives later gets the same policy, and allowing an assist again gives it back. The cockpit's own Auto
// crew weight toggle (beside Auto jib and Auto travelers) follows the same rule. Trimming the crew by hand while
// automatic is forbidden keeps the choice, so automatic comes back when the host allows it.
// Run as `node scripts/check-assist-policy.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {withSite} from './check-timing-panel.mjs';

const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2), problems = [], seen = {};
const offline = () => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []}));
// Runs in the page: the policy line, the assists' state, and whether forcing each one on reaches the boat.
function look() {
  const get = id => document.getElementById(id), force = (id, readout) => {
    const box = get(id), was = box.checked;
    box.checked = true; box.dispatchEvent(new Event('input'));
    const shown = get(readout).value;
    box.checked = was; box.dispatchEvent(new Event('input'));
    return shown;
  };
  return {policy: get('raceAssists').textContent,
    boxes: Object.fromEntries(['autoTrim', 'autoDeck', 'autoJib'].map(id => [id, {checked: get(id).checked, disabled: get(id).disabled}])),
    forcedCrew: force('autoTrim', 'ballXValue'), forcedTravelers: force('autoDeck', 'mainCarValue'),
    vmg: get('hobieController').querySelector('[value="vmg"]').disabled,
    cockpitCrew: document.querySelector('[data-trim-toggle="autoTrim"]')?.disabled ?? null};
}
await withSite(directory, async (browser, site) => {
  const context = await browser.newContext({viewport: {width: 1100, height: 700}});
  await context.addInitScript(offline);
  const join = async () => {
    const tab = await context.newPage();
    await tab.goto(site + 'index.html?boat=Hobie16&room=assist-policy&join=1&quality=fast&mpdebug=1');
    await tab.locator('#startupScreen').waitFor({state: 'hidden', timeout: 360000});
    return tab;
  };
  const host = await join(), guest = await join();
  await Promise.all([host, guest].map(tab => tab.waitForFunction(() => /\b2 online/.test(document.querySelector('#online')?.textContent ?? ''), null, {timeout: 360000})));
  // The host is the first to join; it sets the rules from its host controls.
  const setRules = (tab, [sails, helm, crew]) => tab.evaluate(([sails, helm, crew]) => {
    for (const [id, value] of [['roomAutoSails', sails], ['roomAutoHelm', helm], ['roomAutoCrew', crew]]) {
      const box = document.getElementById(id); box.checked = value;
    }
    document.getElementById('roomAutoCrew').dispatchEvent(new Event('change'));
  }, [sails, helm, crew]);
  await setRules(host, [false, false, false]);
  const none = 'Assists: none (full manual)', policy = text => document.getElementById('raceAssists').textContent === text;
  await guest.waitForFunction(policy, none, {timeout: 60000}).catch(() => {});
  seen.guest = await guest.evaluate(look);
  const forbidden = (who, state) => {
    if (state.policy !== none) problems.push(who + ' sees the policy as ' + JSON.stringify(state.policy));
    // A forbidden assist's box is disabled (its choice is kept for when it is allowed again), and forcing it on does nothing.
    for (const [id, box] of Object.entries(state.boxes)) if (!box.disabled) problems.push(who + ' can still use ' + id + ': ' + JSON.stringify(box));
    if (state.forcedCrew === 'Auto') problems.push(who + ' forced automatic crew weight on');
    if (state.forcedTravelers === 'Auto') problems.push(who + ' forced automatic travelers on');
    if (!state.vmg) problems.push(who + ' can choose the helm autopilot');
    if (state.cockpitCrew !== true) problems.push(who + "'s cockpit Auto crew weight toggle is " + (state.cockpitCrew === null ? 'missing' : 'enabled'));
  };
  forbidden('the guest', seen.guest);
  // Trimming the crew by hand while automatic is forbidden keeps the choice of automatic for later.
  await guest.evaluate(() => { const slider = document.getElementById('ballX'); slider.value = slider.valueAsNumber + 5; slider.dispatchEvent(new Event('input')); });
  await guest.locator('canvas').first().click({position: {x: 550, y: 300}});
  await guest.keyboard.press('ArrowUp');
  seen.nudged = await guest.evaluate(() => document.getElementById('autoTrim').checked);
  if (!seen.nudged) problems.push('trimming by hand while crew weight is forbidden dropped the choice of automatic');

  // A player who arrives later gets the same policy.
  const late = await join();
  await late.waitForFunction(policy, none, {timeout: 120000}).catch(() => {});
  seen.late = await late.evaluate(look);
  forbidden('a later player', seen.late);

  // Crew weight allowed again: the guest can use it, the rest stay off.
  await setRules(host, [false, false, true]);
  await guest.waitForFunction(policy, 'Assists allowed: crew weight', {timeout: 60000}).catch(() => {});
  seen.kept = await guest.evaluate(() => ({checked: document.getElementById('autoTrim').checked, readout: document.getElementById('ballXValue').value}));
  if (!seen.kept.checked || seen.kept.readout !== 'Auto') problems.push('allowed again, the guest\'s automatic crew weight did not come back: ' + JSON.stringify(seen.kept));
  seen.crewAgain = await guest.evaluate(look);
  if (seen.crewAgain.boxes.autoTrim.disabled || seen.crewAgain.cockpitCrew !== false || seen.crewAgain.forcedCrew !== 'Auto') problems.push('with crew weight allowed again the guest cannot use it: ' + JSON.stringify(seen.crewAgain));
  if (seen.crewAgain.forcedTravelers === 'Auto') problems.push('allowing crew weight also allowed the travelers');
  await context.close();
}, engine);
assert.deepEqual(problems, [], problems.join('\n'));
console.log('In ' + engine + ', the race host\'s assist policy holds for every player: ' + JSON.stringify(seen) + '.');
