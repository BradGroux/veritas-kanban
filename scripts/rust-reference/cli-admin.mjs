// Exercise unresolved inline guide commands on disposable native preview data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { fields, nextDraft } from '../../standalone/public/brief-model.js';
import { planMigration } from '../../standalone/public/migrate.js';
import { credentials, start } from '../../standalone/test/support.js';

const [binary, ...args] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary), 'Supply an absolute candidate vk path.');
const selected = new Set(args.length ? args : ['plan', 'operators', 'controls']);
assert.ok([...selected].every((name) => ['plan', 'operators', 'controls'].includes(name)));
const repo = fileURLToPath(new URL('../..', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'vk-cli-admin-'));
const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
const results = {};
process.env.VERITAS_TEST_NATIVE = binary;

function run(command, body, env = {}, status = 0) {
  const output = spawnSync(binary, command, {
    cwd: root, env: { HOME: root, PATH: '', LC_ALL: 'C', ...env }, timeout: 12000,
    input: body === undefined ? undefined : JSON.stringify(body), encoding: 'utf8',
  });
  assert.equal(output.status, status, [command.join(' '), output.error?.code, output.stderr?.trim()].filter(Boolean).join(': '));
  if (status !== 0) {
    assert.equal(output.stdout, '');
    return;
  }
  return output.stdout.trim() ? JSON.parse(output.stdout) : undefined;
}

async function withHost(label, settings, check) {
  const host = await start({ PATH: '', ...settings });
  try {
    const env = { PORT: new URL(host.url).port };
    const client = (name) => {
      const cli = (command, body, status = 0) => run(command, body, {
        ...env, VERITAS_LINK_SESSION: join(root, label + '-' + name + '-session'),
      }, status);
      return {
        cli,
        post: (route, body, status = 0) => cli(['api', route, '--stdin'], body, status),
        state: () => cli(['api', 'state']),
      };
    };
    const owner = client('owner');
    owner.post('setup', credentials);
    const initial = owner.state();
    const { workspace } = initial;
    owner.cli(['initialize'], {
      workspace, revision: initial.revision, version: initial.version, mutation: randomUUID(),
      project: 'Fictional guide project',
    });
    return await check({ host, owner, client, workspace });
  } finally {
    await host.close();
  }
}

function envelope(state, task) {
  return { workspace: state.workspace, revision: state.revision, version: state.version,
    ...(task === undefined ? {} : { task }), mutation: randomUUID() };
}

