// On a phone-sized touch screen the Hobie 16's instruments and controls leave the middle of the screen
// to the boat. The closed header is one row: a small compass, then speed, apparent wind and next mark, and at its end the time
// to the start, which is the button that opens the race panel. The
// rudder and the mainsheet are one row each, directly above a bottom bar that holds Trim and Players.
// Held sideways, the rudder is under the left thumb, the mainsheet under the right, and the bar is at the top right.
// The list of players and the trim panel open from that bar and close again, the frame rate stays with
// the timing panel, every control is a 44-pixel touch target, and all of it covers a bounded share of
// the screen. Run as `node scripts/check-mobile-hud.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {withSite} from './check-timing-panel.mjs';

/** Two phones upright and one on its side, in CSS pixels, with the share of the screen the controls may cover. */
// The header is as wide as its text, so the share moves by a few tenths of a percent with the readings.
export const phoneScreens = [[390, 760, .26], [360, 640, .30], [760, 390, .27], [640, 360, .32]];

// Runs in the page. Where each part is, what is drawn at its centre, and the touch targets in view.
function measure() {
  const box = node => {
    const {top, bottom, left, right, width, height} = node.getBoundingClientRect();
    const found = document.elementFromPoint(left + width / 2, top + height / 2);
    // Drawn: the topmost element there is this one, part of it, or what it sits in. Anything else covers it.
    return {top, bottom, left, right, width, height, shown: node.checkVisibility() && height > 0, drawn: Boolean(found) && (node.contains(found) || found.contains(node))};
  };
  const at = id => box(document.getElementById(id));
  const parts = {header: box(document.querySelector('body > header')), bar: box(document.querySelector('.control-toolbar'))};
  // A drag in the middle of the foot of the screen has to reach the view behind the controls.
  parts.middleFree = document.elementFromPoint(innerWidth / 2, innerHeight - 30)?.tagName === 'CANVAS';
  for (const id of ['hobieRudderPanel', 'hobieQuickTrim', 'hobieTrimButton', 'hudPlayers', 'hudCompactReadout', 'hudRaceClock', 'runStats', 'fleetRoster', 'racePanel', 'crewTrim', 'dial']) parts[id] = at(id);
  const targets = [...document.querySelectorAll('body > header button, #hobieCockpit button, #hobieCockpit input[type=range], .control-toolbar button')]
    .filter(node => node.checkVisibility()).map(node => { const {width, height} = node.getBoundingClientRect(); return [node.id || node.textContent.trim(), Math.round(width * 10) / 10, Math.round(height * 10) / 10]; });
  const covered = ['header', 'hobieRudderPanel', 'hobieQuickTrim', 'bar'].reduce((sum, name) => sum + parts[name].width * parts[name].height, 0) / (innerWidth * innerHeight);
  // The small compass: in view, and with a face drawn on it.
  const mini = document.getElementById('hudMiniCompass'), ink = mini.checkVisibility() ? mini.getContext('2d').getImageData(0, 0, mini.width, mini.height).data : [];
  let painted = 0; for (let i = 3; i < ink.length; i += 4) if (ink[i]) painted++;
  parts.compass = {...box(mini), painted: painted / (mini.width * mini.height)};
  return {...parts, targets, covered, compact: document.body.dataset.hudCompact, line: document.getElementById('hudCompactReadout').textContent.trim(), clock: document.getElementById('hudRaceClock').textContent.trim(),
    players: document.getElementById('hudPlayers').textContent.trim(), rosterOpen: document.getElementById('hudPlayers').getAttribute('aria-expanded'),
    trimOpen: document.getElementById('hobieTrimButton').getAttribute('aria-expanded'), rows: document.querySelectorAll('#fleetEntries tr').length};
}

