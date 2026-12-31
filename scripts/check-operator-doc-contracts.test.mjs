import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  assert.match(read('README.md'), /cargo build --locked -p veritas-cli/);
  assert.match(read('README.md'), /target\/debug\/vk serve --task-preview --data "\$work" --port 7030/);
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

test('candidate links resolve against tracked files before publication', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'veritas-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  mkdirSync(join(root, 'scripts'));
  for (const script of ['check-public-docs.mjs', 'markdown-fragments.mjs']) {
    writeFileSync(join(root, 'scripts', script), read('scripts/' + script));
  }
  const base = 'https://github.com/BradGroux/veritas-kanban/blob/';
  const check = (...args) => spawnSync(process.execPath, ['scripts/check-public-docs.mjs', ...args], {
    cwd: root, encoding: 'utf8',
  });
  writeFileSync(join(root, 'README.md'), [
    '# Plan',
    `[Guide](${base}v7.0.0/README.md#plan)`,
    `[Archive](${base}v6.4.0/retired.md)`,
  ].join('\n'));
  const page = join(root, 'index.html');
  writeFileSync(page, `<a href="${base}main/README.md?plain=1#%70lan">Plan</a>`);
  git('add', 'README.md', 'index.html');
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /2 candidate file links/);

  const image = 'https://raw.githubusercontent.com/BradGroux/veritas-kanban/main/preview.png';
  writeFileSync(page, `<img src="${image}"><meta property="og:image" content="${image}">`);
  const missingImage = check('--list-links');
  assert.equal(missingImage.status, 1);
  assert.match(missingImage.stderr, /index.html: missing candidate file/);
  assert.equal(missingImage.stdout, '');
  writeFileSync(join(root, 'preview.png'), 'fixture');
  git('add', 'preview.png');
  const list = check('--list-links');
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.stdout.trim().split('\n'), [base + 'v7.0.0/README.md#plan', image]);

  writeFileSync(join(root, 'draft.md'), '# Draft');
  writeFileSync(page, `<a href="${base}main/draft.md">Draft</a>`);
  writeFileSync(join(root, 'README.md'), `[Guide](${base}v7.0.0/README.md#removed)`);
  const broken = check();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /index.html: missing candidate file/);
  assert.match(broken.stderr, /README.md: missing candidate heading/);
});

test('caller submit and lookup cover every named proposal and its fields', () => {
  const api = JSON.parse(read('docs/v7/task-caller.openapi.json'));
  const named = JSON.parse(read('docs/v7/examples/local-actions.swagger.json'));
  const proposals = new Map();
  for (const [path, { post }] of Object.entries(named.paths)) {
    const fields = post.parameters.find(p => p.in === 'body').schema.properties.fields;
    if (fields) proposals.set(path.slice(1), fields);
  }
  assert.ok(proposals.has('brief.review'));
  const body = api.paths['/api/connections/caller'].post.requestBody.content['application/json'];
  for (const command of ['submit', 'lookup']) {
    const branch = body.schema.oneOf.find(item => item.properties.command.const === command);
    const requests = branch.properties.request.oneOf.map(({ $ref }) =>
      api.components.schemas[$ref.split('/').at(-1)].properties
    );
    assert.deepEqual(requests.map(r => r.action.const).sort(), [...proposals.keys()].sort(), command);
    for (const { action, fields } of requests) {
      const namedFields = proposals.get(action.const);
      assert.deepEqual(Object.keys(fields.properties ?? {}).sort(),
        Object.keys(namedFields.properties ?? {}).sort(), action.const);
      assert.deepEqual([...(fields.required ?? [])].sort(),
        [...(namedFields.required ?? [])].sort(), action.const);
    }
  }
});

test('Mac support and privacy guides match the bundled Help pages', () => {
  execFileSync(process.execPath, ['mac/script/store-pages.mjs', '--check'], {
    cwd: new URL('../', import.meta.url),
  });
});
