// ?mpdebug=1 must record each signaling and WebRTC step of a join, and leave the page untouched
// without it. Run as `node scripts/check-fleet-debug.mjs [engine]`.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {withFleetBrowser} from './check-fleet-stale-offer.mjs';

async function joinInPage(room) {
  const {joinFleetRoom} = await import('/fleet-room.mjs');
  const {fleetNetwork, fleetSignaling, fleetTurnLoader} = await import('/fleet-network.mjs');
  const network = fleetNetwork(), transport = await fleetSignaling(network);
  const turnConfig = await fleetTurnLoader(network).load?.();
  window.peers = new Set();
  window.fleet = joinFleetRoom(transport, {
    appId: 'ocean-fleet-ci', relayConfig: {urls: network.discoveryRelays, warnOnRelayFailure: false},
    rtcConfig: {iceServers: network.stunServers.map(urls => ({urls}))}, turnConfig,
  }, room);
  fleet.onPeerJoin = peer => peers.add(peer);
}

const engine = process.argv[2] ?? 'chromium';
const turnProvider = process.env.OCEAN_TEST_TURN_PROVIDER;
const useStun = engine === 'webkit' && !turnProvider;
await withFleetBrowser(engine, async open => {
  const room = 'debug-' + randomUUID().slice(0, 8);
  const quiet = await open();
  await quiet.evaluate(() => import('/fleet-network.mjs'));
  assert.deepEqual(await quiet.evaluate(() => [typeof oceanMultiplayerLog, document.querySelector('#multiplayerLog'),
    /native code/.test(String(RTCPeerConnection)), /native code/.test(String(WebSocket))]), ['undefined', null, true, true],
  'Without the switch nothing is logged or wrapped');
  await quiet.close();
  const firstEngine = useStun ? 'chromium' : engine;
  const pages = [await open('?mpdebug=1', firstEngine), await open('?mpdebug=1')];
  for (const page of pages) {
    await page.addInitScript(relayOnly => {
      globalThis.BroadcastChannel = undefined;
      if (relayOnly) {
        const Native = globalThis.RTCPeerConnection;
        globalThis.RTCPeerConnection = class extends Native {
          constructor(config) { super({...config, iceTransportPolicy: 'relay'}); }
        };
      }
    }, Boolean(turnProvider));
    await page.reload();
    await page.evaluate(joinInPage, room);
  }
  try {
    await Promise.all(pages.map(page => page.waitForFunction(() => peers.size === 1, null, {timeout: 30000})));
  } catch (error) {
    const traces = await Promise.all(pages.map(page => page.evaluate(() => oceanMultiplayerLog.slice(-25))));
    throw new Error(error.message + ' ' + JSON.stringify(traces), {cause: error});
  }
  for (const page of pages) {
    await page.waitForFunction(() => [/ connected via /, /connections prepared so far/].every(step => oceanMultiplayerLog.some(line => step.test(line))));
    const log = await page.evaluate(() => oceanMultiplayerLog.join('\n'));
    const route = turnProvider ? /pc\d+ connected via relay ↔ relay/ : /pc\d+ connected via \w+ ↔ \w+ \(\w+\)/;
    const signaling = new RegExp('signaling nostr · relays 127\\.0\\.0\\.1:\\d+ · STUN ' + (useStun ? '[1-9]\\d*' : '0'));
    for (const step of [signaling, /relay 127\.0\.0\.1:\d+ open/,
      /relay 127\.0\.0\.1:\d+ accepted the first event/, /room joined as \w{6}/, /connections prepared so far/,
      /pc\d+ local (offer|answer) · \d+ bytes · data channel/, /pc\d+ remote (offer|answer) · \d+ bytes · data channel/,
      /pc\d+ ICE connected/, route, /peer joined \w{6}/])
      assert.match(log, step);
    assert.doesNotMatch(log, /NO DATA CHANNEL|REJECTED|JOIN ERROR|ERROR|FAILED/, 'The join logs no failure');
    assert.doesNotMatch(log, /a=candidate|candidate:\d| typ \w+|ice-ufrag|ice-pwd|fingerprint/, 'No candidate address or session secret is logged');
    assert.equal(await page.evaluate(() => document.querySelector('#multiplayerLog pre').textContent.includes('peer joined')), true);
  }
  console.log('With ?mpdebug=1 in ' + engine + ', both pages logged relay verdicts, descriptions, ICE states and the route. ' +
    'Without it nothing was wrapped.');
}, {turnProvider, useStun});
