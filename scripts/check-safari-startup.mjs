// Drive Apple's Safari against an extracted Pages artifact.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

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

async function waitForPage(session, label, predicate) {
  const deadline = Date.now() + 120000;
  let page;
  do {
    page = await request('POST', session + '/execute/sync', {args: [], script: `return {
      url: location.href,
      picker: Boolean(document.querySelector('#vehiclePicker[open]')),
      loading: document.querySelector('#startupScreen')?.hidden === false,
      title: document.querySelector('#startupTitle')?.textContent,
      status: document.querySelector('#startupStatus')?.textContent,
      runtime: document.body?.dataset.runtime,
      time: Number(document.body?.dataset.simTime) || 0,
      agent: navigator.userAgent
    };`});
    if (page.title?.includes('Unable to start')) break;
    if (predicate(page)) return page;
    await delay(500);
  } while (Date.now() < deadline);
  throw Error(label + ' · ' + JSON.stringify(page));
}

const server = spawn(process.execPath, [
  fileURLToPath(new URL('./serve-viewer.mjs', import.meta.url)), directory, '0',
], {stdio: ['ignore', 'pipe', 'inherit']});
const lines = createInterface({input: server.stdout});
const driver = spawn('/usr/bin/safaridriver', ['-p', '4444'], {stdio: 'inherit'});
let session;
try {
  const [[line]] = await Promise.all([once(lines, 'line'), once(driver, 'spawn')]);
  const site = new URL(prefix, line.match(/http:\/\/127\.0\.0\.1:\d+/)[0] + '/');
  await waitForDriver(driver);
  const {sessionId, capabilities} = await request('POST', '/session', {
    capabilities: {alwaysMatch: {
      browserName: 'safari',
      ...(platform === 'ios' ? {platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': device} : {}),
    }},
  });
  assert(sessionId, 'Safari did not return a session ID');
  session = '/session/' + sessionId;
  console.log('Safari ' + capabilities.browserVersion + ' on ' + capabilities.platformName);
  // Set audio preferences on the site origin before a trusted Start click.
  await request('POST', session + '/url', {url: new URL('favicon.svg', site).href});
  await request('POST', session + '/execute/sync', {args: [], script: `
    localStorage.setItem('ocean_web.audioMuted', 'on');
    localStorage.setItem('ocean_web.effectsVolume', '0');
    localStorage.setItem('ocean_web.musicVolume', '0');
  `});
  const vehicles = [
    ['Hobie 16', '?menu=1&quality=fast', 'sailing'],
    ['RDD2', '?control=drone&quality=fast', 'flight'],
    ['Piccard', '?control=sub&quality=fast', 'submarine'],
    ['MicroDuck', '?control=microduck&quality=fast', 'habitat'],
  ];
  for (const [label, query, runtime] of vehicles) {
    await request('POST', session + '/url', {url: new URL(query, site).href});
    if (runtime === 'sailing') {
      await waitForPage(session, 'Opening dialog did not appear', page => page.picker);
      const button = await request('POST', session + '/element', {using: 'css selector', value: '#launchFleet'});
      await request('POST', session + '/element/' + button[elementKey] + '/click', {});
    }
    const page = await waitForPage(session, label + ' did not start', page =>
      !page.picker && !page.loading && page.runtime === runtime && page.time >= .5);
    assert.match(page.agent, /Safari\//);
    if (platform === 'ios') assert.match(page.agent, /iPhone/);
    console.log(label + ' started and advanced to ' + page.time.toFixed(2) + ' s');
  }
} finally {
  try {
    if (session) await request('DELETE', session);
  } finally {
    driver.kill();
    lines.close();
    server.kill();
  }
}
