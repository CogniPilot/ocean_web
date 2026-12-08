// An iPhone (the iOS simulator's Safari, over WebDriver) plays against a desktop Chromium through the local signaling
// relay. Run on macOS with OCEAN_SAFARI_DEVICE set to a booted iPhone simulator's UDID:
// `node scripts/check-fleet-iphone.mjs`. With OCEAN_TEST_TURN_PROVIDER set (a TURN credential endpoint), both sides
// also connect through TURN alone. On failure both multiplayer logs are printed and written to OCEAN_FLEET_LOG_DIR
// when it is set.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {withFleetBrowser} from './check-fleet-stale-offer.mjs';
import {withSafari} from './safari-webdriver.mjs';

// Runs in each page: join `room` with the game's own network settings, track peers and keep what arrives.
async function joinInPage(room) {
  const {joinFleetRoom} = await import('/fleet-room.mjs');
  const {fleetNetwork, fleetSignaling, fleetTurnLoader} = await import('/fleet-network.mjs');
  const network = fleetNetwork(), transport = await fleetSignaling(network);
  const turnConfig = await fleetTurnLoader(network).load?.();
  window.peers = new Set();
  window.received = [];
  window.fleet = joinFleetRoom(transport, {
    appId: 'ocean-fleet-ci', relayConfig: {urls: network.discoveryRelays, warnOnRelayFailure: false},
    rtcConfig: {iceServers: network.stunServers.map(urls => ({urls}))}, turnConfig,
  }, room);
  fleet.onPeerJoin = peer => peers.add(peer);
  fleet.onPeerLeave = peer => peers.delete(peer);
  window.ping = fleet.makeAction('ci-ping');
  ping.onMessage = data => received.push(data);
}

// Runs in a page before any fleet module loads: every peer connection may use TURN relay candidates only.
function relayOnly() {
  const Native = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = class extends Native {
    constructor(config) { super({...config, iceTransportPolicy: 'relay'}); }
  };
}

async function until(label, test, ms = 45000) {
  const deadline = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > deadline) throw Error(label + ' within ' + ms / 1000 + ' s');
    await delay(500);
  }
}

// Print both multiplayer logs, and write them to OCEAN_FLEET_LOG_DIR, while both pages are still open.
async function keepLogs(name, sides) {
  const directory = process.env.OCEAN_FLEET_LOG_DIR;
  if (directory) await mkdir(directory, {recursive: true});
  for (const [side, page] of Object.entries(sides)) {
    const lines = await page.evaluate(() => globalThis.oceanMultiplayerLog ?? [])
      .catch(error => ['(log unavailable: ' + error.message + ')']);
    console.error('--- ' + name + ' · ' + side + ' multiplayer log ---\n' + lines.join('\n'));
    if (directory) await writeFile(join(directory, name + '-' + side + '.log'), lines.join('\n') + '\n');
  }
}

// One room, one desktop and the iPhone: `run({desktop, iphone, open, join})` where `join(page)` loads the game's
// settings (the iPhone stores them itself) and joins the room.
async function playCase(name, iphone, run, {turnProvider} = {}) {
  // useStun keeps the game's default STUN list, as the desktop WebKit check does: WebKit offers no usable host
  // candidate on loopback.
  await withFleetBrowser('chromium', async (open, {origin, settings}) => {
    const room = name + '-' + randomUUID().slice(0, 8);
    const desktop = await open('?mpdebug=1');
    const sides = {desktop, iphone};
    const openIphone = async () => {
      await iphone.navigate(origin + '/');
      await iphone.evaluate(value => localStorage.setItem('ocean-web-network-v1', value), settings);
      await iphone.navigate(origin + '/?mpdebug=1');
      if (turnProvider) await iphone.evaluate(relayOnly);
    };
    if (turnProvider) await desktop.evaluate(relayOnly);
    try {
      await run({desktop, iphone, openIphone, join: page => page.evaluate(joinInPage, room)});
      console.log(name + ': passed');
    } catch (error) {
      await keepLogs(name, sides);
      throw error;
    }
  }, {turnProvider, useStun: true});
}

const both = (desktop, iphone, test) => async () => await test(iphone) && await test(desktop);

