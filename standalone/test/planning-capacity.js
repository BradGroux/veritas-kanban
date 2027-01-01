// Local synthetic load. The case texts are inputs, not simulated human judgments.
import { identify, raw, recordTier } from '../../scripts/rust-reference/capacity-report.mjs';
import { nativeRounds, planningRecovery } from './native-capacity.js';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { backupWorkspace, restoreWorkspace, storage } from '../store.js';
import { readPrivate } from '../private-backup.js';
import { start, credentials } from './support.js';
import { client } from './round-client.js';
import { fields, nextDraft } from '../public/brief-model.js';
import cases from '../../docs/v7/planning/cases.json' with { type: 'json' };
const size = (dir) =>
  readdirSync(dir, { withFileTypes: true }).reduce((n, d) => {
    const path = join(dir, d.name);
    return n + (d.isDirectory() ? size(path) : statSync(path).size);
  }, 0);
const smoke = process.argv[2] === '--fixture-check';
console.log(
  JSON.stringify({
    ...identify('planning', smoke),
    node: process.version,
    sqlite: process.versions.sqlite,
    arch: os.arch(),
    transport: 'Local HTTP, three accounts, one active review, two simultaneous replies',
    platform: os.platform(),
    release: os.release(),
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    ram: os.totalmem(),
  })
);
const budgets = { preview: 500, inboxDelay: 500, decisionDelay: 500, decision: 750, restore: 5000 };
const overruns = [];
if (smoke) console.log(JSON.stringify({ timings: 'fixture check only' }));
async function tier(scale) {
  const server = await start(process.env.VERITAS_TEST_NATIVE ? { PATH: '' } : {});
  try {
    const owner = client(server),
      peer = client(server),
      reader = client(server);
    await owner('setup', credentials);
    for (const [i, account] of [peer, reader].entries()) {
      const name = 'reviewer' + i;
      const { code } = await owner('invite', { label: name });
      await account('join', { ...credentials, name, username: name, code });
    }
    const initial = await owner('state'),
      workspace = initial.workspace;
    const tasks = Array.from({ length: scale * cases.length }, (_, i) => {
      const c = cases[i % cases.length];
      return {
        id: i + 1,
        p: 0,
        s: 1,
        owner: 0,
        reviewer: 1,
        type: 0,
        date: '',
        minutes: 0,
        bin: '',
        title: c.title,
        desc: c.records.join('\n'),
        output: c.trigger,
        checks: [[c.goal, true]],
        events: [],
      };
    });
    const save = async (state, data) =>
      owner('save', {
        workspace,
        revision: state.revision,
        version: state.version,
        name: credentials.name,
        data: { ...state.prefs, ...data },
      });
    await save(initial, {
      tasks,
      types: ['Trial'],
      projects: ['Trial'],
      templates: [],
      messages: [],
    });
    const before = await owner('state');
    for (const task of before.shared.tasks) {
      const c = cases[(task.id - 1) % cases.length];
      if (c.id === 'T6') continue;
      task.briefs = [
        nextDraft(
          [],
          Object.fromEntries(Object.keys(fields).map((k) => [k, ''])),
          [
            {
              label: c.title,
              proof: c.goal,
              verifier: 'Reviewer',
              targets: [task.id],
              proposal: '',
              change: '',
            },
          ],
          0,
          workspace
        ),
      ];
    }
    await save(before, before.shared);
    const current = await peer('state');
    assert.equal(current.shared.tasks.length, tasks.length);
    assert.equal(current.shared.tasks.filter((t) => t.briefs).length, 5 * scale);
    const timings = {};
    async function measure(key, fn) {
      const start = performance.now();
      const value = await fn();
      (timings[key] ??= []).push(performance.now() - start);
      return value;
    }
    const inbox = (actor) => actor('reviews', { workspace, apiVersion: 1, command: 'inbox' });
    const ids = [];
    for (const task of current.shared.tasks) {
      const response = await measure('preview', () =>
        owner('workspace', { action: 'preview-plan', task: task.id, workspace })
      );
      assert.equal(response.progress.length, task.briefs ? 1 : 0);
      if (!task.briefs) continue;
      const review = (account, command, params) =>
        account('reviews', { workspace, task: task.id, apiVersion: 1, command, ...params });
      const round = await measure('open', () =>
        review(peer, 'open', {
          mode: 'result',
          question: task.title,
          seats: current.accounts.slice(1).map((a) => a.id),
          revision: current.revision,
          deadline: Date.now() + 60000,
          previous: null,
        })
      );
      const id = round.id;
      ids.push(id);
      // Measure acknowledged invitation to first verified visibility, including one HTTP poll.
      const invitation = await measure('inboxDelay', () => inbox(reader));
      assert.deepEqual(
        invitation.entries.map(({ task, action }) => [task, action]),
        [[task.id, 'Respond']]
      );
      const body = round.edition.checks.map(({ key }) => ({
        check: key,
        finding: 'supported',
        location: task.title,
        evidence: task.output,
        observation: 'Synthetic load only',
      }));
      await Promise.all(
        [peer, reader].map((account) =>
          measure('submit', () => review(account, 'submit', { id, body }))
        )
      );
      const ready = await measure('decisionDelay', () => inbox(peer));
      assert.deepEqual(
        ready.entries.map(({ task, action }) => [task, action]),
        [[task.id, 'Review responses']]
      );
      const decision = await measure('decision', () =>
        review(peer, 'approve', { id, reason: 'Synthetic load only' })
      );
      assert.equal(decision.received, 2);
      assert.equal(decision.decision.action, 'approve');
      if (ids.length % 25 === 0) assert(size(server.dir) < 90000000);
    }
    for (const actor of [peer, reader]) assert.deepEqual((await inbox(actor)).entries, []);
    assert.equal(new Set(ids).size, 5 * scale);
    assert.equal(timings.submit.length, 10 * scale);
    const source = await owner('state');
    const command = {
      action: 'create',
      workspace,
      version: source.version,
      revision: source.revision,
      project: 0,
      title: 'Concurrent change',
    };
    const edits = Array.from({ length: Math.min(scale + 1, 20) }, () => ({
      ...command,
      mutation: crypto.randomUUID(),
    }));
    const statuses = await Promise.all(
      edits.map((edit) => measure('contest', () => owner('workspace', edit, [200, 409])))
    );
    assert.equal(statuses.filter((code) => code === 200).length, 1);
    await owner('workspace', edits[statuses.indexOf(200)]);
    const final = await owner('state');
    assert.equal(final.shared.tasks.length, tasks.length + 1);
    const disk = size(server.dir);
    const native = process.env.VERITAS_TEST_NATIVE;
    const file = join(server.dir, 'snapshot');
    const privateData = native
      ? { rounds: nativeRounds(server.dir, workspace) }
      : readPrivate(server.dir, workspace);
    assert.deepEqual(
      privateData.rounds.map((r) => r.id),
      ids
    );
    if (native) {
      await planningRecovery(
        server,
        credentials,
        workspace,
        measure,
        final.shared.tasks,
        privateData.rounds
      );
    } else {
      const dest = join(server.dir, 'restored');
      await measure('backup', () => backupWorkspace(server.dir, file));
      await measure('restore', () => restoreWorkspace(file, dest));
      assert.deepEqual(readPrivate(dest, workspace).rounds, privateData.rounds);
      const restored = storage(dest);
      try {
        const { key } = await restored.auth('recover', {
          ...credentials,
          password: crypto.randomUUID(),
          code: restored.operatorReset(credentials.username),
        });
        assert.deepEqual(restored.read(restored.session(key)).shared.tasks, final.shared.tasks);
      } finally {
        restored.close();
      }
    }
    assert(size(server.dir) < 100000000);
    const metrics = Object.fromEntries(
      Object.entries(timings).map(([k, samples]) => {
        const a = samples.toSorted((a, b) => a - b);
        return [
          k,
          {
            count: a.length,
            p95ms: +a[Math.ceil(a.length * 0.95) - 1].toFixed(2),
            maxms: +a.at(-1).toFixed(2),
          },
        ];
      })
    );
    for (const [operation, limit] of Object.entries(budgets)) {
      const times = timings[operation].toSorted((a, b) => a - b);
      const actual =
        operation === 'restore' ? times.at(-1) : times[Math.ceil(times.length * 0.95) - 1];
      if (actual > limit) overruns.push({ scale, operation, actual, limit });
    }
    return {
      ...(raw ? { samples: timings } : {}),
      budgets,
      scale,
      tasks: tasks.length,
      rounds: ids.length,
      disk,
      backup: statSync(file).size,
      conflicts: statuses.length - 1,
      metrics,
    };
  } finally {
    await server.close();
  }
}
for (const scale of smoke ? [1] : [1, 10, 100]) {
  console.log(JSON.stringify(await recordTier(() => tier(scale))));
}
assert.deepEqual(
  overruns,
  [],
  'Planning response or restore budget exceeded. Check each tier above.'
);
