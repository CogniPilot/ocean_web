// When a module fails to load at startup (a phone moving between Wi-Fi and cellular, a lossy link), the game reloads
// once by itself, and only once: a load that keeps failing ends on 'Could not load · Reload', never in a loop.
// - one failed load of a module the game imports: one automatic reload, then the game starts, and the guard is cleared;
// - a module that never loads: one automatic reload, then the message and the button, and no further reloads;
// - the button reloads, and the failure is in the console each time.
// Run as `node scripts/check-startup-retry.mjs [chromium] [site directory]`.
import assert from 'node:assert/strict';
import {withSite} from './check-timing-panel.mjs';

const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2);
const failing = '**/fleet-directory.mjs*';

await withSite(directory, async (browser, site) => {
  async function visit(failures) {
    const context = await browser.newContext();
    const page = await context.newPage(), loads = [], errors = [];
    let left = failures;
    await page.route(failing, route => left-- > 0 ? route.abort('internetdisconnected') : route.continue());
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) loads.push(Date.now()); });
    page.on('console', message => { if (/^Startup: could not load/.test(message.text())) errors.push(message.text()); });
    await page.goto(new URL('index.html?boat=Hobie16&quality=fast', site).href, {waitUntil: 'domcontentloaded'});
    return {context, page, loads, errors};
  }

  // A single failure: the page reloads itself once and the game starts.
  {
    const {context, page, loads, errors} = await visit(1);
    await page.waitForFunction(() => document.body.dataset.runtime, null, {timeout: 240000});
    assert.equal(loads.length, 2, 'expected one automatic reload, saw ' + (loads.length - 1));
    assert.deepEqual(errors, ['Startup: could not load sailing-live.mjs; reloading once']);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('ocean.startup-retry')), null, 'the guard outlived a clean start');
    await context.close();
  }
  // A module that never loads: one automatic reload, then the message, and nothing more.
  {
    const {context, page, loads, errors} = await visit(Infinity);
    await page.waitForFunction(() => document.getElementById('startupStatus')?.textContent === 'Could not load · Reload', null, {timeout: 60000});
    await page.waitForTimeout(5000);
    assert.equal(loads.length, 2, 'a failing load reloaded ' + (loads.length - 1) + ' times');
    assert.equal(await page.evaluate(() => document.getElementById('startupRetry').hidden), false, 'no Reload button');
    assert.deepEqual(errors, ['Startup: could not load sailing-live.mjs; reloading once', 'Startup: could not load sailing-live.mjs again; not reloading']);
    // The button tries again: one more load, one more automatic reload at most, and the message again.
    await page.click('#startupRetry');
    await page.waitForFunction(() => document.getElementById('startupStatus')?.textContent === 'Could not load · Reload', null, {timeout: 60000});
    await page.waitForTimeout(3000);
    assert(loads.length === 4, 'the Reload button led to ' + (loads.length - 2) + ' loads, not 2');
    await context.close();
  }
  console.log('A module that fails once is retried once and the game starts; one that keeps failing ends on "Could not load · Reload" after one automatic retry.');
}, engine);
