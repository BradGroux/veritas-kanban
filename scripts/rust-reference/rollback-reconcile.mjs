// Offline operator evidence for a frozen native cutover and a rollback rehearsal.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { compareOfflineTrees } from '../compare-64-restore.mjs';

const run = promisify(execFile);
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const gates = ['priorRestore', 'revocations', 'externalEffects'];
const immutable = new Set(['preview_journal', 'preview_mutations', 'preview_identity_audit']);
class VerificationError extends Error {}
const outcomes = {
  work: ['verified-transfer', 'reviewed-archive'],
  access: ['verified-access'],
  effect: ['verified-outcome', 'confirmed-no-effect', 'retained-paused'],
};

const accessRecords = new Set([
  'preview_accounts',
  'preview_identity_audit',
  'preview_team',
  'preview_reserved_names',
  'native_workers',
  'native_worker_control',
  'native_provider_models',
  'preview_connection_control',
  'preview_connection_grants',
]);
const effectRecords = new Set([
  'native_job_events',
  'native_job_attempts',
  'native_job_handoffs',
  'native_jobs',
  'native_provider_usage',
  'native_provider_transfers',
  'preview_clip_jobs',
  'preview_connection_jobs',
  'preview_workflow_runs',
]);

function require(allowed, reason) {
  if (!allowed) throw new VerificationError(reason);
}

function rows(table) {
  require(Array.isArray(table?.columns) &&
    Array.isArray(table.primaryKey) &&
    table.primaryKey.every((key) => table.columns.includes(key)) &&
    Array.isArray(table.records), 'Recreate the archive inventory with the current native binary.');
  const hasKey = table.primaryKey.length > 0;
  const output = new Map();
  for (const [ordinal, item] of table.records.entries()) {
    require(digest(item.sha256) &&
      (hasKey
        ? typeof item.recordKey === 'string' && item.recordKey
        : item.recordKey === null), 'The archive inventory has an invalid record identity.');
    const key = hasKey ? item.recordKey : String(ordinal);
    require(!output.has(key), 'The archive inventory repeats a record identity.');
    output.set(key, { digest: item.sha256, fields: item.keys });
  }
  return output;
}

function risk(table, metadata) {
  if (accessRecords.has(table)) return 'access';
  if (
    effectRecords.has(table) ||
    ['recurring', 'workflows'].includes(metadata?.field) ||
    (table === 'preview_record_fields' && ['recurring', 'workflows'].includes(metadata?.name))
  )
    return 'effect';
  return 'work';
}

function listChanges(from, to) {
  const changed = [];
  require(same(Object.keys(from).sort(), Object.keys(to).sort()), 'Archive table sets differ.');
  for (const table of Object.keys(from).sort()) {
    const left = rows(from[table]);
    const right = rows(to[table]);
    require(same(from[table].columns, to[table].columns) &&
      same(from[table].primaryKey, to[table].primaryKey), 'Archive table shapes differ.');
    for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
      const before = left.get(key) ?? null;
      const after = right.get(key) ?? null;
      if (before?.digest === after?.digest) continue;
      require(!before ||
        !immutable.has(
          table
        ), 'The later archive rewrites or omits an earlier journal, mutation receipt or audit record.');
      const metadata = after?.fields ?? before?.fields;
      const entry = {
        table,
        key,
        operation: !before ? 'added' : !after ? 'removed' : 'changed',
        review: risk(table, metadata),
        before,
        after,
      };
      changed.push({ id: sha(entry), ...entry });
    }
  }
  return changed;
}

