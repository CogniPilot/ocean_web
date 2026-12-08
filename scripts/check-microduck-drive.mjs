// Every MicroDuck key and stick deflection walks. Pollen's walking policy stands still for
// slow commands, so this drives the island physics worker with the commands the keys send.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withSite} from './check-timing-panel.mjs';

const [target] = process.argv.slice(2);
assert(target, 'Usage: node scripts/check-microduck-drive.mjs SITE_DIR_OR_URL');
const terrain = JSON.parse(await readFile(new URL('fixtures/microduck-boardwalk.json', import.meta.url), 'utf8'));

async function drive({terrain, forward, fast}) {
  const {microduckPace, microduckFast} = await import('./microduck-training.mjs');
  const worker = new Worker('./microduck-worker.mjs', {type: 'module'});
  let onFrame, onError;
  worker.onmessage = ({data}) => data.error ? onError(Error(data.error)) : onFrame(data);
  worker.onerror = event => onError(Error(event.message));
  const request = command => new Promise((resolve, reject) => {
    onFrame = resolve; onError = reject; worker.postMessage(command);
  });
  try {
    const initial = await request({terrain, rollers: false, positionServo: false, warmAlternate: false});
    const base = [microduckPace(forward), 0, 0], twist = fast ? microduckFast(base) : base;
    let frame = initial, minUp = 1;
    for (let i = 0; i < 250; i++) {
      frame = await request({motion: 'walk', twist: i < 9 ? [0, 0, 0] : twist, steps: 1});
      minUp = Math.min(minUp, frame.rig[11]);
    }
    const heading = Math.atan2(initial.rig[6], initial.rig[3]);
    const dx = frame.rig[0] - initial.rig[0], dy = frame.rig[1] - initial.rig[1];
    worker.terminate();
    return {twist, along: dx * Math.cos(heading) + dy * Math.sin(heading), minUp};
  } catch (error) {
    worker.terminate();
    throw error;
  }
}

const cases = [
  {name: 'W', forward: 1, sign: 1},
  {name: 'S', forward: -1, sign: -1},
  {name: 'half stick forward', forward: .5, sign: 1},
  {name: 'half stick back', forward: -.5, sign: -1},
  {name: 'Shift+S', forward: -1, fast: true, sign: -1},
  {name: 'no key', forward: 0, sign: 0},
];
await withSite(target, async (browser, site) => {
  const page = await browser.newPage();
  const url = new URL('microduck-drive-check.html', site).href;
  await page.route(url, route => route.fulfill({contentType: 'text/html', body: '<title>MicroDuck drive check</title>'}));
  await page.goto(url);
  for (const row of cases) {
    const result = await page.evaluate(drive, {terrain, forward: row.forward, fast: !!row.fast});
    console.log(JSON.stringify({key: row.name, twist: result.twist, metres: +result.along.toFixed(3), minUp: +result.minUp.toFixed(3)}));
    assert.ok(result.minUp > .85, `${row.name}: the duck tipped (up ${result.minUp})`);
    if (row.sign) assert.ok(row.sign * result.along > .25, `${row.name}: moved ${result.along.toFixed(3)} m in 4.8 s`);
    else assert.ok(Math.abs(result.along) < .05, `no key: drifted ${result.along.toFixed(3)} m`);
  }
});
