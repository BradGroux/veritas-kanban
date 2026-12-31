// Small harness fixtures only. These results cannot qualify capacity.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { workspaceFixture, expect } from './identity-support.mjs';
import { activeWorkerProcesses, nativeWorkerDemand, referenceWorkerDemand } from './worker-capacity.mjs';

const binary = process.env.VERITAS_TEST_NATIVE ? resolve(process.env.VERITAS_TEST_NATIVE) :
  fileURLToPath(new URL('../../target/debug/vk', import.meta.url));
const timing = (ms) => ({ ms });

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vk-worker-capacity-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('standalone fixture reopens and verifies one completed and one reconciled request', async (t) => {
  const root = await temporary(t);
  assert.equal((await activeWorkerProcesses(null, root, 1, timing)).results, 1);
  const result = await referenceWorkerDemand(join(root, 'reference'), 1, timing);
  assert.equal(result.verified, 2);
  assert.equal(result.effects, 2);
  assert.equal(result.interruption.confirmed, 1);
});

async function nativeFixture(t, count, verify) {
  const root = await temporary(t);
  assert.equal((await activeWorkerProcesses(binary, root, 1, timing)).results, 1);
  const host = await workspaceFixture(root, 'worker-test', binary);
  const owner = host.client();
  const call = async (route, body) => expect(await owner.call(route, body, { remote: false }), 200, route);
  try {
    await host.start({ teamMode: false });
    await call('setup', host.login);
    const { workspace, revision, version, prefs } = await call('state');
    await call('save', {
      workspace, revision, version, name: host.login.name,
      data: { ...prefs, projects: ['Fixture'], types: ['Work'], templates: [], messages: [],
        tasks: [{ id: 1, p: 0, s: 0, type: 0, title: 'Fixture', owner: 0, reviewer: -1,
          minutes: 0, events: [], checks: [], date: '', bin: '' }],
      },
    });
    const metrics = {};
    const demand = await nativeWorkerDemand(host, workspace, owner, count, metrics, timing);
    await host.stop('SIGKILL');
    await host.start({ teamMode: false });
    await demand.afterRestart();
    await host.stop();
    const db = new DatabaseSync(join(host.dir, 'veritas-rust.sqlite'));
    try {
      demand.verifyDatabase(db);
      verify(metrics, db, demand);
    } finally {
      db.close();
    }
  } finally {
    await host.stop();
  }
}

test('native fixture reconciles a lost effect and retries only the unstarted lease', async (t) => {
  await nativeFixture(t, 1, (metrics, db, demand) => {
    assert.equal(metrics.verified, 3);
    assert.equal(metrics.attempts, 4);
    assert.equal(metrics.events, 16);
    assert.equal(metrics.effects, 3);
    db.exec('BEGIN; DELETE FROM native_job_events WHERE seq=(SELECT min(seq) FROM native_job_events)');
    assert.throws(() => demand.verifyDatabase(db), { name: 'AssertionError' });
    db.exec('ROLLBACK');
    db.exec("BEGIN; UPDATE native_job_attempts SET status='succeeded' WHERE status='released'");
    assert.throws(() => demand.verifyDatabase(db), { name: 'AssertionError' });
    db.exec('ROLLBACK');
  });
});

test('three native fixture workers admit two simultaneous leases', async (t) => {
  await nativeFixture(t, 3, (metrics) => {
    assert.deepEqual(metrics.admitted, [2, 1]);
    assert.equal(metrics.verified, 3);
    assert.equal(metrics.attempts, 3);
    assert.equal(metrics.effects, 3);
  });
});
