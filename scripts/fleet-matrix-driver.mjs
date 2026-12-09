// One client of the multiplayer network matrix. It opens a browser on the
// signal service, joins a room through the production fleet modules, sends a
// pose every 100 ms and records each peer's freshest pose age and the route of
// each live connection. It writes one JSON event per line to --log and reads
// commands (one per line: leave, join, stop) from --commands; the orchestrator
// uses only those two files, so the client needs no control network that
// WebRTC could use as a shortcut.
//
//   node scripts/fleet-matrix-driver.mjs --spec SPEC.json
//
// SPEC: {engine, base, relay, room, password, name, host, stunServers,
//        turnProvider, seconds, log, commands, relayOnly, debug, proxy, ui, serverName, webrtc, firefoxProfile}
//
// ui: join through the game's own multiplayer menu instead of the fleet modules: client 1 hosts
// serverName, the others pick it from the server list. Each status then records the lines the
// player reads (connection, launch, directory and listing), since what the game tells the player is
// part of the result. webrtc: 'off' disables WebRTC in the browser; 'proxied-only' applies the
// enterprise policy that forbids non-proxied UDP.
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import playwright from 'playwright';

const {values} = parseArgs({options: {spec: {type: 'string'}}});
const spec = JSON.parse(readFileSync(values.spec, 'utf8'));
const started = Date.now();
writeFileSync(spec.log, '');
const record = (event, data = {}) =>
  appendFileSync(spec.log, JSON.stringify({t: (Date.now() - started) / 1000, event, ...data}) + '\n');

const engine = playwright[spec.engine];
const executablePath = spec.engine === 'chromium' ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined : undefined;
// proxy: the browser's HTTP proxy, as a corporate gateway sets it. Chromium also trusts every certificate then,
// as a managed device trusts the gateway's own CA; that covers TURN over TLS, which the context's
// HTTPS setting does not reach.
const options = {
  executablePath,
  ...(spec.proxy ? {proxy: {server: spec.proxy}} : {}),
  ...(spec.engine === 'chromium' ? {args: ['--mute-audio', '--disable-features=WebRtcHideLocalIpsWithMdns',
    ...(spec.proxy ? ['--ignore-certificate-errors'] : []),
    ...(spec.webrtc === 'proxied-only' ? ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] : [])]} : {}),
  ...(spec.engine === 'firefox' ? {firefoxUserPrefs: {'media.peerconnection.ice.obfuscate_host_addresses': false,
    ...(spec.webrtc === 'off' ? {'media.peerconnection.enabled': false} : {})}} : {}),
};
// firefoxProfile: a Firefox profile prepared with the matrix CA in its certificate database, as a managed
// device has the organisation's CA. Firefox checks TURN over TLS against that database, which the
// context's HTTPS setting does not reach.
const persistent = spec.engine === 'firefox' && spec.firefoxProfile ?
  await engine.launchPersistentContext(spec.firefoxProfile, {...options, ignoreHTTPSErrors: true}) : null;
const browser = persistent ? {newContext: async () => persistent, close: () => persistent.close()} : await engine.launch(options);

// Runs in the page: join the room through the production modules.
async function joinInPage({room, password, name, host}) {
  const {joinFleetRoom} = await import('/fleet-room.mjs');
  const {namedRoomChannel, observeDirectory} = await import('/fleet-directory.mjs');
  const {fleetNetwork, fleetTurnLoader, fleetSignaling} = await import('/fleet-network.mjs');
  const config = fleetNetwork();
  const transport = await fleetSignaling(config);
  window.matrixDirectory?.abort();
  window.matrixDirectory = new AbortController();
  if (host) observeDirectory({signal: window.matrixDirectory.signal, getFleet: () => ({id: room, name, count: 1}),
    onStatus: message => { window.directoryStatus = message; }});
  const channel = await namedRoomChannel(room, password);
  const loader = fleetTurnLoader(config);
  window.fleet = joinFleetRoom(transport, {
    appId: 'ocean-fleet-matrix', relayConfig: {urls: config.discoveryRelays, warnOnRelayFailure: false},
    rtcConfig: {iceServers: config.stunServers.map(urls => ({urls}))},
    // Undefined when no TURN provider is configured, as in the game.
    loadTurnServers: loader.load,
  }, channel, {onJoinError({error}) { window.joinErrors.push(String(error)); }});
  window.lastPose = new Map();
  // The largest gap between two poses from each peer since the last status, so a
  // stall shorter than the 1 s status period is still seen.
  window.maxGap = new Map();
  fleet.onPeerJoin = id => { lastPose.set(id, null); peerEvents.push(['peer-join', id]); };
  fleet.onPeerLeave = id => { lastPose.delete(id); maxGap.delete(id); peerEvents.push(['peer-leave', id]); };
  const pose = fleet.makeAction('system-state', {latest: true});
  pose.onMessage = (_data, meta) => {
    const now = performance.now(), last = lastPose.get(meta.peerId);
    if (last) maxGap.set(meta.peerId, Math.max(maxGap.get(meta.peerId) ?? 0, now - last));
    lastPose.set(meta.peerId, now);
  };
  clearInterval(window.poseTimer);
  window.poseTimer = setInterval(() => pose.send(Float32Array.of(1, performance.now() / 1000)), 100);
}

