// One client of the multiplayer network matrix. It opens a browser on the
// signal service, joins a room through the production fleet modules, sends a
// pose every 100 ms and records each peer's freshest pose age. It writes one
// JSON event per line to --log; the orchestrator reads only that file, so the
// client needs no control network that WebRTC could use as a shortcut.
//
//   node scripts/fleet-matrix-driver.mjs --spec SPEC.json
//
// SPEC: {engine, base, relay, room, password, name, host, stunServers,
//        turnProvider, seconds, log, commands}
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
const browser = await engine.launch({
  executablePath,
  ...(spec.engine === 'chromium' ? {args: ['--mute-audio', '--disable-features=WebRtcHideLocalIpsWithMdns']} : {}),
  ...(spec.engine === 'firefox' ? {firefoxUserPrefs: {'media.peerconnection.ice.obfuscate_host_addresses': false}} : {}),
});
let exitCode = 0;
try {
  const context = await browser.newContext({ignoreHTTPSErrors: true});
  const page = await context.newPage();
  page.on('console', message => record('console', {type: message.type(), text: message.text().slice(0, 500)}));
  page.on('pageerror', error => record('page-error', {text: String(error).slice(0, 500)}));
  await page.addInitScript(network => {
    // Tabs on one origin would otherwise meet over BroadcastChannel, not the network.
    globalThis.BroadcastChannel = undefined;
    localStorage.setItem('ocean-web-network-v1', JSON.stringify(network));
  }, {discoveryRelays: [spec.relay], stunServers: spec.stunServers ?? [],
    turnProviders: spec.turnProvider ? [new URL('/ice', spec.base).href] : []});
  await page.goto(spec.base);
  await page.evaluate(async ({room, password, name, host}) => {
    const {joinFleetRoom} = await import('/fleet-room.mjs');
    const {namedRoomChannel, observeDirectory} = await import('/fleet-directory.mjs');
    const {fleetNetwork, fleetTurnLoader, fleetSignaling} = await import('/fleet-network.mjs');
    const config = fleetNetwork();
    const transport = await fleetSignaling(config);
    if (host) observeDirectory({signal: new AbortController().signal, getFleet: () => ({id: room, name, count: 1}),
      onStatus: message => { window.directoryStatus = message; }});
    const channel = await namedRoomChannel(room, password);
    const loader = fleetTurnLoader(config);
    window.joinErrors = [];
    window.fleet = joinFleetRoom(transport, {
      appId: 'ocean-fleet-matrix', relayConfig: {urls: config.discoveryRelays, warnOnRelayFailure: false},
      rtcConfig: {iceServers: config.stunServers.map(urls => ({urls}))},
      // Undefined when no TURN provider is configured, as in the game.
      loadTurnServers: loader.load,
    }, channel, {onJoinError({error}) { window.joinErrors.push(String(error)); }});
    window.lastPose = new Map();
    fleet.onPeerJoin = id => lastPose.set(id, null);
    fleet.onPeerLeave = id => lastPose.delete(id);
    const pose = fleet.makeAction('sail-pose', {latest: true});
    pose.onMessage = (_data, meta) => lastPose.set(meta.peerId, performance.now());
    window.poseTimer = setInterval(() => pose.send(Float32Array.of(1, performance.now() / 1000)), 100);
  }, spec);
  record('joined', {host: Boolean(spec.host)});
  const deadline = started + spec.seconds * 1000;
  while (Date.now() < deadline) {
    if (spec.commands && existsSync(spec.commands) && readFileSync(spec.commands, 'utf8').includes('stop')) break;
    const status = await page.evaluate(() => {
      const now = performance.now();
      return {peers: [...lastPose].map(([id, at]) => ({id, age: at === null ? null : Math.round(now - at)})),
        errors: joinErrors.splice(0)};
    });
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
