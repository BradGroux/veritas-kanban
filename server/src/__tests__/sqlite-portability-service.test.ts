import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import matter from '../utils/frontmatter.js';
import yaml from 'yaml';
import { SqlitePortabilityService } from '../services/sqlite-portability-service.js';
import { SqliteDatabase } from '../storage/sqlite/database.js';
import { SqliteTaskRepository } from '../storage/sqlite/task-repository.js';
import { SqliteSettingsRepository } from '../storage/sqlite/settings-repository.js';
import { createDefaultConfig, normalizeAppConfig } from '../services/config-service.js';
import { listDataLifecyclePolicies } from '../services/data-lifecycle-policy.js';
import type { Task } from '@veritas-kanban/shared';
import type { WorkflowDefinition, WorkflowRun } from '../types/workflow.js';
import { WorkProductService } from '../services/work-product-service.js';
import { SqliteWorkProductArtifactRepository } from '../storage/sqlite/work-product-artifact-repository.js';

describe('SqlitePortabilityService', () => {
  let testRoot: string;

  beforeEach(async () => {
    testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'veritas-sqlite-portability-'));
  });

  afterEach(async () => {
    await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('keeps installation settings out of exports and ignores them in older bundles', async () => {
    const service = new SqlitePortabilityService();
    const sqlitePath = path.join(testRoot, 'settings.db');
    const bundleDir = path.join(testRoot, 'settings-export');
    const source = new SqliteDatabase({ databasePath: sqlitePath });
    const repo = { name: 'project', path: testRoot, defaultBranch: 'main' };
    const archived = JSON.stringify({
      repos: [
        { ...repo, devServer: { command: 'archived-command' } },
        { ...repo, path: 'https://example.invalid/project' },
      ],
      agents: [{ args: ['archived-key'] }],
      features: { webhook: 'archived-hook' },
      coolify: { token: 'archived-token' },
    });
    try {
      source
        .open()
        .prepare("INSERT INTO app_config_documents VALUES ('app_config',?,'2026','2026')")
        .run(archived);
    } finally {
      source.close();
    }
    await service.exportSqliteBackup({ sqlitePath, outputDir: bundleDir });
    const file = path.join(bundleDir, 'data/sqlite/app_config_documents.json');
    const rows = JSON.parse(await fs.readFile(file, 'utf8'));
    const expected = {
      repos: [repo],
      agents: [],
      defaultAgent: createDefaultConfig().defaultAgent,
    };
    expect(JSON.parse(rows[0].document_json)).toEqual(expected);
    expect(
      JSON.parse(await fs.readFile(path.join(bundleDir, 'settings/config.json'), 'utf8'))
    ).toEqual(expected);
    rows[0].document_json = archived;
    await fs.writeFile(file, JSON.stringify(rows));
    const target = path.join(testRoot, 'target.db');
    const sink = new SqliteDatabase({ databasePath: target });
    await service.importSqliteBackup({ sqlitePath: target, bundleDir });
    const readSettings = () =>
      JSON.parse(
        String(
          sink
            .open()
            .prepare("SELECT document_json FROM app_config_documents WHERE key='app_config'")
            .get()?.document_json
        )
      );
    const current = { features: { webhook: 'current-hook' } };
    try {
      expect(readSettings()).toEqual(expected);
      sink
        .getConnection()
        .prepare('UPDATE app_config_documents SET document_json=?')
        .run(JSON.stringify(current));
    } finally {
      sink.close();
    }
    const report = await service.importSqliteBackup({
      sqlitePath: target,
      bundleDir,
      replaceExisting: true,
    });
    expect(report.counts.find((c) => c.entity === 'table.app_config_documents')).toMatchObject({
      written: 0,
      skipped: 1,
    });
    try {
      expect(readSettings()).toEqual(current);
    } finally {
      sink.close();
    }
  });

  it('detaches team access and pauses schedules even for older bundles', async () => {
    const service = new SqlitePortabilityService();
    const sqlitePath = path.join(testRoot, 'team.db');
    const source = new SqliteDatabase({ databasePath: sqlitePath });
    try {
      source.open().exec(`
        INSERT INTO users(id,display_name) VALUES ('member','Member');
        INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES ('local','member','admin');
        INSERT INTO scheduled_deliverables(id,name,description,schedule,schedule_description,tags_json,deliverable_json,created_at)
        VALUES ('schedule','Example','Fixture','daily','daily','[]','{"enabled":true}','2026');
      `);
    } finally {
      source.close();
    }
    const bundleDir = path.join(testRoot, 'team');
    await service.exportSqliteBackup({ sqlitePath, outputDir: bundleDir });
    for (const table of ['users', 'workspace_memberships', 'scheduled_deliverables']) {
      const file = path.join(bundleDir, 'data/sqlite', table + '.json');
      const rows = JSON.parse(await fs.readFile(file, 'utf8'));
      for (const row of rows) {
        if (row.id === 'member' || row.user_id === 'member') {
          expect(row.disabled_at).toBeTruthy();
          row.disabled_at = null;
          if (row.user_id) row.status = 'active';
        } else if (row.id === 'schedule') {
          expect(row.enabled).toBe(0);
          expect(JSON.parse(row.deliverable_json).enabled).toBe(false);
          row.enabled = 1;
          row.deliverable_json = '{"enabled":true}';
        }
      }
      await fs.writeFile(file, JSON.stringify(rows));
    }
    const target = path.join(testRoot, 'fresh.db');
    await service.importSqliteBackup({ sqlitePath: target, bundleDir });
    const sink = new SqliteDatabase({ databasePath: target });
    try {
      const db = sink.open();
      expect(
        db.prepare("SELECT disabled_at FROM users WHERE id='member'").get()?.disabled_at
      ).toBeTruthy();
      expect(
        db.prepare("SELECT status FROM workspace_memberships WHERE user_id='member'").get()?.status
      ).toBe('removed');
      expect(
        db
          .prepare(
            "SELECT enabled,json_extract(deliverable_json,'$.enabled') AS document FROM scheduled_deliverables"
          )
          .get()
      ).toMatchObject({ enabled: 0, document: 0 });
    } finally {
      sink.close();
    }
  });

  it('refuses to reinstate a deleted owner membership even on replacement', async () => {
    const service = new SqlitePortabilityService();
    const sqlitePath = path.join(testRoot, 'original.db');
    const bundleDir = path.join(testRoot, 'bundle');
    createExportSource(sqlitePath);
    await service.exportSqliteBackup({ sqlitePath, outputDir: bundleDir });
    const target = new SqliteDatabase({ databasePath: sqlitePath });
    try {
      target.open().exec('DELETE FROM workspace_memberships');
    } finally {
      target.close();
    }
    await expect(
      service.importSqliteBackup({ sqlitePath, bundleDir, replaceExisting: true })
    ).rejects.toThrow(/workspace_memberships/);
    try {
      expect(target.open().prepare('SELECT 1 FROM workspace_memberships').get()).toBeUndefined();
    } finally {
      target.close();
    }
  });

  it('strips live external identities and invitations on export and legacy import', async () => {
    const service = new SqlitePortabilityService();
    const sqlitePath = path.join(testRoot, 'source.db');
    const bundleDir = path.join(testRoot, 'bundle');
    const source = new SqliteDatabase({ databasePath: sqlitePath });
    try {
      source.open().exec(`UPDATE users SET auth_subject='example-provider';
      INSERT INTO user_password_credentials VALUES ('local-user','sample','dummy',1,1);
      INSERT INTO browser_sessions VALUES ('sample',lower(hex(randomblob(32))),'local-user','local',1,1,1,1,2,3,NULL,NULL);
      INSERT INTO workspace_invitations (id,workspace_id,role,token_hash,invited_by,created_at,expires_at) VALUES ('sample','local','member','old-hash','local-user','2026-01-01','2099-01-01')`);
    } finally {
      source.close();
    }
    await service.exportSqliteBackup({ sqlitePath, outputDir: bundleDir });
    const manifest = JSON.parse(await fs.readFile(path.join(bundleDir, 'manifest.json'), 'utf8'));
    expect(manifest.completeness.kind).toBe('partial');
    expect(manifest.completeness.excludedTables).toContain('api_tokens');
    for (const table of ['browser_sessions', 'user_password_credentials']) {
      expect(manifest.completeness.excludedTables).toContain(table);
      const file = path.join(bundleDir, 'data/sqlite', table + '.json');
      expect(await exists(file)).toBe(false);
      await fs.writeFile(file, '[]');
      await expect(
        service.importSqliteBackup({ sqlitePath: path.join(testRoot, 'injected.db'), bundleDir })
      ).rejects.toThrow(/unexpected SQLite bundle table file/i);
      await fs.unlink(file);
    }
    for (const table of ['users', 'workspace_invitations']) {
      const file = path.join(bundleDir, 'data/sqlite', table + '.json');
      const rows = JSON.parse(await fs.readFile(file, 'utf8'));
      if (table === 'users') {
        expect(rows[0].auth_subject).toBeNull();
        rows[0].auth_subject = 'example-provider';
      } else {
        expect(rows[0].token_hash).not.toBe('old-hash');
        expect(rows[0].revoked_at).toBeTruthy();
        rows[0].token_hash = 'old-hash';
        rows[0].revoked_at = null;
      }
      await fs.writeFile(file, JSON.stringify(rows));
    }
    const target = path.join(testRoot, 'target.db');
    await service.importSqliteBackup({ sqlitePath: target, bundleDir });
    const sink = new SqliteDatabase({ databasePath: target, readOnly: true });
    try {
      const db = sink.open();
      expect(db.prepare('SELECT auth_subject FROM users').get()?.auth_subject).toBeNull();
      expect(
        db.prepare('SELECT revoked_at FROM workspace_invitations').get()?.revoked_at
      ).toBeTruthy();
    } finally {
      sink.close();
    }
  });

  it('dry-runs malformed legacy data, then migrates files into SQLite with a backup', async () => {
    const sourceRoot = path.join(testRoot, 'project');
    const runtimeDir = path.join(sourceRoot, '.veritas-kanban');
    const activeDir = path.join(sourceRoot, 'tasks', 'active');
    const archiveDir = path.join(sourceRoot, 'tasks', 'archive');
    const backlogDir = path.join(sourceRoot, 'tasks', 'backlog');
    const now = '2026-05-31T12:00:00.000Z';
    const taskId = 'task_20260531_alpha1';

    await fs.mkdir(activeDir, { recursive: true });
    await fs.mkdir(archiveDir, { recursive: true });
    await fs.mkdir(backlogDir, { recursive: true });
    await fs.mkdir(runtimeDir, { recursive: true });

    await writeTask(activeDir, {
      id: taskId,
      title: 'Migrate active task',
      description: 'Preserve comments, subtasks, and dependencies.',
      type: 'feature',
      status: 'todo',
      priority: 'high',
      created: now,
      updated: now,
      comments: [{ id: 'comment_1', author: 'brad', text: 'keep me', timestamp: now }],
      subtasks: [{ id: 'sub_1', title: 'check parity', completed: false, created: now }],
      dependencies: { depends_on: ['task_20260531_beta2'] },
    });
    await writeTask(archiveDir, {
      id: 'task_20260531_arch1',
      title: 'Archived task',
      description: 'Archived body',
      type: 'task',
      status: 'done',
      priority: 'medium',
      created: now,
      updated: now,
    });
    await writeTask(backlogDir, {
      id: 'task_20260531_back1',
      title: 'Backlog task',
      description: 'Backlog body',
      type: 'task',
      status: 'todo',
      priority: 'low',
      created: now,
      updated: now,
    });
    await fs.writeFile(
      path.join(activeDir, 'not-a-task.md'),
      matter.stringify('bad', { id: 'bad', title: 'Bad task' }),
      'utf-8'
    );

    await fs.writeFile(
      path.join(runtimeDir, 'config.json'),
      JSON.stringify({
        repos: [{ name: 'veritas', path: sourceRoot, defaultBranch: 'main' }],
        agents: [],
        defaultAgent: 'codex',
        features: { telemetry: { enabled: true, retentionDays: 14, enableTraces: true } },
      }),
      'utf-8'
    );

    await fs.mkdir(path.join(runtimeDir, 'templates'), { recursive: true });
    await fs.writeFile(
      path.join(runtimeDir, 'templates', 'launch.md'),
      matter.stringify('', {
        id: 'template_launch',
        name: 'Launch template',
        version: 1,
        taskDefaults: { type: 'feature', priority: 'high' },
        created: now,
        updated: now,
      }),
      'utf-8'
    );

    await fs.mkdir(path.join(runtimeDir, 'prompt-templates'), { recursive: true });
    await fs.mkdir(path.join(runtimeDir, 'prompt-versions'), { recursive: true });
    await fs.mkdir(path.join(runtimeDir, 'prompt-usage'), { recursive: true });
    await fs.writeFile(
      path.join(runtimeDir, 'prompt-templates', 'triage.md'),
      matter.stringify('', {
        id: 'prompt_triage',
        name: 'Triage',
        category: 'planning',
        content: 'Review {{task}}',
        variables: ['task'],
        currentVersionId: 'prompt_triage_v1',
        created: now,
        updated: now,
      }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(runtimeDir, 'prompt-versions', 'triage_v1.md'),
      matter.stringify('', {
        id: 'prompt_triage_v1',
        templateId: 'prompt_triage',
        versionNumber: 1,
        content: 'Review {{task}}',
        changelog: 'Initial',
        createdAt: now,
      }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(runtimeDir, 'prompt-usage', 'usage_1.json'),
      JSON.stringify({
        id: 'usage_1',
        templateId: 'prompt_triage',
        usedAt: now,
        usedBy: 'codex',
        model: 'gpt-5',
      }),
      'utf-8'
    );

    await fs.writeFile(
      path.join(runtimeDir, 'activity.json'),
      JSON.stringify([
        {
          id: 'activity_1',
          type: 'task_created',
          taskId,
          taskTitle: 'Migrate active task',
          timestamp: now,
        },
      ]),
      'utf-8'
    );
    await fs.writeFile(
      path.join(runtimeDir, 'status-history.json'),
      JSON.stringify([
        {
          id: 'status_1',
          timestamp: now,
          previousStatus: 'idle',
          newStatus: 'working',
          taskId,
        },
      ]),
      'utf-8'
    );

    await fs.mkdir(path.join(runtimeDir, 'telemetry'), { recursive: true });
    await fs.writeFile(
      path.join(runtimeDir, 'telemetry', 'events-2026-05-31.ndjson'),
      `${JSON.stringify({
        id: 'evt_1',
        type: 'task.created',
        taskId,
        timestamp: now,
        project: 'v5',
      })}\n{bad json}\n`,
      'utf-8'
    );

    const workflow: WorkflowDefinition = {
      id: 'migration-check',
      name: 'Migration Check',
      version: 1,
      description: 'Check migration',
      agents: [{ id: 'codex', name: 'Codex', role: 'engineer', description: 'Builds' }],
      steps: [{ id: 'inspect', name: 'Inspect', type: 'agent', agent: 'codex' }],
    };
    await fs.mkdir(path.join(runtimeDir, 'workflows'), { recursive: true });
    await fs.writeFile(
      path.join(runtimeDir, 'workflows', 'migration-check.yml'),
      yaml.stringify(workflow),
      'utf-8'
    );

    const run: WorkflowRun = {
      id: 'run_1780000000000_abcdef',
      workflowId: workflow.id,
      workflowVersion: 1,
      taskId,
      status: 'completed',
      context: {},
      startedAt: now,
      completedAt: now,
      steps: [{ stepId: 'inspect', status: 'completed', retries: 0 }],
    };
    await fs.mkdir(path.join(runtimeDir, 'workflow-runs', run.id), { recursive: true });
    await fs.writeFile(
      path.join(runtimeDir, 'workflow-runs', run.id, 'run.json'),
      JSON.stringify(run, null, 2),
      'utf-8'
    );

    const chatsDir = path.join(runtimeDir, 'chats');
    await fs.mkdir(path.join(chatsDir, 'sessions'), { recursive: true });
    await fs.mkdir(path.join(chatsDir, 'squad'), { recursive: true });
    await fs.writeFile(
      path.join(chatsDir, `task_${taskId}.md`),
      matter.stringify(`**msg_1** | user | ${now}\n\nShip this safely.`, {
        id: `task_${taskId}`,
        taskId,
        title: 'Task chat',
        agent: 'codex',
        mode: 'ask',
        created: now,
        updated: now,
      }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(chatsDir, 'squad', '2026-05-31.md'),
      `# Squad Chat - 2026-05-31\n\n## codex | squad_1 | ${now} [agent.started] [model:gpt-5] [migration]\n\nMigration started.\n\n---\n`,
      'utf-8'
    );

    const service = new SqlitePortabilityService();
    const sqlitePath = path.join(testRoot, 'migration.db');
    const journalPath = path.join(runtimeDir, 'sqlite-migration-journal.json');
    const dryRun = await service.migrateFilesToSqlite({ sourceRoot, sqlitePath, dryRun: true });

    expect(dryRun.dryRun).toBe(true);
    expect(await exists(sqlitePath)).toBe(false);
    expect(dryRun.counts.find((count) => count.entity === 'tasks.active')?.scanned).toBe(1);
    expect(dryRun.warnings.some((warning) => warning.entity === 'tasks.active')).toBe(true);
    expect(dryRun.warnings.some((warning) => warning.entity === 'telemetry')).toBe(true);

    const report = await service.migrateFilesToSqlite({ sourceRoot, sqlitePath, journalPath });
    expect(report.backupPath).toBeTruthy();
    expect(await exists(path.join(report.backupPath!, 'backup-manifest.json'))).toBe(true);
    expect(
      await exists(
        path.join(report.backupPath!, '.veritas-kanban', 'sqlite-migration-journal.json')
      )
    ).toBe(false);
    const journal = await service.readMigrationJournal(journalPath);
    expect(journal?.status).toBe('completed');
    expect(journal?.backupPath).toBe(report.backupPath);
    expect(journal?.completedStages).toEqual(
      expect.arrayContaining(['scan-source', 'create-backup', 'open-sqlite', 'write-sqlite'])
    );
    expect(journal?.counts.find((count) => count.entity === 'tasks.active')?.written).toBe(1);

    const recovery = await service.getMigrationRecoveryState({
      sourceRoot,
      sqlitePath,
      journalPath,
    });
    expect(recovery.safeMode).toBe('normal');
    expect(recovery.canRestoreBackup).toBe(true);
    expect(recovery.canOpenSourceFiles).toBe(true);
    expect(recovery.canOpenSqlite).toBe(true);

    const database = new SqliteDatabase({ databasePath: sqlitePath });
    database.open();
    try {
      const tasks = new SqliteTaskRepository(database);
      const active = await tasks.findById(taskId);
      expect(active?.comments?.[0]?.text).toBe('keep me');
      expect(active?.subtasks?.[0]?.title).toBe('check parity');
      expect(active?.dependencies?.depends_on).toEqual(['task_20260531_beta2']);
      expect((await tasks.listArchived()).map((task) => task.id)).toContain('task_20260531_arch1');
      expect((await tasks.listBacklog()).map((task) => task.id)).toContain('task_20260531_back1');

      const settings = await new SqliteSettingsRepository(database, {
        defaultConfig: createDefaultConfig(),
        normalizeConfig: normalizeAppConfig,
      }).getConfig();
      expect(settings.repos[0]?.name).toBe('veritas');

      expect(rowCount(database, 'task_templates')).toBe(1);
      expect(rowCount(database, 'prompt_templates')).toBe(1);
      expect(rowCount(database, 'telemetry_events')).toBe(1);
      expect(rowCount(database, 'workflow_definitions')).toBe(1);
      expect(rowCount(database, 'workflow_runs')).toBe(1);
      expect(rowCount(database, 'chat_sessions')).toBe(1);
      expect(rowCount(database, 'chat_messages')).toBe(1);
      expect(rowCount(database, 'squad_messages')).toBe(1);
    } finally {
      database.close();
    }
  });

  it('records failed migration recovery state and supports rerun to a fresh database', async () => {
    const service = new SqlitePortabilityService();
    const { sourceRoot, taskId, runtimeDir } = await createMinimalLegacyProject(
      testRoot,
      'failed',
      'task_20260531_fail1'
    );
    const sqlitePath = path.join(testRoot, 'corrupt.db');
    const journalPath = path.join(runtimeDir, 'sqlite-migration-journal.json');
    await fs.writeFile(sqlitePath, 'not a sqlite database', 'utf-8');

    await expect(
      service.migrateFilesToSqlite({ sourceRoot, sqlitePath, journalPath })
    ).rejects.toThrow();

    const journal = await service.readMigrationJournal(journalPath);
    expect(journal?.status).toBe('failed');
    expect(journal?.failure?.stage).toBe('open-sqlite');
    expect(journal?.completedStages).not.toContain('open-sqlite');
    expect(journal?.backupPath).toBeTruthy();
    expect(journal?.recovery.safeMode).toBe('file-readonly');
    expect(await exists(path.join(sourceRoot, 'tasks', 'active'))).toBe(true);
    expect(
      await exists(
        path.join(journal!.backupPath!, '.veritas-kanban', 'sqlite-migration-journal.json')
      )
    ).toBe(false);

    const recovery = await service.getMigrationRecoveryState({
      sourceRoot,
      sqlitePath,
      journalPath,
    });
    expect(recovery.canOpenSourceFiles).toBe(true);
    expect(recovery.canOpenSqlite).toBe(false);
    expect(recovery.canRestoreBackup).toBe(true);
    expect(recovery.nextActions.join(' ')).toContain('file storage');

    const rerunPath = path.join(testRoot, 'rerun.db');
    await service.migrateFilesToSqlite({ sourceRoot, sqlitePath: rerunPath });
    const rerunDb = new SqliteDatabase({ databasePath: rerunPath });
    rerunDb.open();
    try {
      const task = await new SqliteTaskRepository(rerunDb).findById(taskId);
      expect(task?.title).toBe('Minimal failed task');
    } finally {
      rerunDb.close();
    }
  });

  it('keeps current installation settings when restoring a historical file backup', async () => {
    const service = new SqlitePortabilityService();
    const { sourceRoot, runtimeDir } = await createMinimalLegacyProject(
      testRoot,
      'settings',
      'task_settings'
    );
    const { backupPath } = await service.migrateFilesToSqlite({
      sourceRoot,
      sqlitePath: path.join(testRoot, 'settings.db'),
    });
    assert(backupPath);
    const manifestPath = path.join(backupPath, 'backup-manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    expect(manifest.excludedInstallationSettings).toEqual([
      '.veritas-kanban/config.json',
      '.veritas-kanban/security.json',
    ]);
    delete manifest.excludedInstallationSettings;
    delete manifest.hashes;
    for (const name of ['config.json', 'security.json']) {
      const file = path.join(backupPath, '.veritas-kanban', name);
      expect(await exists(file)).toBe(false);
      await fs.writeFile(file, 'archived');
      manifest.included.push(path.join(runtimeDir, name));
      await fs.writeFile(path.join(runtimeDir, name), 'current');
    }
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await service.restorePreMigrationBackup({
      backupPath,
      targetRoot: sourceRoot,
      replaceExisting: true,
    });
    const empty = path.join(testRoot, 'clean');
    await fs.mkdir(empty);
    await service.restorePreMigrationBackup({ backupPath, targetRoot: empty });
    for (const name of ['config.json', 'security.json']) {
      expect(await fs.readFile(path.join(runtimeDir, name), 'utf8')).toBe('current');
      expect(await exists(path.join(empty, '.veritas-kanban', name))).toBe(false);
    }
  });

  it('restores a pre-migration backup over the file tree and records restored recovery state', async () => {
    const service = new SqlitePortabilityService();
    const { sourceRoot, activeDir, runtimeDir, taskId } = await createMinimalLegacyProject(
      testRoot,
      'restore',
      'task_20260531_restore1'
    );
    const sqlitePath = path.join(runtimeDir, 'veritas.db');
    const journalPath = path.join(runtimeDir, 'sqlite-migration-journal.json');
    const preferencesPath = path.join(runtimeDir, 'preferences.json');
    const securityFile = path.join(runtimeDir, 'security.json');
    await fs.writeFile(securityFile, 'old');
    const originalPreferences = await fs.readFile(preferencesPath);
    const report = await service.migrateFilesToSqlite({ sourceRoot, sqlitePath, journalPath });
    const backupPath = report.backupPath;
    assert(backupPath, 'Migration must create a backup');
    expect(path.dirname(backupPath)).toBe(path.join(runtimeDir, 'backups'));
    const backupManifest = await fs.readFile(path.join(backupPath, 'backup-manifest.json'));
    const databaseDigest = createHash('sha256')
      .update(await fs.readFile(sqlitePath))
      .digest('hex');
    await fs.writeFile(securityFile, 'current');
    expect(await exists(path.join(backupPath, '.veritas-kanban', 'security.json'))).toBe(false);
    const displacedPreferences = JSON.stringify({ repos: [], agents: [], defaultAgent: 'custom' });
    await fs.writeFile(preferencesPath, displacedPreferences);

    await writeTask(activeDir, {
      id: taskId,
      title: 'Mutated task',
      description: 'This should be replaced by the backup.',
      type: 'feature',
      status: 'todo',
      priority: 'high',
      created: '2026-05-31T12:00:00.000Z',
      updated: '2026-05-31T13:00:00.000Z',
    });

    await expect(
      service.restorePreMigrationBackup({ backupPath, targetRoot: sourceRoot })
    ).rejects.toThrow(/replaceExisting=true/);

    const journalAlias = path.join(runtimeDir, 'restore-journal-link.json');
    await fs.symlink(journalPath, journalAlias);
    const replaceOptions = {
      backupPath,
      targetRoot: sourceRoot,
      journalPath: journalAlias,
      replaceExisting: true,
    };
    const dryRun = await service.restorePreMigrationBackup({ ...replaceOptions, dryRun: true });
    expect(await fs.readFile(preferencesPath, 'utf8')).toBe(displacedPreferences);
    expect((await service.readMigrationJournal(journalPath))?.status).toBe('completed');

    const restore = await service.restorePreMigrationBackup(replaceOptions);
    expect((await fs.lstat(journalAlias)).isSymbolicLink()).toBe(true);
    expect((await service.readMigrationJournal(journalPath))?.status).toBe('restored');
    expect(await fs.readFile(securityFile, 'utf8')).toBe('current');
    expect(restore.filesRestored).toBe(2);
    expect(restore.filesRestored).toBe(dryRun.filesRestored);
    expect(restore.restoredPaths).toEqual(dryRun.restoredPaths);
    expect(restore.warnings).toEqual([]);
    expect(await fs.readFile(preferencesPath)).toEqual(originalPreferences);
    expect(await fs.readFile(path.join(backupPath, '.veritas-kanban', 'preferences.json'))).toEqual(
      originalPreferences
    );
    expect(await fs.readFile(path.join(backupPath, 'backup-manifest.json'))).toEqual(
      backupManifest
    );
    expect(
      createHash('sha256')
        .update(await fs.readFile(sqlitePath))
        .digest('hex')
    ).toBe(databaseDigest);
    assert(restore.recoveryDirectory, 'Restore must preserve displaced files');
    expect(
      await fs.readFile(
        path.join(restore.recoveryDirectory, 'previous', '.veritas-kanban', 'preferences.json'),
        'utf8'
      )
    ).toBe(displacedPreferences);

    const activeFiles = await fs.readdir(activeDir);
    const restoredTaskFile = activeFiles.find((file) => file.startsWith(`${taskId}-`));
    assert(restoredTaskFile, 'The restored active task must exist');
    const restoredTask = matter(await fs.readFile(path.join(activeDir, restoredTaskFile), 'utf-8'));
    expect(restoredTask.data.title).toBe('Minimal restore task');
    expect(restoredTask.content).toContain('Original restore body');

    const journal = await service.readMigrationJournal(journalPath);
    expect(journal?.status).toBe('restored');
    expect(journal?.recovery.safeMode).toBe('file-readonly');
  });

  it('preflights both target trees before dry-run or restore writes the first one', async () => {
    const service = new SqlitePortabilityService();
    const { sourceRoot } = await createMinimalLegacyProject(
      testRoot,
      'collision',
      'task_20260531_collision'
    );
    const { backupPath } = await service.migrateFilesToSqlite({
      sourceRoot,
      backupDir: path.join(testRoot, 'independent-backup'),
      sqlitePath: path.join(testRoot, 'collision.db'),
    });
    assert(backupPath, 'Migration must create an independent backup');
    const targetRoot = path.join(testRoot, 'target');
    const runtime = path.join(targetRoot, '.veritas-kanban');
    await fs.mkdir(runtime, { recursive: true });
    await fs.writeFile(path.join(runtime, 'preferences.json'), 'retained target');

    for (const dryRun of [true, false]) {
      await expect(
        service.restorePreMigrationBackup({ backupPath, targetRoot, dryRun })
      ).rejects.toThrow(/replaceExisting|not empty|already exists/i);
      expect(await exists(path.join(targetRoot, 'tasks'))).toBe(false);
      expect(await fs.readFile(path.join(runtime, 'preferences.json'), 'utf8')).toBe(
        'retained target'
      );
    }
    await fs.unlink(path.join(runtime, 'preferences.json'));
    const restored = await service.restorePreMigrationBackup({
      backupPath,
      targetRoot,
    });
    expect(restored.filesRestored).toBe(2);
    expect(await fs.readFile(path.join(runtime, 'preferences.json'))).toEqual(
      await fs.readFile(path.join(backupPath, '.veritas-kanban', 'preferences.json'))
    );
  });

  it('preserves a destination migration journal belonging to a different backup', async () => {
    const service = new SqlitePortabilityService();
    const source = await createMinimalLegacyProject(testRoot, 'first', 'task_20260531_first');
    const destination = await createMinimalLegacyProject(
      testRoot,
      'second',
      'task_20260531_second'
    );
    const { backupPath } = await service.migrateFilesToSqlite({
      sourceRoot: source.sourceRoot,
      sqlitePath: path.join(testRoot, 'first.db'),
    });
    assert(backupPath);
    await service.migrateFilesToSqlite({
      sourceRoot: destination.sourceRoot,
      sqlitePath: path.join(destination.runtimeDir, 'veritas.db'),
    });
    const journalPath = path.join(destination.runtimeDir, 'sqlite-migration-journal.json');
    const destinationJournal = await fs.readFile(journalPath);
    const options = { backupPath, targetRoot: destination.sourceRoot, replaceExisting: true };
    for (const dryRun of [true, false]) {
      const result = await service.restorePreMigrationBackup({ ...options, dryRun });
      expect(result.warnings).toEqual(
        expect.arrayContaining([expect.objectContaining({ source: journalPath })])
      );
      expect(await fs.readFile(journalPath)).toEqual(destinationJournal);
    }
    expect(await fs.readFile(path.join(destination.runtimeDir, 'preferences.json'))).toEqual(
      await fs.readFile(path.join(source.runtimeDir, 'preferences.json'))
    );
  });

  it.each([
    ['changed-content', /damaged|mismatch/i],
    ['missing-legacy-entry', /missing/i],
    ['unrecorded-legacy-entry', /unexpected backup entry/i],
    ['absent-inventory', /invalid backup manifest/i],
    ['duplicate-inventory', /duplicate/i],
    ['null-hashes', /invalid backup manifest/i],
    ['false-hashes', /invalid backup manifest/i],
    ['array-hashes', /invalid backup manifest/i],
    ['malformed-digest', /invalid backup manifest/i],
  ] as const)(
    'rejects a damaged backup (%s) before dry-run or restore can replace live data',
    async (damage, expectedError) => {
      const service = new SqlitePortabilityService();
      const { sourceRoot, runtimeDir, activeDir } = await createMinimalLegacyProject(
        testRoot,
        'damage',
        'task_20260531_damage'
      );
      const { backupPath } = await service.migrateFilesToSqlite({
        sourceRoot,
        sqlitePath: path.join(testRoot, 'damage.db'),
      });
      assert(backupPath, 'Migration must create a backup');
      const backupPreferences = path.join(backupPath, '.veritas-kanban', 'preferences.json');
      const preferencesPath = path.join(runtimeDir, 'preferences.json');
      const taskPath = path.join(activeDir, (await fs.readdir(activeDir))[0]);
      const manifestPath = path.join(backupPath, 'backup-manifest.json');
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      expect(manifest.hashes).toBeDefined();
      if (damage === 'changed-content') {
        await fs.writeFile(backupPreferences, JSON.stringify({ repos: [], agents: [] }));
      } else {
        if (damage === 'missing-legacy-entry' || damage === 'unrecorded-legacy-entry') {
          delete manifest.hashes;
          if (damage === 'missing-legacy-entry') await fs.unlink(backupPreferences);
          else
            manifest.included = manifest.included.filter(
              (entry: string) => entry !== preferencesPath
            );
        } else if (damage === 'absent-inventory') {
          delete manifest.included;
        } else if (damage === 'duplicate-inventory') {
          delete manifest.hashes;
          manifest.included.push(preferencesPath);
        } else if (damage === 'malformed-digest') {
          manifest.hashes['.veritas-kanban/preferences.json'] = 'invalid';
        } else {
          manifest.hashes = { 'null-hashes': null, 'false-hashes': false, 'array-hashes': [] }[
            damage
          ];
        }
        await fs.writeFile(manifestPath, JSON.stringify(manifest));
      }
      await fs.writeFile(preferencesPath, 'live config');
      await fs.writeFile(taskPath, 'live task');
      for (const dryRun of [true, false]) {
        await expect(
          service.restorePreMigrationBackup({
            backupPath,
            targetRoot: sourceRoot,
            replaceExisting: true,
            dryRun,
          })
        ).rejects.toThrow(expectedError);
        expect(await fs.readFile(taskPath, 'utf8')).toBe('live task');
        expect(await fs.readFile(preferencesPath, 'utf8')).toBe('live config');
        const journal = await service.readMigrationJournal(
          path.join(runtimeDir, 'sqlite-migration-journal.json')
        );
        expect(journal?.status).toBe('completed');
      }
    }
  );

  it.each(['partial-copy', 'interrupted-promotion'] as const)(
    'keeps the nested backup and allows retry after %s',
    async (fault) => {
      const service = new SqlitePortabilityService();
      const { sourceRoot, runtimeDir, activeDir } = await createMinimalLegacyProject(
        testRoot,
        'retry',
        'task_20260531_retry'
      );
      const sqlitePath = path.join(runtimeDir, 'veritas.db');
      const preferencesPath = path.join(runtimeDir, 'preferences.json');
      const taskPath = path.join(activeDir, (await fs.readdir(activeDir))[0]);
      const originalPreferences = await fs.readFile(preferencesPath);
      const originalTask = await fs.readFile(taskPath);
      const { backupPath } = await service.migrateFilesToSqlite({ sourceRoot, sqlitePath });
      assert(backupPath, 'Migration must create a backup');
      const journalPath = path.join(runtimeDir, 'sqlite-migration-journal.json');
      const options = {
        backupPath,
        targetRoot: await fs.realpath(sourceRoot),
        replaceExisting: true,
      };
      let firstRecovery: string | undefined;
      if (fault === 'interrupted-promotion') {
        firstRecovery = (await service.restorePreMigrationBackup(options)).recoveryDirectory;
        assert(firstRecovery);
        expect((await service.readMigrationJournal(journalPath))?.status).toBe('restored');
      }
      await fs.writeFile(preferencesPath, 'displaced config');
      await fs.writeFile(taskPath, 'displaced task');
      const digest = createHash('sha256')
        .update(await fs.readFile(sqlitePath))
        .digest('hex');

      // A fresh process owns its injected I/O failure; abrupt exit bypasses catch/finally.
      const helper = path.join(testRoot, 'interrupt-restore.mjs');
      const serviceUrl = new URL('../services/sqlite-portability-service.ts', import.meta.url);
      await fs.writeFile(
        helper,
        `
        import fs from 'node:fs/promises';
        import path from 'node:path';
        import { syncBuiltinESMExports } from 'node:module';
        const [fault, serviceUrl, serialized] = process.argv.slice(2);
        const options = JSON.parse(serialized);
        if (fault === 'partial-copy') {
          const copy = fs.cp;
          fs.cp = async (source, target, ...rest) => {
            if (target.split(path.sep).includes('staged')) {
              await fs.mkdir(path.dirname(target), { recursive: true });
              await fs.writeFile(target, 'incomplete staged bytes');
              throw new Error('simulated partial copy');
            }
            return copy(source, target, ...rest);
          };
        } else {
          const rename = fs.rename;
          fs.rename = async (source, target) => {
            if (source.split(path.sep).includes('staged') &&
                target === path.join(options.targetRoot, '.veritas-kanban', 'preferences.json')) {
              process.exit(86);
            }
            return rename(source, target);
          };
        }
        syncBuiltinESMExports();
        const { SqlitePortabilityService } = await import(serviceUrl);
        await new SqlitePortabilityService().restorePreMigrationBackup(options);
      `
      );
      const child = spawnSync(
        process.execPath,
        ['--import', 'tsx', helper, fault, serviceUrl.href, JSON.stringify(options)],
        {
          cwd: process.cwd(),
          env: { ...process.env, DATA_DIR: path.join(testRoot, 'child-data') },
          timeout: 15000,
          encoding: 'utf8',
        }
      );
      expect(child.error).toBeUndefined();
      if (fault === 'partial-copy') {
        expect(child.status, child.stderr).toBe(1);
        expect(child.stderr).toContain('simulated partial copy');
        expect(await fs.readFile(preferencesPath, 'utf8')).toBe('displaced config');
        expect(await fs.readFile(taskPath, 'utf8')).toBe('displaced task');
      } else {
        expect(child.status, child.stderr).toBe(86);
        expect(await fs.readFile(taskPath)).toEqual(originalTask);
        const evidence = (await fs.readdir(sourceRoot, { withFileTypes: true })).filter(
          (entry) =>
            entry.isDirectory() &&
            entry.name.startsWith('.veritas-restore-') &&
            path.join(options.targetRoot, entry.name) !== firstRecovery
        );
        expect(evidence).toHaveLength(1);
        const interruptedRecovery = path.join(options.targetRoot, evidence[0].name);
        const pending = await service.readMigrationJournal(journalPath);
        expect(pending).toMatchObject({ status: 'running', currentStage: 'restore-backup' });
        expect(pending?.recovery.preserveArtifacts).toEqual(
          expect.arrayContaining([firstRecovery, interruptedRecovery])
        );
        expect(
          JSON.parse(
            await fs.readFile(path.join(interruptedRecovery, 'prior-journal.json'), 'utf8')
          ).status
        ).toBe('restored');
        const displacedPreferences = path.join(
          sourceRoot,
          evidence[0].name,
          'previous',
          '.veritas-kanban',
          'preferences.json'
        );
        expect(await fs.readFile(displacedPreferences, 'utf8')).toBe('displaced config');
      }
      expect(
        await fs.readFile(path.join(backupPath, '.veritas-kanban', 'preferences.json'))
      ).toEqual(originalPreferences);
      expect((await service.readMigrationJournal(journalPath))?.status).not.toBe('restored');
      expect(
        createHash('sha256')
          .update(await fs.readFile(sqlitePath))
          .digest('hex')
      ).toBe(digest);

      const retry = await service.restorePreMigrationBackup(options);
      expect(retry.filesRestored).toBe(2);
      expect(await fs.readFile(preferencesPath)).toEqual(originalPreferences);
      expect(await fs.readFile(taskPath)).toEqual(originalTask);
      expect((await service.readMigrationJournal(journalPath))?.status).toBe('restored');
    },
    20000
  );

  it('converts historical structured and legacy section reviews consistently without modifying the sources', async () => {
    const { sourceRoot, activeDir, taskId } = await createMinimalLegacyProject(
      testRoot,
      'reviews',
      'task_reviews'
    );
    const service = new SqlitePortabilityService();
    const fields = { id: taskId, title: 'Minimal reviews task', updated: '2026-01-01T00:00:00Z' };
    const legacyFile = path.join(activeDir, 'task_reviews-minimal-reviews-task.md');
    const legacyBytes = matter.stringify(
      'Original\n\n## Review Comments\n\n- **a:b.ts:12** - comment one\n- **b.ts:2** - comment two',
      fields
    );
    await fs.writeFile(legacyFile, legacyBytes);
    const structuredFile = path.join(activeDir, 'task_structured-historic.md');
    const comments = [
      {
        id: 'original-id',
        created: '2026-02-04',
        file: 'src/file',
        line: 3,
        content: 'first\nsecond',
      },
    ];
    const literalBody = 'Literal\n\n## Review Comments\n\n- **doc:3** - example';
    const structuredBytes = matter.stringify(literalBody, {
      ...fields,
      id: 'task_structured',
      reviewComments: comments,
    });
    await fs.writeFile(structuredFile, structuredBytes);
    const sqlitePath = path.join(testRoot, 'reviews.sqlite');
    for (const pass of [1, 2]) {
      const options = { sourceRoot, sqlitePath, backupDir: path.join(testRoot, `backup-${pass}`) };
      await service.migrateFilesToSqlite(options);
      const db = new SqliteDatabase({ databasePath: sqlitePath });
      db.open();
      try {
        const tasks = new SqliteTaskRepository(db);
        expect(await tasks.findById(taskId)).toMatchObject({
          description: 'Original',
          reviewComments: [
            {
              id: 'legacy-review-1',
              file: 'a:b.ts',
              line: 12,
              content: 'comment one',
              created: fields.updated,
            },
            {
              id: 'legacy-review-2',
              file: 'b.ts',
              line: 2,
              content: 'comment two',
              created: fields.updated,
            },
          ],
        });
        expect(await tasks.findById('task_structured')).toMatchObject({
          description: literalBody,
          reviewComments: comments,
        });
      } finally {
        db.close();
      }
    }
    expect(await fs.readFile(legacyFile, 'utf8')).toBe(legacyBytes);
    expect(await fs.readFile(structuredFile, 'utf8')).toBe(structuredBytes);
  });

  it('rejects unreadable structured review metadata before migration writes', async () => {
    const { sourceRoot, activeDir, taskId } = await createMinimalLegacyProject(
      testRoot,
      'invalid',
      'task_reviews'
    );
    const file = path.join(activeDir, 'task_reviews-minimal-invalid-task.md');
    const original = matter.stringify('Preserve this\r\n', {
      id: taskId,
      reviewComments: [{ line: 'unknown', content: 'retain me' }],
    });
    await fs.writeFile(file, original);
    const sqlitePath = path.join(testRoot, 'invalid.sqlite');
    for (const dryRun of [true, false]) {
      await expect(
        new SqlitePortabilityService().migrateFilesToSqlite({ sourceRoot, sqlitePath, dryRun })
      ).rejects.toThrow(/invalid reviewComments/i);
      expect(await fs.readFile(file, 'utf8')).toBe(original);
      expect(await exists(sqlitePath)).toBe(false);
    }
  });

  it('migrates a physically archived attachment with its original storage path', async () => {
    const { sourceRoot } = await createMinimalLegacyProject(testRoot, 'archive', 'task_active');
    const taskId = 'task_archived';
    const uploaded = '2026-05-31T12:00:00.000Z';
    const attachment = {
      id: 'att_archived',
      filename: 'att_archived_proof.txt',
      originalName: 'proof.txt',
      mimeType: 'text/plain',
      size: 5,
      uploaded,
      storagePath: `tasks/attachments/${taskId}/att_archived_proof.txt`,
    };
    await writeTask(path.join(sourceRoot, 'tasks', 'archive'), {
      id: taskId,
      title: 'Archived proof',
      type: 'task',
      status: 'done',
      priority: 'medium',
      created: uploaded,
      updated: uploaded,
      description: '',
      attachments: [attachment],
    });
    const archiveDir = path.join(sourceRoot, 'tasks', 'archive-attachments', taskId);
    await fs.mkdir(archiveDir, { recursive: true });
    const file = path.join(archiveDir, attachment.filename);
    await fs.writeFile(file, 'proof');
    const service = new SqlitePortabilityService();
    const options = { sourceRoot, sqlitePath: path.join(testRoot, 'archive.db') };
    for (const dryRun of [true, false]) {
      const report = await service.migrateFilesToSqlite({ ...options, dryRun });
      expect(report.warnings.filter((warning) => warning.entity === 'tasks.archived')).toEqual([]);
    }
    const db = new SqliteDatabase({ databasePath: options.sqlitePath });
    db.open();
    try {
      const [archived] = await new SqliteTaskRepository(db).listArchived();
      expect(archived.attachments).toEqual([expect.objectContaining(attachment)]);
    } finally {
      db.close();
    }
    const bundleDir = path.join(testRoot, 'archive-bundle');
    const exported = await service.exportSqliteBackup({
      sqlitePath: options.sqlitePath,
      outputDir: bundleDir,
    });
    const manifest = JSON.parse(await fs.readFile(path.join(bundleDir, 'manifest.json'), 'utf8'));
    expect(manifest.completeness.taskAttachments).toEqual({ records: 1, fileContents: false });
    const imported = await service.importSqliteBackup({
      sqlitePath: path.join(testRoot, 'transferred.db'),
      bundleDir,
    });
    for (const report of [exported, imported])
      expect(report.warnings).toContainEqual(
        expect.objectContaining({
          entity: 'table.task_attachments',
          message: expect.stringContaining('1 task attachment'),
        })
      );
    expect(await fs.readFile(file, 'utf8')).toBe('proof');
    await fs.unlink(file);
    const missing = await service.migrateFilesToSqlite({ ...options, dryRun: true });
    expect(missing.warnings).toContainEqual(
      expect.objectContaining({
        entity: 'tasks.archived',
        message: expect.stringContaining('Attachment file not found'),
      })
    );
  });

  it('warns about duplicate task ids and missing attachment files before migration', async () => {
    const service = new SqlitePortabilityService();
    const { sourceRoot, activeDir, backlogDir, taskId } = await createMinimalLegacyProject(
      testRoot,
      'warnings',
      'task_20260531_warn1'
    );
    await writeTask(activeDir, {
      id: taskId,
      title: 'Task with missing attachment',
      description: 'Attachment metadata points at a missing file.',
      type: 'feature',
      status: 'todo',
      priority: 'high',
      created: '2026-05-31T12:00:00.000Z',
      updated: '2026-05-31T12:00:00.000Z',
      attachments: [
        {
          id: 'att_missing',
          filename: 'missing.txt',
          originalName: 'missing.txt',
          mimeType: 'text/plain',
          size: 12,
          uploaded: '2026-05-31T12:00:00.000Z',
          storagePath: 'tasks/attachments/task_20260531_warn1/missing.txt',
        },
      ],
    });
    await writeTask(backlogDir, {
      id: taskId,
      title: 'Duplicate task id',
      description: 'This duplicate should be called out before migration.',
      type: 'task',
      status: 'todo',
      priority: 'medium',
      created: '2026-05-31T12:00:00.000Z',
      updated: '2026-05-31T12:00:00.000Z',
    });

    const report = await service.migrateFilesToSqlite({
      sourceRoot,
      sqlitePath: path.join(testRoot, 'warnings.db'),
      dryRun: true,
    });

    expect(report.warnings.some((warning) => warning.message.includes('Duplicate task id'))).toBe(
      true
    );
    expect(
      report.warnings.some((warning) => warning.message.includes('Attachment file not found'))
    ).toBe(true);
  });

  it('preflights incomplete bundles before opening either a new or existing target', async () => {
    const service = new SqlitePortabilityService();
    const bundleDir = path.join(testRoot, 'bundle');
    const sqlitePath = path.join(testRoot, 'source.db');
    createExportSource(sqlitePath);
    await service.exportSqliteBackup({ sqlitePath, outputDir: bundleDir });
    const original = await fs.readFile(sqlitePath);
    const fresh = path.join(testRoot, 'fresh.db');
    const table = path.join(bundleDir, 'data/sqlite/tasks.json');
    const manifestPath = path.join(bundleDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const reject = async () => {
      for (const target of [fresh, sqlitePath]) {
        await expect(
          service.importSqliteBackup({ sqlitePath: target, bundleDir, replaceExisting: true })
        ).rejects.toThrow(/bundle/i);
      }
      expect(await exists(fresh)).toBe(false);
      expect((await fs.readFile(sqlitePath)).equals(original)).toBe(true);
    };
    await fs.unlink(table);
    await reject();
    for (const invalid of ['{', '{}', '[{}]', '[null]']) {
      await fs.writeFile(table, invalid);
      await reject();
    }
    await fs.writeFile(table, '[]');
    for (const invalid of [
      { ...manifest, formatVersion: 4 },
      { ...manifest, tables: {} },
      { ...manifest, scope: { type: 'workspace', workspaceId: 'local' } },
    ]) {
      await fs.writeFile(manifestPath, JSON.stringify(invalid));
      await reject();
    }
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const workspaceFile = path.join(bundleDir, 'data/sqlite/workspaces.json');
    const [workspace] = JSON.parse(await fs.readFile(workspaceFile, 'utf8'));
    for (const row of [
      null,
      {},
      { label: 'bad' },
      { ...workspace, name: undefined },
      { ...workspace, name: {} },
      { ...workspace, description: undefined },
      { ...workspace, name: { $binary: 'YQ==' } },
      { ...workspace, name: { $binary: 'invalid' } },
    ]) {
      await fs.writeFile(workspaceFile, JSON.stringify([row]));
      await reject();
    }
    await fs.unlink(manifestPath);
    await reject();
  });

  it('keeps format 2 imports compatible and rejects duplicate replacement rows atomically', async () => {
    const service = new SqlitePortabilityService();
    const bundleDir = path.join(testRoot, 'bundle');
    const sqlitePath = path.join(testRoot, 'target.db');
    const source = new SqliteDatabase({ databasePath: path.join(testRoot, 'old.db') });
    source.open();
    try {
      await new SqliteTaskRepository(source).create({
        id: 'task_legacy',
        title: 'Legacy task',
        type: 'feature',
        description: 'Portable',
        status: 'todo',
        priority: 'high',
        position: 0.5,
        created: '2026-05-31T12:00:00.000Z',
        updated: '2026-05-31T12:00:00.000Z',
      });
    } finally {
      source.close();
    }
    await service.exportSqliteBackup({
      sqlitePath: path.join(testRoot, 'old.db'),
      outputDir: bundleDir,
    });
    const manifestPath = path.join(bundleDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    manifest.formatVersion = 2;
    delete manifest.tables.work_product_artifacts;
    await fs.unlink(path.join(bundleDir, 'data/sqlite/work_product_artifacts.json'));
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const result = await service.importSqliteBackup({ sqlitePath, bundleDir });
    expect(result.warnings[0]?.message).toContain('Partial data transfer');
    const file = path.join(bundleDir, 'data/sqlite/workspaces.json');
    const rows = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(rows.length).toBeGreaterThan(0);
    const target = new SqliteDatabase({ databasePath: sqlitePath });
    target.open();
    try {
      expect((await new SqliteTaskRepository(target).findById('task_legacy'))?.position).toBe(0.5);
      target.getConnection().exec("UPDATE workspaces SET name='Retained'");
    } finally {
      target.close();
    }
    manifest.tables.workspaces = rows.length + 1;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    await fs.writeFile(file, JSON.stringify([...rows, rows[0]]));
    await expect(
      service.importSqliteBackup({ sqlitePath, bundleDir, replaceExisting: true })
    ).rejects.toThrow(/bundle data/);
    const db = new SqliteDatabase({ databasePath: sqlitePath });
    db.open();
    try {
      expect(db.getConnection().prepare('SELECT name FROM workspaces').get()).toEqual({
        name: 'Retained',
      });
    } finally {
      db.close();
    }
  });

  it('protects an identity-only destination and data outside the bundle', async () => {
    const service = new SqlitePortabilityService();
    const bundleDir = path.join(testRoot, 'bundle');
    const sqlitePath = path.join(testRoot, 'target.db');
    createExportSource(path.join(testRoot, 'source.db'));
    await service.exportSqliteBackup({
      sqlitePath: path.join(testRoot, 'source.db'),
      outputDir: bundleDir,
    });
    const db = new SqliteDatabase({ databasePath: sqlitePath });
    db.open();
    try {
      db.getConnection().exec("UPDATE workspaces SET name='Customized'");
    } finally {
      db.close();
    }
    await expect(service.importSqliteBackup({ sqlitePath, bundleDir })).rejects.toThrow(
      /not empty: workspaces/
    );
    db.open();
    try {
      expect(db.getConnection().prepare('SELECT name FROM workspaces').get()).toEqual({
        name: 'Customized',
      });
      db.getConnection().exec(
        'CREATE TABLE additional_records(id INTEGER); INSERT INTO additional_records VALUES(1)'
      );
    } finally {
      db.close();
    }
    await expect(
      service.importSqliteBackup({ sqlitePath, bundleDir, replaceExisting: true })
    ).rejects.toThrow(/additional_records/);
  });

  it('rejects crossed scope and older targets without migrating them', async () => {
    const service = new SqlitePortabilityService();
    const bundleDir = path.join(testRoot, 'bundle');
    const sqlitePath = path.join(testRoot, 'target.db');
    createExportSource(path.join(testRoot, 'source.db'));
    await service.exportSqliteBackup({
      sqlitePath: path.join(testRoot, 'source.db'),
      outputDir: bundleDir,
      workspaceId: 'local',
    });
    const file = path.join(bundleDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(
      file,
      JSON.stringify({ ...manifest, scope: { type: 'workspace', workspaceId: 'different' } })
    );
    await expect(service.importSqliteBackup({ bundleDir, sqlitePath })).rejects.toThrow(
      /bundle scope/
    );
    expect(await exists(sqlitePath)).toBe(false);
    await fs.writeFile(file, JSON.stringify(manifest));
    const { SQLITE_BASE_MIGRATIONS } = await import('../storage/sqlite/migrations.js');
    const db = new SqliteDatabase({
      databasePath: sqlitePath,
      migrations: SQLITE_BASE_MIGRATIONS.slice(0, 17),
    });
    db.open();
    db.close();
    const original = await fs.readFile(sqlitePath);
    await expect(service.importSqliteBackup({ bundleDir, sqlitePath })).rejects.toThrow(
      /current schema/
    );
    expect((await fs.readFile(sqlitePath)).equals(original)).toBe(true);
  });

  it('refuses missing, empty and older export sources without creating or upgrading them', async () => {
    const service = new SqlitePortabilityService();
    const outputDir = path.join(testRoot, 'out', 'bundle');
    const missing = path.join(testRoot, 'missing', 'source.db');
    await expect(service.exportSqliteBackup({ sqlitePath: missing, outputDir })).rejects.toThrow(
      /existing/
    );
    expect(await exists(path.dirname(missing))).toBe(false);
    const empty = path.join(testRoot, 'empty.db');
    await fs.writeFile(empty, '');
    await expect(service.exportSqliteBackup({ sqlitePath: empty, outputDir })).rejects.toThrow(
      /existing/
    );
    expect((await fs.stat(empty)).size).toBe(0);

    const { SQLITE_BASE_MIGRATIONS } = await import('../storage/sqlite/migrations.js');
    const sqlitePath = path.join(testRoot, 'older.db');
    const older = new SqliteDatabase({
      databasePath: sqlitePath,
      migrations: SQLITE_BASE_MIGRATIONS.slice(0, -1),
    });
    older.open();
    older.close();
    const before = await fs.readFile(sqlitePath);
    await expect(service.exportSqliteBackup({ sqlitePath, outputDir })).rejects.toThrow(
      /current schema/
    );
    expect((await fs.readFile(sqlitePath)).equals(before)).toBe(true);
    expect(await exists(path.dirname(outputDir))).toBe(false);
  });

  it('opens the current source read-only and refuses explicit migrations or writes', async () => {
    const databasePath = path.join(testRoot, 'current.db');
    createExportSource(databasePath);
    const before = await fs.readFile(databasePath);
    const source = new SqliteDatabase({ databasePath, readOnly: true });
    try {
      const db = source.open();
      expect(() => source.runMigrations()).toThrow(/read-only/);
      expect(() => db.exec('CREATE TABLE write_probe (id TEXT)')).toThrow(/readonly/i);
    } finally {
      source.close();
    }
    expect((await fs.readFile(databasePath)).equals(before)).toBe(true);
  });

  it('keeps tables and markdown on the same generation during a concurrent WAL commit', async () => {
    const sqlitePath = path.join(testRoot, 'current.db');
    const outputDir = path.join(testRoot, 'bundle');
    const source = new SqliteDatabase({ databasePath: sqlitePath });
    const writer = source.open();
    const taskId = 'task_snapshot';
    seedTaskRow(source, { workspaceId: 'local', id: taskId, title: 'Before' });
    // Commit through a separate handle after the exporter reads tasks and before telemetry.
    const prepare = DatabaseSync.prototype.prepare;
    let committed = false;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: DatabaseSync,
      sql,
      options
    ) {
      if (!committed && sql === 'SELECT * FROM "telemetry_events"') {
        writer.exec(
          "BEGIN IMMEDIATE; UPDATE tasks SET title='After', task_json=json_set(task_json,'$.title','After');"
        );
        seedTelemetryRow(source, { workspaceId: 'local', id: 'evt_after', taskId });
        writer.exec('COMMIT;');
        committed = true;
      }
      return prepare.call(this, sql, options);
    });
    try {
      await new SqlitePortabilityService().exportSqliteBackup({ sqlitePath, outputDir });
      expect(committed).toBe(true);
      expect(writer.prepare('SELECT title FROM tasks').get()?.title).toBe('After');
      expect(rowCount(source, 'telemetry_events')).toBe(1);
    } finally {
      spy.mockRestore();
      source.close();
    }
    const read = (file: string) => fs.readFile(path.join(outputDir, file), 'utf8');
    expect(JSON.parse(await read('data/sqlite/tasks.json'))[0].title).toBe('Before');
    expect(JSON.parse(await read('data/sqlite/telemetry_events.json'))).toEqual([]);
    expect(JSON.parse(await read('manifest.json'))).toMatchObject({
      formatVersion: 3,
      tables: { tasks: 1, telemetry_events: 0 },
    });
    expect(await read('tasks/active/task_snapshot-before.md')).toContain('Before');
    expect(await fs.readdir(path.join(outputDir, 'tasks', 'active'))).toEqual([
      'task_snapshot-before.md',
    ]);
  });

  it('publishes only one complete bundle to a fresh directory and never rewrites it', async () => {
    const service = new SqlitePortabilityService();
    const sqlitePath = path.join(testRoot, 'current.db');
    createExportSource(sqlitePath);
    const parent = path.join(testRoot, 'exports');
    const outputDir = path.join(parent, 'bundle');
    await fs.mkdir(parent);
    await expect(service.exportSqliteBackup({ sqlitePath, outputDir: parent })).rejects.toThrow(
      /fresh destination/
    );
    const results = await Promise.allSettled([
      service.exportSqliteBackup({ sqlitePath, outputDir }),
      service.exportSqliteBackup({ sqlitePath, outputDir }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const manifest = path.join(outputDir, 'manifest.json');
    const before = await fs.readFile(manifest, 'utf8');
    expect(JSON.parse(before).formatVersion).toBe(3);
    await expect(service.exportSqliteBackup({ sqlitePath, outputDir })).rejects.toThrow(
      /fresh destination/
    );
    expect(await fs.readFile(manifest, 'utf8')).toBe(before);
    expect(await fs.readdir(parent)).toEqual(['bundle']);
  });

  it('removes staging output when a readable projection cannot be generated', async () => {
    const sqlitePath = path.join(testRoot, 'current.db');
    const outputDir = path.join(testRoot, 'exports', 'bundle');
    const source = new SqliteDatabase({ databasePath: sqlitePath });
    const db = source.open();
    try {
      seedTaskRow(source, { workspaceId: 'local', id: 'task_broken', title: 'Broken' });
      db.exec("UPDATE tasks SET task_json='invalid'");
    } finally {
      source.close();
    }
    await expect(
      new SqlitePortabilityService().exportSqliteBackup({ sqlitePath, outputDir })
    ).rejects.toThrow();
    expect(await fs.readdir(path.dirname(outputDir))).toEqual([]);
  });

  it('exports a SQLite backup bundle and imports it into a fresh database', async () => {
    const service = new SqlitePortabilityService();
    const sourceDbPath = path.join(testRoot, 'source.db');
    const sourceDb = new SqliteDatabase({ databasePath: sourceDbPath });
    sourceDb.open();
    try {
      const task: Task = {
        id: 'task_20260531_roundtrip',
        title: 'Roundtrip task',
        description: 'Export and import me.',
        position: 0.5,
        type: 'feature',
        status: 'todo',
        priority: 'high',
        created: '2026-05-31T12:00:00.000Z',
        updated: '2026-05-31T12:00:00.000Z',
      };
      await new SqliteTaskRepository(sourceDb).create(task);
      await new SqliteSettingsRepository(sourceDb, {
        defaultConfig: createDefaultConfig(),
        normalizeConfig: normalizeAppConfig,
      }).saveConfig({
        ...createDefaultConfig(),
        repos: [{ name: 'roundtrip', path: testRoot, defaultBranch: 'main' }],
      });
      const content = Buffer.from('portable artifact bytes', 'utf8');
      const productId = `wp_${'p'.repeat(24)}`;
      const artifact = {
        schemaVersion: 'work-product-artifact/v1' as const,
        id: `wpa_${'a'.repeat(24)}`,
        productId,
        version: 1,
        workspaceId: 'local',
        taskId: task.id,
        runId: 'run_roundtrip',
        attemptId: 'attempt_roundtrip',
        producingEventId: 'event_roundtrip',
        requestIdDigest: `sha256:${'b'.repeat(64)}`,
        launchManifestDigest: `sha256:${'c'.repeat(64)}`,
        mediaType: 'application/octet-stream',
        byteSize: content.byteLength,
        sha256: createHash('sha256').update(content).digest('hex'),
        safeName: 'portable.bin',
        state: 'available' as const,
        redaction: { state: 'none' as const },
        createdAt: '2026-05-31T12:00:00.000Z',
      };
      await new WorkProductService({ storageType: 'sqlite', sqliteDatabase: sourceDb }).create(
        {
          kind: 'file',
          title: 'Portable file',
          render: { schemaVersion: 1, kind: 'file', artifact },
          workspaceId: 'local',
          taskId: task.id,
          sourceRunId: artifact.runId,
        },
        { id: productId }
      );
      await new SqliteWorkProductArtifactRepository(sourceDb).create(artifact, content);
    } finally {
      sourceDb.close();
    }

    const bundleDir = path.join(testRoot, 'bundle');
    const exportReport = await service.exportSqliteBackup({
      sqlitePath: sourceDbPath,
      outputDir: bundleDir,
    });
    expect(exportReport.counts.find((count) => count.entity === 'table.tasks')?.written).toBe(1);
    expect(await exists(path.join(bundleDir, 'manifest.json'))).toBe(true);
    const manifest = JSON.parse(await fs.readFile(path.join(bundleDir, 'manifest.json'), 'utf-8'));
    expect(manifest).toMatchObject({
      formatVersion: 3,
      scope: { type: 'database' },
      redaction: { backupBundle: 'raw' },
    });
    expect(manifest.dataClasses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tasks',
          rowCount: 1,
          workspaceScoped: true,
        }),
        expect.objectContaining({
          id: 'configuration',
          rowCount: 1,
          workspaceScoped: false,
        }),
      ])
    );
    expect(
      await exists(
        path.join(bundleDir, 'tasks', 'active', 'task_20260531_roundtrip-roundtrip-task.md')
      )
    ).toBe(true);

    const importedDbPath = path.join(testRoot, 'imported.db');
    const importReport = await service.importSqliteBackup({
      sqlitePath: importedDbPath,
      bundleDir,
      replaceExisting: true,
    });
    expect(importReport.counts.find((count) => count.entity === 'table.tasks')?.written).toBe(1);
    expect(
      importReport.counts.find((count) => count.entity === 'table.work_product_artifacts')?.written
    ).toBe(1);

    const importedDb = new SqliteDatabase({ databasePath: importedDbPath });
    importedDb.open();
    try {
      const task = await new SqliteTaskRepository(importedDb).findById('task_20260531_roundtrip');
      expect(task?.title).toBe('Roundtrip task');
      expect(task?.position).toBe(0.5);
      expect((await new SqliteTaskRepository(importedDb).search('Roundtrip'))[0]?.id).toBe(
        'task_20260531_roundtrip'
      );

      const settings = await new SqliteSettingsRepository(importedDb, {
        defaultConfig: createDefaultConfig(),
        normalizeConfig: normalizeAppConfig,
      }).getConfig();
      expect(settings.repos[0]?.name).toBe('roundtrip');
      const artifact = await new SqliteWorkProductArtifactRepository(importedDb).read({
        workspaceId: 'local',
        productId: `wp_${'p'.repeat(24)}`,
        version: 1,
        artifactId: `wpa_${'a'.repeat(24)}`,
      });
      expect(artifact?.content.toString()).toBe('portable artifact bytes');
    } finally {
      importedDb.close();
    }
  });

  it('exports a workspace-scoped SQLite backup without leaking another workspace', async () => {
    const service = new SqlitePortabilityService();
    const sourceDbPath = path.join(testRoot, 'workspace-source.db');
    const sourceDb = new SqliteDatabase({ databasePath: sourceDbPath });
    sourceDb.open();

    try {
      seedWorkspace(sourceDb, 'workspace-a', 'Workspace A', 'user-a');
      seedWorkspace(sourceDb, 'workspace-b', 'Workspace B', 'user-b');
      seedTaskRow(sourceDb, {
        workspaceId: 'workspace-a',
        id: 'task_workspace_a',
        title: 'Workspace A task',
      });
      seedTaskRow(sourceDb, {
        workspaceId: 'workspace-b',
        id: 'task_workspace_b',
        title: 'Workspace B task',
      });
      seedTelemetryRow(sourceDb, {
        workspaceId: 'workspace-a',
        id: 'evt_workspace_a',
        taskId: 'task_workspace_a',
      });
      seedTelemetryRow(sourceDb, {
        workspaceId: 'workspace-b',
        id: 'evt_workspace_b',
        taskId: 'task_workspace_b',
      });
    } finally {
      sourceDb.close();
    }

    const bundleDir = path.join(testRoot, 'workspace-bundle');
    await service.exportSqliteBackup({
      sqlitePath: sourceDbPath,
      outputDir: bundleDir,
      workspaceId: 'workspace-a',
    });

    const manifest = JSON.parse(await fs.readFile(path.join(bundleDir, 'manifest.json'), 'utf-8'));
    expect(manifest.scope).toEqual({ type: 'workspace', workspaceId: 'workspace-a' });

    const exportedTasks = JSON.parse(
      await fs.readFile(path.join(bundleDir, 'data', 'sqlite', 'tasks.json'), 'utf-8')
    );
    const exportedTelemetry = JSON.parse(
      await fs.readFile(path.join(bundleDir, 'data', 'sqlite', 'telemetry_events.json'), 'utf-8')
    );
    const exportedUsers = JSON.parse(
      await fs.readFile(path.join(bundleDir, 'data', 'sqlite', 'users.json'), 'utf-8')
    );
    const exportedConfig = JSON.parse(
      await fs.readFile(
        path.join(bundleDir, 'data', 'sqlite', 'app_config_documents.json'),
        'utf-8'
      )
    );
    const workspaceATaskMarkdown = path.join(
      bundleDir,
      'tasks',
      'active',
      'task_workspace_a-workspace-a-task.md'
    );
    const workspaceBTaskMarkdown = path.join(
      bundleDir,
      'tasks',
      'active',
      'task_workspace_b-workspace-b-task.md'
    );

    await service.importSqliteBackup({ sqlitePath: path.join(testRoot, 'scoped.db'), bundleDir });
    expect(exportedTasks).toHaveLength(1);
    expect(exportedTasks[0]).toMatchObject({
      id: 'task_workspace_a',
      workspace_id: 'workspace-a',
    });
    expect(exportedTelemetry).toHaveLength(1);
    expect(exportedTelemetry[0]).toMatchObject({
      id: 'evt_workspace_a',
      workspace_id: 'workspace-a',
    });
    expect(exportedUsers).toEqual([
      expect.objectContaining({
        id: 'user-a',
      }),
    ]);
    expect(exportedConfig).toEqual([]);
    expect(await exists(workspaceATaskMarkdown)).toBe(true);
    expect(await exists(workspaceBTaskMarkdown)).toBe(false);
    expect(await exists(path.join(bundleDir, 'settings', 'config.json'))).toBe(false);
    expect(manifest.dataClasses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'tasks',
          rowCount: 1,
        }),
        expect.objectContaining({
          id: 'telemetry',
          rowCount: 1,
        }),
        expect.objectContaining({
          id: 'configuration',
          rowCount: 0,
        }),
      ])
    );
  });

  it('exposes lifecycle policies for every durable v5 class', () => {
    const policies = listDataLifecyclePolicies();

    expect(policies.map((policy) => policy.id)).toEqual(
      expect.arrayContaining([
        'workspaceIdentity',
        'tasks',
        'comments',
        'uploadsAttachments',
        'workProducts',
        'telemetry',
        'workflowRuns',
        'notifications',
        'chat',
        'audit',
        'deviceAccess',
        'configuration',
        'backupsExports',
        'debugBundles',
      ])
    );
    expect(policies.every((policy) => policy.exportBehavior && policy.deleteBehavior)).toBe(true);
    expect(policies.find((policy) => policy.id === 'deviceAccess')?.containsSecrets).toBe(true);
    expect(policies.find((policy) => policy.id === 'debugBundles')?.containsPrivatePaths).toBe(
      true
    );
  });
});

