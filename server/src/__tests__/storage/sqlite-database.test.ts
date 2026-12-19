import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, statSync } from 'fs';
import type { SqliteMigration } from '../../storage/index.js';
import { SqliteDatabase, UnsupportedSqliteSchemaError } from '../../storage/index.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';

describe('SqliteDatabase', () => {
  it.skipIf(process.platform === 'win32')(
    'creates private database, WAL and shared memory files',
    () => {
      const fixture = createTestSqliteDatabase();
      try {
        fixture.database.open();
        for (const suffix of ['', '-wal', '-shm'])
          expect(statSync(fixture.database.databasePath + suffix).mode & 0o077).toBe(0);
      } finally {
        fixture.cleanup();
      }
    }
  );
  it.each([undefined, '   ', ' :memory: '])(
    'requires an explicit file for read-only access, received %j',
    (databasePath) => {
      expect(() => new SqliteDatabase({ readOnly: true, databasePath })).toThrow(
        'Read-only SQLite requires an existing file path'
      );
    }
  );

  it('retains one private snapshot of committed data before pending migrations, including WAL writes', () => {
    const first = { version: 1, name: 'first', up: 'CREATE TABLE sample(id INTEGER PRIMARY KEY)' };
    const second = { version: 2, name: 'second', up: 'DELETE FROM sample' };
    const fixture = createTestSqliteDatabase({ migrations: [first] });
    try {
      const db = fixture.database.open();
      db.exec('INSERT INTO sample VALUES (42)');
      const copies = () =>
        readdirSync(fixture.rootDir).filter((name) => name.includes('.before-v'));
      expect(copies()).toHaveLength(0);
      fixture.database.runMigrations([first, second]);
      fixture.database.runMigrations([first, second]);
      expect(copies()).toHaveLength(1);
      const directory = join(fixture.rootDir, copies()[0]);
      if (process.platform !== 'win32') expect(statSync(directory).mode & 0o077).toBe(0);
      const backup = new DatabaseSync(join(directory, 'snapshot.sqlite'), { readOnly: true });
      try {
        expect(backup.prepare('PRAGMA user_version').get()?.user_version).toBe(1);
        expect(backup.prepare('SELECT id FROM sample').get()?.id).toBe(42);
        expect(db.prepare('SELECT id FROM sample').get()).toBeUndefined();
      } finally {
        backup.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  it('rolls back an upgrade with a deferred foreign key violation', () => {
    const first = { version: 1, name: 'first', up: 'CREATE TABLE sample(id INTEGER PRIMARY KEY)' };
    const fixture = createTestSqliteDatabase({ migrations: [first] });
    try {
      const db = fixture.database.open();
      expect(() =>
        fixture.database.runMigrations([
          first,
          {
            version: 2,
            name: 'broken',
            up: 'CREATE TABLE child(id INTEGER REFERENCES sample(id) DEFERRABLE INITIALLY DEFERRED); INSERT INTO child VALUES (1);',
          },
        ])
      ).toThrow('migration 2');
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='child'").get()).toBeUndefined();
    } finally {
      fixture.cleanup();
    }
  });

  it('rejects automatic migrations on a read-only connection before creating a file', () => {
    const fixture = createTestSqliteDatabase();
    try {
      expect(
        () =>
          new SqliteDatabase({
            databasePath: fixture.databasePath,
            readOnly: true,
            applyMigrations: true,
          })
      ).toThrow('Cannot apply migrations to a read-only SQLite database');
      expect(existsSync(fixture.databasePath)).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  it('opens a file database, applies safe pragmas, and closes cleanly', () => {
    const fixture = createTestSqliteDatabase();

    try {
      fixture.database.open();
      const db = fixture.database.getConnection();

      const foreignKeys = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
      const journalMode = db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string };

      expect(existsSync(fixture.databasePath)).toBe(true);
      expect(foreignKeys.foreign_keys).toBe(1);
      expect(journalMode.journal_mode).toBe('wal');

      fixture.database.close();
      expect(fixture.database.isOpen()).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  it('runs migrations in version order and records schema_migrations rows', () => {
    const migrations: SqliteMigration[] = [
      {
        version: 2,
        name: '0002_insert_probe',
        up: "INSERT INTO migration_probe (id, name) VALUES (1, 'ordered');",
      },
      {
        version: 1,
        name: '0001_create_probe',
        up: 'CREATE TABLE migration_probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL);',
      },
    ];
    const fixture = createTestSqliteDatabase({ migrations });

    try {
      fixture.database.open();
      const db = fixture.database.getConnection();
      const appliedRows = db
        .prepare('SELECT version, name FROM schema_migrations ORDER BY version ASC;')
        .all() as Array<{ version: number; name: string }>;
      const probeRow = db.prepare('SELECT name FROM migration_probe WHERE id = 1;').get() as {
        name: string;
      };

      expect(appliedRows.map((row) => row.version)).toEqual([1, 2]);
      expect(appliedRows.map((row) => row.name)).toEqual([
        '0001_create_probe',
        '0002_insert_probe',
      ]);
      expect(probeRow.name).toBe('ordered');
      expect(
        (db.prepare('PRAGMA user_version;').get() as { user_version: number }).user_version
      ).toBe(2);
    } finally {
      fixture.cleanup();
    }
  });

  it('skips already-applied migrations on rerun', () => {
    const migrations: SqliteMigration[] = [
      {
        version: 1,
        name: '0001_create_and_insert_probe',
        up: `
          CREATE TABLE migration_probe (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
          INSERT INTO migration_probe (id, name) VALUES (1, 'once');
        `,
      },
    ];
    const fixture = createTestSqliteDatabase({ migrations });

    try {
      fixture.database.open();
      fixture.database.runMigrations(migrations);

      const db = fixture.database.getConnection();
      const migrationCount = db
        .prepare('SELECT COUNT(*) AS count FROM schema_migrations;')
        .get() as {
        count: number;
      };
      const dataCount = db.prepare('SELECT COUNT(*) AS count FROM migration_probe;').get() as {
        count: number;
      };

      expect(migrationCount.count).toBe(1);
      expect(dataCount.count).toBe(1);
    } finally {
      fixture.cleanup();
    }
  });

  it('rejects an already-applied version when the migration content changes', () => {
    const initialMigration: SqliteMigration = {
      version: 1,
      name: '0001_create_probe',
      up: 'CREATE TABLE migration_probe (id INTEGER PRIMARY KEY);',
    };
    const changedMigration: SqliteMigration = {
      version: 1,
      name: '0001_create_probe',
      up: 'CREATE TABLE migration_probe (id INTEGER PRIMARY KEY, name TEXT);',
    };
    const fixture = createTestSqliteDatabase({ migrations: [initialMigration] });

    try {
      fixture.database.open();

      expect(() => fixture.database.runMigrations([changedMigration])).toThrow(
        'already applied with different content'
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('refuses to open a database with a newer SQLite user_version', () => {
    const fixture = createTestSqliteDatabase({ applyMigrations: false });
    let newerSchemaDatabase: SqliteDatabase | null = null;
    const olderAppMigrations: SqliteMigration[] = [
      {
        version: 1,
        name: '0001_create_probe',
        up: 'CREATE TABLE migration_probe (id INTEGER PRIMARY KEY);',
      },
    ];

    try {
      fixture.database.open();
      fixture.database.getConnection().exec('PRAGMA user_version = 2;');
      fixture.database.close();

      newerSchemaDatabase = new SqliteDatabase({
        databasePath: fixture.databasePath,
        migrations: olderAppMigrations,
      });

      let thrown: unknown;
      try {
        newerSchemaDatabase.open();
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(UnsupportedSqliteSchemaError);
      expect((thrown as Error).message).toContain(
        'SQLite database schema version 2 is newer than this app supports (max 1)'
      );
    } finally {
      newerSchemaDatabase?.close();
      fixture.cleanup();
    }
  });

  it('refuses applied migrations newer than the running app supports', () => {
    const fixture = createTestSqliteDatabase({ applyMigrations: false });
    let olderAppDatabase: SqliteDatabase | null = null;
    const olderAppMigrations: SqliteMigration[] = [
      {
        version: 1,
        name: '0001_create_probe',
        up: 'CREATE TABLE migration_probe (id INTEGER PRIMARY KEY);',
      },
    ];

    try {
      fixture.database.open();
      const db = fixture.database.getConnection();
      db.exec(`
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          checksum TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          execution_ms INTEGER NOT NULL,
          rolled_back_at TEXT
        );
      `);
      db.prepare(
        `
          INSERT INTO schema_migrations (version, name, checksum, applied_at, execution_ms)
          VALUES (?, ?, ?, ?, ?)
        `
      ).run(2, '0002_future_probe', 'future-checksum', new Date().toISOString(), 1);
      fixture.database.close();

      olderAppDatabase = new SqliteDatabase({
        databasePath: fixture.databasePath,
        migrations: olderAppMigrations,
      });

      let thrown: unknown;
      try {
        olderAppDatabase.open();
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(UnsupportedSqliteSchemaError);
      expect((thrown as Error).message).toContain(
        'SQLite database schema version 2 (0002_future_probe) is newer than this app supports (max 1)'
      );
    } finally {
      olderAppDatabase?.close();
      fixture.cleanup();
    }
  });

  it('rolls back failed migrations without recording them as applied', () => {
    const migrations: SqliteMigration[] = [
      {
        version: 1,
        name: '0001_failing_probe',
        up: `
          CREATE TABLE rollback_probe (id INTEGER PRIMARY KEY);
          INSERT INTO missing_table (id) VALUES (1);
        `,
      },
    ];
    const fixture = createTestSqliteDatabase({ migrations });

    try {
      expect(() => fixture.database.open()).toThrow('SQLite migration 1');

      const db = fixture.database.getConnection();
      const rollbackProbe = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rollback_probe';")
        .get();
      const appliedRows = db.prepare('SELECT version FROM schema_migrations;').all();

      expect(rollbackProbe).toBeUndefined();
      expect(appliedRows).toHaveLength(0);
    } finally {
      fixture.cleanup();
    }
  });

  it('makes close idempotent and guards access after close', () => {
    const fixture = createTestSqliteDatabase();

    try {
      fixture.database.open();
      expect(fixture.database.isOpen()).toBe(true);

      fixture.database.close();
      fixture.database.close();

      expect(fixture.database.isOpen()).toBe(false);
      expect(() => fixture.database.getConnection()).toThrow('SQLite database is not open');
    } finally {
      fixture.cleanup();
    }
  });

  it('creates isolated test database helpers', () => {
    const first = createTestSqliteDatabase({ applyMigrations: false });
    const second = createTestSqliteDatabase({ applyMigrations: false });

    try {
      expect(first.databasePath).not.toBe(second.databasePath);
      expect(first.rootDir).not.toBe(second.rootDir);

      first.database.open();
      second.database.open();

      first.database.getConnection().exec('CREATE TABLE only_first (id INTEGER PRIMARY KEY);');
      const tableInSecond = second.database
        .getConnection()
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'only_first';")
        .get();

      expect(tableInSecond).toBeUndefined();
    } finally {
      first.cleanup();
      second.cleanup();
    }
  });

  it('uses the configured path when a database path is provided', () => {
    const fixture = createTestSqliteDatabase({ applyMigrations: false });

    try {
      const db = new SqliteDatabase({
        databasePath: fixture.databasePath,
        applyMigrations: false,
      });

      db.open();
      expect(db.databasePath).toBe(fixture.databasePath);
      db.close();
    } finally {
      fixture.cleanup();
    }
  });
});