// Runs in the page: what this client sees now.
async function statusInPage() {
  const now = performance.now();
  const routes = [], remoteAddresses = [], gathered = {};
  for (const pc of matrixConnections) {
    try {
      const stats = [...(await pc.getStats()).values()];
      // Which kinds of local candidate this browser gathered, failed connections included:
      // a relay scenario without any relay candidate never reached the TURN server.
      for (const row of stats.filter(row => row.type === 'local-candidate')) {
        const kind = row.candidateType + '/' + (row.relayProtocol ?? row.protocol);
        gathered[kind] = (gathered[kind] ?? 0) + 1;
      }
      if (pc.connectionState !== 'connected') continue;
      const byId = new Map(stats.map(row => [row.id, row]));
      const pair = byId.get(stats.find(row => row.type === 'transport')?.selectedCandidatePairId) ??
        stats.find(row => row.type === 'candidate-pair' && row.nominated && row.state === 'succeeded');
      const near = byId.get(pair?.localCandidateId), far = byId.get(pair?.remoteCandidateId);
      if (near && far) {
        routes.push([near.candidateType, far.candidateType, near.relayProtocol ?? near.protocol].join('/'));
        remoteAddresses.push(far.address ?? far.ip ?? null);
      }
    } catch {}
  }
  const text = id => document.getElementById(id)?.textContent.trim() ?? null;
  const shown = {online: text('online'), launch: text('fleetLaunchStatus'), directory: text('fleetDirectoryStatus'),
    listing: text('fleetListingStatus')};
  const peers = window.fleet ? [...lastPose].map(([id, at]) => ({id, age: at === null ? null : Math.round(now - at),
    // A stall still running counts as a gap too.
    gap: Math.round(Math.max(maxGap.get(id) ?? 0, at === null ? 0 : now - at))})) : [];
  window.maxGap?.clear();
  return {peers, shown,
    routes, remoteAddresses, gathered, errors: joinErrors.splice(0), events: peerEvents.splice(0)};
}

