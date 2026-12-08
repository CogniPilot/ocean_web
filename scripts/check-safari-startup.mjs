// Drive Apple's Safari against an extracted Pages artifact.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {checkSimulatorStartup, withStartupSite} from './simulator-startup.mjs';

const [directory, prefix, platform] = process.argv.slice(2);
assert(directory && prefix?.endsWith('/') && ['macos', 'ios'].includes(platform),
  'Usage: node scripts/check-safari-startup.mjs SITE PROJECT_PATH/ macos|ios');
const device = process.env.OCEAN_SAFARI_DEVICE;
assert(platform !== 'ios' || device, 'Set OCEAN_SAFARI_DEVICE to the iPhone simulator UDID');
const driverURL = 'http://127.0.0.1:4444';
const elementKey = 'element-6066-11e4-a52e-4f735466cecf';

async function request(method, path, body) {
  const response = await fetch(driverURL + path, {
    method,
    ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}),
    signal: AbortSignal.timeout(90000),
  });
  const {value} = await response.json();
  if (!response.ok) throw Error(method + ' ' + path + ' · ' + (value?.message || response.status));
  return value;
}

async function waitForDriver(driver) {
  for (let i = 0; i < 60; i++) {
    if (driver.exitCode !== null || driver.signalCode) throw Error('safaridriver exited before accepting a session');
    try {
      if ((await request('GET', '/status')).ready) return;
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
    }
    await delay(500);
  }
  throw Error('safaridriver did not become ready');
}

await withStartupSite(directory, prefix, async site => {
  const driver = spawn('/usr/bin/safaridriver', ['-p', '4444'], {stdio: 'inherit'});
  let session;
  try {
    await once(driver, 'spawn');
    await waitForDriver(driver);
    const newSession = () => request('POST', '/session', {
      capabilities: {alwaysMatch: {
        browserName: 'safari',
        ...(platform === 'ios' ? {platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': device} : {}),
      }},
    });
    // The iPhone simulator's Safari is sometimes not ready to attach: safaridriver times out waiting for its
    // RWIApplication. Only that timeout, only on iOS, is tried once more.
    const {sessionId, capabilities} = await newSession().catch(error => {
      if (platform !== 'ios' || !/timed out/.test(error.message) || !/waiting for its RWIApplication/.test(error.message)) {
        throw error;
      }
      console.error('Retrying the Safari session · ' + error.message);
      return newSession();
    });
    assert(sessionId, 'Safari did not return a session ID');
    session = '/session/' + sessionId;
    console.log('Safari ' + capabilities.browserVersion + ' on ' + capabilities.platformName);
    await checkSimulatorStartup(site, {
      navigate: url => request('POST', session + '/url', {url}),
      evaluate: fn => request('POST', session + '/execute/sync', {args: [], script: 'return (' + fn + ')();'}),
      async freshPage() {
        // Open a new window, close the previous one, and continue in the new one.
        const previous = await request('GET', session + '/window');
        const {handle} = await request('POST', session + '/window/new', {type: 'tab'});
        await request('DELETE', session + '/window');
        await request('POST', session + '/window', {handle});
        if (handle === previous) throw Error('Safari reused the window it was asked to replace');
      },
      async click(selector) {
        const button = await request('POST', session + '/element', {using: 'css selector', value: selector});
        if (platform !== 'ios') {
          await request('POST', session + '/element/' + button[elementKey] + '/click', {});
          return;
        }
        // On the iPhone simulator the element-click command reaches no page event at all (no pointer, touch or
        // click), so tap as a finger does: a touch pointer pressed and released at the element's centre.
        try {
          await request('POST', session + '/actions', {actions: [{
            type: 'pointer', id: 'finger', parameters: {pointerType: 'touch'},
            actions: [
              {type: 'pointerMove', duration: 0, origin: {[elementKey]: button[elementKey]}, x: 0, y: 0},
              {type: 'pointerDown', button: 0},
              {type: 'pause', duration: 80},
              {type: 'pointerUp', button: 0},
            ],
          }]});
        } finally {
          // Release the touch even if the tap failed, without hiding the tap's own error.
          await request('DELETE', session + '/actions').catch(error => console.error('Releasing the tap failed · ' + error.message));
        }
      },
    });
    const agent = await request('POST', session + '/execute/sync', {args: [], script: 'return navigator.userAgent;'});
    assert.match(agent, /Safari\//);
    if (platform === 'ios') assert.match(agent, /iPhone/);
  } finally {
    try {
      if (session) await request('DELETE', session);
    } finally {
      driver.kill();
    }
  }
});
