import { requireValue } from '../helpers/require-value.js';
import { it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  chmodSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertPersonalStartup } from '../../storage/sqlite/store-boundary.js';
import { copyFileSync } from 'node:fs';
import { provisionTeam, type TeamSpec } from '../../storage/sqlite/team-store.js';
import { SqliteDatabase } from '../../storage/sqlite/database.js';
import { BrowserSessions } from '../../storage/sqlite/browser-sessions.js';
import { IdentityService } from '../../services/identity-service.js';
import { migrateLegacyRuntimeState } from '../../utils/migrate-legacy-runtime.js';
import { getLegacyRuntimeDirs } from '../../utils/paths.js';
let spec: TeamSpec;
const password = 'test password for shared team';
beforeEach(() => {
  spec = {
    parent: mkdtempSync(join(tmpdir(), 'vk-team-')),
    server: 'https://team.example.org',
    name: 'Design team',
    owner: 'member-1',
    login: 'alex',
  };
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(spec.parent, { recursive: true, force: true });
});
it('creates an isolated team without a personal seed and limits discovery to active members', async () => {
  const personal = join(spec.parent, 'personal');
  mkdirSync(personal);
  const files = ['security.json', 'config.json', 'chats.json', 'tasks.json'];
  for (const name of files) writeFileSync(join(personal, name), 'personal-' + name);
  vi.stubEnv('VERITAS_DATA_DIR', personal);
  const review = await provisionTeam(spec);
  expect(review.state).toBe('new');
  expect(existsSync(review.root)).toBe(false);
  await expect(
    provisionTeam(
      { ...spec, name: 'Another' },
      { confirmation: requireValue(review.confirmation), password }
    )
  ).rejects.toThrow(/Review/);
  const result = await provisionTeam(spec, {
    confirmation: requireValue(review.confirmation),
    password,
  });
  expect(result.state).toBe('created');
  const runtime = join(result.root, '.veritas-kanban');
  const copied = join(personal, 'detached.db');
  copyFileSync(join(runtime, 'veritas.db'), copied);
  vi.stubEnv('DATA_DIR', personal);
  vi.stubEnv('VERITAS_STORAGE', 'sqlite');
  for (const path of [join(runtime, 'veritas.db'), copied]) {
    vi.stubEnv('VERITAS_SQLITE_PATH', path);
    expect(() => assertPersonalStartup()).toThrow(/offline/);
  }
  expect(await migrateLegacyRuntimeState([result.root], join(personal, 'legacy'))).toBe(0);
  vi.stubEnv('DATA_DIR', result.root);
  expect(getLegacyRuntimeDirs()).toEqual([]);
  expect(await migrateLegacyRuntimeState()).toBe(0);
  for (const name of files) {
    expect(readFileSync(join(personal, name), 'utf8')).toBe('personal-' + name);
    if (name !== 'security.json') expect(existsSync(join(runtime, name))).toBe(false);
  }
  expect(JSON.parse(readFileSync(join(runtime, 'security.json'), 'utf8'))).toEqual({
    authEnabled: true,
  });
  const database = new SqliteDatabase({ databasePath: join(runtime, 'veritas.db') });
  try {
    const db = database.open();
    database.assertCurrentSchema();
    expect(db.prepare('SELECT id FROM users').all()).toEqual([{ id: spec.owner }]);
    expect(db.prepare('SELECT 1 FROM tasks').get()).toBeUndefined();
    const service = new IdentityService({
      sqliteDatabase: database,
      activity: { logActivity: vi.fn() },
    });
    const actor = { userId: spec.owner, role: 'owner' as const };
    expect(service.listWorkspaces(actor)).toMatchObject([
      { workspace: { mode: 'shared', name: spec.name } },
    ]);
    expect(service.listWorkspaces({ ...actor, userId: 'local-user' })).toEqual([]);
    expect(() => service.ensureOwnerSetup()).toThrow(/offline/);
    db.exec("UPDATE workspace_memberships SET status='removed'");
    expect(service.listWorkspaces(actor)).toEqual([]);
  } finally {
    database.close();
  }
  await expect(provisionTeam(spec)).rejects.toThrow();
});
it('resumes interrupted enrollment, rejects conflicting owners and never resets the original login', async () => {
  const review = await provisionTeam(spec);
  const confirmation = requireValue(review.confirmation);
  await expect(provisionTeam(spec, { confirmation, password: 'short' })).rejects.toThrow();
  expect((await provisionTeam(spec)).state).toBe('awaiting-owner');
  await expect(provisionTeam({ ...spec, owner: 'someone-else' })).rejects.toThrow();
  const result = await provisionTeam(spec, { confirmation, password });
  expect(result.state).toBe('created');
  expect(
    (await provisionTeam(spec, { confirmation, password: 'another password 342' })).state
  ).toBe('existing');
  const database = new SqliteDatabase({
    databasePath: join(result.root, '.veritas-kanban', 'veritas.db'),
  });
  try {
    const db = database.open();
    expect(db.prepare('SELECT role FROM workspace_memberships').all()).toEqual([{ role: 'owner' }]);
    expect(await new BrowserSessions(database, 'local').login(spec.login, password)).toBeTruthy();
    db.exec('DELETE FROM schema_migrations WHERE version=2');
  } finally {
    database.close();
  }
  try {
    expect(() => database.open()).toThrow(/seed record missing/);
  } finally {
    database.close();
  }
});
it('refuses an untrusted parent, unconfirmed operation or malformed origin without writing', async () => {
  await expect(provisionTeam({ ...spec, server: 'http://team.example.org' })).rejects.toThrow();
  await expect(provisionTeam(spec, { confirmation: 'unreviewed', password })).rejects.toThrow();
  chmodSync(spec.parent, 0o755);
  await expect(provisionTeam(spec)).rejects.toThrow(/private/);
  expect(readdirSync(spec.parent)).toEqual([]);
});

