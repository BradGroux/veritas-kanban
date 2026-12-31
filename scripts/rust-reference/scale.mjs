// Isolate board size, concurrent HTTP clients and worker demand. Output only
// synthetic counts and timings. Run without other builds on the measurement host.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import { once } from 'node:events';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { workspaceFixture, expect } from './identity-support.mjs';

const binary = process.argv[2] === '--reference' ? null : process.argv[2];
assert.ok(binary === null || isAbsolute(binary));
const smoke = process.argv[3] === '--fixture-check';
const now = () => performance.now();
const print = (value) => console.log(JSON.stringify(value));
const root = await mkdtemp(join(os.tmpdir(), 'vk-scale-'));
async function disk(dir) {
  let sum = 0;
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, d.name);
    if (d.isDirectory()) sum += await disk(path);
    else if (d.isFile())
      sum += (
        await stat(path).catch((e) => {
          if (e.code === 'ENOENT') return { size: 0 };
          throw e;
        })
      ).size;
  }
  return sum;
}
function usage(pid) {
  const [rssKiB, cpuTime] = execFileSync('ps', ['-p', String(pid), '-o', 'rss=,time='], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\s+/);
  return { rssKiB: Number(rssKiB), cpuTime };
}
function timing(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return { ms: values, p95: sorted[Math.ceil(sorted.length * 0.95) - 1], max: sorted.at(-1) };
}
async function measure(label, tasks, clients, workers) {
  const host = await workspaceFixture(root, label, binary);
  const remote = false;
  const start = () => host.start({ teamMode: false });
  const owner = host.client();
  const call = async (route, body, status = 200) =>
    expect(await owner.call(route, body, { remote }), status, route);
  const metrics = { label, tasks, clients, workers };
  try {
    let t = now();
    await start();
    metrics.coldMs = now() - t;
    metrics.idle = usage(host.pid);
    await call('setup', host.login);
    const { workspace, revision, version, prefs } = await call('state');
    const save = {
      workspace,
      revision,
      version,
      name: host.login.name,
      mutation: randomUUID(),
      data: {
        ...prefs,
        projects: ['Lab'],
        types: ['Work'],
        templates: [],
        messages: [],
        tasks: Array.from({ length: tasks }, (_, i) => ({
          id: i + 1,
          p: 0,
          s: 0,
          type: 0,
          title: 'Test ' + i,
          owner: 0,
          reviewer: -1,
          minutes: 0,
          events: [],
          checks: [],
          date: '',
          bin: '',
        })),
      },
    };
    metrics.inputBytes = Buffer.byteLength(JSON.stringify(save));
    metrics.startBytes = await disk(host.dir);
    t = now();
    const response = await owner.call('save', save, { remote });
    metrics.writeMs = now() - t;
    metrics.saveStatus = response.status;
    if (response.status !== 200) {
      assert.ok([400, 413, 422].includes(response.status));
      assert.equal((await call('state')).revision, revision);
      metrics.unsupported = 'Board refused. Original revision retained.';
      return;
    }
    const acknowledged = response.body.revision;
    assert.equal(acknowledged, revision + 1);
    assert.equal((await call('save', save)).revision, acknowledged);
    // Separate HTTP connections share one principal here. The team test covers
    // different principals, roles, presence, live delivery and reconnect.
    const readers = Array.from({ length: clients }, () => host.client(owner.session));
    const reads = [];
    for (let round = 0; round < 5; round++) {
      await Promise.all(
        readers.map(async (reader) => {
          const began = now();
          const state = expect(await reader.call('state', undefined, { remote }), 200, 'read');
          reads.push(now() - began);
          assert.equal(state.revision, acknowledged);
          assert.equal(state.shared.tasks.length, tasks);
        })
      );
    }
    metrics.read = timing(reads);
    const dbPath = join(host.dir, binary ? 'veritas-rust.sqlite' : 'veritas.sqlite');
    const lock = new DatabaseSync(dbPath);
    const request = {
      action: 'send',
      workspace,
      project: 0,
      task: 1,
      body: 'Contention',
      request: randomUUID(),
    };
    let pending;
    try {
      lock.exec('BEGIN IMMEDIATE');
      t = now();
      pending = owner.call('room', request, { remote });
      await delay(125);
      lock.exec('ROLLBACK');
      metrics.heldMs = now() - t;
    } finally {
      lock.close();
    }
    const receipt = expect(await pending, 200, 'contention write');
    metrics.contendedWriteMs = now() - t;
    if (workers) await exerciseWorkers(host, workspace, owner, workers, metrics);
    metrics.busy = usage(host.pid);
    metrics.liveBytes = await disk(host.dir);
    await host.stop('SIGKILL');
    t = now();
    await start();
    const restored = await call('state');
    assert.equal(restored.revision, acknowledged);
    assert.equal(restored.shared.tasks.length, tasks);
    for (const [i, task] of restored.shared.tasks.entries()) {
      assert.equal(task.id, i + 1);
      assert.equal(task.title, 'Test ' + i);
    }
    assert.equal((await call('room', request)).seq, receipt.seq);
    metrics.recoveryMs = now() - t;
    await host.stop();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const table = binary ? 'preview_room_messages' : 'room_messages';
      assert.equal(
        db.prepare('SELECT count(*) n FROM ' + table + ' WHERE request=?').get(request.request).n,
        1
      );
      if (workers) verifyJobs(db, metrics);
    } finally {
      db.close();
    }
    metrics.recovered = tasks;
  } catch (e) {
    metrics.failure = e.code || e.name;
    throw e;
  } finally {
    await host.stop();
    metrics.endBytes = await disk(host.dir);
    print(metrics);
  }
}
// Independently measure actual process concurrency without relaxing the
// per-workspace admission policy. Every worker waits on stdin until all exist.
async function activeProcesses(n) {
  const children = [];
  const start = now();
  try {
    for (let i = 0; i < n; i++) {
      const child = spawn(binary, ['worker', 'stdio'], {
        cwd: root,
        env: { PATH: '' },
        timeout: 30000,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const close = once(child, 'close');
      close.catch(() => {});
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (b) => {
        stdout += b;
      });
      child.stdin.on('error', () => {});
      const attempt = randomUUID();
      const text = '- [ ] Worker ' + i;
      children.push({ child, close, attempt, text, reply: () => JSON.parse(stdout) });
      await once(child, 'spawn');
      child.stdin.write(
        JSON.stringify({ command: 'execute', attempt, input: { action: 'checklist.open', text } })
      );
    }
    const pids = children.map((row) => row.child.pid).join(',');
    const rss = execFileSync('ps', ['-p', pids, '-o', 'rss='], { encoding: 'utf8' })
      .trim()
      .split(/\s+/)
      .map(Number);
    assert.equal(rss.length, n);
    assert.ok(children.every((row) => row.child.exitCode === null));
    const ready = now();
    const elapsed = await Promise.all(
      children.map(async (row) => {
        row.child.stdin.end();
        const [status] = await row.close;
        assert.equal(status, 0);
        const reply = row.reply();
        assert.equal(reply.output, row.text);
        assert.equal(reply.attempt, row.attempt);
        return now() - ready;
      })
    );
    print({
      activeProcesses: n,
      startupMs: ready - start,
      readyRssKiB: rss,
      completion: timing(elapsed),
      results: elapsed.length,
    });
  } finally {
    for (const { child } of children) if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.allSettled(children.map((row) => row.close));
  }
}

async function exerciseWorkers(host, workspace, owner, count, metrics) {
  const dispatch = async (client, route, command, headers = {}, status = 200) => {
    const result = await client.call(
      'native/' + route,
      { workspace, version: 1, command },
      { remote: false, headers }
    );
    return expect(result, status, command.action).data;
  };
  const jobs = (command, status) => dispatch(owner, 'jobs', command, {}, status);
  await jobs({ action: 'pause', paused: false });
  const agents = [];
  const queued = new Map();
  const latencies = [];
  const saturation = count === 25;
  const total = saturation ? 32 : count;
  for (let i = 0; i < count; i++) {
    const { worker, token } = await jobs({ action: 'enroll', kind: 'remote' });
    const client = host.client();
    agents.push({
      worker,
      send: (cmd) => dispatch(client, 'worker', cmd, { 'x-veritas-worker': token }),
    });
  }
  for (let i = 0; i < total + Number(saturation); i++) {
    const { worker } = agents[i % count];
    const request = {
      worker,
      project: 0,
      edition: 1,
      input: { action: 'checklist.open', text: '- [ ] ' + i },
      limits: { maxMillis: 5000, maxBytes: 256, maxCents: 0 },
    };
    const { consent } = await jobs({ action: 'preview', request });
    const submit = { action: 'submit', consent, key: randomUUID(), request };
    if (i === total) {
      await jobs(submit, 403);
      metrics.refusedAt = total;
      break;
    }
    const receipt = await jobs(submit);
    assert.equal(receipt.status, 'queued');
    assert.deepEqual(await jobs(submit), receipt);
    queued.set(receipt.id, { worker, at: now(), text: request.input.text });
  }
  assert.equal(queued.size, total);
  metrics.depth = [];
  metrics.admitted = [];
  while (queued.size) {
    metrics.depth.push(queued.size);
    const issued = await Promise.all(
      agents.map(async (agent) => ({
        agent,
        packet: await agent.send({ action: 'claim', worker: agent.worker }),
      }))
    );
    const active = issued.filter((r) => r.packet);
    const available = new Set([...queued.values()].map((job) => job.worker));
    assert.equal(active.length, Math.min(available.size, 2));
    metrics.admitted.push(active.length);
    await Promise.all(
      active.map(async ({ agent, packet: { lease, request } }) => {
        const expected = queued.get(lease.run);
        assert.equal(expected.worker, agent.worker);
        assert.equal(request.input.text, expected.text);
        await agent.send({ action: 'begin', lease });
        const report = {
          action: 'finish',
          lease,
          outcome: { succeeded: { output: expected.text, cents: 0 } },
        };
        const done = await agent.send(report);
        assert.equal(done.status, 'succeeded');
        assert.deepEqual(await agent.send(report), done);
        latencies.push(now() - expected.at);
        queued.delete(lease.run);
      })
    );
  }
  metrics.jobs = timing(latencies);
}
function verifyJobs(db, m) {
  const rows = db.prepare('SELECT id,status,result FROM native_jobs ORDER BY seq').all();
  assert.equal(rows.length, m.depth[0]);
  for (const [i, r] of rows.entries()) {
    assert.equal(r.status, 'succeeded');
    assert.equal(r.result, '- [ ] ' + i);
    const events = db
      .prepare('SELECT status FROM native_job_events WHERE job=? ORDER BY seq')
      .all(r.id);
    assert.deepEqual(
      events.map((e) => e.status),
      ['queued', 'leased', 'running', 'succeeded']
    );
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM native_job_attempts WHERE job=? AND status='succeeded'")
        .get(r.id).n,
      1
    );
  }
  m.verified = rows.length;
}
try {
  print({
    fixtureOnly: smoke,
    engine: binary ? 'native' : 'reference',
    sha256: createHash('sha256')
      .update(await readFile(binary ?? process.execPath))
      .digest('hex'),
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    node: process.version,
    os: os.release(),
    arch: os.arch(),
    cores: os.cpus().length,
    model: os.cpus()[0].model,
    ram: os.totalmem(),
    load: os.loadavg(),
  });
  if (smoke) {
    if (binary) await activeProcesses(5);
    await measure('fixture', 100, 1, binary ? 5 : 0);
  } else {
    for (const n of [100, 1000, 10000, 100000]) await measure('tasks' + n, n, 1, 0);
    for (const n of [50, 100]) await measure('clients' + n, 100, n, 0);
    if (binary)
      for (const n of [1, 5, 10, 25]) {
        await activeProcesses(n);
        await measure('workers' + n, 100, 1, n);
      }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
