import { requireValue } from '../helpers/require-value.js';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { Server } from 'node:net';
import * as paths from '../../utils/paths.js';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentConfig, AppConfig, Task } from '@veritas-kanban/shared';
import { envSchema } from '../../config/env.js';
import { AgentRoutingService } from '../../services/agent-routing-service.js';
import { AttachmentService } from '../../services/attachment-service.js';
import { ConfigService, createDefaultConfig } from '../../services/config-service.js';
import {
  getStorage,
  getStorageTypeFromEnv,
  initStorage,
  shutdownStorage,
} from '../../storage/index.js';
import { FileTaskRepository } from '../../storage/task-file-repository.js';
import { SqliteApiTokenRepository } from '../../storage/sqlite/api-token-repository.js';
import { BrowserSessions } from '../../storage/sqlite/browser-sessions.js';
import { SqliteDatabase, getActiveSqliteConnectionCount } from '../../storage/sqlite/database.js';
import { SqliteIdentityRepository } from '../../storage/sqlite/identity-repository.js';
import { SQLITE_BASE_MIGRATIONS } from '../../storage/sqlite/migrations.js';
import { recoverSnapshot } from '../../storage/sqlite/recover-snapshot.js';
import { SqliteStorageProvider } from '../../storage/sqlite/sqlite-storage.js';
import { assertPersonalStartup } from '../../storage/sqlite/store-boundary.js';
import { SqliteTaskRepository } from '../../storage/sqlite/task-repository.js';
import { provisionTeam } from '../../storage/sqlite/team-store.js';

const PRE_V7 = SQLITE_BASE_MIGRATIONS.filter(({ version }) => version <= 36);
const SCHEMA_40 = requireValue(SQLITE_BASE_MIGRATIONS.find(({ version }) => version === 40));
const STAMP = '2026-01-01T00:00:00.000Z';
const ATTACHMENT = Buffer.from('Synthetic board evidence\n');
const CUSTOM_RUNNER: AgentConfig = {
  type: 'rehearsal-runner',
  name: 'Personal ACP harness',
  command: '/rehearsal-only/local-acp',
  args: ['--stdio'],
  provider: 'acp-stdio',
  enabled: true,
};
const CUSTOM_PROVIDER: AgentConfig = {
  type: 'rehearsal-custom',
  name: 'Custom provider configuration',
  command: '/rehearsal-only/custom',
  args: ['--example'],
  provider: 'custom',
  enabled: true,
};

let root: string;
let listen: ReturnType<typeof vi.spyOn<typeof Server.prototype, 'listen'>>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vk-v7-upgrade-'));
  vi.stubEnv('DATA_DIR', root);
  vi.stubEnv('VERITAS_DATA_DIR', undefined);
  vi.stubEnv('VERITAS_STORAGE', undefined);
  vi.stubEnv('VERITAS_SQLITE_PATH', undefined);
  // Keep legacy discovery inside this rehearsal, away from sibling suites and operator data.
  const discover = paths.getLegacyRuntimeDirs;
  vi.spyOn(paths, 'getLegacyRuntimeDirs').mockImplementation(() =>
    discover().filter((dir) => dir === root || dir.startsWith(root + sep))
  );
  listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(() => {
    throw new Error('Upgrade rehearsal must run offline');
  });
});