it('preflights only the selected team and drains pending audit deliveries before serving', async () => {
  const { verifyTeamRuntime } = await import('../../storage/sqlite/team-runtime.js');
  const { SqliteStorageProvider } = await import('../../storage/sqlite/sqlite-storage.js');
  const { envSchema } = await import('../../config/env.js');
  const review = await provisionTeam(spec);
  if (!review.confirmation) throw new Error('Expected team preview');
  await expect(
    provisionTeam(spec, { confirmation: review.confirmation, password: 'short' })
  ).rejects.toThrow();
  const team = await provisionTeam(spec);
  expect(team.state).toBe('awaiting-owner');
  const raw = {
    DATA_DIR: team.root,
    HOST: '127.0.0.1',
    TRUST_PROXY: 'loopback',
    VERITAS_PUBLIC_ORIGIN: spec.server,
    VERITAS_ADMIN_KEY: 'a'.repeat(48),
    VERITAS_JWT_SECRET: 'b'.repeat(48),
    VERITAS_BROWSER_WORKSPACE_ID: 'local',
    VERITAS_STORAGE: 'sqlite',
    VERITAS_SQLITE_TOPOLOGY: 'single-host',
    VERITAS_SQLITE_HOST_ID: 'test-host-id',
    NODE_ENV: 'production',
    VERITAS_REMOTE_MODE: 'true',
    VERITAS_BROWSER_PASSWORD_ENABLED: 'true',
  };
  const env = envSchema.parse(raw);
  await expect(verifyTeamRuntime(env)).rejects.toThrow(/offline before startup/);
  expect((await provisionTeam(spec, { confirmation: review.confirmation, password })).state).toBe(
    'created'
  );
  for (const change of [
    { VERITAS_STORAGE: 'file' },
    { VERITAS_SQLITE_PATH: '/other' },
    { VERITAS_AUTH_ENABLED: 'false' },
    { VERITAS_AUTH_LOCALHOST_BYPASS: 'true' },
    { VERITAS_JWT_SECRET: raw.VERITAS_ADMIN_KEY },
    { VERITAS_BROWSER_ABSOLUTE_SECONDS: '12' },
  ])
    expect(envSchema.safeParse({ ...raw, ...change }).success).toBe(false);
  await expect(
    verifyTeamRuntime({ ...env, VERITAS_PUBLIC_ORIGIN: 'https://other.example.org' })
  ).rejects.toThrow(/origin/);
  const databasePath = join(team.root, '.veritas-kanban', 'veritas.db');
  const db = new SqliteDatabase({ databasePath });
  try {
    db.open()
      .prepare(
        'INSERT INTO pending_revocation_audits(actor_id,subject_id,created_at) VALUES(?,?,?)'
      )
      .run(spec.owner, spec.owner, new Date().toISOString());
  } finally {
    db.close();
  }
  await expect(provisionTeam(spec)).rejects.toThrow(/audit/);
  await verifyTeamRuntime(env);
  const store = new SqliteStorageProvider({ database: { databasePath } });
  try {
    await store.initialize();
    expect(
      store.getDatabase().getConnection().prepare('SELECT 1 FROM pending_revocation_audits').get()
    ).toBeUndefined();
  } finally {
    await store.shutdown();
  }
  await expect(provisionTeam(spec)).resolves.toMatchObject({ state: 'existing' });
});
