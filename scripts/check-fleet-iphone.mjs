// An iPhone (the iOS simulator's Safari, over WebDriver) and a desktop Chromium join one room through the local
// signaling relay, connect over WebRTC and exchange data both ways. Run on macOS with OCEAN_SAFARI_DEVICE set to a
// booted iPhone simulator's UDID: `node scripts/check-fleet-iphone.mjs`. On failure both multiplayer logs are
// printed and written to OCEAN_FLEET_LOG_DIR when it is set.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {withFleetBrowser} from './check-fleet-stale-offer.mjs';
import {withSafari} from './safari-webdriver.mjs';

// Runs in each page: join `room` with the game's own network settings, count peers and keep what arrives.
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

// Print both multiplayer logs, and write them to OCEAN_FLEET_LOG_DIR when it is set, while both pages are open.
async function keepLogs(sides) {
  const directory = process.env.OCEAN_FLEET_LOG_DIR;
  if (directory) await mkdir(directory, {recursive: true});
  for (const [name, read] of Object.entries(sides)) {
    const lines = await read().catch(error => ['(log unavailable: ' + error.message + ')']);
    console.error('--- ' + name + ' multiplayer log ---\n' + lines.join('\n'));
    if (directory) await writeFile(join(directory, name + '.log'), lines.join('\n') + '\n');
  }
}

// useStun keeps the game's default STUN list, as the desktop WebKit check does: WebKit offers no usable host
// candidate on loopback.
await withFleetBrowser('chromium', (open, {origin, settings}) =>
  withSafari({platform: 'ios', device: process.env.OCEAN_SAFARI_DEVICE}, async iphone => {
    const sides = {};
    try {
      const room = 'iphone-' + randomUUID().slice(0, 8);
      const desktop = await open('?mpdebug=1');
      sides.desktop = () => desktop.evaluate(() => globalThis.oceanMultiplayerLog ?? []);
      sides.iphone = () => iphone.evaluate(() => globalThis.oceanMultiplayerLog ?? []);
      // Store the same network settings the desktop page has, then load the page that reads them.
      await iphone.navigate(origin + '/');
      await iphone.evaluate(value => localStorage.setItem('ocean-web-network-v1', value), settings);
      await iphone.navigate(origin + '/?mpdebug=1');
      assert.match(await iphone.evaluate(() => navigator.userAgent), /iPhone/, 'The second peer is the iPhone simulator');
      await desktop.evaluate(joinInPage, room);
      await iphone.evaluate(joinInPage, room);

      const deadline = Date.now() + 45000;
      while (!(await iphone.evaluate(() => peers.size === 1) && await desktop.evaluate(() => peers.size === 1))) {
        if (Date.now() > deadline) throw Error('The iPhone and the desktop did not see each other within 45 s');
        await delay(500);
      }
      await desktop.evaluate(() => ping.send({from: 'desktop'}));
      await iphone.evaluate(() => ping.send({from: 'iphone'}));
      while (!(await iphone.evaluate(() => received.some(data => data.from === 'desktop')) &&
        await desktop.evaluate(() => received.some(data => data.from === 'iphone')))) {
        if (Date.now() > deadline) throw Error('Data did not cross between the iPhone and the desktop within 45 s');
        await delay(500);
      }
      const log = (await sides.iphone()).join('\n');
      for (const step of [/room joined as \w{6}/, /pc\d+ ICE connected/, /pc\d+ connected via \w+ ↔ \w+ \(\w+\)/, /peer joined \w{6}/])
        assert.match(log, step);
      assert.doesNotMatch(log, /NO DATA CHANNEL|REJECTED|JOIN ERROR|FAILED/, 'The iPhone join logs no failure');
      console.log('iPhone route · ' + log.match(/connected via [^\n]+/)[0]);
      console.log('An iPhone simulator Safari and a desktop Chromium joined one room and exchanged data both ways.');
    } catch (error) {
      await keepLogs(sides);
      throw error;
    }
  }), {useStun: true});