afterEach(async () => {
  try {
    await shutdownStorage();
    expect(listen).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

function databaseFile(directory: string) {
  return join(directory, '.veritas-kanban', 'veritas.db');
}

function taskFixture(directory: string, archived = false): Task {
  const id = archived ? 'task_v7_archived' : 'task_v7_active';
  const attachment = {
    id: `attachment_${id}`,
    filename: 'evidence.txt',
    originalName: 'evidence.txt',
    mimeType: 'text/plain',
    size: ATTACHMENT.length,
    uploaded: STAMP,
    sha256: createHash('sha256').update(ATTACHMENT).digest('hex'),
  };
  const tree = archived ? 'archive-attachments' : 'attachments';
  const folder = join(directory, 'tasks', tree, id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, attachment.filename), ATTACHMENT);
  return {
    id,
    title: archived ? 'Previously archived work' : 'Keep the personal board',
    description: 'This work predates schema 40.',
    type: 'code',
    status: archived ? 'done' : 'todo',
    priority: 'high',
    created: STAMP,
    updated: STAMP,
    attachments: [attachment],
    assignment: { workspaceId: 'local', workspaceCreatedAt: STAMP, assigneeId: 'local-user' },
  };
}

function personalConfig(): AppConfig {
  const config = createDefaultConfig();
  return {
    ...config,
    agents: [CUSTOM_RUNNER, CUSTOM_PROVIDER, ...config.agents],
    features: {
      ...requireValue(config.features),
      general: { humanDisplayName: 'Existing operator' },
    },
    agentRouting: {
      enabled: true,
      defaultAgent: 'codex',
      fallbackOnFailure: false,
      maxRetries: 0,
      rules: [
        {
          id: 'personal-code-route',
          name: 'Keep using my ACP harness',
          enabled: true,
          match: { type: 'code', priority: 'high' },
          agent: CUSTOM_RUNNER.type,
          model: 'personal-model',
        },
      ],
    },
  };
}

async function readPersonalConfig(config: ConfigService, task: Task) {
  try {
    const saved = await config.getConfig();
    expect(saved.agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining(CUSTOM_RUNNER),
        expect.objectContaining(CUSTOM_PROVIDER),
      ])
    );
    expect(saved.features?.general.humanDisplayName).toBe('Existing operator');
    const routing = new AgentRoutingService(config, {
      async checkAgent(agent) {
        return {
          type: agent.type,
          name: agent.name,
          command: agent.command,
          enabled: true,
          configured: true,
          executableFound: true,
          authenticated: null,
          healthy: true,
          checkedAt: STAMP,
        };
      },
    });
    const route = await routing.resolveAgent(task);
    expect(route).toMatchObject({
      rule: 'personal-code-route',
      agent: CUSTOM_RUNNER.type,
      model: 'personal-model',
    });
    return { saved, route };
  } finally {
    config.dispose();
  }
}

function expectAttachment(directory: string, task: Task, archived = false) {
  const filename = requireValue(task.attachments)[0].filename;
  const file = archived
    ? join(directory, 'tasks', 'archive-attachments', task.id, filename)
    : new AttachmentService({
        attachmentsDir: join(directory, 'tasks', 'attachments'),
      }).getAttachmentPath(task.id, filename);
  expect(readFileSync(file)).toEqual(ATTACHMENT);
}