// Each side sends one message tagged `tag` and must receive the other's.
async function exchange(desktop, iphone, tag) {
  await desktop.evaluate(tag => ping.send({from: 'desktop', tag}), tag);
  await iphone.evaluate(tag => ping.send({from: 'iphone', tag}), tag);
  await until('Data tagged ' + tag + ' did not cross both ways', async () =>
    await iphone.evaluate(tag => received.some(data => data.from === 'desktop' && data.tag === tag), tag) &&
    await desktop.evaluate(tag => received.some(data => data.from === 'iphone' && data.tag === tag), tag));
}

async function iphoneLog(iphone, steps, route) {
  const log = (await iphone.evaluate(() => oceanMultiplayerLog)).join('\n');
  for (const step of [/room joined as \w{6}/, /pc\d+ ICE connected/, route, /peer joined \w{6}/, ...steps])
    assert.match(log, step);
  assert.doesNotMatch(log, /NO DATA CHANNEL|REJECTED|JOIN ERROR|FAILED/, 'The iPhone join logs no failure');
  return log.match(/connected via [^\n]+/)[0];
}

const turnProvider = process.env.OCEAN_TEST_TURN_PROVIDER;
await withSafari({platform: 'ios', device: process.env.OCEAN_SAFARI_DEVICE}, async iphone => {
  // 1. Direct: both join at once, connect and exchange data.
  await playCase('direct', iphone, async ({desktop, openIphone, join}) => {
    await openIphone();
    assert.match(await iphone.evaluate(() => navigator.userAgent), /iPhone/, 'The second peer is the iPhone simulator');
    await join(desktop);
    await join(iphone);
    await until('The iPhone and the desktop did not see each other', both(desktop, iphone, page => page.evaluate(() => peers.size === 1)));
    await exchange(desktop, iphone, 'direct');
    console.log('iPhone route · ' + await iphoneLog(iphone, [], /pc\d+ connected via \w+ ↔ \w+ \(\w+\)/));
  });

  // 2. TURN only: relay candidates on both sides, so the connection exists only through the TURN server.
  if (turnProvider) await playCase('turn', iphone, async ({desktop, openIphone, join}) => {
    await openIphone();
    await join(desktop);
    await join(iphone);
    await until('The iPhone and the desktop did not connect through TURN', both(desktop, iphone, page => page.evaluate(() => peers.size === 1)));
    await exchange(desktop, iphone, 'turn');
    // The debug log names the configuration the game passed, before relayOnly adds its policy, so the route is the
    // proof: relay candidates on both ends, on both sides.
    console.log('iPhone route · ' + await iphoneLog(iphone, [], /pc\d+ connected via relay ↔ relay/));
    assert.match((await desktop.evaluate(() => oceanMultiplayerLog)).join('\n'), /pc\d+ connected via relay ↔ relay/,
      'The desktop connected through TURN');
  }, {turnProvider});
  else console.log('turn: skipped (OCEAN_TEST_TURN_PROVIDER is not set)');

  // 3. Late join, then 4. refresh: the desktop is alone in the room for a while before the iPhone arrives; then the
  // iPhone reloads and joins again, and the desktop must end with exactly one iPhone peer, the new one.
  await playCase('late-join-refresh', iphone, async ({desktop, openIphone, join}) => {
    await join(desktop);
    await delay(12000);
    await openIphone();
    await join(iphone);
    await until('The late iPhone and the desktop did not see each other', both(desktop, iphone, page => page.evaluate(() => peers.size === 1)));
    await exchange(desktop, iphone, 'late');
    const [before] = await desktop.evaluate(() => [...peers]);
    await openIphone();
    await join(iphone);
    await until('After the iPhone reloaded, the desktop did not hold exactly its new peer',
      () => desktop.evaluate(before => peers.size === 1 && !peers.has(before), before));
    await until('The reloaded iPhone did not see the desktop', () => iphone.evaluate(() => peers.size === 1));
    await exchange(desktop, iphone, 'refresh');
    console.log('late join and refresh: the desktop sees one iPhone peer after the reload, and data crosses both ways');
  });
  console.log('An iPhone simulator Safari played against a desktop Chromium: direct' + (turnProvider ? ', TURN only' : '') +
    ', late join and refresh.');
});
