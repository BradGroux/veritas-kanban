// Isolate board size, concurrent HTTP clients and worker demand. Output only
// synthetic counts and timings. Run without other builds on the measurement host.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { workspaceFixture, expect } from './identity-support.mjs';
import { activeWorkerProcesses, nativeWorkerDemand, referenceWorkerDemand, workerTiers } from './worker-capacity.mjs';

const binary = process.argv[2] === '--reference' ? null : process.argv[2];
assert.ok(binary === null || isAbsolute(binary));
const smoke = process.argv[3] === '--fixture-check';
assert.equal(process.argv.length, smoke ? 4 : 3, 'Unexpected scale option');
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
  const combined = label === 'combined';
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
      assert.ok(!combined && [400, 413, 422].includes(response.status));
      const recovered = (await call('state')).revision;
      assert.equal(recovered, revision);
      metrics.refusal = { original: revision, recovered };
      metrics.unsupported = 'Board refused. Original revision retained.';
      return false;
    }
    const acknowledged = response.body.revision;
    assert.equal(acknowledged, revision + 1);
    assert.equal((await call('save', save)).revision, acknowledged);
    // Separate HTTP connections share one principal here. The team test covers
    // different principals, roles, presence, live delivery and reconnect.
    const readers = Array.from({ length: clients }, () => host.client(owner.session));
    const reads = [];
    const burst = () =>
      Promise.all(
        readers.map(async (reader) => {
          const began = now();
          const state = expect(await reader.call('state', undefined, { remote }), 200, 'read');
          reads.push(now() - began);
          assert.equal(state.revision, acknowledged);
          assert.equal(state.shared.tasks.length, tasks);
        })
      );
    if (combined) {
      metrics.processes = await activeWorkerProcesses(binary, root, workers, timing, burst);
    }
    for (let round = combined ? 1 : 0; round < 5; round++) await burst();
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
    const work = workers && !combined ? await nativeWorkerDemand(host, workspace, owner, workers, metrics, timing) : null;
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
    if (work) await work.afterRestart();
    await host.stop();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const table = binary ? 'preview_room_messages' : 'room_messages';
      assert.equal(
        db.prepare('SELECT count(*) n FROM ' + table + ' WHERE request=?').get(request.request).n,
        1
      );
      work?.verifyDatabase(db);
    } finally {
      db.close();
    }
    metrics.recovered = tasks;
    metrics.replay = { original: acknowledged, recovered: restored.revision, messages: 1 };
    return true;
  } catch (e) {
    metrics.failure = e.code || e.name;
    throw e;
  } finally {
    await host.stop();
    metrics.endBytes = await disk(host.dir);
    print(metrics);
  }
}
async function workerTier(n) {
  print(await activeWorkerProcesses(binary, root, n, timing));
  if (binary) await measure('workers' + n, 100, 1, n);
  else print(await referenceWorkerDemand(join(root, 'workers-' + n), n, timing));
}

try {
  const driverSha256 = createHash('sha256').update(await readFile(process.execPath)).digest('hex');
  print({
    fixtureOnly: smoke,
    engine: binary ? 'native' : 'reference',
    platform: os.platform(),
    clean: !execFileSync('git', ['status', '--porcelain', '--untracked-files=normal']).length,
    driverSha256,
    sha256: binary ? createHash('sha256').update(await readFile(binary)).digest('hex') : driverSha256,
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
    print(await activeWorkerProcesses(binary, root, 1, timing));
    await measure('fixture', 100, 1, binary ? 1 : 0);
    if (!binary) print(await referenceWorkerDemand(join(root, 'workers-1'), 1, timing));
    await measure('combined', 100, 2, 1);
  } else {
    let largest = 0;
    for (const n of [100, 1000, 10000, 100000]) {
      if (await measure('tasks' + n, n, 1, 0)) largest = n;
    }
    assert.ok(largest);
    for (const n of [50, 100]) await measure('clients' + n, 100, n, 0);
    for (const n of workerTiers) await workerTier(n);
    await measure('combined', largest, 100, 25);
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
