import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { advancePreview } from '../../standalone/public/automation.js';
import { connectionRuns } from '../../standalone/connection-runs.js';
import {
  localWorker, performWork, previewWorker, stdioWorker,
} from '../../standalone/worker-adapter.js';
import { captureCli, captureConnection } from './worker-clients.mjs';
import { captureProviders } from './worker-providers.mjs';

const flow = {
  name: 'Review stock', edition: 1, trigger: 'task',
  steps: [
    { kind: 'condition', field: 'units', equals: 0, yes: 1, no: 5 },
    { kind: 'agent', label: 'Stock checker', field: 'title', next: 2, retries: 1 },
    { kind: 'wait', seconds: 10, next: 3 },
    { kind: 'approval', label: 'Sales lead', next: 4 },
    { kind: 'result', field: 'reply2', label: 'Plan' },
    { kind: 'result', field: 'units', label: 'Available' },
  ],
};
const sample = { title: 'Desk', units: 0, ready: true };
const workerInput = {
  action: 'checklist.open',
  text: '- [ ] Check the terms\n- [x] Set prices\n* [ ] Check stock',
};

async function record(events, operation, action, select = value => value) {
  try {
    const value = await action();
    events.push({ operation, status: 'accepted', ...select(value) });
  } catch (error) {
    events.push({
      operation, status: error.name, error: error.message,
    });
  }
}

async function captureAutomation() {
  const events = [];
  const select = (operation, { state }) => {
    events.push({ operation, status: state.status, simulatedSeconds: state.seconds,
      ...('result' in state ? { result: state.result } : {}), trace: state.trace });
  };
  const start = (input, definition = flow) => advancePreview(null, definition, input, 'owner');
  const apply = (state, command, role = 'owner', definition = flow) =>
    advancePreview(state, definition, sample, role, command);
  select('nonzero branch', start({ ...sample, units: 1 }));
  let state = start(sample);
  select('zero branch', state);
  for (const command of ['fail', 'answer', 'advance', 'pause']) {
    state = apply(state, command);
    select(command, state);
  }
  const { key, commands } = JSON.parse(JSON.stringify(state));
  let resumed = { key, commands };
  for (const command of ['resume', 'approve']) {
    resumed = apply(resumed, command);
    select(command, resumed);
  }
  await record(events, 'deny changed role', () => apply(state, 'resume', 'reader'));
  await record(events, 'deny second approval', () => apply(resumed, 'approve'));
  select('exhaust retry', apply(apply(start(sample), 'fail'), 'fail'));
  const delay = structuredClone(flow);
  delay.steps[2].seconds = 3600;
  let expired = start(sample, delay);
  for (const command of ['fail', 'answer', 'advance']) expired = apply(expired, command, 'owner', delay);
  select('expire after one-hour boundary', expired);
  return { source: 'issue:2476', surface: 'automation', scenario: 'workflow-preview-pause-and-resume', events };
}

