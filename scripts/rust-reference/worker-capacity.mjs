// Local RS20 worker workloads. Outputs, receipts and effects stay fictional.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { connectionRuns } from '../../standalone/connection-runs.js';
import { localWorker, performWork, previewWorker } from '../../standalone/worker-adapter.js';
import { expect } from './identity-support.mjs';

export const workerTiers = [1, 5, 10, 25];
const peer = fileURLToPath(new URL('./worker-capacity-peer.mjs', import.meta.url));
const normalEvents = ['queued', 'leased', 'running', 'succeeded'];
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const submittedJobs = (workers) => workers === 25 ? 32 : workers;

function checklist(label) {
  return {
    input: { action: 'checklist.open', text: '- [x] Complete\n  - [ ] ' + label + '\nSkip this line' },
    output: '- [ ] ' + label,
  };
}

function workerChild(binary, cwd) {
  const child = spawn(binary ?? process.execPath, binary ? ['worker', 'stdio'] : [peer], {
    cwd, env: { PATH: '' }, timeout: 30_000, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const ready = once(child, 'spawn');
  const closed = once(child, 'close');
  ready.catch(() => {});
  closed.catch(() => {});
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
    if (output.length > 1024) child.kill('SIGKILL');
  });
  child.stdin.on('error', () => {});
  return {
    child, ready, closed,
    async run(attempt, input) {
      child.stdin.end(JSON.stringify({ command: 'execute', attempt, input }));
      const [status] = await closed;
      assert.equal(status, 0, 'Local checklist worker did not complete');
      const result = JSON.parse(output);
      assert.equal(result.attempt, attempt);
      assert.deepEqual(Object.keys(result).sort(), ['attempt', 'output']);
      return result;
    },
  };
}

export async function activeWorkerProcesses(binary, cwd, count, timing, concurrentRead) {
  const processes = [];
  const start = performance.now();
  try {
    for (let i = 0; i < count; i++) processes.push(workerChild(binary, cwd));
    await Promise.all(processes.map((proc) => proc.ready));
    const pids = processes.map(({ child }) => child.pid).join(',');
    const usage = execFileSync('ps', ['-p', pids, '-o', 'rss=,time='], { encoding: 'utf8' })
      .trim().split('\n').map((line) => {
        const [rss, cpuTime] = line.trim().split(/\s+/);
        return { rssKiB: Number(rss), cpuTime };
      });
    assert.equal(usage.length, count);
    assert.ok(processes.every(({ child }) => child.exitCode === null));
    const ready = performance.now();
    // Start the read burst and feed all worker pipes in the same event-loop turn.
    const reads = concurrentRead?.().then(() => performance.now() - ready);
    const completions = Promise.all(processes.map(async (proc, i) => {
      const task = checklist('Process ' + i);
      assert.equal((await proc.run(randomUUID(), task.input)).output, task.output);
      return performance.now() - ready;
    }));
    const [elapsed, burstMs] = await Promise.all([completions, reads]);
    return {
      ...(concurrentRead ? { burstMs } : {}),
      activeProcesses: count, startupMs: ready - start,
      readyRssKiB: usage.map((sample) => sample.rssKiB),
      readyCpuTime: usage.map((sample) => sample.cpuTime),
      completion: timing(elapsed), results: elapsed.length,
    };
  } finally {
    for (const { child } of processes) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled(processes.map((proc) => proc.closed));
  }
}

async function execute(binary, dir, attempt, item) {
  const proc = workerChild(binary, dir);
  try {
    const result = await proc.run(attempt, item.input);
    assert.equal(result.output, item.output);
    return result;
  } finally {
    if (proc.child.exitCode === null && proc.child.signalCode === null) proc.child.kill('SIGKILL');
    await proc.closed.catch(() => {});
  }
}

async function effects(dir) {
  const path = join(dir, 'fixture-worker-effects');
  await mkdir(path, { mode: 0o700 });
  return {
    write: (job, result) => writeFile(join(path, job), JSON.stringify(result), {
      mode: 0o600, flag: 'wx', flush: true,
    }),
    async read(job) {
      return JSON.parse(await readFile(join(path, job), 'utf8'));
    },
    async verify(expected) {
      assert.deepEqual((await readdir(path)).sort(), expected.map(({ id }) => id).sort(), 'Missing or duplicate fixture effects');
      for (const { id, result } of expected) assert.deepEqual(await this.read(id), result);
    },
  };
}

