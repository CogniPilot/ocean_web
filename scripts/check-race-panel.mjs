// The race panel opens from the time to the start. On a phone the closed header ends in a button with
// that time, and a tap on it opens the panel: the committee's start sequence, the legs of the course,
// the order of the boats in the heat and the penalties called on this boat. Players tell each other
// where they stand in the race, only those who announce that they read it, so each sees the other in
// the order. Run as `node scripts/check-race-panel.mjs [engine] [directory]`; with no engine only
// the panel's own logic is checked.
import assert from 'node:assert/strict';
import {currentLeg, foulRows, legNames, legRows, packRaceLeg, positions, readRaceLeg, rulesFrom, startPeriod, startSequence} from '../viewer/race-panel.mjs';
import {raceRules} from '../viewer/race-rules.mjs';

const [engine, directory = 'viewer'] = process.argv.slice(2);
const states = rows => rows.map(row => row.state).join(' ');

function logic() {
  // The sequence: warning for the first minute, then the rules apply, then the start.
  assert.equal(states(startSequence(startPeriod - 10, 0).rows), 'now next next');
  assert.equal(startSequence(startPeriod - 10, 0).note, 'Racing rules apply in 0:50');
  assert.equal(states(startSequence(rulesFrom, 0).rows), 'done now next');
  assert.equal(startSequence(75, 0).note, 'Start in 1:15');
  assert.equal(states(startSequence(280, 1).rows), 'done done now');
  assert.equal(startSequence(280, 2).note, 'Started. Next start in 4:40');
  assert.match(startSequence(280, 1, true).note, /^Over early/);

  // The legs of the default course and of a course with a gate.
  assert.deepEqual(legNames(['1p', '2p']), ['Start line', 'Mark 1 to port', 'Mark 2 to port', 'Finish line']);
  assert.deepEqual(legNames(['1s', '4s/4p']), ['Start line', 'Mark 1 to starboard', 'Gate 4s/4p', 'Finish line']);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(stage => currentLeg(stage, 4)), [0, 0, 1, 2, 3, 4]);
  assert.deepEqual([1, 2, 3].map(leg => currentLeg(2, 5, leg)), [1, 2, 3]);
  const legs = legRows(3, ['1p', '2p'], undefined, {bearing: '240°T', range: 118.6});
  assert.equal(states(legs), 'done done now next');
  assert.equal(legs[2].detail, '240°T · 119 m');
  assert.equal(states(legRows(5, ['1p', '2p'])), 'done done done done');

  // The order: finishers by time, then the later leg, then the shorter distance; only this boat's heat.
  const racer = (name, heat, stage, leg, range, lap = 0) => ({name, heat, stage, leg, range, lap, turns: 0});
  const fleet = [racer('far', 100, 2, 1, 300), racer('near', 100, 2, 1, 40), {...racer('you', 100, 3, 2, 500), self: true}, racer('slow', 100, 5, 4, 0, 2400),
    racer('fast', 100, 5, 4, 0, 2100), racer('other heat', 400, 3, 2, 10), racer('waiting', 100, 0, 0, 5), racer('silent', 100, 2, 1, undefined)];
  assert.deepEqual(positions(fleet).map(row => row.place + ' ' + row.name), ['1 fast', '2 slow', '3 you', '4 near', '5 far', '6 silent', 'undefined waiting']);
  assert.deepEqual(positions(fleet.filter(row => !row.self)).map(row => row.name), ['other heat'], 'With this boat in no heat, the latest heat is shown');
  assert.deepEqual(positions([]), []);

  // What a boat tells the fleet, and what is taken from a message.
  const told = packRaceLeg({heat: 1796500000, stage: 2, leg: 1, range: 118.6, lap: 431});
  assert.deepEqual(readRaceLeg(told), {heat: 1796500000, stage: 2, leg: 1, range: 119, lap: 431});
  assert.equal(readRaceLeg(packRaceLeg({heat: 5, stage: 4, leg: 3, range: undefined, lap: 0})).range, undefined);
  assert.deepEqual(readRaceLeg(packRaceLeg({heat: 5, stage: 0, leg: 0, range: 3, lap: 0})), {heat: 5, stage: 0, leg: 0, range: 3, lap: 0}, 'A boat waiting for its start says so');
  assert.equal(packRaceLeg({heat: undefined, stage: 0, leg: 0, range: 3, lap: 0}), null, 'A boat in no heat tells nothing');
  for (const bad of [[], null, 'x', [1, 2, 3, 4], [NaN, 2, 1, 5, 0], [5, -1, 1, 5, 0], [5, 6, 1, 5, 0], [5, 2, 65, 5, 0], [5, 2, 1, -2, 0], [5, 2, 1, 1e6, 0], [5, 2, 1, 5, -1], [5, 2, 1.5, 5, 0], [5, 2, 1, 5, 0, 0]])
    assert.equal(readRaceLeg(bad), undefined, 'Not a race report: ' + JSON.stringify(bad));

  // A touched mark is called, its turn is owed, and a full turn clear of the mark does it.
  const rules = raceRules(), mark = {east: 0, north: 0, force: 0}, boat = (east, north, heading) => ({east, north, heading, speed: 2, sheet: .5, cat: true});
  const step = (time, state, force = 0) => rules.update({time, stage: 2, countdown: 100, boat: state, peers: new Map(), marks: [{...mark, force}, {east: 500, north: 0, force: 0}, {east: 0, north: 500, force: 0}], windFrom: 0});
  step(0, boat(1, 0, 0));
  let status = step(.1, boat(1, 0, 0), 50);
  assert.deepEqual(status.calls.map(call => [call.rule, call.done]), [['31', false]]);
  assert.deepEqual(foulRows(status.calls).map(row => row.state + ' ' + row.detail), ['owed 360° turn owed']);
  // Sail away, then one circle of 10 m radius well clear of the mark.
  let time = .1;
  for (let i = 1; i <= 80; i++) status = step(time += .25, boat(1 + i, 0, Math.PI / 2));
  for (let i = 1; i <= 130; i++) { const angle = i * .05; status = step(time += .25, boat(81 + 10 * Math.sin(angle), 10 - 10 * Math.cos(angle), Math.PI / 2 - angle)); }
  assert.deepEqual(status.calls.map(call => [call.rule, call.done]), [['31', true]], 'A full turn clear of the mark does the penalty');
  assert.equal(status.remaining, 0);
  assert.deepEqual(foulRows(status.calls).map(row => row.state + ' ' + row.detail), ['done 360° turn done']);
  assert.equal(foulRows([{rule: '31', detail: 'Touched mark 1', done: false}, {rule: '10', detail: 'Port tack must keep clear', done: false}], 127)[0].detail, '360° turn owed · 120° turned');
  // A port-tack boat that touches a starboard boat owes the Two-Turns Penalty (RRS 10, 44.1); the second turn goes the same way.
  {
    const rules = raceRules(), windFrom = Math.PI / 2, port = windFrom - .8, starboard = windFrom + .8;
    const at = (time, own, peer, force = 0) => rules.update({time, stage: 2, countdown: 100, boat: own, peers: new Map([['starboard', {...peer, force}]]), marks: [], windFrom});
    const hull = (east, north, heading, sheet) => ({east, north, heading, speed: 4, sheet, cat: true});
    let time = 0, status;
    for (let i = -20; i <= 0; i++) status = at(time += .05, hull(4 * Math.cos(port) * i * .05, 4 * Math.sin(port) * i * .05, port, .5), hull(3 + 4 * Math.cos(starboard) * i * .05, 4 * Math.sin(starboard) * i * .05, starboard, -.5), i === 0 ? 50 : 0);
    assert.deepEqual(status.calls.map(call => [call.rule, call.turns, call.done]), [['10', 2, false]], 'Port tack touching starboard is called on rule 10 with two turns');
    assert.equal(status.remaining, 2);
    assert.equal(status.turnSide, 1, 'The pilot has an initial penalty turn direction');
    assert.deepEqual(foulRows(status.calls).map(row => row.detail), ['Two turns (720°) owed']);
    // Sail clear, then circle: one way once, the other way once (not counted), then the first way again.
    for (let i = 1; i <= 40; i++) status = at(time += .25, hull(-20 - 2 * i, 0, Math.PI), hull(60, 60, starboard, -.5));
    const circle = way => { for (let i = 1; i <= 130; i++) { const angle = i * .05; status = at(time += .25, hull(-100 + 10 * Math.sin(way * angle), way * (10 - 10 * Math.cos(angle)), way * angle), hull(60, 60, starboard, -.5)); } };
    circle(-1);
    assert.equal(status.remaining, 1, 'One full turn does half the Two-Turns Penalty');
    assert.equal(status.turnSide, -1, 'The pilot follows the first accepted turn even when the wind would favor the other side');
    assert.deepEqual(foulRows(status.calls).map(row => row.detail), ['Two turns (720°) owed · 1 of 2 done']);
    circle(1);
    assert.equal(status.remaining, 1, 'A turn the other way does not count as the second turn');
    assert.equal(status.turnSide, -1, 'The missed turn does not change the pilot direction');
    circle(-1);
    assert.deepEqual(status.calls.map(call => [call.rule, call.turned, call.done]), [['10', 2, true]], 'Two turns the same way do the penalty');
    assert.equal(status.remaining, 0);
    assert.deepEqual(foulRows(status.calls).map(row => row.detail), ['Two turns (720°) done']);
  }
  // A new heat starts the list again.
  assert.equal(rules.update({time: time + 1, stage: 0, countdown: 290, boat: boat(0, 300, 0), peers: new Map(), marks: [], windFrom: 0}).calls.length, 0);
  console.log('The race panel\'s start sequence, legs, order, reports and penalty list behave as specified.');
}

