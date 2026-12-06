// The Hobie 16's crew weight runs aft on the left and forward on the right, wherever it is moved from: the
// fore-aft slider in the controls (its scale and its readout), the cockpit trim's − and + buttons, and the ↑/↓ keys.
// The crew themselves follow: the model's actual ballast position, as the controls report it, moves the same way.
// Run as `node scripts/check-crew-trim.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {withSite} from './check-timing-panel.mjs';

// Runs in the page: set the fore-aft slider as a drag would, and say what the panel then shows.
function slide(value) {
  const slider = document.getElementById('ballX');
  slider.value = value === 'max' ? slider.max : value === 'min' ? slider.min : value;
  slider.dispatchEvent(new Event('input'));
  return {value: slider.valueAsNumber, readout: document.getElementById('ballXValue').value};
}
// Runs in the page: the crew's actual position, as the controls report it ('… · 40 cm forward · …'), in cm forward.
function actual() {
  const match = /Actual ballast · (Centered|(\d+) cm (forward|aft))/.exec(document.getElementById('weightPos').value);
  if (!match) return null;
  return match[1] === 'Centered' ? 0 : Number(match[2]) * (match[3] === 'forward' ? 1 : -1);
}

async function main() {
  const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2), problems = [];
  const report = text => problems.push(text);
  let summary = {};
  await withSite(directory, async (browser, site) => {
    const context = await browser.newContext({viewport: {width: 1280, height: 800}});
    // No public relay is contacted: the saved network settings name an address nothing listens on.
    await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
    const page = await context.newPage();
    await page.goto(site + 'index.html?boat=Hobie16');
    await page.locator('#startupScreen').waitFor({state: 'hidden', timeout: 240000});
    await page.waitForFunction(() => /Actual ballast/.test(document.getElementById('weightPos')?.value ?? ''), null, {timeout: 120000});

    const scale = await page.locator('#ballXScale span').allTextContents();
    if (JSON.stringify(scale) !== '["Aft","Forward"]') report('the fore-aft scale reads ' + JSON.stringify(scale) + ' from left to right, not Aft then Forward');

    // The right end is forward: the readout says so, and the crew go forward.
    const right = await page.evaluate(slide, 'max');
    if (!/ cm forward$/.test(right.readout)) report('at the right end the slider reads ' + JSON.stringify(right.readout));
    // The crew cross at their own pace, and the simulation may run slower than real time here.
    const settle = test => page.waitForFunction(test, null, {timeout: 60000, polling: 200}).catch(() => {});
    await settle(() => (/(\d+) cm forward/.exec(document.getElementById('weightPos').value)?.[1] ?? 0) >= 40);
    const forward = await page.evaluate(actual);
    if (!(forward >= 40)) report('with the slider at the right end the crew are at ' + forward + ' cm forward');

    // The left end is aft.
    const left = await page.evaluate(slide, 'min');
    if (!/ cm aft$/.test(left.readout)) report('at the left end the slider reads ' + JSON.stringify(left.readout));
    await settle(() => (/(\d+) cm aft/.exec(document.getElementById('weightPos').value)?.[1] ?? 0) >= 40);
    const aft = await page.evaluate(actual);
    if (!(aft <= -40)) report('with the slider at the left end the crew are at ' + aft + ' cm forward');

    // The cockpit's + moves the crew forward, its − aft; it shows the same readout.
    await page.evaluate(slide, 0);
    // The cockpit slider follows the controls at once, without waiting for a drawn frame.
    // A miss is reported with the rest rather than thrown, so the report also shows where the crew got to above.
    await page.waitForFunction(() => document.getElementById('cockpitBallX').valueAsNumber === 0, null, {timeout: 20000})
      .catch(async () => report('20 s after the controls were set to 0 the cockpit fore-aft slider reads ' + await page.evaluate(() => document.getElementById('cockpitBallX').value)));
    const press = label => page.evaluate(label => { document.querySelector('button[aria-label="' + label + '"]').click(); return document.getElementById('ballX').valueAsNumber; }, label);
    const plus = await press('Increase Crew fore–aft'), minus = (await press('Decrease Crew fore–aft'), await press('Decrease Crew fore–aft'));
    if (!(plus > 0)) report('the cockpit + left the crew at ' + plus + ' cm on the fore-aft slider, not forward');
    if (!(minus < 0)) report('two cockpit − presses from there left the crew at ' + minus + ' cm, not aft');
    const cockpit = await page.locator('output[for="cockpitBallX"]').textContent();
    const shown = await page.evaluate(() => document.getElementById('ballXValue').value);
    if (cockpit !== shown) report('the cockpit shows ' + JSON.stringify(cockpit) + ' while the controls show ' + JSON.stringify(shown));

    // ↑ moves the crew forward and ↓ aft, from the view.
    await page.evaluate(slide, 0);
    await page.locator('canvas').first().click({position: {x: 640, y: 300}});
    await page.keyboard.press('ArrowUp');
    const up = await page.evaluate(() => document.getElementById('ballX').valueAsNumber);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
    const down = await page.evaluate(() => document.getElementById('ballX').valueAsNumber);
    if (!(up > 0)) report('↑ left the fore-aft slider at ' + up + ', not forward');
    if (!(down < 0)) report('↑ then ↓↓ left the fore-aft slider at ' + down + ', not aft');
    summary = {right: right.readout, forward, left: left.readout, aft, plus, minus, up, down};
    await context.close();
  });
  assert.deepEqual(problems, [], problems.join('\n'));
  console.log('In ' + engine + ', the Hobie 16 crew weight runs aft on the left and forward on the right: ' + JSON.stringify(summary) + '.');
}

await main();