async function planAndReceipt({ host, owner, client, workspace }) {
  const reviewer = client('reviewer');
  const invite = owner.post('invite', { label: 'Fictional plan reviewer' });
  reviewer.post('join', { ...credentials, code: invite.code, username: 'fixture-plan-reviewer', name: 'Fictional plan reviewer' });
  owner.cli(['create'], { ...envelope(owner.state()), project: 0, title: 'Review fictional pricing' });
  const first = owner.state();
  const [parent] = first.shared.tasks;
  const slot = first.accounts.findIndex((account) => account.username === 'fixture-plan-reviewer');
  assert.ok(slot >= 0);
  const task = parent.id;
  const fullPreview = { workspace, action: 'preview-plan', task };
  const preview = () => owner.cli(['preview-plan', String(task)]);
  assert.equal(preview().summary, null);
  const draft = nextDraft([], {
    ...Object.fromEntries(Object.keys(fields).map((name) => [name, ''])),
    promise: 'Confirm the fictional price.',
  }, [{
    label: 'Show the currency', proof: 'Check the sample invoice', verifier: 'Fictional reviewer',
    proposal: 'Compare the sample invoice', targets: [], change: '',
  }], first.slot, workspace);

  function update(user, edit) {
    const state = user.state();
    const board = { ...state.shared, ...state.prefs };
    edit(board.tasks.find((row) => row.id === task), state.slot);
    user.post('save', { ...envelope(state), name: state.accounts[state.slot].name, data: board });
  }
  update(owner, (row) => {
    row.owner = first.slot;
    row.reviewer = slot;
    row.briefs = [draft];
  });
  update(owner, (row) => row.briefs.push({ kind: 'submit', actor: first.slot, edition: draft.edition, workspace }));
  assert.equal(preview().canApply, false);
  update(reviewer, (row, actor) => row.briefs.push({
    kind: 'accept', actor, edition: draft.edition, reason: 'Supported by the fictional invoice.', workspace,
  }));
  const ready = preview();
  assert.deepEqual(owner.post('workspace', fullPreview), ready);
  assert.equal(ready.canApply, true);
  assert.ok(ready.summary.rows.length > 0);
  assert.ok(Array.isArray(ready.summary.stages));
  assert.ok(Object.hasOwn(ready.summary, 'openDecision'));
  assert.equal(ready.summary.baseline, null);
  const selected = ready.choices.map((choice) => choice.key);
  assert.ok(selected.length);
  const apply = {
    task, edition: draft.edition, revision: ready.revision, version: ready.version,
    mutation: randomUUID(), selected,
  };
  const applied = owner.cli(['apply-plan'], apply);
  assert.deepEqual(owner.post('workspace', { workspace, action: 'apply-plan', ...apply }), applied);
  const after = preview();
  const [receipt] = after.applied;
  assert.equal(receipt.id, apply.mutation);
  assert.equal(receipt.canUndo, true);
  assert.equal(receipt.reason, null);
  const undo = {
    task, revision: after.revision, version: after.version, receipt: receipt.id, mutation: randomUUID(),
  };
  const undone = owner.cli(['undo-plan'], undo);
  assert.deepEqual(owner.post('workspace', { workspace, action: 'undo-plan', ...undo }), undone);
  assert.equal(preview().applied[0].undone, true);

  // Run the real legacy export transformation for the guide's task_example ID.
  // The installed 6.4 byte-for-byte export/recovery evidence is retained separately.
  const rawTask = { id: 'task_example', title: 'Fictional migrated task', status: 'todo',
    type: 'Engineering', priority: 'medium', project: 'Migration fixture',
    description: 'Prepared from a fictional 6.4 task row.' };
  const current = owner.state();
  const planned = planMigration(current.shared, JSON.stringify([{
    ...rawTask, workspace_id: 'fictional-source', storage_state: 'active', task_json: JSON.stringify(rawTask),
  }]));
  assert.equal(planned.report.length, 1);
  const mutation = envelope(current);
  const lookup = { workspace, mutation: mutation.mutation };
  assert.deepEqual(owner.post('migration-receipt', lookup), { receipt: null });
  reviewer.post('migration-receipt', lookup, 1);
  const saved = owner.post('save', { ...mutation, name: credentials.name, data: { ...planned.data, ...current.prefs } });
  await host.restart();
  assert.deepEqual(owner.post('migration-receipt', lookup), { receipt: { revision: saved.revision } });
  const listed = owner.cli(['list']);
  const jq = spawnSync('jq', ['-e', '--arg', 'old', 'task_example',
    '[.data.tasks[] | select(.legacyId==$old) | .id] | if length == 1 then .[0] else error("Resolve the source ID") end',
  ], { input: JSON.stringify(listed), encoding: 'utf8', timeout: 5000 });
  assert.equal(jq.status, 0, jq.stderr);
  assert.equal('VK-' + JSON.parse(jq.stdout), planned.report[0].target);

  reviewer.cli(['logout']);
  owner.cli(['logout']);
  return {
    plan: { shortcutAndFullPreviewMatch: true, separateReviewerAccepted: true, applyAndUndoReplayed: true },
    migrationReceipt: { ownerOnly: true, unknownReceiptNull: true, committedRevisionAfterRestart: true,
      actualLegacyIdLookupMatchesImport: true },
  };
}

async function operators() {
  const archive = join(root, 'workspace.vknative');
  const restored = join(root, 'restored');
  const info = await withHost('archive', {}, ({ host, owner }) => {
    owner.cli(['create'], { ...envelope(owner.state()), project: 0, title: 'Keep the fictional archive' });
    const saved = owner.state();
    const report = run(['operator', 'backup', archive], undefined, { VERITAS_DATA: host.dir });
    assert.equal(report.revision, saved.revision);
    assert.equal(report.counts.tasks, 1);
    assert.deepEqual(run(['operator', 'verify', archive]), report);
    const restoredReport = run(['operator', 'restore', archive, restored]);
    assert.equal(restoredReport.locked, 1);
    return report;
  });
  const reset = run(['operator', 'reset', credentials.username], undefined, { VERITAS_DATA: restored });
  assert.equal((await stat(reset.keyFile)).mode & 0o777, 0o600);
  assert.equal((await readFile(reset.keyFile, 'utf8')).trim().length, 43);
  assert.deepEqual(run(['operator', 'verify', archive]), info);

  // These commands only prepare fictional data on disk. Never start a team
  // host or configure a tailnet for this rehearsal.
  const dir = join(root, 'fictional-team');
  await mkdir(dir, { mode: 0o700 });
  const team = [dir, 'board-fixture.example.ts.net', 'Fictional team', 'fixture-owner'];
  const proposal = run(['operator', 'plan-team', ...team]);
  assert.equal(proposal.status, 'awaiting confirmation');
  assert.deepEqual(run(['operator', 'plan-team', ...team]), proposal);
  run(['operator', 'enroll-team', ...team, randomUUID()], undefined, {}, 1);
  const enrollment = run(['operator', 'enroll-team', ...team, proposal.workspace]);
  assert.equal(enrollment.status, 'enrolled');
  assert.equal(enrollment.workspace, proposal.workspace);
  assert.equal((await stat(enrollment.keyFile)).mode & 0o777, 0o600);

  // Reuse the same checked process-execution denial as the RS08 host fixture.
  // A real installed Tailscale binary must never be invoked for this check.
  const sandbox = spawnSync('python3', ['-B', '-c',
    'from pathlib import Path; import json,os,runpy,sys; fixture=runpy.run_path(sys.argv[1]); print(json.dumps(fixture["isolated_command"](Path(sys.argv[2]),os.environ.copy())))',
    join(repo, 'scripts/rust-reference/authorized-hosts.py'), root], {
    cwd: root, env: { PATH: process.env.PATH, HOME: root, LC_ALL: 'C' }, timeout: 8000, encoding: 'utf8',
  });
  assert.equal(sandbox.status, 0, sandbox.stderr);
  const [launcher, ...isolation] = JSON.parse(sandbox.stdout);
  const args = ['operator', 'check-tailnet'];
  const isolatedCheck = (port) => spawnSync(launcher ?? binary, launcher ? [...isolation, binary, ...args] : args,
    { cwd: root, env: { PATH: '', HOME: root, PORT: port }, timeout: 8000, encoding: 'utf8' });
  const diagnostic = isolatedCheck('7030');
  assert.equal(diagnostic.status, 0, diagnostic.stderr);
  assert.match(diagnostic.stdout.trim(), /^(Tailscale CLI not found on this host\.|Unable to read Tailscale status\. Check host permissions\.)$/);
  const invalid = isolatedCheck('invalid');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid port/);
  return { archiveVerifiedAndRestored: true, resetKeyPrivate: true, confirmedExactTeamIdentity: true,
    tailnetDiagnostic: diagnostic.stdout.trim(), realTailnetProgramBlocked: true };
}

