import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { markdownHeadingIds } from './markdown-fragments.mjs';

const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('removed headings no longer satisfy fragments and fenced examples do not count', () => {
  const ids = markdownHeadingIds(
    '## Setup\n## Setup\n## Current `/api/path`\n```md\n## Removed\n```'
  );
  assert.deepEqual([...ids], ['setup', 'setup-1', 'current-apipath']);
  assert.equal(ids.has('removed'), false);
});

test('documented commands build the standalone client and Mac app independently', () => {
  const root = JSON.parse(read('package.json')).scripts;
  assert.match(root.start, /standalone && node server.js$/);
  assert.match(root['verify:mac'], /build_and_run.sh --verify$/);
  assert.match(read('mac/README.md'), /build_and_run.sh --verify/);
  assert.match(read('README.md'), /cd standalone\nnpm ci\nnpm start/);
  assert.doesNotMatch(read('mac/script/build_and_run.sh'), /desktop\//);
});

test('heading labels retain visible text and disambiguate repeated headings', () => {
  const ids = markdownHeadingIds(
    '# <em>Plan</em> [review](guide.md) ###\n## Plan review\n### ![Photo](image.png) notes'
  );
  assert.deepEqual([...ids], ['plan-review', 'plan-review-1', 'photo-notes']);
});

test('retired 6.4 guides preserve bookmarks and identify the current guide', () => {
  for (const name of [
    'AGENT-REGISTRY',
    'BACKLOG-IMPLEMENTATION-PLAN',
    'CLI-AGENT-PULL',
    'DOC-FRESHNESS',
    'PRODUCT-MODES',
    'TESTING_ANALYTICS',
    'features/orchestrator-delegation',
    'features/work-products',
  ]) {
    const path = 'docs/' + name + '.md';
    const guide = read(path);
    assert.ok(guide.includes('/blob/v6.4.0/' + path + ')'), path);
    const target = guide.match(/\[Current VERITAS 7 guide\]\(https:\/\/github\.com\/BradGroux\/veritas-kanban\/blob\/main\/(docs\/[\w./-]+)\)/);
    assert.ok(target, path);
    assert.match(read(target[1]), /^# /);
  }
});

test('both sites point to migration and recover from nested missing URLs', () => {
  for (const root of ['docs', 'site']) {
    const index = read(root + '/index.html');
    assert.ok(index.includes('/blob/main/docs/MIGRATION.md'));
    assert.ok(index.includes('/discussions/categories/q-a'));
    const missing = read(root + '/404.html');
    assert.doesNotMatch(missing, /http-equiv="refresh"|href="index.html"/i);
    assert.ok(missing.includes('/blob/main/docs/README.md'));
    assert.ok(missing.includes('/tree/v6.4.0/docs'));
  }
});

test('standalone bookmark anchors resolve outside fenced examples', () => {
  const ids = markdownHeadingIds(
    '<a name="-quickstart"></a>\n<a name="tasks"></a>\n~~~md\n<a name="example"></a>\n~~~'
  );
  assert.deepEqual([...ids], ['-quickstart', 'tasks']);
});
