import { expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { recoverSnapshot } from '../../storage/sqlite/recover-snapshot.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { SqliteDatabase } from '../../storage/sqlite/database.js';
import { SQLITE_BASE_MIGRATIONS } from '../../storage/sqlite/migrations.js';
import { SqliteIdentityRepository } from '../../storage/sqlite/identity-repository.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';

it.each([36, 37])(
  'recovers a populated v%i copy with all archived sign-in grants disabled',
  async (version) => {
    const f = createTestSqliteDatabase({
      migrations: SQLITE_BASE_MIGRATIONS.filter((m) => m.version <= version),
    });
    try {
      const source = f.database.open();
      const now = new Date().toISOString();
      await new SqliteTaskRepository(f.database).create({
        id: 'task_1',
        title: 'Keep this',
        status: 'todo',
        description: '',
        priority: 'medium',
        type: 'code',
        created: now,
        updated: now,
      });
      source.exec(`
    UPDATE users SET auth_subject='former-identity';
    INSERT INTO workspace_invitations(id,workspace_id,role,token_hash,invited_by,created_at,expires_at) VALUES ('invite','local','member','old','local-user','2026','2099');
    INSERT INTO api_tokens(id,workspace_id,name,token_prefix,token_hash,scopes_json,created_by,created_at) VALUES ('token','local','example','sample','unused','[]','local-user','2026');
    INSERT INTO app_config_documents VALUES ('app_config','{}','2026','2026');
    INSERT INTO openai_oidc_transactions VALUES ('old','{}',1,'2026');
   `);
      expect(() => recoverSnapshot(f.databasePath, f.rootDir)).toThrow('writers stopped');
      f.database.close();
      const original = readFileSync(f.databasePath);
      const path = recoverSnapshot(f.databasePath, f.rootDir);
      expect(readFileSync(f.databasePath)).toEqual(original);
      expect(JSON.parse(readFileSync(join(dirname(path), 'recovery.json'), 'utf8')).activated).toBe(
        false
      );
      const recovered = new SqliteDatabase({ databasePath: path });
      try {
        const db = recovered.open();
        const identity = new SqliteIdentityRepository(recovered);
        expect((await new SqliteTaskRepository(recovered).findById('task_1'))?.title).toBe(
          'Keep this'
        );
        expect(identity.getMembership('local', 'local-user')?.status).toBe('removed');
        expect(identity.getUser('local-user')?.authSubject).toBeNull();
        expect(identity.getInvitationByTokenHash('old')).toBeNull();
        for (const table of [
          'api_tokens',
          'device_sessions',
          'device_pairing_codes',
          'openai_oidc_transactions',
          'app_config_documents',
        ])
          expect(db.prepare('SELECT 1 FROM ' + table).get()).toBeUndefined();
      } finally {
        recovered.close();
      }
    } finally {
      f.cleanup();
    }
  }
);

it('keeps a failed recovery offline and never publishes an incomplete file', () => {
  const f = createTestSqliteDatabase();
  try {
    f.database.open().exec('PRAGMA user_version=1000');
    f.database.close();
    expect(() => recoverSnapshot(f.databasePath, f.rootDir)).toThrow('Unsupported recovery schema');
    const dir = join(
      f.rootDir,
      readdirSync(f.rootDir).find((n) => n.startsWith('.vk-recovery-')) ?? ''
    );
    expect(readdirSync(dir)).not.toContain('recovered.sqlite');
    expect(() => new SqliteDatabase({ databasePath: join(dir, 'incomplete') }).open()).toThrow(
      'Unreconciled'
    );
  } finally {
    f.cleanup();
  }
});