// Runs in the page: what the race clock and the panel show.
function look() {
  const clock = document.getElementById('hudRaceClock'), panel = document.getElementById('racePanel'), box = node => { const {top, bottom, left, right, width, height} = node.getBoundingClientRect(); return {top, bottom, left, right, width, height}; };
  const rows = id => [...document.querySelectorAll('#' + id + ' li')].map(item => ({text: item.textContent, state: item.dataset.state, current: item.getAttribute('aria-current')}));
  return {clock: {text: clock.textContent, label: clock.getAttribute('aria-label'), shown: clock.checkVisibility(), expanded: clock.getAttribute('aria-expanded'), ...box(clock)},
    line: document.getElementById('hudCompactReadout').textContent, header: box(document.querySelector('body > header')),
    panel: {open: panel.open, dismissed: panel.dataset.hudDismissed, shown: panel.checkVisibility(), ...box(panel)},
    sequence: rows('raceSequence'), note: document.querySelector('#raceSequence p').textContent, legs: rows('raceLegs'), order: rows('racePositions'), fouls: rows('raceFouls'),
    noFoul: document.querySelector('#raceFouls p').checkVisibility(), screen: [innerWidth, innerHeight]};
}

async function pages() {
  const {withSite} = await import('./check-timing-panel.mjs');
  const offline = () => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []}));
  const problems = [], report = [];
  await withSite(directory, async (browser, site) => {
    // A phone: the time to the start is a button at the end of the closed header.
    const phone = await browser.newContext({viewport: {width: 390, height: 760}, hasTouch: true, ...(engine === 'chromium' ? {isMobile: true} : {})});
    await phone.addInitScript(offline);
    const page = await phone.newPage();
    await page.goto(site + 'index.html?boat=Hobie16');
    await page.locator('#startupScreen').waitFor({state: 'hidden', timeout: 360000});
    await page.waitForFunction(() => /\d:\d\d/.test(document.getElementById('hudRaceClock').textContent), null, {timeout: 120000});
    const closed = await page.evaluate(look);
    if (!closed.clock.shown || !/^(In|Next) \d+:\d\d$/.test(closed.clock.text)) problems.push('the race clock reads ' + JSON.stringify(closed.clock.text));
    if (/\d:\d\d/.test(closed.line)) problems.push('the header line still carries the time: ' + JSON.stringify(closed.line));
    if (closed.clock.width < 44 || closed.clock.height < 44) problems.push('the race clock is ' + Math.round(closed.clock.width) + ' by ' + Math.round(closed.clock.height) + ' px');
    if (closed.clock.top < closed.header.top - .5 || closed.clock.bottom > closed.header.bottom + .5 || closed.clock.right > closed.header.right + .5) problems.push('the race clock is outside the header');
    if (closed.panel.shown || closed.clock.expanded !== 'false') problems.push('the race panel shows before it is asked for');
    await page.locator('#hudRaceClock').tap({timeout: 10000}).catch(() => problems.push('the race clock cannot be tapped'));
    await page.waitForFunction(() => document.querySelectorAll('#raceSequence li').length === 3 && document.querySelectorAll('#racePositions li').length > 0, null, {timeout: 30000}).catch(() => {});
    const open = await page.evaluate(look);
    if (!open.panel.shown || !open.panel.open || open.clock.expanded !== 'true') problems.push('a tap on the race clock does not open the race panel');
    if (open.panel.left < 0 || open.panel.right > open.screen[0] + .5 || open.panel.bottom > open.screen[1] + .5) problems.push('the race panel leaves the screen');
    if (open.sequence.length !== 3 || open.sequence.filter(row => row.state === 'now').length !== 1 || !open.note) problems.push('the start sequence shows ' + JSON.stringify(open.sequence));
    if (open.legs.length < 3 || open.legs.filter(row => row.state === 'now').length !== 1 || open.legs[0].text !== 'Start line' || open.legs.at(-1).text !== 'Finish line') problems.push('the legs show ' + JSON.stringify(open.legs));
    // The boat is alone: first if its start is open, or waiting for it.
    if (open.order.length !== 1 || !/^(1\.|–) .+ \(you\) · /.test(open.order[0].text) || open.order[0].current !== 'true') problems.push('the order shows ' + JSON.stringify(open.order));
    if (open.fouls.length || !open.noFoul) problems.push('a boat that touched nothing has ' + JSON.stringify(open.fouls));
    await page.locator('#hudRaceClock').tap({timeout: 10000}).catch(() => problems.push('the race clock cannot be tapped again'));
    const again = await page.evaluate(look);
    if (again.panel.shown || again.clock.expanded !== 'false') problems.push('a second tap does not put the race panel away');
    report.push('on a 390×760 phone the header ends in ' + JSON.stringify(closed.clock.text) + ', a tap opens the panel with ' + open.sequence.length + ' steps, ' + open.legs.length + ' legs and this boat in the order, and the next tap puts it away');
    await phone.close();

    // Two players in one room each see the other in the order even when announcements that they read the report are
    // lost: the first player's announcement on joining is removed (the ones it sends again are kept), and every one of
    // the second player's is removed, so the two reach each other only through the first player's announcement sent
    // again and then the second player's reports. A player whose client announces another format, standing in for an older
    // client, is sent none.
    const call = 'raceLegProtocol.send(raceLegFormat,{target:id}).catch(()=>{});', onJoin = '      ' + call + '\n', format = 'sailViewFormat=1,raceLegFormat=1;';
    for (const current of [true, false]) {
      const context = await browser.newContext({viewport: {width: 1100, height: 700}}), room = 'race-order-' + Number(current);
      await context.addInitScript(offline);
      const join = async change => {
        const tab = await context.newPage();
        if (change) await tab.route(/\/fleet\.mjs/, async route => {
          const response = await route.fetch(), text = await response.text();
          assert(text.includes(onJoin) && text.includes(format), 'The fleet module announces the race report where this check changes it');
          const body = change === 'lost' ? text.split(call).join('') : change === 'join-lost' ? text.replace(onJoin, '') : text.replace(format, 'sailViewFormat=1,raceLegFormat=0;');
          await route.fulfill({response, body});
        });
        await tab.goto(site + 'index.html?boat=Hobie16&room=' + room + '&join=1&quality=fast&mpdebug=1');
        return tab;
      };
      const first = await join(current ? 'join-lost' : undefined), second = await join(current ? 'lost' : 'older'), sent = /race leg sent to (\d+) of (\d+) peers/;
      await Promise.all([first, second].map(tab => tab.waitForFunction(() => /\b2 online/.test(document.querySelector('#online')?.textContent ?? ''), null, {timeout: 360000})));
      await first.waitForFunction(pattern => oceanMultiplayerLog.some(line => new RegExp(pattern).test(line)), sent.source, {timeout: 240000});
      // On a large screen the panel is always there and its lists open on a click.
      for (const tab of [first, second]) {
        await tab.locator('#startupScreen').waitFor({state: 'hidden', timeout: 360000});
        if (await tab.evaluate(() => document.getElementById('raceDetail').open)) problems.push('on a large screen the lists are open before they are asked for');
        await tab.locator('#raceDetail > summary').click({timeout: 30000}).catch(() => problems.push('the lists of the race panel cannot be opened'));
      }
      if (current) await Promise.all([first, second].map(tab => tab.waitForFunction(() => document.querySelectorAll('#racePositions li').length === 2, null, {timeout: 240000}).catch(() => {})));
      else await Promise.all([first.waitForTimeout(8000), second.waitForFunction(() => document.querySelectorAll('#racePositions li').length === 1, null, {timeout: 60000}).catch(() => {})]);
      const lines = (await first.evaluate(() => oceanMultiplayerLog)).map(line => sent.exec(line)).filter(Boolean).map(([, to, of]) => to + ' of ' + of);
      const [mine, theirs] = [await first.evaluate(look), await second.evaluate(look)];
      if (current) {
        if (lines.at(-1) !== '1 of 1') problems.push('with two current players the report goes to ' + lines.at(-1));
        for (const [who, seen] of [['first', mine], ['second', theirs]])
          if (seen.order.length !== 2 || seen.order.filter(row => /\(you\)/.test(row.text)).length !== 1 || !seen.order.every((row, i) => row.text.startsWith(i + 1 + '. ') || row.text.startsWith('– ')))
            problems.push('the ' + who + ' player\'s order shows ' + JSON.stringify(seen.order.map(row => row.text)));
        report.push('two players each list both boats (' + mine.order.map(row => row.text).join('; ') + ')');
      } else {
        if ([...new Set(lines)].join() !== '0 of 1') problems.push('a player who does not announce the report was sent it: ' + lines.join());
        if (theirs.order.length !== 1) problems.push('a player who announced nothing lists ' + JSON.stringify(theirs.order.map(row => row.text)));
        report.push('a player who does not announce the report is sent none');
      }
      await context.close();
    }
  }, engine);
  assert.deepEqual(problems, [], problems.join('; '));
  console.log('In ' + engine + ': ' + report.join('; ') + '.');
}

logic();
if (engine) await pages();
