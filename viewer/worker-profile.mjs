// A private port per dedicated worker keeps telemetry out of application message
// handlers and preserves the identity of individual workers in nested pools.
const children = new Map();
const instances = new Map();
const sequence = new Map();
const localJobs = new Map();
const listeners = new Set();
let upstream, remoteEnabled = false, serial = 0;
const enabled = () => remoteEnabled || listeners.size > 0;
const now = () => performance.timeOrigin + performance.now();

function event(id, name, change) {
  if (change.type === 'remove') {
    for (const key of instances.keys()) {
      if (key === id || key.startsWith(id + '/')) instances.delete(key);
    }
  } else {
    let row = instances.get(id);
    if (!row) {
      row = { id, name, created: now(), active: new Map(), completed: [] };
      instances.set(id, row);
    }
    if (change.type === 'begin') row.active.set(change.job.token, change.job);
    if (change.type === 'end') {
      row.active.delete(change.job.token);
      row.completed.push(change.job);
      if (row.completed.length > 128) row.completed.shift();
    }
  }
  if (remoteEnabled || change.type === 'add' || change.type === 'remove') {
    upstream?.postMessage({ id, name, change });
  }
}

function publishJob(type, job) {
  upstream?.postMessage({ id: '', change: { type, job } });
}

function configure() {
  for (const port of children.values()) port.postMessage({enabled: enabled()});
  if (!enabled()) {
    clearWorkerSamples();
    for (const row of instances.values()) row.active.clear();
  }
}

function setRemoteEnabled(value) {
  if (remoteEnabled === value) return;
  remoteEnabled = value;
  if (remoteEnabled) {
    for (const job of localJobs.values()) publishJob('begin', job);
  }
  configure();
}

if (typeof DedicatedWorkerGlobalScope !== 'undefined' && self instanceof DedicatedWorkerGlobalScope) {
  self.addEventListener('message', e => {
    if (e.data?.oceanWorkerTelemetry !== 1 || !e.ports[0]) return;
    e.stopImmediatePropagation();
    upstream = e.ports[0];
    for (const {id, name} of instances.values()) upstream.postMessage({id, name, change: {type: 'add'}});
    setRemoteEnabled(e.data.enabled);
    upstream.onmessage = ({data}) => setRemoteEnabled(data.enabled);
  }, {capture: true});
}

export function createProfiledWorker(url, name) {
  const number = (sequence.get(name) ?? 0) + 1;
  sequence.set(name, number);
  const label = name + ' #' + number;
  const worker = new Worker(url, {type: 'module', name: label});
  const {port1, port2} = new MessageChannel();
  children.set(label, port1);
  event(label, label, {type: 'add'});
  port1.onmessage = ({data}) => {
    const structural = data.change.type === 'add' || data.change.type === 'remove';
    if (!structural && !enabled()) return;
    event(data.id ? label + '/' + data.id : label, data.id ? label + ' / ' + data.name : label, data.change);
  };
  worker.postMessage({oceanWorkerTelemetry: 1, enabled: enabled()}, [port2]);
  const terminate = worker.terminate.bind(worker);
  worker.terminate = () => {
    children.delete(label);
    port1.close();
    event(label, label, {type: 'remove'});
    terminate();
  };
  return worker;
}

export function watchWorkers() {
  const owner = {};
  listeners.add(owner);
  configure();
  return () => {
    listeners.delete(owner);
    configure();
  };
}

export function clearWorkerSamples() {
  for (const row of instances.values()) row.completed.length = 0;
}

export function workerSnapshot(at = now()) {
  return Array.from(instances.values()).filter(row => row.created <= at).map(row => {
    const jobs = row.completed.filter(job => job.end <= at);
    const active = [...row.active.values(), ...row.completed.filter(job => job.end > at)].findLast(job => job.start <= at);
    const recent = jobs.filter(job => at - job.end <= 2000 && job.budgetMs > 0);
    const last = jobs.at(-1);
    return {name: row.name, id: row.id, job: active ?? last, last, running: !!active, at,
      measured: recent.length, late: recent.filter(job => job.end - job.start > job.budgetMs).length};
  });
}

export function beginWorkerJob(operation, budgetMs) {
  // Periodic work will be observed on its next tick. Keep long on-demand jobs
  // discoverable when someone opens the instrument in the middle of a solve.
  if (!remoteEnabled && budgetMs > 0) return;
  const job = {operation, budgetMs: Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : undefined,
    token: ++serial, start: now(), phases: []};
  localJobs.set(job.token, job);
  let checkpoint = job.start;
  if (remoteEnabled) publishJob('begin', job);
  return {
    phase(name) {
      const end = now();
      const existing = job.phases.find(pair => pair[0] === name);
      if (existing) existing[1] += end - checkpoint;
      else job.phases.push([name, end - checkpoint]);
      checkpoint = end;
    },
    finish() {
      job.end = now();
      localJobs.delete(job.token);
      if (remoteEnabled) publishJob('end', job);
    },
  };
}
