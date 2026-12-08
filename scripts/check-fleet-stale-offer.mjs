// A player who has waited longer than a pooled WebRTC offer lives must still connect to a newcomer.
// Chromium drops the data channel from an offer made after rolling back the first one, so a
// refreshed offer could never connect. Run as `node scripts/check-fleet-stale-offer.mjs [engine]`,
// or import expectJoinAfterStaleOffer into another harness.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

/** Longer than the 57.333 s lifetime of a pooled offer in viewer/vendor/trystero.mjs. */
export const staleOfferWaitMs = 60000;

// Runs in the page. `listed` joins through the server directory, as the server list does.
async function joinInPage({id, name, listed, host}) {
  const {joinFleetRoom} = await import('/fleet-room.mjs');
  const {namedRoomChannel, observeDirectory} = await import('/fleet-directory.mjs');
  const {fleetNetwork, fleetSignaling, fleetTurnLoader} = await import('/fleet-network.mjs');
  const network = fleetNetwork(), transport = await fleetSignaling(network);
  const directory = new AbortController();
  if (listed && host) {
    observeDirectory({signal: directory.signal, getFleet: () => ({id, name, count: 1}),
      onStatus: message => { window.directoryStatus = message; }});
  } else if (listed) {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('The hosted server never appeared in the directory')), 18000);
      observeDirectory({signal: directory.signal, onList: list => {
        if (list.some(room => room.id === id && room.name === name)) { clearTimeout(timeout); resolve(); }
      }});
    });
    directory.abort();
  }
  window.joinErrors = [];
  window.peers = new Set();
  window.fleet = joinFleetRoom(transport, {
    appId: 'ocean-fleet-ci', relayConfig: {urls: network.discoveryRelays, warnOnRelayFailure: false},
    rtcConfig: {iceServers: network.stunServers.map(urls => ({urls}))}, loadTurnServers: fleetTurnLoader(network).load,
  }, listed ? await namedRoomChannel(id) : id, {onJoinError({error}) { window.joinErrors.push(String(error)); }});
  fleet.onPeerJoin = peer => peers.add(peer);
  fleet.onPeerLeave = peer => peers.delete(peer);
  window.addEventListener('pagehide', () => { void fleet.leave(); }, {once: true});
}

// Runs in the page before its scripts. Keep failure diagnostics free of SDP and addresses.
function traceOffers({peerId, relayOnly}) {
  globalThis.BroadcastChannel = undefined;
  sessionStorage.setItem('ocean-web-peer-id', peerId);
  const Native = globalThis.RTCPeerConnection;
  globalThis.emptyDescriptions = [];
  globalThis.peerConnections = [];
  globalThis.RTCPeerConnection = class extends Native {
    constructor(config) {
      super(relayOnly ? {...config, iceTransportPolicy: 'relay'} : config);
      this.createdAt = performance.now();
      this.turnConfigured = config?.iceServers?.some(({urls}) => [].concat(urls).some(url => /^turns?:/.test(url))) ?? false;
      this.candidates = {};
      this.candidateErrors = [];
      this.addEventListener('icecandidate', ({candidate}) => {
        if (!candidate) return;
        const type = candidate.type ?? 'unknown';
        this.candidates[type] = (this.candidates[type] ?? 0) + 1;
      });
      this.addEventListener('icecandidateerror', ({errorCode}) => this.candidateErrors.push(errorCode));
      peerConnections.push(this);
    }
    async setLocalDescription(description) {
      const result = await super.setLocalDescription(description);
      const {type, sdp} = this.localDescription ?? {};
      if (type && type !== 'rollback' && !/^m=application/m.test(sdp)) emptyDescriptions.push(type + ' ' + sdp.length + ' bytes');
      return result;
    }
  };
}

/**
 * `open()` returns a new page in its own browser profile, on an origin that serves viewer/ and
 * whose saved network settings name a reachable signaling relay. Exercise the link and server
 * directory joins in separate sessions, each with one host that waits `waitMs` before a guest joins.
 */
