// The race host decides which assists the room allows: automatic sail trim (travelers, jib, tack assist), the helm
// autopilot, and automatic crew weight. Every player sees the policy in the race panel. A forbidden assist is off
// and cannot be turned back on: forcing its checkbox leaves the boat trimmed by hand (its readout is not 'Auto').
// Allowing an assist again gives it back, and a player who arrives later gets the policy. The cockpit's own Auto
// crew weight toggle (beside Auto jib and Auto travelers) follows the same rule. Trimming the crew by hand while
// automatic is forbidden keeps the choice, so automatic comes back when the host allows it.
// The rules reach the players here only through the host's pings: every player's room module is changed so that it
// ignores the rules in the host's harbor messages. One lost harbor message must not leave a player on old rules, and
// the pings, sent every few seconds, carry them again.
// Run as `node scripts/check-assist-policy.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {withSite} from './check-timing-panel.mjs';

const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2), problems = [], seen = {};
const offline = () => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []}));
// A one-second timer in each page records the longest wait between its ticks: how long that page's main thread went
// without running. A player not heard from for 15 s is dropped by the others, so a stall that long breaks the room.
const heartbeat = () => {
  const stall = globalThis.__checkStall = {last: performance.now(), longest: 0, at: 0};
  setInterval(() => {
    const now = performance.now(), wait = now - stall.last - 1000;
    if (wait > stall.longest) { stall.longest = wait; stall.at = now; }
    stall.last = now;
  }, 1000);
};
// Runs in the page: the policy line, the assists' state, and whether forcing each one on reaches the boat.
async function look() {
  const get = id => document.getElementById(id), force = (id, readout) => {
    const box = get(id), was = box.checked;
    box.checked = true; box.dispatchEvent(new Event('input'));
    const shown = get(readout).value;
    box.checked = was; box.dispatchEvent(new Event('input'));
    return shown;
  };
  // The cockpit's own toggles are used, and kept current, with the crew-trim panel open; a compact window starts
  // with it closed. Open it with the player's Trim control, let two frames draw, read the toggle the player now
  // sees, and close the panel again. No drawn frame, or no visible toggle, is reported as such and fails the check.
  const trim = get('crewTrim'), trimButton = get('hobieTrimButton'), wasOpen = trim.open;
  let timer, cockpitCrew;
  try {
    if (!wasOpen) trimButton.click();
    const drew = await Promise.race([new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
      new Promise(resolve => { timer = setTimeout(resolve, 5000, false); })]);
    const toggle = document.querySelector('[data-trim-toggle="autoTrim"]');
    cockpitCrew = !toggle ? null : !drew ? 'not drawn within 5 s of opening the trim panel' :
      !trim.open || !toggle.checkVisibility() ? 'not visible with the trim panel opened' : toggle.disabled;
  } finally {
    clearTimeout(timer);
    if (!wasOpen && trim.open) trimButton.click();
  }
  return {policy: get('raceAssists').textContent,
    boxes: Object.fromEntries(['autoTrim', 'autoDeck', 'autoJib'].map(id => [id, {checked: get(id).checked, disabled: get(id).disabled}])),
    forcedCrew: force('autoTrim', 'ballXValue'), forcedTravelers: force('autoDeck', 'mainCarValue'),
    vmg: get('hobieController').querySelector('[value="vmg"]').disabled,
    cockpitCrew};
}
// Each phase is printed as it ends, with the seconds since the start, so a run that times out names where it stopped.
const started = Date.now(), phase = name => console.log('[' + Math.round((Date.now() - started) / 1000) + ' s] ' + name);
// Each player's multiplayer log (the page writes it with mpdebug=1): who it saw, who it took as host, which assist
// rules it took and from whom. Printed when the check fails, so a failed run shows what each room held.
const roomLogs = [], pages = [];
// Each open player's longest main-thread stall so far; a page too busy to answer within 5 s says so instead.
const printStalls = async () => {
  const stalls = await Promise.all(pages.map(async (tab, index) => {
    if (tab.isClosed()) return null;
    let timer;
    const stall = await Promise.race([tab.evaluate(() => globalThis.__checkStall).catch(() => null),
      new Promise(resolve => { timer = setTimeout(resolve, 5000, 'busy'); })]);
    clearTimeout(timer);
    const name = roomLogs[index].name;
    return stall === 'busy' ? name + ' did not answer within 5 s' : stall ? name + ' ' + (stall.longest / 1000).toFixed(1) +
      ' s at +' + Math.round(stall.at / 1000) + ' s' : null;
  }));
  console.log('Longest main-thread stall: ' + (stalls.filter(Boolean).join('; ') || 'no open player'));
};
const printRoomLogs = () => {
  for (const {name, lines} of roomLogs) console.log('--- ' + name + "'s multiplayer log\n" + lines.join('\n'));
};
await withSite(directory, async (browser, site) => {
  const context = await browser.newContext({viewport: {width: 480, height: 300}});
  await context.addInitScript(offline);
  await context.addInitScript(heartbeat);
  const harborRules = '              takeSailingRules(data,peerId);\n';
  await context.route(/\/npc-room\.mjs(\?.*)?$/, async route => {
    const response = await route.fetch(), text = await response.text();
    assert(text.includes(harborRules), 'The room module takes the rules from harbor messages where this check removes it');
    await route.fulfill({response, body: text.replace(harborRules, '')});
  });
  // Players load at the same time (as check-race-panel's do); each is ready once its startup screen has gone.
  const join = async () => {
    const tab = await context.newPage(), log = {name: ['first player', 'second player', 'later player'][roomLogs.length], lines: []};
    roomLogs.push(log); pages.push(tab);
    tab.on('console', message => { if (message.text().startsWith('[mp ')) log.lines.push(message.text()); });
    await tab.goto(site + 'index.html?boat=Hobie16&room=assist-policy&join=1&quality=fast&mpdebug=1')
      .catch(async error => { await printStalls(); throw error; });
    return tab;
  };
  // A player that never finishes loading: what its page is doing. Chromium can pause it and give the JavaScript stack;
  // a page that does not pause within 10 s is blocked outside JavaScript (a native call such as a shader compile).
  const stuck = async tab => {
    if (engine !== 'chromium') return 'no stack (Chromium only)';
    const cdp = await context.newCDPSession(tab);
    await cdp.send('Debugger.enable');
    const paused = new Promise(resolve => cdp.once('Debugger.paused', resolve));
    await cdp.send('Debugger.pause');
    const event = await Promise.race([paused, new Promise(resolve => setTimeout(resolve, 10000))]);
    if (!event) return 'no JavaScript pause within 10 s: the page is blocked outside JavaScript';
    const stack = event.callFrames.slice(0, 20).map(frame =>
      (frame.functionName || '(anonymous)') + ' ' + frame.url.split('/').pop() + ':' + (frame.location.lineNumber + 1) + ':' + (frame.location.columnNumber + 1));
    await cdp.send('Debugger.resume').catch(() => {});
    return 'paused in JavaScript:\n' + stack.join('\n');
  };
  const ready = tab => tab.locator('#startupScreen').waitFor({state: 'hidden', timeout: 360000}).catch(async error => {
    const log = roomLogs[pages.indexOf(tab)];
    // A renderer blocked natively may never answer the debugger at all: bound the whole report, so the error (and the
    // room logs after it) always follow.
    let timer;
    const report = await Promise.race([stuck(tab).catch(e => 'no stack: ' + e.message),
      new Promise(resolve => { timer = setTimeout(resolve, 20000, 'no answer from its debugger within 20 s: blocked outside JavaScript'); })]);
    clearTimeout(timer);
    console.log('--- ' + (log?.name ?? 'a player') + ' never finished loading; ' + report);
    await printStalls();
    throw error;
  });
  const first = await join(), second = await join();
  await Promise.all([first, second].map(ready));
  phase('both players started');
  await Promise.all([first, second].map(tab => tab.waitForFunction(() => /\b2 online/.test(document.querySelector('#online')?.textContent ?? ''), null, {timeout: 360000})));
  // The host is whichever connected first, which loading together leaves open: it is the one shown the host controls.
  const hosting = tab => tab.evaluate(() => document.getElementById('roomHostControls')?.hidden === false);
  let host, guest;
  for (let tries = 0; tries < 60 && !host; tries++) {
    const [a, b] = await Promise.all([hosting(first), hosting(second)]);
    if (a !== b) [host, guest] = a ? [first, second] : [second, first];
    else await first.waitForTimeout(500);
  }
  assert(host, 'Neither player, or both, is shown the host controls');
  phase('host and guest see each other (the ' + (host === first ? 'first' : 'second') + ' to load is hosting)');
  // The host sets the rules from its host controls.
  const setRules = (tab, [sails, helm, crew]) => tab.evaluate(([sails, helm, crew]) => {
    for (const [id, value] of [['roomAutoSails', sails], ['roomAutoHelm', helm], ['roomAutoCrew', crew]]) {
      const box = document.getElementById(id); box.checked = value;
    }
    document.getElementById('roomAutoCrew').dispatchEvent(new Event('change'));
  }, [sails, helm, crew]);
  await setRules(host, [false, false, false]);
  const none = 'Assists: none (full manual)', policy = text => document.getElementById('raceAssists').textContent === text;
  await guest.waitForFunction(policy, none, {timeout: 60000}).catch(() => {});
  seen.guest = await guest.evaluate(look);
  const forbidden = (who, state) => {
    if (state.policy !== none) problems.push(who + ' sees the policy as ' + JSON.stringify(state.policy));
    // A forbidden assist's box is disabled (its choice is kept for when it is allowed again), and forcing it on does nothing.
    for (const [id, box] of Object.entries(state.boxes)) if (!box.disabled) problems.push(who + ' can still use ' + id + ': ' + JSON.stringify(box));
    if (state.forcedCrew === 'Auto') problems.push(who + ' forced automatic crew weight on');
    if (state.forcedTravelers === 'Auto') problems.push(who + ' forced automatic travelers on');
    if (!state.vmg) problems.push(who + ' can choose the helm autopilot');
    if (state.cockpitCrew !== true) problems.push(who + "'s cockpit Auto crew weight toggle is " +
      (state.cockpitCrew === null ? 'missing' : state.cockpitCrew === false ? 'enabled' : state.cockpitCrew));
  };
  forbidden('the guest', seen.guest);
  phase('the guest is held to the policy');
  // Trimming the crew by hand while automatic is forbidden keeps the choice of automatic for later.
  await guest.evaluate(() => { const slider = document.getElementById('ballX'); slider.value = slider.valueAsNumber + 5; slider.dispatchEvent(new Event('input')); });
  await guest.locator('canvas').first().click();
  await guest.keyboard.press('ArrowUp');
  seen.nudged = await guest.evaluate(() => document.getElementById('autoTrim').checked);
  if (!seen.nudged) problems.push('trimming by hand while crew weight is forbidden dropped the choice of automatic');

  // Crew weight allowed again: the guest can use it, the rest stay off.
  await setRules(host, [false, false, true]);
  await guest.waitForFunction(policy, 'Assists allowed: crew weight', {timeout: 60000}).catch(() => {});
  seen.kept = await guest.evaluate(() => ({checked: document.getElementById('autoTrim').checked, readout: document.getElementById('ballXValue').value}));
  if (!seen.kept.checked || seen.kept.readout !== 'Auto') problems.push('allowed again, the guest\'s automatic crew weight did not come back: ' + JSON.stringify(seen.kept));
  seen.crewAgain = await guest.evaluate(look);
  if (seen.crewAgain.boxes.autoTrim.disabled || seen.crewAgain.cockpitCrew !== false || seen.crewAgain.forcedCrew !== 'Auto') problems.push('with crew weight allowed again the guest cannot use it: ' + JSON.stringify(seen.crewAgain));
  if (seen.crewAgain.forcedTravelers === 'Auto') problems.push('allowing crew weight also allowed the travelers');
  phase('the guest has crew weight back');

  // A player who arrives later gets the same policy. Every assist is forbidden again and the guest leaves first, so at
  // most two games run at once (a third, on a two-core runner, did not finish loading).
  await setRules(host, [false, false, false]);
  await printStalls();
  await guest.close();
  phase('every assist forbidden again; the guest has left; a later player is loading');
  // The host is held while the later player loads (Chromium only): a loading page next to a rendering host was seen
  // blocked outside JavaScript for minutes. It is paused in its debugger, which stops all of its JavaScript (timers,
  // rendering, messages, and the workers that only answer it), and resumes as soon as the player has started; its pings
  // then carry the rules to the newcomer as they would to any player. Page.setWebLifecycleState cannot do this here:
  // Playwright's focus emulation keeps a page awake, so a 'frozen' host ran on. A timer in the host, read while it is
  // paused when the hold starts and again just before it ends, proves the hold: any tick between them means it ran.
  let held;
  if (engine === 'chromium') {
    await host.evaluate(() => { window.assistPolicyHoldTicks = 0; setInterval(() => window.assistPolicyHoldTicks++, 100); });
    const cdp = await context.newCDPSession(host);
    const ticks = async () => (await cdp.send('Runtime.evaluate', {expression: 'window.assistPolicyHoldTicks', returnByValue: true})).result.value;
    await cdp.send('Debugger.enable');
    const paused = new Promise(resolve => cdp.once('Debugger.paused', resolve));
    await cdp.send('Debugger.pause');
    if (!await Promise.race([paused, delay(10000)])) throw Error('the host did not pause within 10 s');
    held = {cdp, ticks, start: await ticks(), at: Date.now()};
  }
  let late;
  try {
    late = await join();
    await ready(late);
  } finally {
    // The resume must happen whatever the last read does: a host left paused would stall the rest of the run.
    try {
      if (held) held.ran = await held.ticks() - held.start;
    } finally {
      await held?.cdp.send('Debugger.resume');
      await held?.cdp.send('Debugger.disable');
    }
  }
  if (held) {
    const seconds = Math.round((Date.now() - held.at) / 1000);
    console.log('The host was held for ' + seconds + ' s; its 100 ms timer fired ' + held.ran + ' times while held.');
    if (held.ran !== 0) problems.push('the host ran while it was held: its 100 ms timer fired ' + held.ran + ' times in ' + seconds + ' s');
  }
  phase('a later player started; the host has resumed');
  await late.waitForFunction(policy, none, {timeout: 120000}).catch(() => {});
  seen.late = await late.evaluate(look);
  // The later player must take the original host as its host, not itself (a held host sends no pings): the host
  // each room log last names, against the host's own id, printed either way.
  const roomId = log => log.lines.map(line => /room joined as (\S+)/.exec(line)?.[1]).find(Boolean);
  const lastHost = log => log.lines.map(line => /room host (\S+)/.exec(line)?.[1]).filter(Boolean).at(-1);
  const hostId = roomId(roomLogs[pages.indexOf(host)]), lateLog = roomLogs[pages.indexOf(late)];
  seen.lateHost = {host: hostId, takenByLater: lastHost(lateLog), later: roomId(lateLog)};
  console.log('The later player takes ' + seen.lateHost.takenByLater + ' as host; the host is ' + hostId + '.');
  if (!hostId || seen.lateHost.takenByLater !== hostId) problems.push('the later player took ' +
    (seen.lateHost.takenByLater === seen.lateHost.later ? 'itself' : seen.lateHost.takenByLater) + ' as host, not ' + hostId);
  forbidden('a later player', seen.late);
  phase('the later player is held to the policy');
  await printStalls();
  await late.close();

  await context.close();
}, engine).catch(error => {
  printRoomLogs();
  throw error;
});
if (problems.length) printRoomLogs();
assert.deepEqual(problems, [], problems.join('\n'));
console.log('In ' + engine + ', the race host\'s assist policy holds for every player: ' + JSON.stringify(seen) + '.');
