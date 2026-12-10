// Serve two versions of the generated state schema from the packaged viewer.
import assert from 'node:assert/strict';
import {vehicleCatalog} from '../viewer/vehicle-catalog.mjs';
import {vehiclePage,withSite} from './check-timing-panel.mjs';

const [site] = process.argv.slice(2);
assert(site, 'Usage: node scripts/check-fleet-version.mjs SITE');

await withSite(site, async (browser,address) => {
  for (const mismatch of [false,true]) {
    const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 650, height: 420}});
    try {
      await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1',
        JSON.stringify({discoveryRelays: [], stunServers: []})));
      const url = new URL(vehiclePage(address,vehicleCatalog.hobie));
      url.searchParams.set('join','1');
      url.searchParams.set('room','version-check');
      url.searchParams.set('mpdebug','1');
      const pages = [await context.newPage(),await context.newPage()];
      let changedSchema = false;
      if (mismatch) {
        await pages[1].route(/\/fleet-state\.mjs(?:\?.*)?$/, async route => {
          const response = await route.fetch();
          const source = await response.text();
          const next = source.replace(/(export const stateVersion = )(\d+);/,
            (_, declaration, version) => declaration + (Number(version) + 1) + ';');
          assert.notEqual(next,source,'the second build changes its frame schema version');
          changedSchema = true;
          await route.fulfill({response,body: next});
        });
      }
      await Promise.all(pages.map(async page => {
        await page.goto(url.href);
        await page.waitForFunction(() => document.querySelector('#startupScreen').hidden &&
          Number(document.body.dataset.simTime) > 0 &&
          document.querySelector('#online').textContent.includes('2 online'),null,{timeout: 120000});
        if (mismatch) {
          const warning = page.locator('#fleetProtocolWarning');
          await warning.waitFor({timeout: 30000});
          assert.match(await warning.textContent(), /on a different version\. Reload to update\./);
          assert.equal(await page.evaluate(() => globalThis.oceanRemotePresentations.size),0);
        } else {
          await page.waitForFunction(() => globalThis.oceanRemotePresentations?.size === 1,null,{timeout: 30000});
          assert.equal(await page.locator('#fleetProtocolWarning').isVisible(),false);
        }
      }));
      assert.equal(changedSchema,mismatch);
      console.log(mismatch ? 'Both different-version clients warned without rendering remote state.'
        : 'Both matching-version clients rendered a peer without a warning.');
    } finally {
      await context.close();
    }
  }
});
