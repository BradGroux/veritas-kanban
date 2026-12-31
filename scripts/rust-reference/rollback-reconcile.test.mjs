import assert from 'node:assert/strict';
import test from 'node:test';
import { reconciliation } from './rollback-reconcile.mjs';

const h = (digit) => digit.repeat(64);
const row = (key, digit, keys = { seq: key }) => ({
  recordKey: key === null ? null : JSON.stringify([key]),
  sha256: h(digit),
  keys,
});
const table = (rows, key = ['seq']) => ({
  records: rows,
  columns: [...key, 'content'],
  primaryKey: key,
});
const trees = [{ matchedFiles: 3, sha256: h('f') }];
const task = (digit) => ({
  id: 14,
  sha256: h(digit),
  fields: ['title', 'sources'],
  attachments: [{ index: 0, bytes: 3, sha256: h('a') }],
});
function archive(revision, version, records) {
  return {
    archiveSha256: h(version),
    inventory: {
      inventoryVersion: 2,
      verified: { workspace: 'fixture', format: 'veritas-native-7.1', revision },
      originalImport: { source: 'earlier fixture' },
      board: { tasks: [task(version)], collections: { tasks: { sha256: h(version) } } },
      records,
    },
  };
}
function fixtures() {
  const common = {
    preview_journal: table([row(1, '1')]),
    preview_mutations: table([row('receipt', '8')]),
    preview_identity_audit: table([row(1, '2')]),
    preview_clip_history: table([row(null, '7')], []),
    preview_connection_jobs: table([row('conn', '3')]),
    preview_record_fields: table([row('recurring', '0', { name: 'recurring' })]),
    preview_record_items: table([row(14, '4'), row(15, '5')]),
  };
  const first = archive(3, 'a', common);
  const post = archive(7, 'b', {
    ...common,
    preview_journal: table([row(1, '1'), row(2, 'b')]),
    preview_clip_history: table([row(null, '7'), row(null, '7')], []),
    preview_connection_jobs: table([row('conn', 'c')]),
    preview_record_fields: table([row('recurring', 'd', { name: 'recurring' })]),
    preview_record_items: table([row(14, 'e')]),
  });
  return { first, post };
}

test('accounts for every record and blocks missing or stale rollback evidence', () => {
  const { first, post } = fixtures();
  const draft = reconciliation(first, post, trees);
  assert.equal(draft.status, 'blocked');
  assert.equal(draft.differences, 6);
  assert.equal(draft.unreviewed, 6);
  assert.deepEqual(draft.outstanding, ['priorRestore', 'revocations', 'externalEffects']);
  assert.equal(draft.board.tasks[0].id, 14);
  assert.deepEqual(draft.board.tasks[0].before.attachments, draft.board.tasks[0].after.attachments);
  assert.ok(
    draft.changes.some((change) => change.operation === 'removed' && change.key === '[15]')
  );
  assert.ok(
    draft.changes.some((change) => change.table === 'preview_clip_history' && change.key === '1')
  );
  assert.ok(
    draft.changes.some(
      (change) => change.table === 'preview_record_fields' && change.review === 'effect'
    )
  );

  const safeguards = Object.fromEntries(
    draft.outstanding.map((name) => [
      name,
      { result: 'verified', evidence: 'Private verification result' },
    ])
  );
  const decisions = draft.changes.map(({ id, review }) => ({
    id,
    outcome: review === 'work' ? 'reviewed-archive' : 'retained-paused',
    evidence: 'Private ledger record',
  }));
  assert.equal(
    reconciliation(first, post, trees, {
      plan: draft.plan,
      safeguards,
      decisions: decisions.slice(1),
    }).status,
    'blocked'
  );
  assert.equal(
    reconciliation(first, post, trees, {
      plan: draft.plan,
      safeguards,
      decisions,
    }).status,
    'evidence-complete'
  );
  assert.throws(() =>
    reconciliation(first, post, trees, {
      plan: draft.plan,
      safeguards,
      decisions: [...decisions, decisions[0]],
    })
  );
  assert.throws(() =>
    reconciliation(first, post, trees, {
      plan: draft.plan,
      safeguards,
      decisions: [{ ...decisions[0], outcome: 'blind-replay' }, ...decisions.slice(1)],
    })
  );
  assert.throws(() =>
    reconciliation(first, post, [{ matchedFiles: 3, sha256: h('0') }], {
      plan: draft.plan,
      safeguards,
      decisions,
    })
  );
  assert.throws(() =>
    reconciliation(first, { ...post, archiveSha256: h('c') }, trees, {
      plan: draft.plan,
      safeguards,
      decisions,
    })
  );
});

