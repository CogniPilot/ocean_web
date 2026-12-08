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
    const route = turnProvider ? /pc\d+ connected via relay ↔ relay \(\w+ · TURN over (udp|tcp|tls)\)/ : /pc\d+ connected via \w+ ↔ \w+ \(\w+\)/;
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
  // Text the page did not write is logged without addresses, candidate lines or session secrets.
  const withheld = '(withheld)';
  const rows = [
    ['Failed to parse SessionDescription. a=candidate:2 1 udp 1 2001:db8::77 5 typ Expect at least 8 fields.', 'Failed to parse SessionDescription. ' + withheld],
    ['error at candidate:842163049 1 udp 1677729535 198.51.100.4 3478 typ srflx', 'error at ' + withheld],
    ['rate-limited: too many events from 203.0.113.77, slow down', 'rate-limited: too many events from ' + withheld + ', slow down'],
    ['blocked: [2001:db8::1]:443 is not allowed', 'blocked: [' + withheld + ']:443 is not allowed'],
    ['invalid: fe80::1ff:fe23:4567:890a sent a bad event', 'invalid: ' + withheld + ' sent a bad event'],
    ['Failed to resolve 3f8c2a1e-9b7d-4c1a-8f6e-0a1b2c3d4e5f.local', 'Failed to resolve ' + withheld],
    ['a=ice-pwd:asd88fgpdd777uzjYhagZg', withheld],
    ['a=fingerprint:sha-256 AB:CD:EF:01', withheld],
    ['restricted: version 1.2.3 of the relay requires auth', 'restricted: version 1.2.3 of the relay requires auth'],
    ['x'.repeat(400), 'x'.repeat(160)],
    // An address is withheld whatever stands against it. A label ending in a hexadecimal digit
    // loses that ending, because it cannot be told from the address's first group.
    ['from:2001:db8::77 rejected', 'from:' + withheld + ' rejected'],
    ['ip:2001:db8::1', 'ip:' + withheld],
    ['remote:2001:db8::77 refused', 'remot' + withheld + ' refused'],
    ['ipv6:2001:db8::1', 'ipv' + withheld],
    ['peer2001:db8::77x', 'peer' + withheld + 'x'],
    ['::ffff:192.0.2.1', withheld + withheld],
    ['from:198.51.100.4', 'from:' + withheld],
    ['host198.51.100.4x', 'host' + withheld + 'x'],
    ['no route to printer.office.local.', 'no route to ' + withheld],
    ['error:bad:feed at relay.example:443, localhost', 'error:bad:feed at relay.example:443, localhost'],
  ];
  // Text as long as the log reads from a relay, in the shapes that would be slow to search carelessly.
  const long = ['a', ':', 'a.', '1.'].map(part => part.repeat(65536 / part.length)).concat('a:' + 'b'.repeat(65534));
  const {texts, lengths, ms} = await pages[0].evaluate(async ({inputs, long}) => {
    const {mpText} = await import('/fleet-debug.mjs');
    const texts = inputs.map(mpText), started = performance.now();
    return {texts, lengths: long.map(text => mpText(text).length), ms: performance.now() - started};
  }, {inputs: rows.map(row => row[0]), long});
  assert.deepEqual(texts, rows.map(row => row[1]));
  assert.deepEqual(lengths, [160, 10, 160, 160, 160], 'Long text is cut to 160 characters');
  assert(ms < 2000, 'Five texts of 65536 characters are searched in ' + ms.toFixed(0) + ' ms, not seconds');
  // A description that the browser refuses. Its error can quote the candidate line it could not
  // parse, with the address in it. The last line is there so that every engine refuses it.
  const refused = await pages[0].evaluate(async () => {
    const offerer = new RTCPeerConnection();
    offerer.createDataChannel('probe');
    const sdp = (await offerer.createOffer()).sdp +
      'a=candidate:1 1 udp 2113937151 203.0.113.77 54321 typ host generation 0 MALFORMED\r\n' +
      'a=candidate:2 1 udp 1 2001:db8::77 5 typ\r\nm=\r\n';
    const error = await new RTCPeerConnection().setRemoteDescription({type: 'offer', sdp}).then(() => null, String);
    return {error, lines: oceanMultiplayerLog.filter(line => line.includes('REFUSED:'))};
  });
  assert(refused.error, 'The browser refuses a description with a malformed candidate line');
  assert.equal(refused.lines.length, 1, 'The refusal is logged once');
  assert.match(refused.lines[0], /REFUSED: \w/);
  assert.doesNotMatch(refused.lines[0], /203\.0\.113\.77|2001:db8|a=candidate|candidate:/, 'The refusal is logged without the candidate line or its address');
  console.log('With ?mpdebug=1 in ' + engine + ', both pages logged relay verdicts, descriptions, ICE states and the route, ' +
    'and a refused description was logged without its address. Without it nothing was wrapped.');
}, {turnProvider, useStun});