let exitCode = 0;
try {
  const context = await browser.newContext({ignoreHTTPSErrors: true});
  const page = await context.newPage();
  page.on('console', message => record('console', {type: message.type(), text: message.text().slice(0, 500)}));
  page.on('pageerror', error => record('page-error', {text: String(error).slice(0, 500)}));
  await page.addInitScript(({network, relayOnly}) => {
    // Tabs on one origin would otherwise meet over BroadcastChannel, not the network.
    globalThis.BroadcastChannel = undefined;
    localStorage.setItem('ocean-web-network-v1', JSON.stringify(network));
    globalThis.joinErrors = [];
    globalThis.peerEvents = [];
    const connections = globalThis.matrixConnections = new Set();
    const Native = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Native {
      constructor(config) {
        // relayOnly: only relayed candidates are used, as on a network where only TURN gets through.
        super(relayOnly ? {...config, iceTransportPolicy: 'relay'} : config);
        connections.add(this);
        this.addEventListener('connectionstatechange', () => {
          if (this.connectionState === 'closed') connections.delete(this);
        });
      }
    };
  }, {network: {discoveryRelays: [spec.relay], stunServers: spec.stunServers ?? [],
    turnProviders: spec.turnProvider ? [new URL('/ice', spec.base).href] : []}, relayOnly: Boolean(spec.relayOnly)});
  // holdModule: hold the first request for this module until the orchestrator answers 'release' (send it on)
  // or 'drop' (fail it in transit), so the page is still loading when the orchestrator acts.
  if (spec.holdModule) {
    let held = false;
    const answer = () => existsSync(spec.commands) &&
      readFileSync(spec.commands, 'utf8').split('\n').find(line => line === 'release' || line === 'drop');
    page.on('requestfailed', request => {
      if (new URL(request.url()).pathname.endsWith('/' + spec.holdModule))
        record('module-failed', {module: spec.holdModule, error: request.failure()?.errorText});
    });
    await page.route('**/' + spec.holdModule + '*', async route => {
      if (held) { await route.continue(); return; }
      held = true;
      record('holding', {module: spec.holdModule});
      let reply;
      while (!(reply = answer())) await new Promise(resolve => setTimeout(resolve, 50));
      if (reply === 'drop') { record('dropped', {module: spec.holdModule}); await route.abort('internetdisconnected'); }
      else { record('released', {module: spec.holdModule}); await route.continue(); }
    });
  }
  // A browser started just after the network was shaped can see it as a change and abort the first load.
  // The aborted load leaves Chromium navigating to its error page, so wait before trying again.
  for (let attempt = 1; ; attempt++) {
    // debug: the game's own ?mpdebug=1 connection log, which reaches the event log as console lines.
    const address = new URL(spec.base);
    if (spec.debug) address.searchParams.set('mpdebug', '1');
    if (spec.ui) {
      address.pathname = '/index.html';
      address.searchParams.set('menu', 'fleet');
      address.searchParams.set('quality', 'fast');
    }
    record('loading', {attempt});
    try { await page.goto(address.href); break; } catch (error) {
      if (attempt === 5 || !/ERR_NETWORK_CHANGED|interrupted by another navigation/.test(String(error))) throw error;
      record('retry-load', {attempt, text: String(error).slice(0, 200)});
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  if (spec.ui) {
    // A step the player cannot complete is a result, not a driver failure: record it and keep reporting.
    try {
      if (spec.host) {
        await page.locator('input[name=fleetChoice][value=host]').check();
        await page.locator('#fleetName').fill(spec.serverName);
      } else {
        // A player whose server never appears tries the menu's default choice, as a player would.
        try { await page.getByRole('radio', {name: spec.serverName, exact: true}).check({timeout: 30000}); } catch (error) {
          record('ui-step-failed', {text: String(error).split('\n')[0].slice(0, 300)});
        }
      }
      await page.locator('#launchFleet').click();
      record('launched', {host: Boolean(spec.host)});
    } catch (error) {
      record('ui-step-failed', {text: String(error).split('\n')[0].slice(0, 300)});
    }
  } else {
    // On a lossy link one of the modules joinInPage imports can fail to load. Chromium keeps that failure for
    // the page's lifetime (a second import of the same URL fails without a request), so reload the page, which
    // starts a fresh module map, and join again. Any other error is still a driver failure.
    for (let attempt = 1; ; attempt++) {
      try { await page.evaluate(joinInPage, spec); break; } catch (error) {
        if (attempt === 3 || !/Failed to fetch dynamically imported module|error loading dynamically imported module/.test(String(error))) throw error;
        record('retry-join', {attempt, text: String(error).split('\n')[0].slice(0, 200)});
        await page.reload();
      }
    }
    record('joined', {host: Boolean(spec.host)});
  }
  const deadline = started + spec.seconds * 1000;
  let done = 0;
  while (Date.now() < deadline) {
    const commands = spec.commands && existsSync(spec.commands)
      ? readFileSync(spec.commands, 'utf8').split('\n').map(line => line.trim()).filter(Boolean) : [];
    let stop = false;
    for (const command of commands.slice(done)) {
      done++;
      if (command === 'stop') { stop = true; break; }
      if (command === 'release' || command === 'drop') continue;
      if (command === 'leave') {
        await page.evaluate(async () => { clearInterval(poseTimer); await fleet.leave(); window.fleet = null; lastPose.clear(); });
        record('left');
      } else if (command === 'join') {
        await page.evaluate(joinInPage, {...spec, host: false});
        record('joined', {host: false});
      } else record('unknown-command', {command});
    }
    if (stop) break;
    const {events, ...status} = await page.evaluate(statusInPage);
    for (const [event, id] of events) record(event, {id});
    record('status', status);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
} catch (error) {
  record('driver-error', {text: String(error?.stack ?? error).slice(0, 2000)});
  exitCode = 1;
} finally {
  await browser.close();
  record('closed');
}
process.exit(exitCode);