function nativeRoutes(host, workspace, owner) {
  const dispatch = async (client, route, command, headers = {}, status = 200) => {
    const result = await client.call('native/' + route, { workspace, version: 1, command }, { remote: false, headers });
    const body = expect(result, status, command.action);
    if (status !== 200) return body;
    assert.equal(body.version, 1);
    return body.data;
  };
  const jobs = (cmd, status) => dispatch(owner, 'jobs', cmd, {}, status);
  const agent = async () => {
    const { worker, token } = await jobs({ action: 'enroll', kind: 'remote' });
    const client = host.client();
    return { worker, send: (cmd, status) => dispatch(client, 'worker', cmd, { 'x-veritas-worker': token }, status) };
  };
  return { jobs, agent };
}

export async function nativeWorkerDemand(host, workspace, owner, count, metrics, timing) {
  const { jobs, agent } = nativeRoutes(host, workspace, owner);
  const ledger = await effects(host.dir);
  await jobs({ action: 'pause', paused: false });
  const agents = [];
  for (let i = 0; i < count; i++) agents.push(await agent());
  const pending = new Map(), expected = new Map(), latencies = [];
  const total = submittedJobs(count);
  const saturated = total > count;
  async function submit(agent, item, maxMillis, status = 200) {
    const request = {
      worker: agent.worker, project: 0, edition: 1, input: item.input,
      limits: { maxMillis, maxBytes: 256, maxCents: 0 },
    };
    const { consent } = await jobs({ action: 'preview', request });
    const submit = { action: 'submit', consent, key: randomUUID(), request };
    const receipt = await jobs(submit, status);
    if (status !== 200) return receipt;
    assert.equal(receipt.status, 'queued');
    assert.deepEqual(await jobs(submit), receipt);
    const job = { id: receipt.id, seq: receipt.seq, submit, item, agent, at: performance.now() };
    expected.set(job.id, job);
    return job;
  }
  for (let i = 0; i < total; i++) {
    const job = await submit(agents[i % count], checklist('Queued ' + i), 5000);
    pending.set(job.id, job);
  }
  if (saturated) {
    const refused = await submit(agents[0], checklist('Refused'), 5000, 403);
    assert.equal(refused.error, 'Worker queue limit reached.');
    metrics.refusedAt = total;
  }

  async function finish(job, packet, events = normalEvents, prior = []) {
    const { lease, request } = packet;
    assert.equal(lease.worker, job.agent.worker);
    assert.equal(lease.run, job.id);
    assert.deepEqual(request.input, job.item.input);
    assert.equal(lease.generation, prior.length + 1);
    await job.agent.send({ action: 'begin', lease });
    const result = await execute(host.binary, host.dir, lease.attempt, job.item);
    await ledger.write(job.id, result);
    const report = { action: 'finish', lease, outcome: { succeeded: { output: result.output, cents: 0 } } };
    const receipt = await job.agent.send(report);
    assert.equal(receipt.status, 'succeeded');
    assert.equal(receipt.attempt, lease.attempt);
    assert.equal(receipt.result, result.output);
    assert.deepEqual(await job.agent.send(report), receipt);
    Object.assign(job, { receipt, report, result, events, attempts: [...prior, { lease, status: 'succeeded', began: true }] });
  }

  metrics.depth = [];
  metrics.admitted = [];
  while (pending.size) {
    metrics.depth.push(pending.size);
    const issued = await Promise.all(agents.map((agent) => agent.send({ action: 'claim', worker: agent.worker })));
    const active = issued.filter(Boolean);
    const available = new Set([...pending.values()].map(({ agent }) => agent.worker));
    assert.equal(active.length, Math.min(available.size, 2));
    metrics.admitted.push(active.length);
    // Hold two leases while an otherwise eligible worker tries to claim.
    if (available.size > 2) {
      const blocked = agents.find(({ worker }) =>
        available.has(worker) && active.every(({ lease }) => lease.worker !== worker)
      );
      assert.equal(await blocked.send({ action: 'claim', worker: blocked.worker }), null);
    }
    await Promise.all(active.map(async (packet) => {
      const job = pending.get(packet.lease.run);
      assert.ok(job, 'Worker claimed an untracked request');
      await finish(job, packet);
      latencies.push(performance.now() - job.at);
      pending.delete(job.id);
    }));
  }
  metrics.jobs = timing(latencies);
  const fault = {};

  // Exercise interruptions on the first tier outside the throughput samples.
  if (count === 1) {
    const original = agents[0], spare = await agent();
    fault.started = await submit(original, checklist('Effect before interruption'), 1200);
    fault.unstarted = await submit(spare, checklist('Lease before interruption'), 1200);
    fault.inFlight = (await original.send({ action: 'claim', worker: original.worker })).lease;
    fault.spareLease = (await spare.send({ action: 'claim', worker: spare.worker })).lease;
    await original.send({ action: 'begin', lease: fault.inFlight });
    fault.started.result = await execute(host.binary, host.dir, fault.inFlight.attempt, fault.started.item);
    await ledger.write(fault.started.id, fault.started.result);
  }
  return {
    async afterRestart() {
      const startedAt = performance.now();
      if (fault.started) {
        const { started, unstarted, inFlight, spareLease } = fault;
        const waiting = performance.now();
        await delay(Math.max(0, Math.max(inFlight.deadline, spareLease.deadline) - Date.now() + 10));
        metrics.leaseExpiryWaitMs = performance.now() - waiting;
        const uncertain = await jobs({ action: 'status', run: started.id });
        assert.equal(uncertain.status, 'uncertain');
        assert.equal(uncertain.attempt, inFlight.attempt);
        assert.equal(uncertain.result, null);
        assert.equal(await started.agent.send({ action: 'claim', worker: started.agent.worker }), null);
        const stale = await started.agent.send({
          action: 'finish', lease: inFlight, outcome: { succeeded: { output: started.result.output, cents: 0 } },
        }, 403);
        assert.equal(stale.error, 'Worker lease is no longer current.');
        const empty = await jobs({ action: 'reconcile', run: started.id, resolution: { confirmed: { evidence: '' } } }, 400);
        assert.equal(empty.error, 'Reconcile the uncertain attempt with evidence.');
        const evidence = (await ledger.read(started.id)).output;
        started.receipt = await jobs({ action: 'reconcile', run: started.id, resolution: { confirmed: { evidence } } });
        assert.equal(started.receipt.status, 'succeeded');
        assert.equal(started.receipt.attempt, inFlight.attempt);
        assert.equal(started.receipt.result, evidence);
        started.events = ['queued', 'leased', 'running', 'uncertain', 'reconciled', 'succeeded'];
        started.attempts = [{ lease: inFlight, status: 'uncertain', began: true }];
        assert.equal((await jobs({ action: 'status', run: unstarted.id })).status, 'queued');
        const late = await unstarted.agent.send({ action: 'begin', lease: spareLease }, 403);
        assert.equal(late.error, 'Worker lease is no longer current.');
        let retry;
        for (let i = 0; i < 100 && !retry; i++) {
          retry = await unstarted.agent.send({ action: 'claim', worker: unstarted.agent.worker });
          if (!retry) await delay(20);
        }
        assert.ok(retry, 'An unstarted lease must be retryable after expiry and backoff');
        await finish(unstarted, retry, ['queued', 'leased', ...normalEvents], [
          { lease: spareLease, status: 'released', began: false },
        ]);
        metrics.interruption = { confirmed: 1, released: 1, staleReportsDenied: 2, effectReplays: 0 };
      }
      const rows = [...expected.values()];
      assert.deepEqual(await jobs({ action: 'history', limit: 100 }), rows.toReversed().map(({ receipt }) => receipt));
      for (const { submit, receipt, attempts, report, agent } of rows) {
        assert.deepEqual(await jobs(submit), receipt);
        if (report) assert.deepEqual(await agent.send(report), receipt);
        const observed = await jobs({ action: 'attempts', run: receipt.id });
        const checked = observed.toReversed().map((row) => ({
          id: row.id, generation: row.generation, deadline: row.deadline,
          began: row.started !== null, ended: row.finished !== null, status: row.status,
        }));
        assert.deepEqual(checked, attempts.map(attemptEvidence));
      }
      await ledger.verify(rows);
      metrics.workerRecoveryMs = performance.now() - startedAt;
    },
    verifyDatabase(db) {
      const rows = [...expected.values()];
      const receipts = db.prepare('SELECT id,seq,request,attempt,status,result,cents FROM native_jobs ORDER BY seq').all();
      assert.deepEqual(receipts.map((row) => ({ ...row })), rows.map(({ receipt, submit }) => ({ ...receipt, request: submit.key })));
      const events = db.prepare('SELECT job,attempt,status,evidence FROM native_job_events ORDER BY seq').all();
      const attempts = db.prepare('SELECT id,job,generation,deadline,started,finished,status FROM native_job_attempts ORDER BY generation').all();
      assert.equal(events.length, rows.reduce((sum, row) => sum + row.events.length, 0));
      assert.equal(attempts.length, rows.reduce((sum, row) => sum + row.attempts.length, 0));
      for (const job of rows) {
        const journal = events.filter(({ job: id }) => id === job.id);
        assert.deepEqual(journal.map(({ status }) => status), job.events);
        let generation = -1;
        for (const event of journal) {
          if (event.status === 'leased') generation++;
          assert.equal(event.attempt, job.attempts[generation]?.lease.attempt ?? null);
          assert.equal(event.evidence, event.status === 'reconciled' ? job.result.output : null);
        }
        const records = attempts.filter(({ job: id }) => id === job.id);
        assert.deepEqual(records.map((record) => ({
          id: record.id, generation: record.generation, deadline: record.deadline,
          began: record.started !== null, ended: record.finished !== null, status: record.status,
        })), job.attempts.map(attemptEvidence));
      }
      metrics.verified = rows.length;
      metrics.attempts = attempts.length;
      metrics.events = events.length;
      metrics.effects = rows.length;
      metrics.workerEvidence = rows.map(({ seq, receipt, attempts, events, result }) => ({
        seq, status: receipt.status, effect: hash(result.output), events,
        attempts: attempts.map(({ lease, status, began }) => ({ generation: lease.generation, status, began })),
      }));
    },
  };
}