export async function expectJoinAfterStaleOffer(open, {
  waitMs = staleOfferWaitMs, connectMs = 30000, guestEngine, relayOnly = false,
} = {}) {
  const paths = [
    {label: 'link', listed: false, id: 'stale-' + randomUUID().slice(0, 8)},
    {label: 'server list', listed: true, id: 'fleet-o-' + randomUUID().replaceAll('-', ''), name: 'Stale offer'},
  ];
  const seconds = {};
  for (const {label, ...room} of paths) {
    const host = await open();
    let guest;
    try {
      // If both sides start an offer, Trystero gives precedence to the lower ID.
      await host.addInitScript(traceOffers, {peerId: 'a'.repeat(20), relayOnly});
      await host.reload();
      await host.evaluate(joinInPage, {...room, host: true});
      if (room.listed) await host.waitForFunction(() => window.directoryStatus === 'A discovery relay accepted this server listing.');
      await host.waitForFunction(() => peerConnections.some(pc => pc.localDescription?.type === 'offer'));
      const warmThrough = await host.evaluate(() => performance.now());
      await new Promise(resolve => setTimeout(resolve, waitMs));

      guest = await open('', guestEngine);
      await guest.addInitScript(traceOffers, {peerId: 'z'.repeat(20), relayOnly});
      await guest.reload();
      const started = Date.now();
      await guest.evaluate(joinInPage, room);
      const pages = [host, guest];
      try {
        await Promise.all(pages.map(page => page.waitForFunction(() => peers.size === 1, null, {timeout: connectMs})));
      } catch {
        const [hostTrace, guestTrace] = await Promise.all(pages.map(page => page.evaluate(() => ({
          joinErrors: joinErrors.slice(0, 2), emptyDescriptions: emptyDescriptions.slice(0, 4),
          connections: peerConnections.length,
          ice: peerConnections.filter(pc => pc.turnConfigured || pc.connectionState !== 'closed' && pc.remoteDescription).slice(-4).map(pc => ({
            gathering: pc.iceGatheringState, ice: pc.iceConnectionState, peer: pc.connectionState,
            turn: pc.turnConfigured, candidates: pc.candidates, candidateErrors: pc.candidateErrors,
          })),
        }))));
        assert.fail('After the host waited ' + waitMs / 1000 + ' s, the ' + label + ' guest did not connect within ' +
          connectMs / 1000 + ' s. Host: ' + JSON.stringify(hostTrace) + ' Guest: ' + JSON.stringify(guestTrace));
      }
      seconds[label] = (Date.now() - started) / 1000;
      for (const page of pages)
        assert.deepEqual(await page.evaluate(() => emptyDescriptions), [], 'Every local description carries the data channel');
      const reusedOffer = await host.evaluate(warmThrough => peerConnections.some(pc => pc.connectionState === 'connected' &&
        pc.localDescription?.type === 'offer' && pc.createdAt <= warmThrough), warmThrough);
      assert.equal(reusedOffer, false, 'If the idle host offered, its offer should come from a fresh peer for the ' + label + ' join');
      if (relayOnly) for (const page of pages) {
        const usedTurn = await page.evaluate(() => peerConnections.some(pc => pc.connectionState === 'connected' && pc.turnConfigured));
        assert.equal(usedTurn, true, 'The ' + label + ' join should connect through TURN when direct candidates are disabled');
      }
    } finally {
      await Promise.all([host.close(), guest?.close()]);
    }
  }
  return seconds;
}

/**
 * Serve viewer/ with a local signaling relay, start `engine` and call `run(open)`. `open(query)`
 * returns a page in an independent browser process whose saved network settings name that relay.
 * Pass `open(query, peerEngine)` to test a different engine on one side of the same connection.
 * `run` also receives `{origin, settings}`: the server's origin and the network settings `open` stores.
 */
export async function withFleetBrowser(engine, run, {turnProvider, useStun = false} = {}) {
  const {default: playwright} = await import('playwright');
  const {attachSignalRelay} = await import('./fleet-signal-relay.mjs');
  const viewer = new URL('../viewer/', import.meta.url);
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><title>Fleet check</title>' + (turnProvider ?
        `<meta name="ocean-turn-endpoint" content="${origin}/ice">` : ''));
      return;
    }
    if (pathname === '/ice' && turnProvider) {
      try {
        const upstream = await fetch(turnProvider, {signal: AbortSignal.timeout(2000), headers: {Origin: 'http://localhost:43810'}});
        const body = await upstream.text();
        response.writeHead(upstream.status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
        response.end(body);
      } catch { response.writeHead(502).end(); }
      return;
    }
    try {
      const target = new URL('.' + pathname, viewer);
      if (!target.href.startsWith(viewer.href)) throw Error('Outside viewer/');
      const file = await readFile(fileURLToPath(target));
      response.setHeader('Content-Type', 'text/javascript');
      response.end(file);
    } catch { response.writeHead(404).end(); }
  });
  const relay = attachSignalRelay(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const settings = JSON.stringify({discoveryRelays: ['ws://127.0.0.1:' + server.address().port + '/signal'],
    ...(useStun ? {} : {stunServers: []}),
  });
  const browsers = [];
  try {
    const open = async (query = '', peerEngine = engine) => {
      const browser = await playwright[peerEngine].launch({
        executablePath: peerEngine === 'chromium' ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE : undefined,
        ...(peerEngine === 'chromium' ? {args: ['--disable-features=WebRtcHideLocalIpsWithMdns']} : {}),
        ...(peerEngine === 'firefox' ? {firefoxUserPrefs: {'media.peerconnection.ice.obfuscate_host_addresses': false}} : {}),
      });
      browsers.push(browser);
      const page = await browser.newPage();
      await page.addInitScript(settings => localStorage.setItem('ocean-web-network-v1', settings), settings);
      const pageOrigin = useStun && peerEngine === 'webkit' ? origin.replace('127.0.0.1', 'localhost') : origin;
      await page.goto(pageOrigin + '/' + query);
      return page;
    };
    // A peer outside Playwright (Safari over WebDriver) opens `origin` and stores `settings` itself.
    return await run(open, {origin, settings});
  } finally {
    await Promise.all(browsers.map(browser => browser.close()));
    for (const socket of relay.clients) socket.terminate();
    relay.close(); server.close();
  }
}

async function main() {
  const engine = process.argv[2] ?? 'chromium';
  const turnProvider = process.env.OCEAN_TEST_TURN_PROVIDER;
  // Match the WebKit interoperability smoke: a desktop Chromium host, a WebKit guest,
  // separate origins, and the game's default STUN list.
  const useStun = engine === 'webkit' && !turnProvider;
  const hostEngine = useStun ? 'chromium' : engine;
  const seconds = await withFleetBrowser(hostEngine, open => expectJoinAfterStaleOffer(open, {
    guestEngine: engine, relayOnly: Boolean(turnProvider),
  }), {turnProvider, useStun});
  console.log('After a ' + staleOfferWaitMs / 1000 + ' s wait in ' + hostEngine + ', a ' + engine + ' guest joined' +
    (turnProvider ? ' via TURN' : '') + ' by link in ' + seconds.link.toFixed(1) + ' s and from the server list in ' +
    seconds['server list'].toFixed(1) + ' s.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch(error => { console.error(error); process.exitCode = 1; });