async function captureQueue() {
  const dir = await mkdtemp(join(tmpdir(), 'veritas-rs00-queue-'));
  const events = [];
  let time = 100;
  let queue;
  const open = () => connectionRuns(dir, 'reference', actor => actor === 'owner', () => time);
  const job = value => ({ status: value.status, sequence: value.seq, ...('result' in value ? { result: value.result } : {}) });
  try {
    queue = open();
    const { grantId, generation } = queue.manage('owner', 'create', {
      caller: 'External reference', project: 'launch', action: 'review', edition: '1',
      fields: ['title'], expires: 1000, maxRequests: 2, maxConcurrent: 1,
      maxMillis: 100, maxCents: 5, approval: false,
    });
    const identity = { grantId, generation, caller: 'External reference', project: 'launch' };
    const request = { key: 'one', project: 'launch', edition: '1', action: 'review', fields: { title: 'Inventory' } };
    await record(events, 'deny member resume', () => queue.manage('member', 'resume', grantId));
    await record(events, 'deny paused request', () => queue.submit(identity, request, 4));
    queue.manage('owner', 'resume', grantId);
    const first = queue.submit(identity, request, 4);
    events.push({ operation: 'reserve first request', ...job(first) });
    const second = { ...request, key: 'two' };
    await record(events, 'deny over budget', () => queue.submit(identity, second, 2));
    const pending = queue.submit(identity, second, 1);
    events.push({ operation: 'reserve exact budget', ...job(pending), reservedCents: queue.manage('owner', 'inspect', grantId).cents });
    await record(events, 'start first request', () => queue.advance(grantId, first.id, 'start'), job);
    await record(events, 'deny concurrent start', () => queue.advance(grantId, pending.id, 'start'));
    queue.close();
    queue = undefined;
    time += 101;
    queue = open();
    await record(events, 'retry after deadline and reopen', () => queue.submit(identity, request, 4), value => ({
      ...job(value), sameReceipt: value.id === first.id,
    }));
    await record(events, 'deny repeat execution', () => queue.advance(grantId, first.id, 'start'));
    await record(events, 'deny reconciliation without evidence', () => queue.advance(grantId, first.id, 'succeeded', 'owner'));
    await record(events, 'reconcile existing effect', () => queue.advance(grantId, first.id, 'succeeded', 'owner', 'task-7'), job);
    await record(events, 'retry reconciled request', () => queue.submit(identity, request, 4), value => ({
      ...job(value), sameReceipt: value.id === first.id,
    }));
    await record(events, 'deny changed request under existing key', () => queue.submit(identity, { ...request, fields: { title: 'Different' } }, 4));
    await record(events, 'deny exhausted request limit', () => queue.submit(identity, { ...request, key: 'three' }, 0));
    return { source: 'issue:2467', surface: 'connection', scenario: 'durable-request-reconciliation', events };
  } finally {
    queue?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function captureWorker(mode, adapter) {
  const dir = await mkdtemp(join(tmpdir(), 'veritas-rs00-worker-'));
  const queue = connectionRuns(dir, 'reference', actor => actor === 'owner');
  const events = [];
  const controller = new AbortController();
  let dispatches = 0;
  const worker = {
    discover: () => adapter.discover(),
    execute: async (packet, signal) => {
      dispatches++;
      if (mode === 'cancel') {
        controller.abort();
        return { attempt: packet.attempt, output: 'Late result' };
      }
      if (mode === 'oversize') return { attempt: packet.attempt, output: 'é'.repeat(8001) };
      return adapter.execute(packet, signal);
    },
  };
  try {
    const profile = await worker.discover();
    events.push({ operation: 'discover', status: profile.version, profile });
    const { grantId } = queue.manage('owner', 'create', {
      caller: profile.name, project: 'launch', action: 'work.run', edition: '1',
      fields: ['text', 'consent'], expires: Date.now() + 60000, maxRequests: 2,
      maxConcurrent: 1, maxMillis: 5000, maxCents: 0, approval: false,
    });
    queue.manage('owner', 'resume', grantId);
    const grant = () => queue.manage('owner', 'inspect', grantId);
    const { consent } = await previewWorker(worker, workerInput, grant());
    const progress = [];
    const run = (signal = controller.signal, input = workerInput) =>
      performWork(queue, worker, grant, input, 'reference-worker', consent, signal, event => {
        progress.push(event);
        events.push({ operation: 'progress', status: event.status });
      });
    await record(events, 'deny changed input after consent', () => run(controller.signal, { ...workerInput, text: 'Changed' }));
    const result = await run();
    events.push({
      operation: 'read terminal receipt', status: result.job.status,
      progressBoundToAttempt: progress.every(event => event.attempt === result.job.id),
      output: result.output ?? null, dispatches,
    });
    const replay = await run(new AbortController().signal);
    events.push({
      operation: 'retry terminal receipt', status: replay.job.status,
      sameReceipt: result.job.id === replay.job.id, output: replay.output ?? null,
      dispatches, used: grant().used,
    });
    return { source: 'issue:2482', surface: 'worker', scenario: 'worker-' + mode, events };
  } finally {
    queue.close();
    await rm(dir, { recursive: true, force: true });
  }
}

// Queue time is fixed to the injected test clock. On the live worker the origin
// clock only controls expiry. Do not copy grant/attempt UUIDs, receipt digests or
// consent values into evidence. Retain sequence and compare attempt/receipt identity.
export async function capture() {
  const python = stdioWorker('/usr/bin/python3', [
    '-I', fileURLToPath(new URL('../../docs/v7/examples/open_items.py', import.meta.url)),
  ]);
  return [
    await captureCli(),
    await captureAutomation(),
    await captureConnection(),
    await captureQueue(),
    await captureWorker('builtin', localWorker),
    await captureWorker('independent-stdio', python),
    await captureWorker('cancel', localWorker),
    await captureWorker('oversize', localWorker),
    ...await captureProviders(),
  ];
}
