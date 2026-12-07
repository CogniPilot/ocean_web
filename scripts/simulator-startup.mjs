import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

export async function withStartupSite(directory, prefix, run) {
  const server = spawn(process.execPath, [
    fileURLToPath(new URL('./serve-viewer.mjs', import.meta.url)), directory, '0',
  ], {stdio: ['ignore', 'pipe', 'inherit']});
  const lines = createInterface({input: server.stdout});
  try {
    const [line] = await once(lines, 'line');
    const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    return await run(new URL(prefix, origin + '/'));
  } finally {
    lines.close();
    server.kill();
  }
}

function muteSound() {
  localStorage.setItem('ocean_web.audioMuted', 'on');
  localStorage.setItem('ocean_web.effectsVolume', '0');
  localStorage.setItem('ocean_web.musicVolume', '0');
}

function sampleStartup() {
  return {
    url: location.href,
    picker: Boolean(document.querySelector('#vehiclePicker[open]')),
    loading: document.querySelector('#startupScreen')?.hidden === false,
    title: document.querySelector('#startupTitle')?.textContent,
    status: document.querySelector('#startupStatus')?.textContent,
    runtime: document.body?.dataset.runtime,
    time: Number(document.body?.dataset.simTime) || 0,
  };
}

async function waitForPage(evaluate, label, predicate) {
  const deadline = Date.now() + 120000;
  let page;
  do {
    page = await evaluate(sampleStartup);
    if (page.title?.includes('Unable to start')) break;
    if (predicate(page)) return page;
    await delay(500);
  } while (Date.now() < deadline);
  throw Error(label + ' · ' + JSON.stringify(page));
}

export async function checkSimulatorStartup(site, {navigate, evaluate, click}) {
  // Set audio preferences on the site origin before a trusted Start click.
  await navigate(new URL('favicon.svg', site).href);
  await evaluate(muteSound);
  const vehicles = [
    ['Hobie 16', '?menu=1&quality=fast', 'sailing'],
    ['RDD2', '?control=drone&quality=fast', 'flight'],
    ['Piccard', '?control=sub&quality=fast', 'submarine'],
    ['MicroDuck', '?control=microduck&quality=fast', 'habitat'],
  ];
  const failures = [];
  for (const [label, query, runtime] of vehicles) {
    try {
      await navigate(new URL(query, site).href);
      if (runtime === 'sailing') {
        await waitForPage(evaluate, 'Opening dialog did not appear', page => page.picker);
        await click('#launchFleet');
      }
      const page = await waitForPage(evaluate, label + ' did not start', page =>
        !page.picker && !page.loading && page.runtime === runtime && page.time >= .5);
      console.log(label + ' started and advanced to ' + page.time.toFixed(2) + ' s');
    } catch (error) {
      console.error(label + ' · ' + error.message);
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, failures.length + ' simulator startup checks failed');
}
