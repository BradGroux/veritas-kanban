import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workflowSchedule } from '../workflow-schedule.js';

test('A scheduled edition resumes after restart and records the human decision once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-workflow-runs-'));
  const member = { id: randomUUID(), role: 'member' };
  const admin = { id: randomUUID(), role: 'admin' };
  const stranger = { id: randomUUID(), role: 'member' };
  const definition = { name: 'Review launch', trigger: 'manual', edition: 1, steps: [
    { kind: 'wait', seconds: 10, next: 1 },
    { kind: 'approval', label: 'Release owner', next: 2 },
    { kind: 'result', label: 'Reviewed', field: 'title' },
  ] };
  const workflow = { id: randomUUID(), archived: false, editions: [definition] };
  const board = { projects: ['Launch'], tasks: [], workflows: [workflow] };
  const store = { workspace: randomUUID(),
    workflowContext: actor => ({ board, role: [member, admin, stranger].find(user => user.id === actor)?.role }),
  };
  let time = 1798761600000;
  let runs = workflowSchedule(dir, store, () => time);
  try {
    const request = { action: 'schedule', id: randomUUID(), workflow: workflow.id, edition: 1,
      due: time + 60000, project: 0, approver: admin.id, event: { title: 'Check rollout', ready: true, units: 0 } };
    const list = user => runs.handle(user, { action: 'list', workflow: workflow.id });
    const queued = runs.handle(member, request);
    assert.equal(queued.status, 'scheduled');
    assert.deepEqual(runs.handle(member, request), queued);
    assert.throws(() => runs.handle(member, { ...request, due: request.due + 1000 }), /already in use/);
    assert.deepEqual(list(stranger), []);
    runs.tick();
    assert.equal(list(member)[0].status, 'scheduled');
    workflow.editions.push({ ...definition, edition: 2, name: 'Revised launch' });
    runs.close();
    runs = workflowSchedule(dir, store, () => time);
    time = request.due;
    runs.tick();
    assert.equal(list(member)[0].status, 'wait');
    assert.equal(list(member)[0].definition.edition, 1);
    time += 10000;
    runs.tick();
    const waiting = list(member)[0];
    assert.equal(waiting.status, 'approval');
    const approve = { action: 'approve', id: waiting.id, revision: waiting.revision };
    assert.throws(() => runs.handle(member, approve), /assigned owner or admin/);
    const complete = runs.handle(admin, approve);
    assert.equal(complete.status, 'complete');
    assert.equal(complete.run.result, 'Check rollout');
    assert.equal(complete.events.at(-1).actor, admin.id);
    assert.throws(() => runs.handle(admin, approve), /run changed/);
    runs.tick();
    assert.deepEqual(list(member), [complete]);
  } finally {
    runs.close();
    await rm(dir, { recursive: true, force: true });
  }
});
