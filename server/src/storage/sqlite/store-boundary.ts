import { existsSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getRuntimeDir, getLegacyRuntimeDirs } from '../../utils/paths.js';
import { DEFAULT_SQLITE_FILENAME, resolveSqliteDatabasePath } from './database.js';
import { SHARED_WORKSPACE_SEED } from './migrations.js';
import { detectSqliteFilesystem } from './filesystem-posture.js';

// Check explicit database overrides as well as the normal data root. A
// detached copy of a shared store must not fall back to personal startup.
export function assertPersonalStartup() {
  const file = resolveSqliteDatabasePath();
  const error = new Error(
    'Shared workspaces require browser session integration. Leave this store offline.'
  );
  if ([getRuntimeDir(), dirname(file)].some((d) => existsSync(join(d, '.shared-store'))))
    throw error;
  if (process.env.VERITAS_STORAGE !== 'sqlite' || file === ':memory:') return;
  const sidecars = ['-wal', '-shm', '-journal'];
  const ambiguous = new Error(
    'SQLite recovery required. Stop all writers and verify one complete database generation before selecting VERITAS_SQLITE_PATH.'
  );
  if (!existsSync(file) && sidecars.some((suffix) => existsSync(file + suffix))) throw ambiguous;
  // An explicit operator choice disambiguates a retained legacy generation.
  if (
    !process.env.VERITAS_SQLITE_PATH?.trim() &&
    getLegacyRuntimeDirs().some((dir) =>
      ['', ...sidecars].some((suffix) => existsSync(join(dir, DEFAULT_SQLITE_FILENAME + suffix)))
    )
  )
    throw ambiguous;
  if (!existsSync(file)) return;
  const stat = lstatSync(file);
  if (!stat.isFile()) throw new Error('Expected a regular SQLite store');
  if (!stat.size || detectSqliteFilesystem(dirname(file)).posture !== 'supported-local') return;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='schema_migrations'").get() &&
      db
        .prepare('SELECT 1 FROM schema_migrations WHERE version=2 AND name=?')
        .get(SHARED_WORKSPACE_SEED.name)
    )
      throw error;
    if (
      db.prepare("SELECT 1 FROM pragma_table_info('workspaces') WHERE name='mode'").get() &&
      db.prepare("SELECT 1 FROM workspaces WHERE mode='shared'").get()
    )
      throw error;
  } finally {
    db.close();
  }
}