async function main() {
  const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2), problems = [], shares = [];
  await withSite(directory, async (browser, site) => {
    for (const [width, height, share] of phoneScreens) {
      const context = await browser.newContext({viewport: {width, height}, hasTouch: true, ...(engine === 'chromium' ? {isMobile: true} : {})});
      // No public relay is contacted: the saved network settings name an address nothing listens on.
      await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
      // A sailor who once asked for the frame rate still gets it only with the timing panel on a small screen.
      await context.addInitScript(() => { for (const kind of ['touch', 'desktop']) localStorage.setItem('ocean-hud-v1-' + kind, JSON.stringify({performance: true})); });
      const page = await context.newPage(), where = width + '×' + height + ': ', span = part => Math.round(part.top) + ' to ' + Math.round(part.bottom);
      const report = text => problems.push(where + text);
      // A control that something covers cannot be tapped. That is reported, not waited out.
      const tap = id => page.locator('#' + id).tap({timeout: 10000}).catch(() => report(id + ' cannot be tapped'));
      await page.goto(site + 'index.html?boat=Hobie16');
      await page.locator('#hobieCockpit:not([hidden]) #hobieRudderPanel').waitFor({timeout: 240000});
      await page.waitForFunction(() => /\d/.test(document.getElementById('hudPlayers').textContent) && /\d:\d\d/.test(document.getElementById('hudRaceClock').textContent), null, {timeout: 120000});
      await page.locator('#startupScreen').waitFor({state: 'hidden', timeout: 120000});
      const seen = await page.evaluate(measure);
      if (seen.compact !== 'true') report('the small-screen layout is not in use');
      // The compass is always in view: closed, it is the button that opens the header.
      if (seen.compass.top < seen.header.top - .5 || seen.compass.bottom > seen.header.bottom + .5 || seen.compass.left < seen.header.left - .5) report('the small compass is outside the header');
      if (!seen.compass.shown || seen.compass.width < 40 || seen.compass.painted < .5) report('the closed header shows no compass: ' + JSON.stringify([seen.compass.shown, Math.round(seen.compass.width), seen.compass.painted.toFixed(2)]));
      if (seen.header.height > 50) report('the closed header is ' + Math.round(seen.header.height) + ' px tall, more than one row');
      // One line in the header: speed, apparent wind and the next mark. The time to the start is the button at its end.
      if (!seen.hudCompactReadout.shown || !/^\d+\.\d kn · AW \d+ kn( · .+ \d+ m)?$/.test(seen.line)) report('the header line reads ' + JSON.stringify(seen.line));
      if (!seen.hudRaceClock.shown || !/^(In|Next) \d+:\d\d$/.test(seen.clock)) report('the race clock reads ' + JSON.stringify(seen.clock));
      // On the narrowest screen the line may fold once. It still fits the one row beside its button.
      if (seen.hudCompactReadout.height > 34) report('the header text takes ' + Math.round(seen.hudCompactReadout.height) + ' px, more than two lines');
      // A screen reader hears the line itself as the button's name, and what it does as its description.
      const spoken = await page.locator('#hudCompactReadout').evaluate(node => ({label: node.getAttribute('aria-label'),
        hint: document.getElementById(node.getAttribute('aria-describedby') ?? '')?.textContent.trim() ?? ''}));
      if (spoken.label !== null || !spoken.hint) report('the header line is not read as its text with a hint: ' + JSON.stringify(spoken));
      // The readings change while the check runs, so the name is matched by its form.
      else if (!await page.getByRole('button', {name: /^\d+\.\d kn · AW \d+ kn/}).count()) report('no button is named by the header line ' + JSON.stringify(seen.line));
      const sideways = width > height, rudder = seen.hobieRudderPanel, sheet = seen.hobieQuickTrim;
      for (const id of ['hobieRudderPanel', 'hobieQuickTrim']) {
        if (!seen[id].shown || !seen[id].drawn) report(id + ' is not in view');
        if (seen[id].height > 48) report(id + ' is ' + Math.round(seen[id].height) + ' px tall, more than one row');
      }
      if (sideways) {
        // Two thumbs: the rudder in the bottom left corner, the mainsheet in the bottom right, the bar at the top right, and the middle of the foot left free.
        if (rudder.left > 12 || rudder.right > width * .45 || rudder.bottom < height - 12) report('the rudder is not under the left thumb: ' + [rudder.left, rudder.right, rudder.bottom].map(Math.round));
        if (sheet.right < width - 12 || sheet.left < width * .55 || sheet.bottom < height - 12) report('the mainsheet is not under the right thumb: ' + [sheet.left, sheet.right, sheet.bottom].map(Math.round));
        if (seen.bar.top > 12 || seen.bar.right < width - 12 || seen.bar.left < seen.header.right) report('the bar is not at the top right, clear of the header: ' + [seen.bar.left, seen.bar.top, seen.bar.right].map(Math.round) + ' against a header ending at ' + Math.round(seen.header.right));
        if (!seen.middleFree) report('the middle of the foot of the screen does not reach the view');
      } else {
        // The rudder above the mainsheet above the bar, at the foot of the screen.
        for (const [upper, lower] of [['hobieRudderPanel', 'hobieQuickTrim'], ['hobieQuickTrim', 'bar']])
          if (seen[upper].bottom > seen[lower].top + .5) report(upper + ' (' + span(seen[upper]) + ') is not above ' + lower + ' (from ' + Math.round(seen[lower].top) + ')');
        if (seen.bar.bottom > height || rudder.top < height * .55) report('the controls run from ' + Math.round(rudder.top) + ' to ' + Math.round(seen.bar.bottom) + ', not at the foot of the screen');
      }
      for (const id of ['hobieTrimButton', 'hudPlayers'])
        if (!seen[id].shown || !seen[id].drawn || seen[id].top < seen.bar.top - .5 || seen[id].bottom > seen.bar.bottom + .5) report(id + ' is not on the bar');
      // Nothing else is open until it is asked for, and the frame rate is not shown.
      for (const id of ['fleetRoster', 'racePanel', 'crewTrim', 'runStats']) if (seen[id].shown) report(id + ' is shown before it is asked for');
      shares.push(width + '×' + height + ' ' + (100 * seen.covered).toFixed(1) + '%');
      if (seen.covered > share) report('the header and controls cover ' + (100 * seen.covered).toFixed(1) + '% of the screen, over ' + 100 * share + '%');
      const small = seen.targets.filter(([, w, h]) => w < 43.5 || h < 43.5);
      if (small.length) report('touch targets under 44 px: ' + JSON.stringify(small));
      // The header opens to the compass and closes again. Open, it still shows no frame rate and names the mark once.
      await tap('hudCompactReadout');
      const opened = await page.evaluate(measure);
      if (!opened.dial.shown) report('a tap on the header does not open the compass');
      if (opened.compass.shown) report('the open header shows two compasses');
      if (opened.runStats.shown) report('the open header shows the frame rate with the timing panel closed');
      await tap('hudMinimize');
      // Players: one tap shows the list clear of the controls, the next puts it away.
      await tap('hudPlayers');
      await page.locator('#fleetRoster[open]').waitFor({timeout: 10000}).catch(() => {});
      const listed = await page.evaluate(measure);
      if (!listed.fleetRoster.shown || !listed.fleetRoster.drawn || listed.rows < 1 || listed.rosterOpen !== 'true' || listed.fleetRoster.top < 0 || listed.fleetRoster.right > width + .5)
        report('a tap on Players does not show the list: ' + JSON.stringify([listed.rows, listed.rosterOpen, span(listed.fleetRoster)]));
      for (const id of ['hobieRudderPanel', 'hobieQuickTrim']) if (!listed[id].drawn) report('the open list covers ' + id);
      // The header takes no touches, so what is drawn over it is found by where the two are.
      const list = listed.fleetRoster, line = listed.hudCompactReadout;
      if (list.left < line.right && line.left < list.right && list.top < line.bottom && line.top < list.bottom) report('the open list covers the header line');
      await tap('hudPlayers');
      await page.locator('#fleetRoster:not([open])').waitFor({state: 'attached', timeout: 10000}).catch(() => {});
      const unlisted = await page.evaluate(measure);
      if (unlisted.fleetRoster.shown || unlisted.rosterOpen !== 'false') report('a second tap on Players does not put the list away');
      // Trim: the same, from the bar.
      await tap('hobieTrimButton');
      const trimming = await page.evaluate(measure);
      if (!trimming.crewTrim.shown || trimming.trimOpen !== 'true') report('a tap on Trim does not open the trim panel');
      await tap('hobieTrimButton');
      const trimmed = await page.evaluate(measure);
      if (trimmed.crewTrim.shown || trimmed.trimOpen !== 'false') report('a second tap on Trim does not close the trim panel');
      await context.close();
    }
  }, engine);
  assert.deepEqual(problems, [], 'The small-screen instruments and controls are where a sailor needs them');
  console.log('In ' + engine + ', on a phone the Hobie 16 shows a one-line header, one row each for rudder and mainsheet, and Trim and Players on the bottom bar. They cover ' + shares.join(', ') + ' of the screen.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
