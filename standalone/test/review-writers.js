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

export function checkWriters(host, drafts) {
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
}