it.each([0, 1, 2, 3, 4])(
  'stops before a writer when %i members of a legacy family were copied',
  (count) => {
    vi.stubEnv('VERITAS_STORAGE', 'sqlite');
    const target = databaseFile(root);
    mkdirSync(dirname(target), { recursive: true });
    const suffixes = ['', '-wal', '-shm', '-journal'];
    for (const suffix of suffixes)
      writeFileSync(join(root, 'veritas.db' + suffix), 'source' + suffix);
    for (const suffix of suffixes.slice(0, count))
      writeFileSync(target + suffix, 'partial' + suffix);
    for (let retry = 0; retry < 2; retry++)
      expect(() => assertPersonalStartup()).toThrow('SQLite recovery required');
    for (const suffix of suffixes)
      expect(readFileSync(join(root, 'veritas.db' + suffix), 'utf8')).toBe('source' + suffix);
    expect(readdirSync(dirname(target)).sort()).toEqual(
      suffixes
        .slice(0, count)
        .map((s) => 'veritas.db' + s)
        .sort()
    );
  }
);
it('refuses orphaned sidecars even for an explicitly selected missing database', () => {
  vi.stubEnv('VERITAS_STORAGE', 'sqlite');
  const path = join(root, 'choice.sqlite');
  vi.stubEnv('VERITAS_SQLITE_PATH', path);
  writeFileSync(path + '-wal', 'retained');
  expect(() => assertPersonalStartup()).toThrow('SQLite recovery required');
  expect(existsSync(path)).toBe(false);
});
it('reopens a file-backed personal installation and its stopped-writer copy using the existing route', async () => {
  const personal = join(root, 'file-personal');
  const retained = join(root, 'file-backup');
  const restore = join(root, 'file-restore');
  const active = taskFixture(personal);
  const archived = taskFixture(personal, true);
  const runtime = dirname(databaseFile(personal));
  const tasks = new FileTaskRepository({
    activeDir: join(personal, 'tasks', 'active'),
    archiveDir: join(personal, 'tasks', 'archive'),
  });
  await tasks.createActive(active);
  await tasks.createActive(archived);
  expect(await tasks.archiveActive(archived.id, archived)).toBe(true);
  const config = new ConfigService({ configDir: runtime });
  try {
    await config.saveConfig(personalConfig());
  } finally {
    config.dispose();
  }
  const configFile = join(runtime, 'config.json');
  const configBytes = readFileSync(configFile);
  const security = { authEnabled: true, sessionVersion: 7 };
  writeFileSync(join(runtime, 'security.json'), JSON.stringify(security));

  // File storage has no schema migration to apply on ordinary startup.
  mkdirSync(dirname(databaseFile(retained)), { recursive: true });
  cpSync(join(personal, 'tasks'), join(retained, 'tasks'), { recursive: true });
  cpSync(configFile, join(dirname(databaseFile(retained)), 'config.json'));
  expect(readFileSync(join(dirname(databaseFile(retained)), 'config.json'))).toEqual(configBytes);
  expectAttachment(retained, active);
  expectAttachment(retained, archived, true);
  cpSync(retained, restore, { recursive: true });

  for (const directory of [personal, restore]) {
    vi.stubEnv('DATA_DIR', directory);
    expect(getStorageTypeFromEnv()).toBe('file');
    expect(() => assertPersonalStartup()).not.toThrow();
    await initStorage(undefined, {
      taskServiceOptions: {
        tasksDir: join(directory, 'tasks', 'active'),
        archiveDir: join(directory, 'tasks', 'archive'),
      },
      telemetryServiceOptions: { telemetryDir: join(directory, 'telemetry') },
    });
    expect(await getStorage().tasks.findAll()).toMatchObject([active]);
    const archive = new FileTaskRepository({
      activeDir: join(directory, 'tasks', 'active'),
      archiveDir: join(directory, 'tasks', 'archive'),
    });
    expect(await archive.findArchivedById(archived.id)).toMatchObject(archived);
    await readPersonalConfig(new ConfigService(), active);
    expectAttachment(directory, active);
    expectAttachment(directory, archived, true);
    expect(
      readdirSync(dirname(databaseFile(directory))).some(
        (name) => name.endsWith('.db') || name === '.shared-store'
      )
    ).toBe(false);
    await shutdownStorage();
  }
  expect(readFileSync(configFile)).toEqual(configBytes);
  expect(JSON.parse(readFileSync(join(runtime, 'security.json'), 'utf8'))).toEqual(security);
  expect(existsSync(join(dirname(databaseFile(restore)), 'security.json'))).toBe(false);
});

// Freeze the modes shipped by 6.4, independent of future onboarding defaults.
it.each([
  'board-only',
  'agent-ready',
  'solo-coding',
  'pm-orchestration',
  'qa-review',
  'research',
  'operations',
  'advanced',
  'custom',
] as const)(
  'keeps the saved 6.4 product mode %s and dismissed hints through upgrade and reopen',
  async (selectedMode) => {
    vi.stubEnv('VERITAS_STORAGE', 'sqlite');
    const databasePath = databaseFile(root);
    const previous = new SqliteDatabase({ databasePath, migrations: PRE_V7 });
    const productMode = { selectedMode, lastSelectedAt: STAMP, dismissedHints: ['workflow-panel'] };
    const config = personalConfig();
    if (!config.features) throw new Error('Missing fixture settings');
    previous.open();
    try {
      const writer = new ConfigService({ sqliteDatabase: previous });
      try {
        await writer.saveConfig({ ...config, features: { ...config.features, productMode } });
        expect((await writer.getConfig()).features?.productMode).toEqual(productMode);
      } finally {
        writer.dispose();
      }
    } finally {
      previous.close();
    }
    for (let pass = 0; pass < 2; pass++) {
      const current = new SqliteDatabase({ databasePath });
      current.open();
      try {
        current.assertCurrentSchema();
        const reader = new ConfigService({ sqliteDatabase: current });
        try {
          expect((await reader.getConfig()).features?.productMode).toEqual(productMode);
        } finally {
          reader.dispose();
        }
      } finally {
        current.close();
      }
    }
  }
);

