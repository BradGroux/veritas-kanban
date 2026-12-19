import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const runtime = '.veritas-kanban';
const reserved = new Set([
  'backups',
  '.recovery-root',
  '.shared-store',
  'security.json',
  'config.json',
  'sqlite-migration-journal.json',
  'veritas.db',
  'veritas.db-shm',
  'veritas.db-wal',
  'veritas.db-journal',
]);

export function isProtectedRuntimeEntry(name: string): boolean {
  return reserved.has(name.toLowerCase()) || /\.before-v\d+-[a-zA-Z0-9]+$/.test(name);
}

async function statIfPresent(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// Resolve even a not-yet-created destination through its existing ancestors.
export async function canonicalRestorePath(file: string): Promise<string> {
  if (await statIfPresent(file)) return fs.realpath(file);
  return path.join(await canonicalRestorePath(path.dirname(file)), path.basename(file));
}

function contains(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  );
}

export async function migrationBackupSignature(
  file: string
): Promise<{ hash: string; files: number }> {
  const hash = createHash('sha256');
  let files = 0;
  async function visit(entry: string): Promise<void> {
    const stat = await fs.lstat(entry);
    const name = path.relative(file, entry).split(path.sep).join('/');
    if (stat.isDirectory()) {
      hash.update(JSON.stringify(['directory', name]));
      for (const child of (await fs.readdir(entry)).sort()) await visit(path.join(entry, child));
    } else if (stat.isFile()) {
      const content = createHash('sha256');
      for await (const chunk of createReadStream(entry)) content.update(chunk);
      hash.update(JSON.stringify(['file', name, content.digest('hex')]));
      files++;
    } else {
      throw new Error(`Unsupported migration backup entry: ${entry}`);
    }
  }
  await visit(file);
  return { hash: hash.digest('hex'), files };
}

interface RestoreOptions {
  backupPath: string;
  targetRoot: string;
  replaceExisting: boolean;
  dryRun: boolean;
  protectedPaths: string[];
  expectedEntries: string[];
  hashes?: Record<string, string>;
  beforePromotion: (recoveryDirectory: string) => Promise<void>;
}

export interface RestoredContents {
  filesRestored: number;
  restoredPaths: string[];
  recoveryDirectory?: string;
}

