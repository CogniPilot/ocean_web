// Changing from the automatic course to an explicit course replaces the race
// runtime in place. Both documents and the elected host must survive.
import assert from 'node:assert/strict';
import {vehicleCatalog} from '../viewer/vehicle-catalog.mjs';
import {vehiclePage,withSite} from './check-timing-panel.mjs';

const [site] = process.argv.slice(2);
assert(site, 'Usage: node scripts/check-fleet-course-host.mjs SITE');

const state = page => page.evaluate(() => ({
  origin: performance.timeOrigin,
  online: document.querySelector('#online').textContent,
}));

await withSite(site, async (browser, address) => {
  const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 650, height: 420}});
  try {
    await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1',
      JSON.stringify({discoveryRelays: [], stunServers: []})));
    const url = new URL(vehiclePage(address, vehicleCatalog.hobie));
    url.searchParams.set('join', '1');
    url.searchParams.set('room', 'course-host-check');
    const pages = [await context.newPage(), await context.newPage()];
    await Promise.all(pages.map(async page => {
      await page.goto(url.href);
      await page.waitForFunction(() => document.querySelector('#startupScreen').hidden &&
        Number(document.body.dataset.simTime) > 0 && document.querySelector('#online').textContent.includes('2 online'),
        null, {timeout: 120000});
    }));
    const before = await Promise.all(pages.map(state));
    const hosts = before.map(snapshot => snapshot.online.includes(' · Host'));
    assert.equal(hosts.filter(Boolean).length, 1);
    await Promise.all(pages.map(page => page.evaluate(() => {
      globalThis.courseRuntimeReplaced = false;
      const observer = new MutationObserver(() => {
        if (document.body.dataset.runtime) return;
        globalThis.courseRuntimeReplaced = true;
        observer.disconnect();
      });
      observer.observe(document.body, {attributes: true, attributeFilter: ['data-runtime']});
    })));
    const host = pages[hosts.indexOf(true)];
    await host.locator('#openRaceCourse').evaluate(button => button.click());
    await host.locator('#raceCourseExample').selectOption('windwardLeeward');
    await host.locator('#applyRaceCourse').click();
    await Promise.all(pages.map(page => page.waitForFunction(() => globalThis.courseRuntimeReplaced &&
      document.querySelector('#startupScreen').hidden && Number(document.body.dataset.simTime) > 0,
      null, {timeout: 120000})));
    const after = await Promise.all(pages.map(state));
    assert.deepEqual(after.map(snapshot => snapshot.origin), before.map(snapshot => snapshot.origin));
    assert.deepEqual(after.map(snapshot => snapshot.online.includes(' · Host')), hosts);
    assert(after.every(snapshot => snapshot.online.includes('2 online')));
    console.log('The explicit course started in both existing documents with the same host.');
  } finally {
    await context.close();
  }
});
