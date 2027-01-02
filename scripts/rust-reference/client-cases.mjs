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
// Features that exist only on the Rust host. Node registers them as skipped.
const nativeOnly = new Set([
  'standalone/test/agent-tools.test.js', 'standalone/test/agent-wake.test.js',
]);
// These individual tests inspect both database formats or run the matching
// backup tools. Other cases in the same files can still require Node storage.
const nativeStorageCases = new Map([
  ['standalone/test/activity.test.js', new Set([
    'Origin filters use trusted journal metadata rather than display names or task input',
    'Agent events keyboard search, ordered journal, channels and task access',
  ])],
  ['standalone/test/admission.test.js', new Set([
    'Home agent polling preserves the idle deadline while owner actions renew it',
  ])],
  ['standalone/test/board.test.js', new Set([
    'Phone recovery and stable List rows on Chrome', 'Phone recovery and stable List rows on WebKit',
  ])],
  ['standalone/test/deliveries.test.js', new Set([
    'manual delivery survives reload on personal board, dark=false',
    'manual delivery survives reload on personal board, dark=true',
    'manual delivery survives reload on shared board, dark=false',
    'manual delivery survives reload on shared board, dark=true',
  ])],
  ['standalone/test/drafts.test.js', new Set([
    'Shared drafts survive offline reconnect but expire without replaying a write',
  ])],
  ['standalone/test/expiry.test.js', new Set([
    'Quiet live browser returns to sign-in once after idle',
    'Quiet live browser returns to sign-in once after expires',
  ])],
  ['standalone/test/goals.test.js', new Set([
    'Shared objective, independent checks and retained evidence on phone',
    'Shared objective, independent checks and retained evidence on desktop',
  ])],
  ['standalone/test/isolation.test.js', new Set([
    'Two populated local installations with matching usernames, projects and task IDs',
  ])],
  ['standalone/test/library-workflows.test.js', new Set([
    'A saved workflow runs from the Automation picker and keeps a server receipt',
  ])],
  ['standalone/test/links.test.js', new Set([
    'Task relationships survive old clients, retries, rollback, archive and restore',
  ])],
  ['standalone/test/migrate.test.js', new Set([
    '6.4 migration preview, cancellation and reload personal',
    '6.4 migration preview, cancellation and reload server',
  ])],
  ['standalone/test/notifications.test.js', new Set([
    'Restoring a board retires viewer approvals and withdraws pending reviews',
  ])],
  ['standalone/test/portable.test.js', new Set([
    'transfer personal to server and back through the preview with no private draft',
  ])],
  ['standalone/test/private-https.test.js', new Set([
    'Private HTTPS sign-in, browser save and live revocation through a loopback proxy',
    'Owner reserves a read-only identity, recipient accepts before signing in',
  ])],
  ['standalone/test/projects.test.js', new Set([
    'Private project pins follow visibility and are pruned on move, archive and removal',
  ])],
  ['standalone/test/reviewer-host.test.js', new Set([
    'two independent local clients pull only their invitation and resume after restart',
  ])],
  ['standalone/test/roadmap.test.js', new Set([
    'Core work, Library and recovery personal', 'Core work, Library and recovery server',
  ])],
  ['standalone/test/room.test.js', new Set([
    'Task reads isolate siblings across restart, backup, archive and revocation',
  ])],
  ['standalone/test/team.test.js', new Set([
    'Two browser sessions share assignments, discussions and individual preferences',
  ])],
  ['standalone/test/transfer.test.js', new Set([
    'Settings round trip preserves work and restore history on team board',
    'Settings round trip preserves work and restore history on personal board',
  ])],
]);

export function command(row) {
  return ['node', '--test', '--test-concurrency=1', '--test-forbid-only',
    '--test-name-pattern', `^${esc(row.name)}$`, row.file.replace(/^standalone\//, '')];
}

export function expectedBrowser(row) {
  // Both discovery profiles register the explicit Chrome walkthrough. Only
  // the separately named WebKit walkthrough uses the extra executable.
  if (row.file === 'standalone/test/walkthrough.test.js' && !row.name.endsWith(' in WebKit')) return 'Chrome';
  return row.profile === 'webkit' ? 'WebKit' : row.evidence.browser ? 'Chrome' : null;
}

export function recordsDemo(row) {
  return row.file === 'standalone/test/demo-runner.test.js' ||
    row.file === 'standalone/test/connection-demo-ui.test.js' ||
    (row.file === 'standalone/test/connection-host.test.js' &&
      row.name === 'an independent local caller can propose but only an owner creates the exact task once');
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
  if (row.skip) return nativeOnly.has(row.file) ? 'native-only' : 'skipped';
  if (evidence.nativeCli && !evidence.nodeStorage) return 'paired';
  if (evidence.server && evidence.nativeAware && nativeStorageCases.get(row.file)?.has(row.name)) return 'paired';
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

function testFiles() {
  return readdirSync(resolve(root, 'standalone/test'), { withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.name).sort();
}

export function testSourceDigests(entries = testFiles()) {
  return Object.fromEntries(entries.map(name => [name, sha256(readFileSync(resolve(root, 'standalone/test', name)))]));
}

function buildInventory() {
  const entries = testFiles();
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
    // The shared test body runs the backup CLI only on the team board.
    // Keep the source reference without requiring a command the personal branch never runs.
    if (evidence.nativeCli && (
      (registration.file === 'standalone/test/roadmap.test.js' &&
        registration.name === 'Core work, Library and recovery personal') ||
      (registration.file === 'standalone/test/migrate.test.js' &&
        registration.name === '6.4 migration preview, cancellation and reload personal') ||
      (registration.file === 'standalone/test/goals.test.js' &&
        registration.name === 'Shared objective, independent checks and retained evidence on phone') ||
      (registration.file === 'standalone/test/deliveries.test.js' &&
        registration.name.startsWith('manual delivery survives reload on personal board,')))) {
      evidence.teamOnlyCli = evidence.nativeCli;
      delete evidence.nativeCli;
    }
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
    if (recordsDemo(registration)) {
      prerequisites.push('Chrome plus FFmpeg and FFprobe for the reference recording.');
      if (kind === 'paired') prerequisites.push('On macOS, native recording needs Chrome to initialize its renderer sandbox. Run this named native fixture separately when an outer Seatbelt profile prevents initialization.');
    }
    if (registration.file === 'standalone/test/browser-work.test.js' && evidence.nativeCli) {
      prerequisites.push('On macOS, native rehearsal needs Chrome to initialize its renderer sandbox. Preserve the separate native observation if the outer Seatbelt profile prevents initialization.');
    }
    if (evidence.nodeCommand && /extract\.test\.js$/.test(registration.file)) {
      prerequisites.push('Python for synthetic Office files and reference extraction');
      if (evidence.browser) prerequisites.push('Poppler for reference PDF extraction');
    }
    const row = { ...registration, id, kind, prerequisites, evidence, subtests,
      referenceEnv: registration.profile === 'webkit' ? { TEST_WEBKIT: 'ABSOLUTE_WEBKIT' }
        : registration.profile === 'container-64' ? { VERITAS_TEST_64_IMAGE: 'IMAGE_DIGEST' }
          : kind === 'installed-provider' ? { TEST_REX: 'ABSOLUTE_REX' } : {},
      nativeEnv: ['paired', 'native-only'].includes(kind) ? {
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
  const sourceDigests = testSourceDigests(entries);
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
