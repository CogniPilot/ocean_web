// When a module fails to load at startup (a phone moving between Wi-Fi and cellular, a lossy link), the game reloads
// once by itself, and only once: a load that keeps failing ends on 'Could not load · Reload', never in a loop.
// - one failed load of a module the game imports: one automatic reload, then the game starts, and the guard is cleared;
// - the same while the page's own address is unreachable for 3 s: the game waits for it, so the reload never lands on the
//   browser's error page;
// - the same while the page's address takes requests and never answers: no reload, and within 25 s the message and button;
// - a module that never loads: one automatic reload, then the message and the button, and no further reloads;
// - the button reloads, and the failure is in the console each time.
// Run as `node scripts/check-startup-retry.mjs [chromium] [site directory]`.
import assert from 'node:assert/strict';
import {withSite} from './check-timing-panel.mjs';

const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2);
const failing = '**/fleet-directory.mjs*';

await withSite(directory, async (browser, site) => {
  async function visit(failures, downMs = 0, stallHead = false) {
    const context = await browser.newContext();
    const page = await context.newPage(), loads = [], errors = [];
    let left = failures, downUntil = 0;
    await page.route(failing, route => {
      if (left-- <= 0) return route.continue();
      // downMs: the page's own address stays unreachable for a while after the failure, as during a network change.
      if (downMs) downUntil = Date.now() + downMs;
      return route.abort('internetdisconnected');
    });
    if (downMs) await page.route('**/index.html*', route => Date.now() < downUntil ? route.abort('internetdisconnected') : route.continue());
    // stallHead: the page's address takes the request and never answers it.
    if (stallHead) await page.route('**/index.html*', route => route.request().method() === 'HEAD' ? new Promise(() => {}) : route.continue());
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
  // The network is still changing when the module fails: the page's address answers again only after 3 s. The game
  // waits for it and reloads once, instead of reloading onto the browser's error page.
  {
    const {context, page, loads, errors} = await visit(1, 3000);
    const errorPage = new Promise(resolve => page.on('framenavigated', frame => {
      if (frame === page.mainFrame() && /^(chrome-error:|about:neterror)/.test(frame.url())) resolve('the browser error page');
    }));
    const started = page.waitForFunction(() => document.body.dataset.runtime, null, {timeout: 240000}).then(() => 'the game');
    assert.equal(await Promise.race([errorPage, started]), 'the game', 'after the failure the page showed the browser error page');
    assert.equal(loads.length, 2, 'expected one automatic reload, saw ' + (loads.length - 1));
    assert.deepEqual(errors, ['Startup: could not load sailing-live.mjs; reloading once']);
    await context.close();
  }
  // The address takes every request and never answers: the game gives up within its budget and offers the button,
  // without reloading.
  {
    const {context, page, loads, errors} = await visit(1, 0, true);
    const started = Date.now();
    await page.waitForFunction(() => document.getElementById('startupStatus')?.textContent === 'Could not load · Reload', null, {timeout: 30000});
    const seconds = (Date.now() - started) / 1000;
    assert(seconds < 25, 'the message took ' + seconds.toFixed(1) + ' s');
    assert.equal(loads.length, 1, 'a stalled address still reloaded the page');
    assert.equal(await page.evaluate(() => document.getElementById('startupRetry').hidden), false, 'no Reload button');
    assert.deepEqual(errors, ['Startup: could not load sailing-live.mjs; reloading once']);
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
