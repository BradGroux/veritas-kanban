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