async function copyAndPromote(options: RestoreOptions): Promise<RestoredContents> {
  const { backupPath, targetRoot } = options;
  const protectedPaths = (
    await Promise.all(
      options.protectedPaths.map(async (file) => [
        await canonicalRestorePath(file),
        path.join(await canonicalRestorePath(path.dirname(file)), path.basename(file)),
      ])
    )
  ).flat();
  const declared = new Set(options.expectedEntries);
  for (const entry of options.expectedEntries) {
    if (!(await statIfPresent(path.join(backupPath, entry))))
      throw new Error(`Missing backup entry: ${entry}`);
  }
  const entries = new Map<string, string | undefined>();
  const result: RestoredContents = { filesRestored: 0, restoredPaths: [] };
  for (const tree of ['tasks', runtime]) {
    const source = path.join(backupPath, tree);
    const sourceStat = await statIfPresent(source);
    if (!sourceStat) continue;
    if (!sourceStat.isDirectory()) throw new Error(`Invalid backup directory: ${source}`);
    const target = path.join(targetRoot, tree);
    const targetStat = await statIfPresent(target);
    if (targetStat && !targetStat.isDirectory())
      throw new Error(`Invalid restore target: ${target}`);
    const children = await fs.readdir(source);
    if (tree === runtime && !children.length) continue;
    const existing = targetStat ? await fs.readdir(target) : [];
    if (existing.length && !options.replaceExisting)
      throw new Error(
        `Restore target is not empty: ${target}. Rerun with replaceExisting=true to replace.`
      );
    const parts =
      tree === 'tasks'
        ? [tree]
        : [...new Set([...children, ...existing])].sort().map((name) => path.join(tree, name));
    for (const part of parts) {
      const hasSource = part === 'tasks' || children.includes(path.basename(part));
      const manifestKey = part.split(path.sep).join('/');
      if (hasSource && !declared.has(manifestKey))
        throw new Error(`Unexpected backup entry outside manifest inventory: ${part}`);
      const destination = path.join(targetRoot, part);
      const fingerprint = hasSource
        ? await migrationBackupSignature(path.join(backupPath, part))
        : undefined;
      if (hasSource && options.hashes) {
        const recorded = options.hashes[manifestKey];
        if (!recorded || fingerprint?.hash !== recorded)
          throw new Error(`Damaged or unexpected backup entry: ${part}`);
      }
      const protectedEntry =
        (tree === runtime && isProtectedRuntimeEntry(path.basename(part))) ||
        protectedPaths.some((file) => contains(destination, file));
      if (protectedEntry) {
        if (
          hasSource &&
          !protectedPaths.includes(destination) &&
          !isProtectedRuntimeEntry(path.basename(part))
        ) {
          throw new Error(`Backup entry overlaps protected recovery data: ${part}`);
        }
        continue;
      }
      entries.set(part, fingerprint?.hash);
      result.filesRestored += fingerprint?.files ?? 0;
    }
    result.restoredPaths.push(target);
  }
  if (!result.restoredPaths.length) throw new Error('Backup contains no restorable trees');
  if (options.dryRun) return result;

  const recovery = await fs.mkdtemp(path.join(targetRoot, '.veritas-restore-'));
  result.recoveryDirectory = recovery;
  const stage = path.join(recovery, 'staged');
  const previous = path.join(recovery, 'previous');
  try {
    for (const [part, expected] of entries) {
      if (!expected) continue;
      const staged = path.join(stage, part);
      await fs.mkdir(path.dirname(staged), { recursive: true });
      await fs.cp(path.join(backupPath, part), staged, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
      if ((await migrationBackupSignature(staged)).hash !== expected)
        throw new Error(`Staged restore mismatch: ${part}`);
    }
    await options.beforePromotion(recovery);
    for (const target of result.restoredPaths) {
      if (path.basename(target) === runtime) await fs.mkdir(target, { recursive: true });
    }
    for (const [part, expected] of entries) {
      const target = path.join(targetRoot, part);
      if (await statIfPresent(target)) {
        const old = path.join(previous, part);
        await fs.mkdir(path.dirname(old), { recursive: true });
        await fs.rename(target, old);
      }
      if (expected) await fs.rename(path.join(stage, part), target);
    }
    for (const [part, expected] of entries) {
      const target = path.join(targetRoot, part);
      if (
        expected
          ? (await migrationBackupSignature(target)).hash !== expected
          : await statIfPresent(target)
      ) {
        throw new Error(`Restored content mismatch: ${part}`);
      }
    }
    return result;
  } catch (cause) {
    throw new Error(
      `Restore did not complete. Preserve ${recovery} and retry from the original backup. ${String(cause)}`,
      { cause }
    );
  }
}

export async function restoreMigrationTrees(
  options: RestoreOptions,
  recordSuccess: (contents: RestoredContents) => Promise<void>
): Promise<RestoredContents> {
  const backupPath = await fs.realpath(options.backupPath);
  const targetRoot = await canonicalRestorePath(options.targetRoot);
  if (contains(backupPath, targetRoot) || targetRoot === path.parse(targetRoot).root)
    throw new Error('Invalid migration restore destination');
  for (const tree of ['tasks', runtime]) {
    const destination = path.join(targetRoot, tree);
    if (
      contains(destination, backupPath) &&
      !contains(path.join(targetRoot, runtime, 'backups'), backupPath)
    ) {
      throw new Error(
        'Backup must be outside replacement targets or in the reserved backups directory'
      );
    }
  }
  const normalized = {
    ...options,
    backupPath,
    targetRoot,
    protectedPaths: [...options.protectedPaths, backupPath],
  };
  if (options.dryRun) return copyAndPromote(normalized);
  await fs.mkdir(targetRoot, { recursive: true });
  // A dedicated SQLite transaction serializes restore callers and releases its
  // OS lock even after a hard process exit. It never opens the workspace DB.
  const lockPath = path.join(targetRoot, '.veritas-restore-lock.sqlite');
  const existingLock = await statIfPresent(lockPath);
  if (existingLock && !existingLock.isFile()) throw new Error('Invalid restore lock file');
  const lock = new DatabaseSync(lockPath);
  try {
    lock.exec('BEGIN IMMEDIATE');
    const contents = await copyAndPromote(normalized);
    await recordSuccess(contents);
    return contents;
  } finally {
    lock.close();
  }
}
