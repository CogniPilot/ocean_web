// Drive Apple's Safari against an extracted Pages artifact.
import assert from 'node:assert/strict';
import {checkSimulatorStartup, withStartupSite} from './simulator-startup.mjs';
import {withSafari} from './safari-webdriver.mjs';

const [directory, prefix, platform] = process.argv.slice(2);
assert(directory && prefix?.endsWith('/') && ['macos', 'ios'].includes(platform),
  'Usage: node scripts/check-safari-startup.mjs SITE PROJECT_PATH/ macos|ios');

const withSession = run => withSafari({platform, device: process.env.OCEAN_SAFARI_DEVICE}, async safari => {
  const agent = await safari.evaluate(() => navigator.userAgent);
  assert.match(agent, /Safari\//);
  if (platform === 'ios') assert.match(agent, /iPhone/);
  return run(safari);
});

await withStartupSite(directory, prefix, site => platform === 'ios'
  ? checkSimulatorStartup(site, undefined, withSession)
  : withSession(safari => checkSimulatorStartup(site, safari)));