function boardChanges(before, after) {
  const collections = [];
  for (const name of [
    ...new Set([...Object.keys(before.collections), ...Object.keys(after.collections)]),
  ].sort()) {
    const previous = before.collections[name]?.sha256 ?? null;
    const current = after.collections[name]?.sha256 ?? null;
    if (previous !== current) collections.push({ name, before: previous, after: current });
  }
  const left = new Map(before.tasks.map((task) => [task.id, task]));
  const right = new Map(after.tasks.map((task) => [task.id, task]));
  const tasks = [];
  for (const id of [...new Set([...left.keys(), ...right.keys()])]) {
    const prior = left.get(id) ?? null;
    const current = right.get(id) ?? null;
    if (prior?.sha256 !== current?.sha256) tasks.push({ id, before: prior, after: current });
  }
  return { collections, tasks };
}

export function reconciliation(baseline, post, priorTrees, decisions) {
  const previous = baseline.inventory;
  const current = post.inventory;
  require(previous.inventoryVersion === 2 &&
    current.inventoryVersion === 2 &&
    previous.verified.format.startsWith('veritas-native-') &&
    current.verified.format.startsWith('veritas-native-') &&
    previous.verified.workspace === current.verified.workspace &&
    previous.verified.revision <= current.verified.revision &&
    same(previous.originalImport, current.originalImport) &&
    digest(baseline.archiveSha256) &&
    digest(post.archiveSha256) &&
    priorTrees.length >
      0, 'Choose verified native backups for the same workspace and matching prior trees.');
  const changes = listChanges(previous.records, current.records);
  const board = boardChanges(previous.board, current.board);
  const anchors = {
    workspace: current.verified.workspace,
    baseline: { archiveSha256: baseline.archiveSha256, revision: previous.verified.revision },
    postCutover: { archiveSha256: post.archiveSha256, revision: current.verified.revision },
    priorTrees,
  };
  const plan = sha({ version: 1, anchors, changes: changes.map(({ id }) => id) });
  const byId = new Map(changes.map((change) => [change.id, change]));
  const resolutions = new Map();
  const evidence = (value) =>
    typeof value === 'string' && value.trim().length > 0 && value.length <= 1024;
  const verifiedGates = {};
  if (decisions) {
    require(decisions.plan === plan &&
      Array.isArray(decisions.decisions) &&
      decisions.safeguards, 'Dispositions must match this exact rollback plan.');
    for (const { id, outcome, evidence: note } of decisions.decisions) {
      require(byId.has(id) &&
        !resolutions.has(id) &&
        outcomes[byId.get(id).review].includes(outcome) &&
        evidence(
          note
        ), 'Every disposition must match one changed record and include private evidence.');
      resolutions.set(id, { outcome, evidence: note });
    }
    for (const gate of gates) {
      const value = decisions.safeguards[gate];
      if (value == null) continue;
      require(value.result === 'verified' &&
        evidence(value.evidence), 'Supply verified evidence for each safeguard.');
      verifiedGates[gate] = { result: 'verified', evidence: value.evidence };
    }
  }
  const outstanding = gates.filter((gate) => !verifiedGates[gate]);
  const unreviewed = changes.length - resolutions.size;
  return {
    format: 'veritas-rollback-reconciliation',
    version: 1,
    plan,
    anchors,
    status: unreviewed || outstanding.length ? 'blocked' : 'evidence-complete',
    differences: changes.length,
    unreviewed,
    outstanding,
    safeguards: Object.fromEntries(gates.map((gate) => [gate, verifiedGates[gate] ?? null])),
    board,
    changes: changes.map((change) => ({
      ...change,
      disposition: resolutions.get(change.id) ?? null,
    })),
  };
}

