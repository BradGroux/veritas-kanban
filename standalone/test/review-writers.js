import assert from 'node:assert/strict';
import { join } from 'node:path';
import { credentials } from './support.js';
import { execFileSync, spawnSync } from 'node:child_process';
export function reviewDrafts() {
  const drafts =
    process.env.VK_MODEL_REVIEW === '1'
      ? JSON.parse(
          execFileSync('swift', ['../mac/script/review-drafts.swift'], { encoding: 'utf8' })
        )
      : ['Create tasks offline.', 'Create tasks offline and reconnect to sync.'];
  assert.equal(drafts.length, 2);
  assert.ok(drafts.every((value) => typeof value === 'string' && value.trim()));
  assert.notEqual(drafts[0], drafts[1]);

  for (const draft of drafts) assert.match(draft, /offline/i);
  assert.match(drafts[1], /sync/i);
  return drafts;
}

export function checkWriters(host, drafts, db, owner, reviewer, approve) {
  function run(args, body, rejection) {
    const result = spawnSync(process.execPath, ['vk.js', ...args], {
      encoding: 'utf8',
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        PORT: new URL(host.url).port,
        VERITAS_LINK_SESSION: join(host.dir, 'gate-session'),
      },
      input: typeof body === 'string' ? body : JSON.stringify(body),
    });
    assert.equal(result.status, rejection ? 1 : 0, result.stderr);
    if (rejection) assert.match(result.stderr, rejection);
    else if (result.stdout) return JSON.parse(result.stdout);
  }
  run(['login', credentials.username], credentials.password);
  const { version, revision, workspace, shared, prefs } = run(['api', 'state']);
  const data = { ...shared, ...prefs };
  const task = data.tasks[0];
  assert.equal(task.s, 2);
  assert.equal(task.output, drafts[1]);
  assert.deepEqual(task.versions, [drafts[0]]);
  const before = structuredClone(task);
  const feed = run(['api', 'changes']);
  assert.equal(feed.more, false);
  const changes = cursor => run(['api', 'changes', 'cursor=' + cursor]);
  const effects = () => ({
    journal: db.history({ task: 1 }).rows,
    inboxes: [owner, reviewer].map(account => db.read(db.session(account.key)).prefs.notices),
  });
  const pending = effects();
  task.s = 3;
  task.events.push([0, 'Approved by hook', 'now', 'activity']);
  const stamp = () => ({ version, revision, workspace, mutation: crypto.randomUUID() });
  run(
    ['replace'],
    { ...stamp(), resource: 'tasks', patch: { tasks: [task] } },
    /explicitly approve/
  );
  run(
    ['api', 'save', '--stdin'],
    { ...stamp(), name: credentials.name, data },
    /explicitly approve/
  );
  assert.deepEqual(run(['api', 'state']).shared.tasks[0], before);
  assert.deepEqual(changes(feed.cursor).events, []);
  assert.deepEqual(effects(), pending);

  approve();
  const committed = changes(feed.cursor);
  assert.equal(committed.events.length, 1);
  const [event] = committed.events;
  assert.equal(event.actor, reviewer.actor);
  assert.equal(event.task, 1);
  assert.ok(event.fields.includes('decision') && event.fields.includes('s'));
  const { journal, inboxes } = effects();
  assert.equal(journal.length, pending.journal.length + 1);
  assert.deepEqual(journal[0].delta.s, [2, 3]);
  assert.equal(journal[0].seq, event.seq);
  assert.equal(inboxes[0][0].actor, reviewer.actor);
  assert.equal(inboxes[0][0].task, 1);
  assert.deepEqual(changes(committed.cursor).events, []);
}
