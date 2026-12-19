import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { execFileSync } from 'node:child_process';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { it, expect, vi } from 'vitest';
import { recoverSnapshot } from '../../storage/sqlite/recover-snapshot.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { SqliteAuditRepository } from '../../storage/sqlite/audit-policy-repositories.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';
import { SqliteDatabase } from '../../storage/sqlite/database.js';

it('prepares an isolated fresh installation and enrolls only the local operator through normal setup', async () => {
  const f = createTestSqliteDatabase();
  const password = randomBytes(24).toString('hex');
  const oldPassword = randomBytes(24).toString('hex');
  try {
    const source = f.database.open();
    const now = new Date().toISOString();
    new SqliteAuditRepository(f.database).append({
      actor: 'operator',
      action: 'before.restore',
      resource: 'local',
      timestamp: now,
    });
    await new SqliteTaskRepository(f.database).create({
      id: 'task_1',
      title: 'Recovered task',
      description: '',
      type: 'code',
      status: 'todo',
      priority: 'medium',
      created: now,
      updated: now,
    });
    source.exec(`
    INSERT INTO device_sessions(id,workspace_id,user_id,device_name,device_type,device_id,client_id,client_mode,capabilities_json,scopes_json,role,token_prefix,token_hash,nonce,signed_at,signature,created_at,expires_at)
    VALUES ('session','local','local-user','old','phone','device','client','local','[]','[]','member','prefix','sample','nonce','2026','sample','2026','2099');
    INSERT INTO device_pairing_codes(id,workspace_id,created_by,code_prefix,code_hash,device_name,device_type,device_id,client_id,client_mode,capabilities_json,scopes_json,role,nonce,signed_at,signature,created_at,expires_at,session_expires_at)
    VALUES ('code','local','local-user','prefix','sample','old','phone','device','client','local','[]','[]','member','nonce','2026','sample','2026','2099','2099');
    UPDATE users SET auth_subject='external',email='past@example.test';
    INSERT INTO users(id,display_name,auth_subject) VALUES ('another','Another','another-external');
    INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES ('local','another','admin');
    INSERT INTO tool_server_definitions VALUES ('example','1','digest','{}','2026','2026');
    INSERT INTO tool_server_discoveries VALUES ('digest','example','1','discovery','{}','2026');
    INSERT INTO api_tokens(id,workspace_id,name,token_prefix,token_hash,scopes_json,created_by,created_at)
      VALUES ('token','local','example','sample','unused','[]','local-user','2026');
  `);
    f.database.close();
    const original = readFileSync(f.databasePath);
    execFileSync(process.execPath, [
      '--import',
      'tsx',
      'src/scripts/recover-snapshot.ts',
      '--prepare-owner-setup',
      f.databasePath,
      f.rootDir,
    ]);
    const dirs = readdirSync(f.rootDir).filter((n) => n.startsWith('.vk-recovery-'));
    expect(dirs).toHaveLength(1);
    const root = join(f.rootDir, dirs[0]);
    const file = join(root, '.veritas-kanban', 'veritas.db');
    const formerSecret = randomBytes(64).toString('hex');
    const formerCookie = jwt.sign({ type: 'session', sessionVersion: 0 }, formerSecret, {
      expiresIn: '1h',
    });
    const policy = join(dirname(file), 'security.json');
    expect(JSON.parse(readFileSync(policy, 'utf8'))).toEqual({ authEnabled: true });
    writeFileSync(
      join(root, 'security.json'),
      JSON.stringify({
        authEnabled: true,
        passwordHash: await bcrypt.hash(oldPassword, 4),
        jwtSecret: formerSecret,
        setupCompletedAt: now,
      })
    );
    const sink = new SqliteDatabase({ databasePath: file });
    try {
      const db = sink.open();
      for (const table of [
        'tool_server_definitions',
        'tool_server_discoveries',
        'api_tokens',
        'device_sessions',
        'device_pairing_codes',
      ])
        expect(db.prepare('SELECT 1 FROM ' + table).get()).toBeUndefined();
      expect(
        db.prepare("SELECT 1 FROM workspace_memberships WHERE status='active'").get()
      ).toBeUndefined();
      expect(
        db.prepare('SELECT 1 FROM users WHERE auth_subject IS NOT NULL OR email IS NOT NULL').get()
      ).toBeUndefined();
      expect(new SqliteAuditRepository(sink).verify()).toMatchObject({ valid: true, entries: 3 });
      expect((await new SqliteTaskRepository(sink).findById('task_1'))?.title).toBe(
        'Recovered task'
      );
    } finally {
      sink.close();
    }
    vi.stubEnv('DATA_DIR', root);
    vi.stubEnv('VERITAS_DATA_DIR', root);
    vi.stubEnv('VERITAS_STORAGE', 'sqlite');
    vi.stubEnv('VERITAS_SQLITE_PATH', file);
    vi.stubEnv('VERITAS_JWT_SECRET', undefined);
    vi.resetModules();
    const { migrateLegacyRuntimeState } = await import('../../utils/migrate-legacy-runtime.js');
    expect(await migrateLegacyRuntimeState()).toBe(0);
    expect((await import('../../utils/paths.js')).getLegacyRuntimeDirs()).toEqual([]);
    const { getIdentityService, resetIdentityServiceForTests } =
      await import('../../services/identity-service.js');
    try {
      const app = express();
      app.use(express.json(), cookieParser());
      app.use('/auth', (await import('../../routes/auth.js')).default);
      const client = request.agent(app);
      await client.post('/auth/setup').send({ password }).expect(200);
      await client.post('/auth/setup').send({ password }).expect(400);
      const config = JSON.parse(readFileSync(policy, 'utf8'));
      expect(config.authEnabled).toBe(true);
      expect(config.jwtSecret).toHaveLength(128);
      expect(config.recoveryKeyHash).toBeTruthy();
      const retired = await request(app)
        .get('/auth/status')
        .set('Cookie', 'veritas_session=' + formerCookie)
        .expect(200);
      expect(retired.body.authenticated).toBe(false);
      const identity = getIdentityService();
      expect(identity.resolveActiveMembership('local-user', 'local')?.membership.role).toBe(
        'owner'
      );
      expect(identity.resolveActiveMembership('another', 'local')).toBeNull();
      await client.post('/auth/login').send({ password: oldPassword }).expect(401);
      await client.post('/auth/login').send({ password }).expect(200);
      expect((await client.get('/auth/status').expect(200)).body.authenticated).toBe(true);
    } finally {
      resetIdentityServiceForTests();
    }
    expect(readFileSync(f.databasePath)).toEqual(original);
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    f.cleanup();
  }
}, 20000);