function attemptEvidence({ lease, began, status }) {
  return { id: lease.attempt, generation: lease.generation, deadline: lease.deadline, began, ended: true, status };
}

// The frozen Node worker persists one receipt per grant request. It has no
// native enrolled worker lease, generation, or workspace-wide queue.
export async function referenceWorkerDemand(dir, count, timing) {
  await mkdir(dir, { mode: 0o700 });
  const ledger = await effects(dir);
  const expected = [];
  const lag = [];
  let clock = Date.now;
  const open = () => connectionRuns(dir, 'worker-capacity-fixture', (actor) => actor === 'owner', () => clock());
  let queue = open();
  try {
    const total = submittedJobs(count);
    const isolatedGrants = count + Number(count === 1);
    const grants = Array.from({ length: isolatedGrants }, (_, i) => {
      const { grantId } = queue.manage('owner', 'create', {
        caller: 'Open items', project: 'fixture', action: 'work.run', edition: '1',
        fields: ['text', 'consent'], expires: Date.now() + 60_000, maxRequests: 2,
        maxConcurrent: 1, maxMillis: 5000, maxCents: 0, approval: false,
      });
      queue.manage('owner', 'resume', grantId);
      return { grantId, grant: () => queue.manage('owner', 'inspect', grantId), i };
    });
    const cases = await Promise.all(Array.from({ length: total + Number(count === 1) }, async (_, i) => {
      const { i: lane, grantId, grant } = grants[i === total ? count : i % count];
      const item = checklist('Queued ' + i);
      const { consent, identity } = await previewWorker(localWorker, item.input, grant());
      return { lane, item, grantId, grant, identity, consent, key: randomUUID() };
    }));
    async function complete(row) {
      const adapter = {
        discover: localWorker.discover,
        execute: async ({ attempt }) => {
          const result = await execute(null, dir, attempt, row.item);
          await ledger.write(attempt, result);
          return result;
        },
      };
      const signal = new AbortController().signal;
      const began = performance.now();
      const progress = [];
      const { job, output } = await performWork(queue, adapter, row.grant, row.item.input, row.key, row.consent,
        signal, (event) => progress.push(event));
      lag.push(performance.now() - began);
      assert.equal(job.status, 'succeeded');
      assert.deepEqual(progress, ['running', 'succeeded'].map((status) => ({ attempt: job.id, status })));
      assert.equal(output, row.item.output);
      assert.equal(job.result, hash({ attempt: job.id, output }));
      expected.push({ ...row, job, result: { attempt: job.id, output } });
    }
    await Promise.all(Array.from({ length: count }, async (_, lane) => {
      for (const row of cases.slice(0, total).filter((job) => job.lane === lane)) await complete(row);
    }));
    let unreported, restartClock;
    if (count === 1) {
      const row = cases.at(-1);
      const job = queue.submit(row.identity, referenceRequest(row), 0);
      const running = queue.advance(row.grantId, job.id, 'start');
      const result = await execute(null, dir, job.id, row.item);
      await ledger.write(job.id, result);
      unreported = { ...row, job, result };
      restartClock = running.deadline + 1;
    }
    queue.close();
    queue = undefined;
    const recovery = performance.now();
    if (restartClock) clock = () => restartClock;
    queue = open();
    if (unreported) {
      const { identity, grantId, job } = unreported;
      assert.equal(queue.submit(identity, referenceRequest(unreported), 0).status, 'uncertain');
      assert.throws(() => queue.advance(grantId, job.id, 'succeeded'), /Reconcile/);
      const recorded = await ledger.read(job.id);
      unreported.job = queue.advance(grantId, job.id, 'succeeded', 'owner', hash(recorded));
      expected.push(unreported);
    }
    for (const row of expected) {
      assert.equal(row.job.status, 'succeeded');
      assert.equal(row.job.result, hash(row.result));
      assert.deepEqual(queue.submit(row.identity, referenceRequest(row), 0), row.job);
      const history = expected.filter(({ grantId }) => grantId === row.grantId)
        .map(({ job }) => job).toSorted((a, b) => b.seq - a.seq);
      assert.deepEqual(queue.history(row.identity), history);
      assert.equal(row.grant().used, history.length);
    }
    await ledger.verify(expected.map(({ job, result }) => ({ id: job.id, result })));
    queue.close();
    queue = undefined;
    const db = new DatabaseSync(join(dir, 'connection-runs.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT id,grantId,requestKey,seq,status,result,cents FROM connection_jobs ORDER BY seq').all();
      assert.deepEqual(rows.map((row) => ({ ...row })), expected.toSorted((a, b) => a.job.seq - b.job.seq)
        .map(({ grantId, key, job: { id, seq, status, result, cents } }) => ({
          id, grantId, requestKey: key, seq, status, result, cents,
        })));
      assert.equal(db.prepare('SELECT count(*) AS n FROM connection_inputs').get().n, expected.length);
    } finally {
      db.close();
    }
    return {
      label: 'workers' + count, workers: count, jobs: timing(lag), verified: expected.length,
      effects: expected.length, workerRecoveryMs: performance.now() - recovery,
      interruption: { confirmed: Number(!!unreported), effectReplays: 0 },
      admission: 'standalone per-grant concurrency',
      ...(unreported ? { interruptionClock: 'injected expiry' } : {}),
      workerEvidence: expected.toSorted((a, b) => a.job.seq - b.job.seq).map(({ job, result }) => ({
        seq: job.seq, status: job.status, effect: hash(result.output),
      })),
    };
  } finally {
    queue?.close();
  }
}

function referenceRequest({ key, consent, item }) {
  return {
    key, project: 'fixture', action: 'work.run', edition: '1',
    fields: { text: hash(item.input.text), consent },
  };
}
