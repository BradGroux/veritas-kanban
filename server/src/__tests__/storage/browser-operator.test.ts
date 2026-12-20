import { requireValue } from '../helpers/require-value.js';
import { existsSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, it, expect } from 'vitest';
import { browserAccount, type AccountPlan } from '../../storage/sqlite/browser-operator.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';
import { BrowserSessions } from '../../storage/sqlite/browser-sessions.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';
let f: TestSqliteDatabase;
let plan: AccountPlan;
const password = 'test only password 58';
beforeEach(async () => {
  f = createTestSqliteDatabase();
  const db = f.database.open();
  db.exec(
    "DELETE FROM workspace_memberships; DELETE FROM users;UPDATE workspaces SET mode='shared'"
  );
  const now = new Date().toISOString();
  await new SqliteTaskRepository(f.database).create({
    id: 'task_existing',
    title: 'Preserve this board',
    description: '',
    status: 'todo',
    type: 'code',
    priority: 'medium',
    created: now,
    updated: now,
  });
  f.database.close();
  plan = {
    databasePath: f.databasePath,
    action: 'create-owner',
    userId: 'first-user',
    login: 'BoardOwner',
  };
});
afterEach(() => f.cleanup());
async function apply(action: AccountPlan, secret = password) {
  const { confirmation } = await browserAccount(action);
  return browserAccount(action, { confirmation: requireValue(confirmation), password: secret });
}
it('requires dry run, retains private backup, and inserts exactly one accountable owner with audit', async () => {
  await expect(browserAccount(plan, { confirmation: 'bogus', password })).rejects.toThrow(
    /dry run/
  );
  const dry = await browserAccount(plan);
  expect(dry.info).toMatchObject({ login: 'boardowner', role: null, version: 0 });
  expect(readdirSync(f.rootDir).some((file) => file.includes('.before-v'))).toBe(false);
  const result = await browserAccount(plan, {
    confirmation: requireValue(dry.confirmation),
    password,
  });
  expect(result.completed).toBe(true);
  expect(existsSync(requireValue(result.backup))).toBe(true);
  const snapshot = new DatabaseSync(requireValue(result.backup), { readOnly: true });
  try {
    expect(snapshot.prepare('SELECT 1 FROM users').get()).toBeUndefined();
  } finally {
    snapshot.close();
  }
  await expect(
    browserAccount(plan, { confirmation: requireValue(dry.confirmation), password })
  ).rejects.toThrow();
  await expect(apply({ ...plan, userId: 'another', login: 'other' })).rejects.toThrow();
  const db = f.database.open();
  expect(db.prepare('SELECT role,user_id FROM workspace_memberships').all()).toEqual([
    { role: 'owner', user_id: plan.userId },
  ]);
  expect(
    db
      .prepare(
        "SELECT actor,resource FROM audit_entries WHERE action='identity.credential.bootstrap'"
      )
      .get()
  ).toEqual({ actor: 'operator', resource: plan.userId });
  expect((await new SqliteTaskRepository(f.database).findById('task_existing'))?.title).toBe(
    'Preserve this board'
  );
  expect(await new BrowserSessions(f.database, 'local').login('boardowner', password)).toBeTruthy();
});
it('rechecks owner eligibility after review and rolls back an interrupted audit before retry', async () => {
  const dry = await browserAccount(plan);
  const insert = f.database.open();
  insert.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(ABORT,'audit unavailable');END"
  );
  f.database.close();
  await expect(
    browserAccount(plan, { confirmation: requireValue(dry.confirmation), password })
  ).rejects.toThrow(/audit/);
  const db = f.database.open();
  for (const table of ['users', 'workspace_memberships', 'user_password_credentials'])
    expect(db.prepare('SELECT 1 FROM ' + table).get()).toBeUndefined();
  db.exec('DROP TRIGGER fail');
  f.database.close();
  expect((await apply(plan)).completed).toBe(true);
});
it('refuses personal stores and reserves the installation principal', async () => {
  const personal = createTestSqliteDatabase();
  try {
    personal.database.open();
    personal.database.close();
    await expect(
      browserAccount({
        ...plan,
        databasePath: personal.databasePath,
        action: 'enroll',
        userId: 'local-user',
      })
    ).rejects.toThrow();
    await expect(browserAccount({ ...plan, userId: 'local-user' })).rejects.toThrow(/Reserved/);
  } finally {
    personal.cleanup();
  }
});
it('allows successive revocations during an audit outage while blocking new grants', async () => {
  await apply(plan);
  f.database
    .open()
    .exec(
      "INSERT INTO users(id,display_name) VALUES ('second','Member');INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES ('local','second','member')"
    );
  f.database.close();
  await apply({ ...plan, userId: 'second', action: 'enroll', login: 'second' });
  const db = f.database.open();
  const sessions = new BrowserSessions(f.database, 'local');
  for (const login of ['second', 'boardowner'])
    expect(await sessions.login(login, password)).toBeTruthy();
  db.exec('CREATE TRIGGER outage BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(IGNORE); END');
  f.database.close();
  for (const userId of ['first-user', 'second'])
    await expect(apply({ ...plan, userId, action: 'revoke', login: undefined })).rejects.toThrow(
      /Revocation committed/
    );
  await expect(browserAccount({ ...plan, action: 'reset', login: undefined })).rejects.toThrow(
    /audit/
  );
  const check = f.database.open();
  expect(
    check.prepare('SELECT 1 FROM browser_sessions WHERE revoked_at IS NULL').get()
  ).toBeUndefined();
  expect(check.prepare('SELECT * FROM pending_revocation_audits').all()).toHaveLength(2);
});
it.each([
  "INSERT INTO users (id,display_name) VALUES ('former','old')",
  "UPDATE workspaces SET archived_at='2026'",
  "INSERT INTO users (id,display_name) VALUES ('first-user','existing')",
  "INSERT INTO users (id,display_name) VALUES ('former','old'); INSERT INTO workspace_memberships(workspace_id,user_id,role,status) VALUES ('local','former','member','removed')",
  "INSERT INTO users (id,display_name) VALUES ('former','old'); INSERT INTO workspace_memberships(workspace_id,user_id,role,status) VALUES ('local','former','read-only','active')",
  "INSERT INTO users (id,display_name) VALUES ('former','old'); INSERT INTO workspace_invitations(id,workspace_id,role,token_hash,invited_by,created_at,expires_at) VALUES ('invite','local','member','old','former','2026','2099')",
])('refuses changed eligibility after review (%#)', async (sql) => {
  const dry = await browserAccount(plan);
  f.database.open().exec(sql);
  f.database.close();
  await expect(
    browserAccount(plan, { confirmation: requireValue(dry.confirmation), password })
  ).rejects.toThrow();
});
it('enrolls without promotion and audits reset and revoke without enabling sign-in', async () => {
  f.database
    .open()
    .exec(
      "INSERT INTO users (id,display_name) VALUES ('first-user','member'); INSERT INTO workspace_memberships(workspace_id,user_id,role,status) VALUES ('local','first-user','member','active')"
    );
  await expect(browserAccount(plan)).rejects.toThrow(/writers/);
  f.database.close();
  await apply({ ...plan, action: 'enroll' });
  const s = new BrowserSessions(f.database, 'local');
  f.database.open();
  const first = await s.login('boardowner', password);
  f.database.close();
  const replacement = 'replacement password 24';
  await apply({ ...plan, action: 'reset', login: undefined }, replacement);
  f.database.open();
  expect(s.resolve(requireValue(first).token)).toBeNull();
  const next = await s.login('boardowner', replacement);
  expect(s.resolve(requireValue(next).token)?.role).toBe('member');
  f.database.close();
  await apply({ ...plan, action: 'revoke', login: undefined });
  const db = f.database.open();
  expect(s.resolve(requireValue(next).token)).toBeNull();
  expect(
    db
      .prepare('SELECT action FROM audit_entries ORDER BY id')
      .all()
      .map((r) => r.action)
  ).toEqual([
    'identity.credential.enroll',
    'identity.credential.issue',
    'identity.credential.reset',
    'identity.credential.issue',
    'identity.credential.revoke',
  ]);
});
it('reads stdin only after explicit confirmation and refuses password arguments without echoing them', () => {
  const command = (args: string[], input = '') =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'src/scripts/browser-account.ts',
        '--database',
        f.databasePath,
        '--action',
        'create-owner',
        '--user',
        plan.userId,
        '--login',
        'example',
        ...args,
      ],
      { encoding: 'utf8', input }
    );
  const refused = command(['--password', password]);
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).not.toContain(password);
  const preview = command(['--dry-run']);
  expect(preview.status, preview.stderr).toBe(0);
  const apply = command(['--confirm', JSON.parse(preview.stdout).confirmation], password + '\n');
  expect(apply.status, apply.stderr).toBe(0);
  expect(apply.stdout + apply.stderr).not.toContain(password);
});