function createExportSource(databasePath: string): void {
  const source = new SqliteDatabase({ databasePath });
  source.open();
  source.close();
}

async function createMinimalLegacyProject(
  testRoot: string,
  name: string,
  taskId: string
): Promise<{
  sourceRoot: string;
  runtimeDir: string;
  activeDir: string;
  backlogDir: string;
  taskId: string;
}> {
  const sourceRoot = path.join(testRoot, `project-${name}`);
  const runtimeDir = path.join(sourceRoot, '.veritas-kanban');
  const activeDir = path.join(sourceRoot, 'tasks', 'active');
  const archiveDir = path.join(sourceRoot, 'tasks', 'archive');
  const backlogDir = path.join(sourceRoot, 'tasks', 'backlog');
  const now = '2026-05-31T12:00:00.000Z';

  await fs.mkdir(activeDir, { recursive: true });
  await fs.mkdir(archiveDir, { recursive: true });
  await fs.mkdir(backlogDir, { recursive: true });
  await fs.mkdir(runtimeDir, { recursive: true });

  await writeTask(activeDir, {
    id: taskId,
    title: `Minimal ${name} task`,
    description: `Original ${name} body`,
    type: 'feature',
    status: 'todo',
    priority: 'high',
    created: now,
    updated: now,
  });

  await fs.writeFile(
    path.join(runtimeDir, 'config.json'),
    JSON.stringify({
      repos: [{ name, path: sourceRoot, defaultBranch: 'main' }],
      agents: [],
      defaultAgent: 'codex',
    }),
    'utf-8'
  );

  await fs.writeFile(path.join(runtimeDir, 'preferences.json'), JSON.stringify({ name }));
  return { sourceRoot, runtimeDir, activeDir, backlogDir, taskId };
}

