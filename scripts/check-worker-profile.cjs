const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {readFileSync} = require('node:fs');
const {chromium} = require('playwright');

async function main() {
  const profile = readFileSync('viewer/worker-profile.mjs', 'utf8');
  const worker = `
    import {beginWorkerJob,createProfiledWorker} from './worker-profile.mjs';
    self.onmessage = async ({data}) => {
      if (data.nest) {
        const child = createProfiledWorker('./worker.mjs', 'Solver');
        child.postMessage({budget: 10});
        return;
      }
      if (!('budget' in data)) throw Error('Unexpected application message');
      const job = beginWorkerJob('Advance', data.budget);
      await new Promise(resolve => setTimeout(resolve, 20));
      job?.phase('Custom model operation', 'solve');
      job?.phase('Legacy phase');
      job?.phase('Future phase', 'unknown');
      job?.finish();
      postMessage('done');
    };`;
  const server = createServer((req, res) => {
    const payload = {'/worker-profile.mjs': profile, '/worker.mjs': worker}[req.url.split('?')[0]];
    res.setHeader('Content-Type', payload ? 'text/javascript' : 'text/html');
    res.end(payload ?? '<title>Worker profiling</title>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
    try {
      const page = await browser.newPage();
      await page.goto('http://127.0.0.1:' + server.address().port);
      await page.evaluate(async () => {
        const {createProfiledWorker, workerSnapshot, watchWorkers, clearWorkerSamples} = await import('./worker-profile.mjs');
        Object.assign(window, {workerSnapshot, clearWorkerSamples, watchWorkers});
        window.stopWatching = watchWorkers();
        const otherRevision = await import('./worker-profile.mjs?v=second');
        window.workers = Array.from({length: 6}, (_, i) => {
          const worker = (i % 2 ? otherRevision.createProfiledWorker : createProfiledWorker)('./worker.mjs', 'Pool');
          worker.postMessage({budget: i + 1});
          return worker;
        });
        workers[0].postMessage({nest: true});
      });
      await page.waitForFunction(() => workerSnapshot().length === 7 && workerSnapshot().every(row => row.last));
      const rows = await page.evaluate(() => workerSnapshot());
      assert.equal(new Set(rows.map(row => row.id)).size, 7);
      for (const row of rows) {
        const budget = row.id.includes('/') ? 10 : Number(row.id.split('#')[1]);
        assert.equal(row.last.budgetMs, budget);
        assert.equal(row.late, 1);
        assert.deepEqual(row.last.phases.map(([name, , category]) => [name, category]), [
          ['Custom model operation', 'solve'], ['Legacy phase', 'other'], ['Future phase', 'other']
        ]);
      }
      // A slower absolute job with a generous deadline should win live, but the
      // earlier job with the tighter deadline should remain the window's worst.
      await page.evaluate(() => workers[0].postMessage({budget: 1000}));
      await page.waitForFunction(() => workerSnapshot()[0].last.budgetMs === 1000);
      const worst = await page.evaluate(() => {
        const at = performance.timeOrigin + performance.now();
        return [workerSnapshot(at, 2000)[0].job?.budgetMs,
          workerSnapshot(at + 10001, 10000)[0].job?.budgetMs ?? null];
      });
      assert.deepEqual(worst, [1, null]);
      const peak = await page.evaluate(() => {
        const at = workerSnapshot()[0].last.end;
        return [workerSnapshot(at, 0, 2000)[0].peakRatio,
          workerSnapshot(at + 2001, 0, 2000)[0].peakRatio,
          workerSnapshot(at + 2001, 0, 10000)[0].peakRatio];
      });
      const firstTask = rows[0].last;
      assert.deepEqual(peak, [(firstTask.end - firstTask.start) / firstTask.budgetMs, 0,
        (firstTask.end - firstTask.start) / firstTask.budgetMs]);
      await page.evaluate(() => { clearWorkerSamples(); workers[0].terminate(); });
      assert.deepEqual(await page.evaluate(() => workerSnapshot().map(row => row.measured)), [0, 0, 0, 0, 0]);
      await page.evaluate(() => { stopWatching(); workers.forEach(worker => worker.terminate()); });
      assert.equal(await page.evaluate(() => workerSnapshot().length), 0);
      console.log('Six concurrent workers and a nested worker reported independent timings and deadlines.');
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