test('fails closed on forked history or changed archive identity and table coverage', () => {
  const { first, post } = fixtures();
  for (const change of [
    (x) => {
      x.verified.workspace = 'different';
    },
    (x) => {
      x.verified.revision = 2;
    },
    (x) => {
      x.originalImport = null;
    },
    (x) => {
      delete x.records.preview_connection_jobs;
    },
    (x) => {
      x.records.preview_journal.records[0].sha256 = h('2');
    },
    (x) => {
      x.records.preview_mutations.records = [];
    },
    (x) => {
      x.records.preview_identity_audit.records[0].recordKey = 'another';
    },
    (x) => {
      x.records.preview_record_items.records.push(row(14, '1'));
    },
  ]) {
    const alternative = structuredClone(post);
    change(alternative.inventory);
    assert.throws(() => reconciliation(first, alternative, trees));
  }
});

test(
  'rehearses rollback after native cutover writes on isolated prior and retained copies',
  {
    skip: !process.env.VERITAS_ROLLBACK_BINARY,
  },
  async (t) => {
    const { spawnSync } = await import('node:child_process');
    const { randomUUID } = await import('node:crypto');
    const { cp, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { isAbsolute, join } = await import('node:path');
    const { backupWorkspace } = await import('../../standalone/store.js');
    const { expect, privateKey, workspaceFixture } = await import('./identity-support.mjs');
    const binary = process.env.VERITAS_ROLLBACK_BINARY;
    assert.ok(isAbsolute(binary));
    const root = await mkdtemp(join(tmpdir(), 'veritas-rollback-test-'));
    const path = (name) => join(root, name);
    const original = await workspaceFixture(root, 'original');
    const oldRuntime = await workspaceFixture(root, 'old-restore');
    const native = await workspaceFixture(root, 'native', binary);
    const retained = await workspaceFixture(root, 'retained', binary);
    t.after(async () => {
      await Promise.all([original.stop(), oldRuntime.stop(), native.stop(), retained.stop()]);
      await rm(root, { force: true, recursive: true });
    });

    const cli = (args, status = 0, executable = binary) => {
      const result = spawnSync(executable, args, {
        cwd: root,
        env: { HOME: root, PATH: '', TMPDIR: root },
        encoding: 'utf8',
        timeout: 15_000,
      });
      assert.equal(result.status, status, result.stderr);
      return JSON.parse(result.stdout);
    };
    const request =
      (client) =>
      async (route, body, status = 200) =>
        expect(await client.call(route, body, { remote: false }), status, route);
    const task = (id, title, sources = []) => ({
      id,
      p: 0,
      s: 0,
      type: 0,
      title,
      desc: '',
      owner: -1,
      reviewer: -1,
      bin: '',
      date: '',
      priority: 2,
      minutes: 0,
      checks: [],
      events: [],
      sources,
    });
    async function save(call, tasks, name) {
      const state = await call('state');
      return call('save', {
        workspace: state.workspace,
        revision: state.revision,
        version: state.version,
        mutation: randomUUID(),
        name,
        data: {
          ...state.shared,
          ...state.prefs,
          projects: ['Fixture'],
          types: ['Task'],
          messages: [],
          templates: [],
          tasks,
        },
      });
    }

    await original.start({ teamMode: false });
    const firstOwner = request(original.client());
    await firstOwner('setup', original.login);
    const guest = {
      username: 'fixture-peer',
      name: 'Fixture peer',
      password: 'Fictional peer phrase 5731',
    };
    const invite = await firstOwner('invite', { label: 'Rollback rehearsal member' });
    const member = await request(original.client())('join', { ...guest, code: invite.code });
    const initial = task(1, 'Private Starting Task', [{ name: 'fixture.bin', bytes: 'AP+A' }]);
    await save(firstOwner, [initial], original.login.name);
    const sourceArchive = path('protected-original.json');
    backupWorkspace(original.dir, sourceArchive);
    await original.stop();

    await cp(original.dir, path('verified-prior'), { recursive: true });
    await cp(path('verified-prior'), oldRuntime.dir, { recursive: true });
    const sourceBytes = await readFile(sourceArchive);
    cli(['operator', 'restore', sourceArchive, native.dir]);

    async function recovered(fixture) {
      const reset = await fixture.invoke('reset', [fixture.login.username]).done;
      assert.equal(reset.code, 0);
      const code = await privateKey(fixture, reset.body.keyFile);
      await fixture.start({ teamMode: false });
      const call = request(fixture.client());
      await call('login', fixture.login, 403);
      await call('recover', { ...fixture.login, code });
      return call;
    }

    const owner = await recovered(native);
    const baseline = path('baseline.vknative');
    const post = path('post-cutover.vknative');
    assert.equal((await native.invoke('backup', [baseline]).done).code, 0);
    const firstSnapshot = await readFile(baseline);
    const after = { ...initial, title: 'Private Work Written After Cutover' };
    await save(owner, [after, task(2, 'Private New Task')], native.login.name);
    await owner('remove', { id: member.actor, previous: 'viewer' });
    const state = await owner('state');
    await owner('room', {
      action: 'send',
      workspace: state.workspace,
      project: 0,
      task: 1,
      body: 'Private note during cutover',
      request: randomUUID(),
    });
    assert.equal((await native.invoke('backup', [post]).done).code, 0);
    const laterSnapshot = await readFile(post);
    await native.stop();

    const script = join(import.meta.dirname, 'rollback-reconcile.mjs');
    const args = [
      script,
      binary,
      baseline,
      post,
      path('draft.json'),
      '--tree',
      original.dir,
      path('verified-prior'),
    ];
    const result = cli(args, 2, process.execPath);
    assert.equal(result.status, 'blocked');
    const draft = JSON.parse(await readFile(path('draft.json'), 'utf8'));
    assert.ok(
      draft.changes.some(
        ({ table, operation }) => table === 'preview_mutations' && operation === 'added'
      )
    );
    assert.ok(
      draft.changes.some(
        ({ table, operation }) => table === 'preview_room_messages' && operation === 'added'
      )
    );
    assert.equal(draft.board.tasks.length, 2);
    assert.deepEqual(
      draft.board.tasks[0].before.attachments,
      draft.board.tasks[0].after.attachments
    );
    assert.ok(!JSON.stringify(draft).includes('Private Work Written After Cutover'));

    const oldOwner = await recovered(oldRuntime);
    const staleMember = request(oldRuntime.client());
    await staleMember('login', guest);
    await oldOwner('remove', { id: member.actor, previous: 'member' });
    await request(oldRuntime.client())('login', guest, 403);
    assert.equal((await staleMember('state')).login, true);
    assert.deepEqual(
      (await oldOwner('state')).shared.tasks.map((item) => item.title),
      [initial.title]
    );
    await oldRuntime.stop();

    cli(['operator', 'restore', post, retained.dir]);
    const retainedOwner = await recovered(retained);
    await request(retained.client())('login', guest, 403);
    assert.deepEqual(
      (await retainedOwner('state')).shared.tasks.map((item) => item.title),
      [after.title, 'Private New Task']
    );
    await retained.stop();
    await writeFile(
      path('decisions.json'),
      JSON.stringify({
        plan: draft.plan,
        safeguards: {
          priorRestore: {
            result: 'verified',
            evidence: 'Prior isolated workspace snapshot and startup checked',
          },
          revocations: {
            result: 'verified',
            evidence:
              'Reapplied the native member removal in the separate prior runtime and checked the stale password and session',
          },
          externalEffects: {
            result: 'verified',
            evidence: 'Fictional task and room records only, no dispatch started',
          },
        },
        decisions: draft.changes.map(({ id, review }) => ({
          id,
          outcome: {
            work: 'reviewed-archive',
            access: 'verified-access',
            effect: 'confirmed-no-effect',
          }[review],
          evidence: 'Verified the retained native archive and matching independently restored copy',
        })),
      }),
      { mode: 0o600 }
    );
    args[4] = path('reconciled.json');
    assert.deepEqual(cli([...args, '--decisions', path('decisions.json')], 0, process.execPath), {
      status: 'evidence-complete',
      unreviewed: 0,
    });
    assert.deepEqual(await readFile(baseline), firstSnapshot);
    assert.deepEqual(await readFile(post), laterSnapshot);
    assert.deepEqual(await readFile(sourceArchive), sourceBytes);
  }
);