it('retains a verified schema 36 snapshot before schema 40 writes, retries after interruption and rehearses safe rollback', async () => {
  vi.stubEnv('VERITAS_STORAGE', 'sqlite');
  const path = databaseFile(root);
  const retainedTasks = join(root, 'offline-tasks');
  const active = taskFixture(root);
  const archived = taskFixture(root, true);
  const previous = new SqliteDatabase({ databasePath: path, migrations: PRE_V7 });
  const upgrade = new SqliteDatabase({ databasePath: path, applyMigrations: false });
  const current = new SqliteStorageProvider({ database: { databasePath: path } });
  const tokenHash = createHash('sha256').update('Synthetic pre-upgrade API token').digest('hex');
  const inviteHash = createHash('sha256').update('Synthetic pre-upgrade invitation').digest('hex');
  const copies = () =>
    readdirSync(dirname(path)).filter((name) => name.startsWith(`${basename(path)}.before-v40-`));
  let snapshot: string | undefined;
  try {
    previous.open();
    previous.assertCurrentSchema();
    const identities = new SqliteIdentityRepository(previous);
    const { membership: owner, workspace } = identities.ensureLocalOwner({
      displayName: 'Existing operator',
    });
    const invitation = {
      workspaceId: 'local',
      invitedBy: 'local-user',
      role: 'reviewer' as const,
      expiresAt: '2099-01-01T00:00:00.000Z',
    };
    identities.createInvitation({ ...invitation, tokenHash: inviteHash });
    identities.createInvitation({ ...invitation, tokenHash: 'synthetic-accepted-invitation' });
    const { membership: reviewer } = identities.acceptInvitation({
      tokenHash: 'synthetic-accepted-invitation',
      displayName: 'Existing reviewer',
    });
    const tokens = new SqliteApiTokenRepository(previous);
    const token = tokens.create({
      workspaceId: 'local',
      createdBy: 'local-user',
      name: 'Existing token',
      tokenPrefix: 'fixture',
      tokenHash,
      scopes: ['task:read'],
    });
    const tasks = new SqliteTaskRepository(previous);
    await tasks.create(active);
    await tasks.create(archived);
    expect(await tasks.archive(archived.id)).toBe(true);
    const config = new ConfigService({ sqliteDatabase: previous });
    await config.saveConfig(personalConfig());
    const before = await readPersonalConfig(config, active);
    expect(identities.getMembership('local', 'local-user')).toEqual(owner);
    expect(identities.getMembership('local', reviewer.userId)).toEqual(reviewer);
    expect(await tasks.findById(active.id)).toMatchObject(active);
    expect(await tasks.findArchivedById(archived.id)).toMatchObject(archived);
    expect(() => assertPersonalStartup()).not.toThrow();
    expect(copies()).toEqual([]);
    previous.close();
    cpSync(join(root, 'tasks'), retainedTasks, { recursive: true });

    const db = upgrade.open();
    const exec = db.exec.bind(db);
    // A real SQLite transaction prevents VACUUM INTO and must block migration.
    exec('BEGIN');
    expect(() => upgrade.runMigrations()).toThrow(/transaction/);
    exec('ROLLBACK');
    expect(copies()).toHaveLength(1);
    expect(readdirSync(join(dirname(path), copies()[0]))).not.toContain('snapshot.sqlite');
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 36 });

    // Run the actual v40 SQL and interrupt immediately before it can commit.
    let inSchema40 = false;
    const interrupt = vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === SCHEMA_40.up) {
        const published = copies()
          .map((name) => join(dirname(path), name, 'snapshot.sqlite'))
          .filter(existsSync);
        expect(published).toHaveLength(1);
        snapshot = published[0];
        if (process.platform !== 'win32') expect(statSync(dirname(snapshot)).mode & 0o077).toBe(0);
        const backup = new DatabaseSync(snapshot, { readOnly: true });
        try {
          expect(backup.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
          expect(backup.prepare('PRAGMA user_version').get()).toEqual({ user_version: 36 });
          expect(backup.prepare('SELECT id FROM tasks ORDER BY id').all()).toEqual([
            { id: active.id },
            { id: archived.id },
          ]);
          expect(backup.prepare('SELECT id FROM api_tokens').get()).toEqual({ id: token.id });
        } finally {
          backup.close();
        }
        inSchema40 = true;
      }
      if (inSchema40 && sql === 'COMMIT;') throw new Error('Interrupted before schema 40 commit');
      exec(sql);
    });
    try {
      expect(() => upgrade.runMigrations()).toThrow(
        expect.objectContaining({
          cause: expect.objectContaining({ message: 'Interrupted before schema 40 commit' }),
        })
      );
      expect(snapshot).toBeDefined();
      expect(
        db.prepare('SELECT version FROM schema_migrations WHERE version=40').get()
      ).toBeUndefined();
      expect(
        db.prepare("SELECT name FROM sqlite_schema WHERE name='user_password_credentials'").get()
      ).toBeUndefined();
    } finally {
      interrupt.mockRestore();
      upgrade.close();
    }

    await current.initialize();
    const v7 = current.getDatabase();
    v7.assertCurrentSchema();
    expect(v7.getConnection().prepare('PRAGMA user_version').get()).toEqual({ user_version: 40 });
    expect(await current.tasks.findById(active.id)).toMatchObject(active);
    expect(await current.tasks.findArchivedById(archived.id)).toMatchObject(archived);
    expectAttachment(root, active);
    expectAttachment(root, archived, true);
    expect(await readPersonalConfig(new ConfigService({ sqliteDatabase: v7 }), active)).toEqual(
      before
    );
    const after = new SqliteIdentityRepository(v7);
    expect(after.getWorkspace('local')).toEqual(workspace);
    expect(after.getMembership('local', 'local-user')).toEqual(owner);
    expect(after.getMembership('local', reviewer.userId)).toEqual(reviewer);
    expect(
      v7.getConnection().prepare('SELECT 1 FROM user_password_credentials').get()
    ).toBeUndefined();
    expect(v7.getConnection().prepare('SELECT 1 FROM browser_sessions').get()).toBeUndefined();
    expect(
      envSchema.parse({ VERITAS_ADMIN_KEY: 'fixture-admin-placeholder' })
        .VERITAS_BROWSER_PASSWORD_ENABLED
    ).toBeUndefined();
    expect(
      envSchema.safeParse({
        VERITAS_ADMIN_KEY: 'fixture-admin-placeholder',
        VERITAS_BROWSER_PASSWORD_ENABLED: 'true',
      }).success
    ).toBe(false);
    expect(() => recoverSnapshot(path, root, retainedTasks)).toThrow('writers stopped');
    expect(new SqliteApiTokenRepository(v7).revoke(token.id, 'local-user')?.revokedAt).toBeTruthy();
    expect(after.getInvitationByTokenHash(inviteHash)?.revokedAt).toBeNull();
    const oldInvitation = requireValue(after.getInvitationByTokenHash(inviteHash));
    expect(after.revokeInvitation(oldInvitation.id)?.revokedAt).toBeTruthy();
    await current.shutdown();
    expect(getActiveSqliteConnectionCount(path)).toBe(0);

    expect(() => new SqliteDatabase({ databasePath: requireValue(snapshot) }).open()).toThrow(
      'Unreconciled recovery copy'
    );
    const original = readFileSync(requireValue(snapshot));
    const upgraded = readFileSync(path);
    const recoveredPath = recoverSnapshot(requireValue(snapshot), root, retainedTasks);
    const rollback = new SqliteDatabase({ databasePath: recoveredPath, migrations: PRE_V7 });
    try {
      const restored = rollback.open();
      rollback.assertCurrentSchema();
      expect(restored.prepare('PRAGMA user_version').get()).toEqual({ user_version: 36 });
      const recoveredTasks = new SqliteTaskRepository(rollback);
      expect(await recoveredTasks.findById(active.id)).toMatchObject(active);
      expect(await recoveredTasks.findArchivedById(archived.id)).toMatchObject(archived);
      expectAttachment(dirname(recoveredPath), active);
      expectAttachment(dirname(recoveredPath), archived, true);
      const recoveredIdentities = new SqliteIdentityRepository(rollback);
      expect(recoveredIdentities.getMembership('local', 'local-user')).toMatchObject({
        role: 'owner',
        status: 'removed',
      });
      expect(recoveredIdentities.getMembership('local', reviewer.userId)).toMatchObject({
        role: 'reviewer',
        status: 'removed',
      });
      expect(recoveredIdentities.getInvitationByTokenHash(inviteHash)).toBeNull();
      expect(new SqliteApiTokenRepository(rollback).getForAuthByHash(tokenHash)).toBeNull();
      expect(restored.prepare('SELECT 1 FROM app_config_documents').get()).toBeUndefined();
      expect(
        JSON.parse(readFileSync(join(dirname(recoveredPath), 'recovery.json'), 'utf8'))
      ).toMatchObject({
        activated: false,
        access: 'disabled',
        requiresEnrollment: true,
        attachments: { copied: 2 },
      });
    } finally {
      rollback.close();
    }
    expect(readFileSync(requireValue(snapshot))).toEqual(original);
    expect(readFileSync(path)).toEqual(upgraded);
  } finally {
    previous.close();
    upgrade.close();
    await current.shutdown();
  }
});

