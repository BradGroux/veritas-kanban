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

test('documented local Linux and Windows preview commands cannot publish', () => {
  const commands = read('docs/DESKTOP-RELEASE.md')
    .split('## Local Commands')[1]
    .split('### External preview publication')[0];
  const root = JSON.parse(read('package.json')).scripts;
  const desktop = JSON.parse(read('desktop/package.json')).scripts;
  const previews = [...commands.matchAll(/^pnpm (desktop:\S+(?:linux|windows)\S*)$/gm)].map(
    (m) => m[1]
  );
  assert.deepEqual(previews.sort(), [
    'desktop:package:linux:unsigned',
    'desktop:package:windows:unsigned',
  ]);
  for (const command of previews) {
    const forwarded = /&& pnpm --filter @veritas-kanban\/desktop (\S+)$/.exec(root[command]);
    assert.ok(forwarded, command);
    assert.deepEqual(
      [...desktop[forwarded[1]].matchAll(/--publish (\w+)/g)].map((m) => m[1]),
      ['never']
    );
  }
});

test('heading labels retain visible text and disambiguate repeated headings', () => {
  const ids = markdownHeadingIds(
    '# <em>Plan</em> [review](guide.md) ###\n## Plan review\n### ![Photo](image.png) notes'
  );
  assert.deepEqual([...ids], ['plan-review', 'plan-review-1', 'photo-notes']);
});
