import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {appendFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

async function fakeRunner(log) {
  if (process.argv.includes('--capabilities')) {
    console.log(JSON.stringify({maxLanes: 8, token: 'test-token'}));
    return;
  }
  const pid = process.pid;
  const reserved = Number(process.env.RUMOCA_CUDA_HEAP_LANES);
  const record = event => appendFileSync(log, JSON.stringify({event, pid, reserved}) + '\n');
  process.on('SIGTERM', async () => {
    record('closing');
    await delay(100);
    record('closed');
    process.exit(0);
  });
  record('started');
  for await (const line of createInterface({input: process.stdin})) {
    const request = JSON.parse(line);
    assert.equal(request.lanes.length, reserved);
    record(request.op);
    if (request.outputs.includes('wait')) await delay(300);
    console.log(JSON.stringify({ok: true, lanes: request.lanes.map(() => ({})), pid, reserved}));
  }
}

async function checkSessions() {
  const directory = mkdtempSync(join(tmpdir(), 'ocean-session-test-'));
  const log = join(directory, 'events.jsonl');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const {port} = socket.address();
  socket.close();
  await once(socket, 'close');

  const base = 'http://127.0.0.1:' + port;
  const service = spawn(process.execPath, [
    fileURLToPath(new URL('../tools/serve-training.mjs', import.meta.url)),
    String(port), base, 'test-plant', process.execPath, fileURLToPath(import.meta.url), '--fake-runner', log
  ], {stdio: ['ignore', 'pipe', 'inherit']});
  const exited = once(service, 'close');
  const events = () => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  };
  async function waitFor(predicate) {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (await predicate()) return;
      await delay(10);
    }
    throw Error('Timed out waiting for training service');
  }
  async function request(path, method = 'GET', data) {
    const response = await fetch(base + '/api/training/' + path, {
      method, signal: AbortSignal.timeout(5000),
      ...(data && {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)})
    });
    return {status: response.status, body: await response.json()};
  }
  const create = () => request('sessions', 'POST', {plant: 'test-plant', token: 'test-token'});
  try {
    await waitFor(async () => (await request('capabilities').catch(() => null))?.body.maxCount === 8);
    const created = await create();
    assert.equal(created.status, 201);
    const path = 'sessions/' + created.body.id;
    const batch = (op, count, outputs = []) => request(path, 'POST', {
      op, lanes: Array.from({length: count}, () => ({inputs: {}})), outputs
    });
    assert.deepEqual(events(), []);
    assert.equal((await batch('advance', 2)).status, 400);
    const first = await batch('reset', 2);
    assert.equal(first.status, 200);
    assert.equal(first.body.reserved, 2);
    assert.equal((await batch('advance', 2)).body.pid, first.body.pid);
    assert.equal((await batch('reset', 2)).body.pid, first.body.pid);
    const busy = batch('advance', 2, ['wait']);
    await waitFor(() => events().filter(row => row.event === 'advance').length === 2);
    assert.equal((await batch('reset', 4)).status, 409);
    assert.equal((await busy).status, 200);
    const resized = await batch('reset', 4);
    assert.equal(resized.status, 200);
    assert.equal(resized.body.reserved, 4);
    assert.notEqual(resized.body.pid, first.body.pid);
    assert.deepEqual(events().map(row => row.event),
      ['started', 'reset', 'advance', 'reset', 'advance', 'closing', 'closed', 'started', 'reset']);
    assert.equal((await batch('advance', 2)).status, 400);

    const shrinking = batch('reset', 1);
    await waitFor(() => events().some(row => row.event === 'closing' && row.pid === resized.body.pid));
    assert.equal((await request(path, 'DELETE')).status, 200);
    assert.equal((await shrinking).status, 400);
    assert.deepEqual(events().filter(row => row.event === 'started').map(row => row.reserved), [2, 4]);
    const idle = await create();
    assert.equal((await request('sessions/' + idle.body.id, 'DELETE')).status, 200);
    assert.equal(events().filter(row => row.event === 'started').length, 2);
    console.log('Training sessions allocate on reset, reuse equal counts, and release before resizing.');
  } finally {
    service.kill();
    await exited;
    rmSync(directory, {recursive: true, force: true});
  }
}

if (process.argv[2] === '--fake-runner') await fakeRunner(process.argv[3]);
else await checkSessions();