async function privateFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await file.stat({ bigint: true });
    require(metadata.isFile() &&
      (metadata.mode & 0o077n) === 0n, 'Provide owner-only regular files.');
    return { file, metadata };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function inspectArchive(binary, source, folder) {
  await mkdir(folder, { mode: 0o700 });
  const archive = join(folder, 'fixed-copy');
  const report = join(folder, 'inventory.json');
  const { file, metadata } = await privateFile(source);
  const hash = createHash('sha256');
  try {
    const copy = await open(archive, 'wx', 0o600);
    try {
      const buffer = Buffer.alloc(128 * 1024);
      for (;;) {
        const { bytesRead } = await file.read(buffer);
        if (bytesRead === 0) break;
        hash.update(buffer.subarray(0, bytesRead));
        let written = 0;
        while (written < bytesRead) {
          const { bytesWritten } = await copy.write(buffer, written, bytesRead - written);
          require(bytesWritten > 0, 'Cannot write an isolated archive copy.');
          written += bytesWritten;
        }
      }
    } finally {
      await copy.close();
    }
    const after = await file.stat({ bigint: true });
    require(after.ino === metadata.ino &&
      after.size === metadata.size &&
      after.mtimeNs === metadata.mtimeNs &&
      after.ctimeNs === metadata.ctimeNs, 'Freeze writes before taking the rollback inventory.');
  } finally {
    await file.close();
  }
  try {
    await run(binary, ['migration', 'server', archive, report], {
      cwd: folder,
      env: { HOME: folder, PATH: '', TMPDIR: folder },
    });
  } catch {
    throw new VerificationError('The native backup verifier rejected an archive.');
  }
  const inventory = JSON.parse(await readFile(report, 'utf8'));
  return { inventory, archiveSha256: hash.digest('hex') };
}

async function checkedTrees(trees) {
  const verified = [];
  for (const [source, restored] of trees) {
    try {
      verified.push(await compareOfflineTrees(source, restored));
    } catch {
      throw new VerificationError(
        'Cannot confirm independent, matching prior workspace or file copies.'
      );
    }
  }
  return verified.toSorted((a, b) => a.sha256.localeCompare(b.sha256));
}

async function publish(output, report) {
  require((await lstat(dirname(output))).isDirectory(), 'Choose a private report directory.');
  const scratch = await mkdtemp(join(dirname(output), '.rollback-report-'));
  const stage = join(scratch, 'report.json');
  try {
    await writeFile(stage, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await link(stage, output).catch(() => {
      throw new VerificationError('Choose a new report file. Existing files were preserved.');
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function main(args) {
  const [binary, source, latest, output, ...flags] = args;
  const usage =
    'Usage: node scripts/rust-reference/rollback-reconcile.mjs ABSOLUTE_VK BASELINE_ARCHIVE POST_CUTOVER_ARCHIVE NEW_REPORT --tree FROZEN_ROOT RESTORED_ROOT [--tree ...] [--decisions PRIVATE_FILE]';
  require(binary &&
    isAbsolute(binary) &&
    source &&
    latest &&
    output &&
    resolve(source) !== resolve(latest), usage);
  const trees = [];
  let decisions;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === '--tree' && flags[i + 1] && flags[i + 2]) {
      trees.push([flags[i + 1], flags[i + 2]]);
      i += 2;
    } else if (flags[i] === '--decisions' && !decisions && flags[i + 1]) {
      const { file } = await privateFile(flags[++i]);
      try {
        decisions = JSON.parse(await file.readFile('utf8'));
      } finally {
        await file.close();
      }
    } else throw new VerificationError(usage);
  }
  require(trees.length, usage);
  const scratch = await mkdtemp(join(tmpdir(), 'veritas-rollback-'));
  try {
    const prior = await checkedTrees(trees);
    const baseline = await inspectArchive(binary, source, join(scratch, 'baseline'));
    const post = await inspectArchive(binary, latest, join(scratch, 'post-cutover'));
    const report = reconciliation(baseline, post, prior, decisions);
    await publish(resolve(output), report);
    console.log(JSON.stringify({ status: report.status, unreviewed: report.unreviewed }));
    return report.status === 'blocked' ? 2 : 0;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    // Keep raw I/O, subprocess and parser diagnostics private.
    console.error(
      error instanceof VerificationError
        ? error.message
        : 'Cannot complete the rollback reconciliation.'
    );
    process.exitCode = 1;
  }
}
