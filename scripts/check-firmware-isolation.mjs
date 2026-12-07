// The game's isolated mode for a firmware (viewer/fw/sw.js, viewer/firmware-mode.mjs). The game at its usual
// address is not isolated and no worker controls it. Entering a firmware reloads the same game under fw/,
// cross-origin isolated (so a firmware's threads can run), with every part of it loaded: nothing is blocked by
// the isolation. A browser that arrives at fw/ without the worker installs it on the way. The address helpers
// keep the room and settings, and a link to share from the isolated game is the usual address. A same-origin address
// that redirects to another origin is refused under fw/, not served as the site's own.
// Run as `node scripts/check-firmware-isolation.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {firmwareMode, isolatedAddress, usualAddress} from '../viewer/firmware-mode.mjs';
import {withSite} from './check-timing-panel.mjs';

function addresses() {
  const usual = 'https://example.org/ocean_web/index.html?boat=Hobie16&room=bay#x';
  const isolated = isolatedAddress(usual, 'ardupilot-copter-master-2026-12-06');
  assert.equal(isolated, 'https://example.org/ocean_web/fw/index.html?boat=Hobie16&room=bay&fw=ardupilot-copter-master-2026-12-06#x');
  assert.deepEqual(firmwareMode(isolated), {isolated: true, build: 'ardupilot-copter-master-2026-12-06'});
  assert.deepEqual(firmwareMode(usual), {isolated: false, build: null});
  assert.equal(usualAddress(isolated), usual);
  assert.equal(isolatedAddress(isolated, 'other'), isolated.replace('ardupilot-copter-master-2026-12-06', 'other'));
  // A folder of its own named fw (deeper in the path) is not the isolated copy.
  assert.equal(firmwareMode('https://example.org/fw/sub/index.html').isolated, false);
}

// Runs in the page: whether it is isolated and what controls it.
const look = () => ({isolated: crossOriginIsolated, threads: typeof SharedArrayBuffer === 'function', controlled: Boolean(navigator.serviceWorker?.controller),
  path: location.pathname, started: document.getElementById('startupScreen')?.hidden ?? null});

async function pages(engine, directory) {
  const problems = [], seen = {};
  await withSite(directory, async (browser, site) => {
    const context = await browser.newContext({viewport: {width: 1100, height: 700}});
    // No public relay is contacted: the saved network settings name an address nothing listens on.
    await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
    const blocked = [];
    context.on('requestfailed', request => { if (/BLOCKED_BY_RESPONSE|blocked/i.test(request.failure()?.errorText ?? '')) blocked.push(request.url() + ' ' + request.failure().errorText); });
    context.on('console', message => { if (/Cross-Origin-(Embedder|Resource|Opener)-Policy|COEP|CORP/i.test(message.text())) blocked.push('console: ' + message.text().slice(0, 200)); });
    const started = page => page.locator('#startupScreen').waitFor({state: 'hidden', timeout: 360000});

    const page = await context.newPage();
    await page.goto(site + 'index.html?boat=Hobie16&quality=fast');
    await started(page);
    seen.usual = await page.evaluate(look);
    if (seen.usual.isolated || seen.usual.controlled) problems.push('the game at its usual address is isolated or controlled by a worker: ' + JSON.stringify(seen.usual));

    // Enter a firmware: the game reloads under fw/, isolated, with the room and settings in its address.
    blocked.length = 0;
    await Promise.all([page.waitForURL(/\/fw\/index\.html\?.*fw=/, {timeout: 60000}),
      page.evaluate(async () => (await import(new URL('firmware-mode.mjs', location.href).href)).enterFirmware('ardupilot-copter-master-2026-12-06'))]);
    await started(page);
    seen.isolated = await page.evaluate(look);
    if (!seen.isolated.isolated || !seen.isolated.threads) problems.push('the game under fw/ is not cross-origin isolated: ' + JSON.stringify(seen.isolated));
    if (!/boat=Hobie16/.test(page.url())) problems.push('entering the firmware lost the address: ' + page.url());
    // The worker's scope is fw/ and no wider, so it can never come to control normal play.
    seen.scope = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(registration => new URL(registration.scope).pathname));
    if (seen.scope.length !== 1 || !seen.scope[0].endsWith('/fw/')) problems.push('the isolation worker has the scope ' + JSON.stringify(seen.scope));
    if (blocked.length) problems.push('the isolation blocked parts of the game: ' + blocked.slice(0, 5).join('; '));

    // Back at the usual address, nothing is isolated or controlled.
    await page.goto(site + 'index.html?boat=Hobie16&quality=fast');
    await started(page);
    seen.back = await page.evaluate(look);
    if (seen.back.isolated || seen.back.controlled) problems.push('after the firmware the usual game is isolated or controlled: ' + JSON.stringify(seen.back));
    await context.close();

    // A browser that arrives at fw/ first (a shared link) installs the worker and still gets the isolated game.
    const fresh = await browser.newContext({viewport: {width: 1100, height: 700}});
    await fresh.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
    const first = await fresh.newPage();
    await first.goto(site + 'fw/index.html?boat=Hobie16&quality=fast&fw=ardupilot-copter-master-2026-12-06');
    await first.waitForFunction(() => crossOriginIsolated, null, {timeout: 120000}).catch(() => {});
    await started(first).catch(() => {});
    seen.firstVisit = await first.evaluate(look);
    if (!seen.firstVisit.isolated || seen.firstVisit.path.endsWith('/fw/index.html') && seen.firstVisit.started !== true) problems.push('a first visit to fw/ does not reach the isolated game: ' + JSON.stringify(seen.firstVisit));
    await fresh.close();
  }, engine);
  assert.deepEqual(problems, [], problems.join('\n'));
  return seen;
}

