// Drive Apple's Safari (desktop, or the iPhone simulator's) through safaridriver's WebDriver endpoint.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

const driverURL = 'http://127.0.0.1:4444';
const elementKey = 'element-6066-11e4-a52e-4f735466cecf';

async function request(method, path, body) {
  let response;
  try {
    response = await fetch(driverURL + path, {
      method,
      ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}),
      signal: AbortSignal.timeout(90000),
    });
  } catch (error) {
    throw Error(method + ' ' + path + ' · ' + error.message, {cause: error.cause ?? error});
  }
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

/**
 * Start safaridriver, open one Safari session on `platform` ('macos' or 'ios'; iOS needs the simulator's `device`
 * UDID) and call `run(safari)`. `safari` navigates, evaluates a function in the page (with JSON arguments; a returned
 * promise is awaited), opens a fresh window, and taps or clicks an element.
 */
export async function withSafari({platform, device}, run) {
  assert(['macos', 'ios'].includes(platform), 'Safari platform must be macos or ios');
  assert(platform !== 'ios' || device, 'Set OCEAN_SAFARI_DEVICE to the iPhone simulator UDID');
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
    return await run({
      navigate: url => request('POST', session + '/url', {url}),
      evaluate: (fn, ...args) => request('POST', session + '/execute/sync', {args, script: 'return (' + fn + ')(...arguments);'}),
      async freshPage() {
        // Open a new window, close the previous one, and continue in the new one.
        const previous = await request('GET', session + '/window');
        const {handle} = await request('POST', session + '/window/new', {type: 'tab'});
        if (handle === previous) throw Error('Safari reused the window it was asked to replace');
        // Close Window acts on the selected context. Select the old tab explicitly
        // because Safari can change the current window when creating a tab.
        await request('POST', session + '/window', {handle: previous});
        await request('DELETE', session + '/window');
        await request('POST', session + '/window', {handle});
        assert.equal(await request('GET', session + '/window'), handle, 'Safari did not select the new window');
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
  } finally {
    try {
      if (session) await request('DELETE', session);
    } finally {
      // A following session uses the same port. Wait for this driver to
      // release it before returning to the caller.
      if (driver.pid && driver.exitCode === null && driver.signalCode === null) {
        const exited = once(driver, 'exit');
        driver.kill();
        await exited;
      }
    }
  }
}
