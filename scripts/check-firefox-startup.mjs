import assert from 'node:assert/strict';
import {firefox} from 'playwright';
import {checkSimulatorStartup, withStartupSite} from './simulator-startup.mjs';

const [directory, prefix] = process.argv.slice(2);
assert(directory && prefix?.endsWith('/'),
  'Usage: node scripts/check-firefox-startup.mjs SITE PROJECT_PATH/');

await withStartupSite(directory, prefix, async site => {
  // A display server is required for Firefox's WebGL context on Linux CI.
  const browser = await firefox.launch({headless: false, firefoxUserPrefs: {
    'media.volume_scale': '0.0',
    'webgl.force-enabled': true,
    'gfx.webrender.software': true,
  }});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    console.log('Firefox ' + browser.version());
    await checkSimulatorStartup(site, {
      navigate: url => page.goto(url, {waitUntil: 'domcontentloaded', timeout: 60000}),
      evaluate: fn => page.evaluate(fn),
      click: selector => page.locator(selector).click(),
    });
  } finally {
    await browser.close();
  }
});