async function controls() {
  const engine = 'My harness';
  let modelCalls = 0;
  const model = createServer((_request, response) => {
    modelCalls++;
    response.writeHead(503).end();
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    return await withHost('controls', {
      VERITAS_NATIVE_LOOPBACK_CHAT: '1',
      VERITAS_HARNESS_URL: 'http://127.0.0.1:' + model.address().port + '/v1/chat/completions',
      VERITAS_HARNESS_NAME: 'inert-fixture',
    }, async ({ owner }) => {
      const controls = 'agent/controls';
      const current = owner.post(controls, { action: 'read' });
      const configured = owner.post(controls, { action: 'configure', revision: current.revision,
        approve: true, hard: false, limit: 0, profiles: {} });
      assert.equal(configured.approve, true);
      const preview = owner.post(controls, { action: 'preview', engine });
      const request = {
        requestId: randomUUID(), threadId: randomUUID(), engine, mode: 'start',
        messages: [{ role: 'user', content: 'What should we check before changing a product price?' }],
        previewRevision: preview.revision, providerRevision: preview.providerRevision,
      };
      const launched = owner.post('agent/launch', request);
      assert.equal(launched.status, 'queued');
      assert.ok(launched.queueId && launched.attemptId);
      assert.equal(launched.threadId, request.threadId);
      assert.ok(Number.isSafeInteger(launched.retryAfterMs) && launched.retryAfterMs > 0 && launched.retryAfterMs <= 5000);
      assert.deepEqual(owner.post('agent/launch', request), launched);
      const ticket = { requestId: request.requestId, threadId: request.threadId,
        queueId: launched.queueId, attemptId: launched.attemptId };
      await pause(launched.retryAfterMs);
      const waiting = owner.post('agent/status', ticket);
      assert.equal(waiting.status, 'queued');
      for (const key of ['queueId', 'attemptId', 'threadId']) assert.equal(waiting[key], ticket[key]);
      assert.equal(owner.post('agent/cancel', ticket).status, 'cancelled');
      assert.equal(owner.post('agent/status', ticket).status, 'cancelled');
      assert.equal(modelCalls, 0);
      owner.cli(['logout']);
      return { queued: true, waitedRetryAfterMs: launched.retryAfterMs, originalIdsPreserved: true,
        cancelledWithOriginalTicket: true, providerCalls: modelCalls };
    });
  } finally {
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
  }
}

try {
  if (selected.has('plan')) Object.assign(results, await withHost('plan', {}, planAndReceipt));
  if (selected.has('operators')) results.operators = await operators();
  if (selected.has('controls')) results.controls = await controls();
  console.log(JSON.stringify({
    nativeSha256: await digest(binary),
    fixtureSha256: await digest(fileURLToPath(import.meta.url)),
    guides: Object.fromEntries(await Promise.all(['docs/CLI-GUIDE.md', 'docs/API-WORKFLOWS.md'].map(async (file) =>
      [file, await digest(join(repo, file))]))),
    results,
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