// A same-origin address that redirects to another origin, which allows anyone to read it, is not served under fw/
// as the site's own: its fetch from the isolated game fails. The site is served behind a front server that sends
// /redirect-probe to a second local port; everything else passes through to the usual development server.
async function redirectRow(engine, directory) {
  const viewer = spawn(process.execPath, [fileURLToPath(new URL('serve-viewer.mjs', import.meta.url)), directory, '0'], {stdio: ['ignore', 'pipe', 'inherit']});
  const [line] = await once(createInterface({input: viewer.stdout}), 'line'), backend = line.match(/https?:\S+/)[0];
  const other = createServer((request, response) => { response.writeHead(200, {'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*'}); response.end('another origin'); });
  other.listen(0, '127.0.0.1'); await once(other, 'listening');
  const front = createServer(async (request, response) => {
    if (request.url.startsWith('/redirect-probe')) { response.writeHead(302, {Location: 'http://127.0.0.1:' + other.address().port + '/probe.txt'}); response.end(); return; }
    const answer = await fetch(backend + request.url, {headers: {range: request.headers.range ?? ''}});
    const headers = Object.fromEntries([...answer.headers].filter(([name]) => !/^(content-encoding|content-length|transfer-encoding|connection)$/.test(name)));
    response.writeHead(answer.status, headers); response.end(Buffer.from(await answer.arrayBuffer()));
  });
  front.listen(0, '127.0.0.1'); await once(front, 'listening');
  try {
    return await withSite('http://127.0.0.1:' + front.address().port + '/', async (browser, site) => {
      const context = await browser.newContext();
      await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
      const page = await context.newPage();
      await page.goto(site + 'fw/index.html?boat=Hobie16&quality=fast&fw=probe');
      await page.waitForFunction(() => navigator.serviceWorker?.controller && crossOriginIsolated, null, {timeout: 120000});
      const result = await page.evaluate(() => fetch('redirect-probe').then(response => response.text().then(text => 'served: ' + text), error => 'refused: ' + error.name));
      await context.close();
      return result;
    }, engine);
  } finally {
    viewer.kill(); other.close(); front.close();
  }
}

const [engine, directory = 'viewer'] = process.argv.slice(2);
addresses();
if (engine) {
  const redirect = await redirectRow(engine, directory);
  assert.match(redirect, /^refused/, 'a redirect to another origin is ' + redirect + ' under fw/');
  const seen = await pages(engine, directory);
  seen.redirect = redirect;
  console.log('In ' + engine + ', the game at its usual address is not isolated; entering a firmware reloads it under fw/ isolated with nothing blocked; a first visit to fw/ gets there too; a redirect to another origin is refused: ' + JSON.stringify(seen) + '.');
} else console.log('The firmware addresses keep the room and settings, and a shared link is the usual address.');