async function writeTask(dir: string, task: Task): Promise<void> {
  const { description, ...frontmatter } = task;
  const slug = task.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  await fs.writeFile(
    path.join(dir, `${task.id}-${slug}.md`),
    matter.stringify(description, frontmatter),
    'utf-8'
  );
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function rowCount(database: SqliteDatabase, table: string): number {
  const row = database
    .getConnection()
    .prepare(`SELECT COUNT(*) AS count FROM "${table}"`)
    .get() as { count: number };
  return row.count;
}

function seedWorkspace(
  database: SqliteDatabase,
  workspaceId: string,
  name: string,
  userId: string
): void {
  const now = '2026-06-03T12:00:00.000Z';
  const db = database.getConnection();

  db.prepare(
    `
      INSERT INTO workspaces (
        id, slug, name, description, mode, created_by, archived_at, created_at, updated_at
      )
      VALUES (?, ?, ?, NULL, 'remote', ?, NULL, ?, ?)
    `
  ).run(workspaceId, workspaceId, name, userId, now, now);

  db.prepare(
    `
      INSERT INTO users (
        id, display_name, email, handle, auth_subject, avatar_url, disabled_at, last_seen_at,
        created_at, updated_at
      )
      VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)
    `
  ).run(userId, name, `${userId}@example.test`, userId, now, now);

  db.prepare(
    `
      INSERT INTO workspace_memberships (
        workspace_id, user_id, role, status, invited_by, joined_at, disabled_at, created_at, updated_at
      )
      VALUES (?, ?, 'owner', 'active', NULL, ?, NULL, ?, ?)
    `
  ).run(workspaceId, userId, now, now, now);
}

function seedTaskRow(
  database: SqliteDatabase,
  input: { workspaceId: string; id: string; title: string }
): void {
  const now = '2026-06-03T12:00:00.000Z';
  const task: Task = {
    id: input.id,
    title: input.title,
    description: `${input.title} body`,
    type: 'feature',
    status: 'todo',
    priority: 'medium',
    created: now,
    updated: now,
  };

  database
    .getConnection()
    .prepare(
      `
        INSERT INTO tasks (
          id, workspace_id, storage_state, title, description, type, status, priority, project,
          sprint, position, task_json, created_at, updated_at, archived_at, deleted_at
        )
        VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, NULL, NULL)
      `
    )
    .run(
      task.id,
      input.workspaceId,
      task.title,
      task.description,
      task.type,
      task.status,
      task.priority,
      JSON.stringify(task),
      task.created,
      task.updated
    );
}

function seedTelemetryRow(
  database: SqliteDatabase,
  input: { workspaceId: string; id: string; taskId: string }
): void {
  const now = '2026-06-03T12:00:00.000Z';
  const event = {
    id: input.id,
    type: 'run.completed',
    timestamp: now,
    taskId: input.taskId,
    project: 'workspace-boundary',
    agent: 'veritas',
    success: true,
    durationMs: 100,
  };

  database
    .getConnection()
    .prepare(
      `
        INSERT INTO telemetry_events (
          id, workspace_id, type, task_id, project_id, agent, model, attempt_id, success,
          duration_ms, exit_code, input_tokens, output_tokens, cache_tokens, total_tokens, cost,
          error, stack_trace, session_key, payload_json, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)
      `
    )
    .run(
      event.id,
      input.workspaceId,
      event.type,
      event.taskId,
      event.project,
      event.agent,
      event.durationMs,
      JSON.stringify(event),
      now
    );
}