it.each([
  [
    'tasks',
    `INSERT INTO tasks(id,title,type,status,priority,task_json,created_at,updated_at) VALUES ('retry','retry','code','blocked','medium','{"attempt":{"status":"failed","runRetry":{"state":"scheduled"}}}','2026','2026')`,
  ],
  ['no active installation owner', "UPDATE workspace_memberships SET status='removed'"],
  [
    'admission_queue',
    "INSERT INTO admission_queue VALUES ('q','local','task','queued',1,1,'2026',NULL,'{}','2026','2026')",
  ],
  [
    'run_approvals',
    "INSERT INTO run_approvals VALUES ('a','local','task','attempt','local','agent','req','pending',1,'hash','2099','{}','2026','2026')",
  ],
])('reports %s in review and prevents publishing a setup root', (reason, sql) => {
  const f = createTestSqliteDatabase();
  try {
    f.database.open().exec(sql);
    f.database.close();
    const review = recoverSnapshot(f.databasePath, f.rootDir);
    expect(
      JSON.parse(readFileSync(join(dirname(review), 'recovery.json'), 'utf8')).enrollmentBlockers
    ).toContain(reason);
    expect(() =>
      recoverSnapshot(f.databasePath, f.rootDir, undefined, 'prepare-owner-setup')
    ).toThrow(reason);
    for (const dir of readdirSync(f.rootDir).filter((n) => n.startsWith('.vk-recovery-')))
      expect(readdirSync(join(f.rootDir, dir))).not.toContain('.veritas-kanban');
  } finally {
    f.cleanup();
  }
});
