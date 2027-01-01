import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { checkMatrix, publicationFiles, schema } from './webkit-verify.mjs';
import { modes, states, seededCases } from './contract.mjs';
const expected = {
  schema,
  version: '7.0.0',
  commit: 'f'.repeat(40),
  packageDigest: 'a'.repeat(64),
};
const fixture = () => ({
  ...expected,
  capture: 'fixture',
  completedAt: new Date().toISOString(),
  entries: modes.flatMap((mode) =>
    states.map((state) => ({
      capture: 'fixture',
      id: mode.id + '/' + state,
      w: mode.width,
      h: mode.height,
      dark: mode.theme === 'dark',
      heading: 'Project',
      sha256: createHash('sha256').update(mode.id + '/' + state).digest('hex'),
      seeds: state === 'route-activity' ? seededCases.map(([id]) => id) : [],
    }))
  ),
});
test('WebKit requires all 144 scenario and display pairs', () => {
  const report = fixture();
  assert.equal(report.entries.length, 144);
  checkMatrix(report, expected);
});
for (const [name, change] of Object.entries({
  mixed: (r) => (r.entries[0].capture = 'another'),
  incomplete: (r) => r.entries.pop(),
  repeatedImage: (r) => (r.entries[0].sha256 = r.entries[1].sha256),
  duplicate: (r) => (r.entries[0] = r.entries[1]),
  theme: (r) => (r.entries[0].dark = true),
  geometry: (r) => r.entries[0].w--,
  seeds: (r) => r.entries.find((e) => e.seeds.length).seeds.pop(),
  duplicateSeed: (r) => {
    const seeds = r.entries.find((e) => e.seeds.length).seeds;
    seeds[0] = seeds[1];
  },
  invalidHash: (r) => (r.entries[0].sha256 = ''),
  stale: (r) => (r.completedAt = new Date(0).toISOString()),
  future: (r) => (r.completedAt = new Date(Date.now() + 60000).toISOString()),
  build: (r) => (r.packageDigest = 'b'.repeat(64)),
  version: (r) => (r.version = '6.4.0'),
  revision: (r) => (r.commit = 'c'.repeat(40)),
}))
  test('reject ' + name, () => {
    const report = fixture();
    change(report);
    assert.throws(() => checkMatrix(report, expected));
  });

test('review checks can run before the board checks without changing coverage', () => {
  const report = fixture();
  for (const row of report.entries) row.seeds.reverse();
  checkMatrix(report, expected);
});

test('publication evidence includes guides, examples and artwork outside docs', () => {
  const files = publicationFiles(path.resolve(import.meta.dirname, '../..'));
  for (const file of [
    'README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/v7/demos/github-review.gif',
    'mac/STORE.md', 'mac/Veritas.icns', 'standalone/GUIDE.md', 'site/index.html',
    'standalone/examples/request/plan.json', 'assets/brand/veritas-kanban-icon-source.jpg',
    'standalone/public/veritas.png', 'prompt-registry/README.md',
    'standalone/example-connection.js', 'standalone/LUCIDE-LICENSE',
    '.github/ISSUE_TEMPLATE/config.yml', 'standalone/vk.js', 'standalone/public/app.js',
    'standalone/public/brand.js', 'standalone/public/brief-editor.js',
    'standalone/public/diagnostics.js', 'standalone/public/settings.js',
  ]) assert.ok(files.includes(file), file);
  assert.ok(!files.includes('scripts/native-ui/webkit.test.mjs'));
});
