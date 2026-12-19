import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { recoverSnapshot } from '../../storage/sqlite/recover-snapshot.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { SqliteDatabase } from '../../storage/sqlite/database.js';
import { SQLITE_BASE_MIGRATIONS } from '../../storage/sqlite/migrations.js';
import { SqliteIdentityRepository } from '../../storage/sqlite/identity-repository.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';

it.each([36, 37, 38, 39, 40])(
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
      if (version === 40)
        source.exec(`
        INSERT INTO user_password_credentials VALUES ('local-user','sample','dummy',1,1);
        INSERT INTO browser_sessions VALUES ('sample',lower(hex(randomblob(32))),'local-user','local',1,1,1,1,2,3,NULL,NULL);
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
          'browser_sessions',
          'user_password_credentials',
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

it('requires verified active and archived files before publishing a recovery copy', async () => {
  const f = createTestSqliteDatabase();
  try {
    f.database.open();
    const repo = new SqliteTaskRepository(f.database);
    const tasks = join(f.rootDir, 'tasks');
    const now = new Date().toISOString();
    const bytes = Buffer.from('work');
    for (const [id, tree] of [
      ['first', 'attachments'],
      ['second', 'archive-attachments'],
    ]) {
      await repo.create({
        id,
        title: id,
        status: 'todo',
        description: '',
        priority: 'medium',
        type: 'code',
        created: now,
        updated: now,
        attachments: [
          {
            id: 'attachment_' + id,
            filename: 'proof.txt',
            originalName: 'proof.txt',
            mimeType: 'text/plain',
            size: 4,
            uploaded: now,
            sha256: id === 'first' ? createHash('sha256').update(bytes).digest('hex') : undefined,
          },
        ],
      });
      if (id === 'second') expect(await repo.archive(id)).toBe(true);
      mkdirSync(join(tasks, tree, id), { recursive: true });
    }
    f.database.close();
    const restore = () => recoverSnapshot(f.databasePath, f.rootDir, tasks);
    expect(() => recoverSnapshot(f.databasePath, f.rootDir)).toThrow('matching offline tasks');
    const active = join('attachments', 'first', 'proof.txt');
    const archived = join('archive-attachments', 'second', 'proof.txt');
    writeFileSync(join(tasks, active), bytes);
    expect(restore).toThrow(/ENOENT/);
    writeFileSync(join(tasks, archived), bytes);
    writeFileSync(join(tasks, active), 'oops');
    expect(restore).toThrow('digest mismatch');
    writeFileSync(join(tasks, active), 'short');
    expect(restore).toThrow('size');
    unlinkSync(join(tasks, active));
    symlinkSync(join(tasks, archived), join(tasks, active));
    expect(restore).toThrow('Invalid attachment');
    unlinkSync(join(tasks, active));
    writeFileSync(join(tasks, active), bytes);
    for (const dir of readdirSync(f.rootDir).filter((s) => s.startsWith('.vk-recovery-')))
      expect(readdirSync(join(f.rootDir, dir))).not.toContain('recovered.sqlite');
    const folder = dirname(restore());
    for (const file of [active, archived])
      expect(readFileSync(join(folder, 'tasks', file))).toEqual(bytes);
    expect(JSON.parse(readFileSync(join(folder, 'recovery.json'), 'utf8')).attachments).toEqual({
      copied: 2,
      withoutHistoricalDigest: 1,
    });
  } finally {
    f.cleanup();
  }
});
