import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectionRuns } from '../connection-runs.js';
import { localWorker, stdioWorker, previewWorker, performWork } from '../worker-adapter.js';
const source = {
  action: 'checklist.open',
  text: '- [ ] Check the translated terms\n- [x] Set prices\n* [ ] Test billing in Québec',
};
async function setup(t, adapter = localWorker, maxMillis = 2000) {
  const dir = mkdtempSync(join(tmpdir(), 'work-'));
  const db = connectionRuns(dir, 'trial', (a) => a === 'owner');
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const manage = (command, value) => db.manage('owner', command, value);
  const { grantId } = manage('create', {
    caller: (await adapter.discover()).name,
    project: 'launch',
    action: 'work.run',
    edition: '1',
    fields: ['text', 'consent'],
    expires: Date.now() + 60000,
    maxRequests: 2,
    maxConcurrent: 1,
    maxMillis,
    maxCents: 0,
    approval: false,
  });
  manage('resume', grantId);
  const grant = () => manage('inspect', grantId);
  const preview = await previewWorker(adapter, source, grant());
  const events = [];
  const controller = new AbortController();
  const run = (key = 'prices', input = source) =>
    performWork(db, adapter, grant, input, key, preview.consent, controller.signal, (event) =>
      events.push(event)
    );
  return { run, events, controller, grant, revoke: () => manage('revoke', grantId) };
}
test('local worker and independent Python adapter return the same open tasks and one receipt each', async (t) => {
  const python = stdioWorker('python3', [
    '-I',
    fileURLToPath(new URL('../../docs/v7/examples/open_items.py', import.meta.url)),
  ]);
  for (const adapter of [localWorker, python]) {
    const { run, events, grant } = await setup(t, adapter);
    await assert.rejects(run('other', { ...source, action: 'send' }));
    await assert.rejects(run('other', { ...source, text: 'Changed' }), /Confirm/);
    const first = await run();
    assert.equal(first.output, '- [ ] Check the translated terms\n* [ ] Test billing in Québec');
    assert.deepEqual((await run()).job, first.job);
    assert.deepEqual(
      events.map((e) => e.status),
      ['running', 'succeeded']
    );
    assert.ok(events.every((e) => e.attempt === first.job.id));
    assert.equal(grant().used, 1);
  }
});
test('late, oversized, wrong, cancelled or revoked output stays unavailable', async (t) => {
  for (const problem of ['late', 'oversize', 'wrong', 'cancel', 'revoke']) {
    let finish, notify;
    const started = new Promise((resolve) => (notify = resolve));
    const adapter = {
      ...localWorker,
      execute: ({ attempt }) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              attempt: problem === 'wrong' ? crypto.randomUUID() : attempt,
              output: problem === 'oversize' ? 'é'.repeat(10000) : 'result',
            });
          notify();
        }),
    };
    const { run, controller, revoke } = await setup(t, adapter, problem === 'late' ? 40 : 1500);
    const result = run();
    await started;
    const keep = setTimeout(finish, 200);
    if (problem === 'cancel') controller.abort();
    if (problem === 'revoke') revoke();
    if (problem !== 'late') finish();
    const answer = await result;
    clearTimeout(keep);
    finish();
    assert.equal(answer.job.status, 'uncertain', problem);
    assert.equal(answer.output, undefined);
  }
});