it('keeps explicit team provisioning separate from an existing v40 personal install and sanitizes its offline review', async () => {
  vi.stubEnv('VERITAS_STORAGE', 'sqlite');
  const personalPath = databaseFile(root);
  const task = taskFixture(root);
  const personal = new SqliteDatabase({ databasePath: personalPath });
  try {
    personal.open();
    await new SqliteTaskRepository(personal).create(task);
  } finally {
    personal.close();
  }
  const existing = readFileSync(personalPath);
  const plan = {
    parent: root,
    server: 'https://rehearsal.example.test',
    name: 'Independent team',
    owner: 'team-owner',
    login: 'operator',
  };
  const review = await provisionTeam(plan);
  expect(review.state).toBe('new');
  expect(existsSync(review.root)).toBe(false);
  const password = randomBytes(24).toString('hex');
  const result = await provisionTeam(plan, {
    confirmation: requireValue(review.confirmation),
    password,
  });
  expect(result.state).toBe('created');
  expect(readFileSync(personalPath)).toEqual(existing);
  expect(() => assertPersonalStartup()).not.toThrow();
  expectAttachment(root, task);

  const teamPath = databaseFile(result.root);
  vi.stubEnv('VERITAS_SQLITE_PATH', teamPath);
  expect(() => assertPersonalStartup()).toThrow('Leave this store offline');
  const team = new SqliteDatabase({ databasePath: teamPath });
  let cookie: string;
  try {
    const db = team.open();
    team.assertCurrentSchema();
    expect(db.prepare('SELECT id FROM users').all()).toEqual([{ id: plan.owner }]);
    expect(await new SqliteTaskRepository(team).findAll()).toEqual([]);
    expect(existsSync(join(result.root, 'tasks'))).toBe(false);
    const membership = new SqliteIdentityRepository(team).getMembership('local', plan.owner);
    expect(membership).toMatchObject({ status: 'active', role: 'owner' });
    const sessions = new BrowserSessions(team, 'local');
    const session = await sessions.login(plan.login, password);
    expect(session).toBeTruthy();
    cookie = requireValue(session).token;
    expect(sessions.resolve(cookie)).toBeTruthy();
  } finally {
    team.close();
  }
  const snapshot = new SqliteDatabase({
    databasePath: teamPath,
    applyMigrations: false,
    offlineOperator: true,
  });
  let backup: string;
  try {
    snapshot.open();
    backup = snapshot.retainOperatorBackup();
  } finally {
    snapshot.close();
  }
  try {
    team.open();
    const sessions = new BrowserSessions(team, 'local');
    sessions.revoke(plan.owner, plan.owner);
    expect(sessions.resolve(cookie)).toBeNull();
  } finally {
    team.close();
  }
  const recoveredPath = recoverSnapshot(backup, root);
  vi.stubEnv('VERITAS_SQLITE_PATH', recoveredPath);
  expect(() => assertPersonalStartup()).toThrow('Leave this store offline');
  const recovered = new SqliteDatabase({ databasePath: recoveredPath });
  try {
    const db = recovered.open();
    recovered.assertCurrentSchema();
    const sessions = new BrowserSessions(recovered, 'local');
    expect(sessions.resolve(cookie)).toBeNull();
    expect(await sessions.login(plan.login, password)).toBeNull();
    expect(db.prepare('SELECT 1 FROM user_password_credentials').get()).toBeUndefined();
    expect(
      new SqliteIdentityRepository(recovered).getMembership('local', plan.owner)
    ).toMatchObject({ status: 'removed', role: 'owner' });
  } finally {
    recovered.close();
  }
  expect(() => recoverSnapshot(backup, root, undefined, 'prepare-owner-setup')).toThrow(
    'no active installation owner'
  );
  expect(readFileSync(personalPath)).toEqual(existing);
});
