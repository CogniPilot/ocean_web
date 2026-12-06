// The opening dialog keeps the button that starts the simulation in view at every window size: for a
// solo visitor, for one who follows an invitation and for one who hosts a private server. Every other
// control can still be scrolled into view clear of it. A solo and an invited visitor get the short
// dialog, with the vehicle to choose and the world, the server list and the rest behind More options, and an invited
// visitor's fits a phone without scrolling. Every page names the site icon.
// The pages are opened with `menu` in the address, which shows the dialog from a source tree as a packaged site does.
// Run as `node scripts/check-entry-dialog.mjs [engine] [directory]`.
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {withSite} from './check-timing-panel.mjs';

/** Laptop, short laptop, phone upright and phone on its side. */
export const entrySizes = [[1280, 800], [1366, 650], [390, 760], [740, 360]];
const visits = [
  {name: 'a solo visitor', query: '?menu=1', button: 'Start simulation', folded: true, focus: 'pickSolo', start: page => page.locator('#launchFleet').click()},
  // The button is outside the form it submits. A click on it and Enter in a field both start the simulation.
  // The focus is on the start button, so Enter joins straight from an invitation.
  {name: 'an invited visitor', query: '?menu=1&room=entry-check&join=1', button: 'Join this fleet', folded: true, focus: 'launchFleet', fits: '390×760',
    start: page => page.locator('#entryPlayerName').press('Enter')},
  // A visitor who has to pick or host a server gets the options open.
  {name: 'a visitor hosting a private server', query: '?menu=fleet', folded: false, focus: 'pickSolo', async prepare(page) {
    await page.getByLabel('Host a server').check();
    await page.locator('#fleetAccess').selectOption('private');
  }},
];

// Runs in the page. Where the start button is, what is drawn at its centre, and whether the last
// other control can be brought into view clear of it.
function measure() {
  const dialog = document.getElementById('vehiclePicker'), button = document.getElementById('launchFleet');
  const edges = node => { const {top, bottom, left, width, height} = node.getBoundingClientRect(); return {top, bottom, x: left + width / 2, y: top + height / 2}; };
  const drawn = (node, at) => { const found = document.elementFromPoint(at.x, at.y); return found === node || node.contains(found); };
  const controls = [...dialog.querySelectorAll('button, select, input')].filter(node => node !== button && node.checkVisibility());
  const last = controls.at(-1);
  last.scrollIntoView({block: 'end'});
  const lastAt = edges(last), beside = edges(button), lastDrawn = drawn(last, lastAt);
  // Back to how the dialog opens, whichever element does the scrolling.
  for (const node of [dialog, ...dialog.querySelectorAll('*')]) node.scrollTop = 0;
  const at = edges(button);
  const scrolls = [dialog, ...dialog.querySelectorAll('*')].some(node => node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY));
  return {text: button.textContent.trim(), scrolls, button: at, buttonDrawn: drawn(button, at), dialog: edges(dialog), height: innerHeight,
    last: last.textContent.trim() || last.id, lastAt, beside, lastDrawn};
}

async function main() {
  const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2);
  for (const name of (await readdir(directory)).filter(name => name.endsWith('.html')))
    assert.match(await readFile(directory + '/' + name, 'utf8'), /<link rel="icon" href="favicon\.svg"/, name + ' names the site icon');
  const problems = [];
  await withSite(directory, async (browser, site) => {
    for (const visit of visits) {
      const context = await browser.newContext({viewport: {width: entrySizes[0][0], height: entrySizes[0][1]}});
      // No public relay is contacted: the saved network settings name an address nothing listens on.
      await context.addInitScript(() => localStorage.setItem('ocean-web-network-v1', JSON.stringify({discoveryRelays: ['ws://127.0.0.1:9/signal'], stunServers: []})));
      const page = await context.newPage();
      await page.goto(site + 'index.html' + visit.query);
      await page.locator('#vehiclePicker[open]').waitFor({timeout: 120000});
      // The scrolling region can take the focus a dialog gives on opening, and then shows a focus ring around every field.
      const focused = await page.evaluate(() => document.activeElement.id || document.activeElement.className);
      if (focused !== visit.focus) problems.push(visit.name + ': the dialog opens with the focus on ' + focused);
      if (await page.evaluate(() => document.getElementById('entryOptions').open) === visit.folded)
        problems.push(visit.name + ': More options is ' + (visit.folded ? 'open' : 'closed') + ' when the dialog opens');
      if (!await page.locator('#vehicleType').isVisible()) problems.push(visit.name + ': the vehicle cannot be chosen when the dialog opens');
      if (visit.folded && await page.locator('#worldType').isVisible()) problems.push(visit.name + ': the world is shown before More options is opened');
      await visit.prepare?.(page);
      // A folded dialog is measured as it opens and again with its options shown.
      for (const shown of visit.folded ? [false, true] : [true]) for (const [width, height] of entrySizes) {
        if (shown && visit.folded && width === entrySizes[0][0]) {
          await page.locator('#entryOptions > summary').click();
          if (!await page.locator('#worldType').isVisible()) problems.push(visit.name + ': More options does not show the world');
        }
        await page.setViewportSize({width, height});
        const seen = await page.evaluate(measure), where = visit.name + (shown && visit.folded ? ' with More options' : '') + ' at ' + width + '×' + height + ': ';
        if (!shown && visit.fits === width + '×' + height && seen.scrolls) problems.push(where + 'the short dialog has to be scrolled');
        const span = at => Math.round(at.top) + ' to ' + Math.round(at.bottom);
        if (visit.button && seen.text !== visit.button) problems.push(where + 'the start button reads ' + seen.text);
        if (seen.button.top < seen.dialog.top || seen.button.bottom > seen.dialog.bottom || seen.button.bottom > seen.height || !seen.buttonDrawn)
          problems.push(where + 'the start button is at ' + span(seen.button) + ' and the dialog shows ' + span(seen.dialog));
        if (!seen.lastDrawn || seen.lastAt.top < seen.dialog.top || seen.lastAt.bottom > seen.dialog.bottom ||
          (seen.lastAt.bottom > seen.beside.top + 0.5 && seen.lastAt.top < seen.beside.bottom - 0.5))
          problems.push(where + seen.last + ' cannot be scrolled into view clear of the start button');
      }
      if (visit.start) {
        await page.setViewportSize({width: entrySizes[0][0], height: entrySizes[0][1]});
        await visit.start(page);
        await page.locator('#vehiclePicker:not([open])').waitFor({state: 'attached', timeout: 60000}).catch(() => problems.push(visit.name + ': the dialog did not close when the simulation was started'));
      }
      const icon = await page.evaluate(async () => { const response = await fetch(document.querySelector('link[rel=icon]').href); return [response.status, response.headers.get('content-type')]; });
      assert.deepEqual(icon, [200, 'image/svg+xml'], 'The site icon is served');
      await context.close();
    }
  }, engine);
  assert.deepEqual(problems, [], 'The start button and every other control can be reached');
  console.log('In ' + engine + ', the opening dialog shows its start button at ' + entrySizes.map(size => size.join('×')).join(', ') +
    ' for ' + visits.map(visit => visit.name).join(', ') + ', and every page names the site icon.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
