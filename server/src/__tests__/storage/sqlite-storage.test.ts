import { CredentialAudit } from '../../storage/sqlite/credential-audit.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  getStorage,
  getStorageTypeFromEnv,
  initStorage,
  shutdownStorage,
  SqliteStorageProvider,
  SqliteActivityRepository,
  SqliteStatusHistoryRepository,
  SqliteTelemetryRepository,
  SqliteDurableGoalRepository,
  type FileStorageOptions,
} from '../../storage/index.js';

function fileStorageOptionsFor(testRoot: string): FileStorageOptions {
  return {
    taskServiceOptions: {
      tasksDir: path.join(testRoot, 'tasks', 'active'),
      archiveDir: path.join(testRoot, 'tasks', 'archive'),
    },
    configServiceOptions: {
      configDir: path.join(testRoot, '.veritas-kanban'),
      configFile: path.join(testRoot, '.veritas-kanban', 'config.json'),
    },
    telemetryServiceOptions: {
      telemetryDir: path.join(testRoot, '.veritas-kanban', 'telemetry'),
    },
    activityServiceOptions: {
      activityFile: path.join(testRoot, '.veritas-kanban', 'activity.json'),
    },
    statusHistoryServiceOptions: {
      historyFile: path.join(testRoot, '.veritas-kanban', 'status-history.json'),
    },
  };
}

describe('SqliteStorageProvider', () => {
  let testRoot: string;

  beforeEach(async () => {
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'veritas-sqlite-provider-'));
  });

  afterEach(async () => {
    await shutdownStorage();
    await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('blocks startup until delayed revocation audits can be delivered exactly once', async () => {
    const options = { database: { databasePath: path.join(testRoot, 'retry.db') } };
    const provider = new SqliteStorageProvider(options);
    await provider.initialize();
    const database = provider.getDatabase();
    database.getConnection().exec(`
      CREATE TABLE probe(active INTEGER);
      INSERT INTO probe VALUES (1);
      CREATE TRIGGER outage BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(IGNORE); END;
    `);
    const result = new CredentialAudit(database).revoke(
      { actorId: 'operator', subjectId: 'member' },
      (db) => db.prepare('UPDATE probe SET active=0').run().changes === 1
    );
    expect(result).toBe('audit-pending');
    await provider.shutdown();

    await expect(initStorage('sqlite', options)).rejects.toThrow('Pending revocation');
    expect(() => getStorage()).toThrow('not been initialised');
    const offline = database.open();
    expect(offline.prepare('SELECT active FROM probe').get()?.active).toBe(0);
    expect(offline.prepare('SELECT COUNT(*) AS n FROM pending_revocation_audits').get()?.n).toBe(1);
    offline.exec('DROP TRIGGER outage');
    database.close();

    for (let attempt = 0; attempt < 2; attempt++) {
      await initStorage('sqlite', options);
      const db = (getStorage() as SqliteStorageProvider).getDatabase().getConnection();
      expect(db.prepare('SELECT COUNT(*) AS n FROM pending_revocation_audits').get()?.n).toBe(0);
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM audit_entries WHERE action='identity.credential.revoke'"
          )
          .get()?.n
      ).toBe(1);
      await shutdownStorage();
    }
  });

  it('opens, migrates, delegates repositories, and closes the SQLite connection', async () => {
    const provider = new SqliteStorageProvider({
      database: {
        databasePath: path.join(testRoot, '.veritas-kanban', 'veritas.db'),
      },
      fileStorageOptions: fileStorageOptionsFor(testRoot),
    });

    await provider.initialize();

    const db = provider.getDatabase().getConnection();
    const localWorkspace = db.prepare("SELECT id FROM workspaces WHERE id = 'local';").get() as {
      id: string;
    };
    const tasks = await provider.tasks.findAll();

    expect(provider.getDatabase().isOpen()).toBe(true);
    expect(localWorkspace.id).toBe('local');
    expect(Array.isArray(tasks)).toBe(true);
    expect(provider.activities).toBeInstanceOf(SqliteActivityRepository);
    expect(provider.statusHistory).toBeInstanceOf(SqliteStatusHistoryRepository);
    expect(provider.telemetry).toBeInstanceOf(SqliteTelemetryRepository);
    expect(provider.durableGoals).toBeInstanceOf(SqliteDurableGoalRepository);

    await provider.shutdown();
    expect(provider.getDatabase().isOpen()).toBe(false);
  });

  it('can be selected through the storage factory', async () => {
    await initStorage('sqlite', {
      database: {
        databasePath: path.join(testRoot, '.veritas-kanban', 'factory.db'),
      },
      fileStorageOptions: fileStorageOptionsFor(testRoot),
    });

    const storage = getStorage();

    expect(storage).toBeInstanceOf(SqliteStorageProvider);
  });

  it('parses storage backend env selection', () => {
    expect(getStorageTypeFromEnv({ VERITAS_STORAGE: 'sqlite' })).toBe('sqlite');
    expect(getStorageTypeFromEnv({ VERITAS_STORAGE: 'file' })).toBe('file');
    expect(getStorageTypeFromEnv({})).toBe('file');
    expect(() => getStorageTypeFromEnv({ VERITAS_STORAGE: 'postgres' })).toThrow(
      'Unsupported VERITAS_STORAGE value'
    );
  });
});
