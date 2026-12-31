import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from './client-cases-source.mjs';
import { helpers, tools } from './client-cases-extra.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scripts = fileURLToPath(new URL('.', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const esc = name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function command(row) {
  return ['node', '--test', '--test-concurrency=1', '--test-forbid-only',
    '--test-name-pattern', `^${esc(row.name)}$`, row.file.replace(/^standalone\//, '')];
}

function discover(profile, testFiles, toolEnv) {
  const permissions = ['--permission', `--allow-fs-read=${root}`];
  if (process.platform === 'darwin') permissions.push('--allow-fs-read=/usr/bin/sandbox-exec');
  const run = spawnSync(process.execPath, [...permissions, resolve(scripts, 'client-cases-discover.mjs'), profile, ...testFiles], {
    cwd: root, env: toolEnv, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024,
  });
  if (run.status !== 0) throw Error(`Registration probe failed (${profile}): ${run.error || run.stderr}`);
  return JSON.parse(run.stdout);
}

function classify(row, evidence) {
  if (row.only) throw Error(`Exclusive test registration: ${row.file}:${row.line}`);
  if (row.todo) return 'todo';
  if (row.file === 'standalone/test/installed-64.js') return 'installed-archive';
  if (evidence.installedRex) return 'installed-provider';
  if (row.skip) return 'skipped';
  if (row.file.endsWith('/vk.test.js') && evidence.server && evidence.nativeCli && !evidence.nodeStorage) return 'paired';
  if (evidence.nodeStorage || evidence.nodeCommand) {
    if (row.file.endsWith('/walkthrough.test.js') && evidence.server && evidence.nativeAware && !evidence.nodeStorage) return 'paired';
    if (row.file.endsWith('/git-evidence.test.js') && evidence.nativeAware) return 'paired';
    return evidence.nodeStorage ? 'reference-storage' : 'reference-process';
  }
  if (evidence.server) return 'paired';
  if (evidence.browser) return 'shared-client';
  if (evidence.referenceProvider) return 'reference-provider';
  return 'reference-unit';
}

function counts(items, key) {
  const result = {};
  for (const item of items) result[item[key]] = (result[item[key]] || 0) + 1;
  return result;
}

export function inventory() {
  const current = process.cwd();
  let inventory;
  try {
    // Parse the same paths reported by the probe, regardless of caller cwd.
    process.chdir(root);
    inventory = buildInventory();
  } finally {
    process.chdir(current);
  }
  return inventory;
}

function buildInventory() {
  const entries = readdirSync(resolve(root, 'standalone/test'), { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.name).sort();
  const files = entries.filter(name => name.endsWith('.test.js')).map(name => `standalone/test/${name}`);
  const extras = entries.filter(name => !name.endsWith('.test.js'));
  for (const file of extras) {
    if (!helpers.has(file) && !tools[file]) throw Error(`Unclassified companion file: ${file}`);
  }
  const archive = 'standalone/test/installed-64.js';
  const defaults = discover('default', [...files, archive], {});
  const optional = discover('webkit', files, { TEST_WEBKIT: '/fixtures/webkit' });
  const containers = discover('container-64', [archive], { VERITAS_TEST_64_IMAGE: 'sha256:discovery-only' });
  for (const file of files) {
    if (!defaults.some(row => row.file === file)) throw Error(`No cases registered in ${file}`);
  }
  const seen = new Set();
  const rows = [];
  for (const registration of [...defaults, ...optional, ...containers]) {
    const key = `${registration.file}:${registration.line} ${registration.name}`;
    const { evidence, subtests } = analyze(registration);
    const reusedName = seen.has(key);
    if (reusedName && !evidence.optionalWebKit) continue;
    const id = reusedName ? `${key} [WebKit]` : key;
    seen.add(key);
    const kind = classify(registration, evidence);
    const prerequisites = ['Node 26 with SQLite and permissions', 'Locked standalone dependencies'];
    if (evidence.browser) prerequisites.push(registration.profile === 'webkit' ? 'Approved local Playwright WebKit executable' : 'Local Chrome');
    if (evidence.macSandbox) prerequisites.push('macOS sandbox-exec');
    if (evidence.optionalPi) prerequisites.push('TEST_PI adds an optional installed Pi branch; unset in the differential runner');
    if (evidence.fullTaskLinks) prerequisites.push('VK_ALL_TASK_LINKS=1 expands the link matrix; use on the integrated candidate');
    if (kind === 'installed-provider') prerequisites.push('Approved local installed provider; excluded from the runner');
    if (kind === 'installed-archive') prerequisites.push('6.4.0 Mac app or disposable Docker image; separate package check');
    if (registration.file === 'standalone/test/connection-demo-ui.test.js') {
      prerequisites.push('Chrome plus FFmpeg and FFprobe for the reference recording.');
      prerequisites.push('On macOS, native recording needs Chrome to initialize its renderer sandbox. Run this named native fixture separately when an outer Seatbelt profile prevents initialization.');
    }
    if (evidence.nodeCommand && /extract\.test\.js$/.test(registration.file)) prerequisites.push('Python and Poppler for reference extraction');
    const row = { ...registration, id, kind, prerequisites, evidence, subtests,
      referenceEnv: registration.profile === 'webkit' ? { TEST_WEBKIT: 'ABSOLUTE_WEBKIT' }
        : registration.profile === 'container-64' ? { VERITAS_TEST_64_IMAGE: 'IMAGE_DIGEST' }
          : kind === 'installed-provider' ? { TEST_REX: 'ABSOLUTE_REX' } : {},
      nativeEnv: kind === 'paired' ? {
        VERITAS_TEST_NATIVE: 'ABSOLUTE_VK',
        ...(evidence.nativeCli ? { VERITAS_TEST_CLI: 'ABSOLUTE_VK' } : {}),
        ...(registration.profile === 'webkit' ? { TEST_WEBKIT: 'ABSOLUTE_WEBKIT' } : {}),
      } : null,
    };
    row.argv = command(row);
    rows.push(row);
  }
  const ambiguous = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.file, row.name, row.profile]);
    ambiguous.set(key, (ambiguous.get(key) || 0) + 1);
  }
  const duplicateCases = rows.filter(row => ambiguous.get(JSON.stringify([row.file, row.name, row.profile])) > 1);
  if (duplicateCases.length) throw Error(`Ambiguous selectors: ${duplicateCases.map(row => row.id).join(', ')}`);

  const extraFiles = extras.map(file => {
    const [kind, command, prerequisites] = tools[file] ?? ['helper', null, 'Imported by another fixture or contains supporting data'];
    return { file: `standalone/test/${file}`, kind, command, prerequisites };
  });
  const sourceDigests = Object.fromEntries(entries.map(name => [name, sha256(readFileSync(`standalone/test/${name}`))]));
  const report = {
    schemaVersion: 1, node: process.version, sourceDigests,
    counts: { testFiles: files.length, topLevelCases: rows.length,
      nestedCases: rows.reduce((sum, row) => sum + row.subtests.length, 0),
      companionFiles: extraFiles.length, byKind: counts(rows, 'kind'), byProfile: counts(rows, 'profile') },
    cases: rows, extraFiles,
    conditionalBranches: rows.flatMap(row => [
      ...(row.evidence.optionalPi ? [{ id: row.id, setting: 'TEST_PI', value: 'ABSOLUTE_PI', kind: 'installed-provider' }] : []),
      ...(row.evidence.fullTaskLinks ? [{ id: row.id, setting: 'VK_ALL_TASK_LINKS', value: '1', kind: 'expanded-local' }] : []),
    ]),
  };
  return { ...report, inventoryId: sha256(JSON.stringify(report)) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw Error('Usage: node scripts/rust-reference/client-cases.mjs');
    console.log(JSON.stringify(inventory(), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
