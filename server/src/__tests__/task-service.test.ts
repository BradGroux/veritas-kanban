import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { TaskService } from '../services/task-service.js';
import { DEFAULT_FEATURE_SETTINGS, type FeatureSettings } from '@veritas-kanban/shared';

describe('TaskService', () => {
  let service: TaskService;
  let testRoot: string;
  let tasksDir: string;
  let archiveDir: string;
  let featureSettings: FeatureSettings;

  beforeEach(async () => {
    // Create fresh test directories with unique suffix
    const uniqueSuffix = Math.random().toString(36).substring(7);
    testRoot = path.join(os.tmpdir(), `veritas-test-tasks-${uniqueSuffix}`);
    tasksDir = path.join(testRoot, 'active');
    archiveDir = path.join(testRoot, 'archive');

    await fs.mkdir(tasksDir, { recursive: true });
    await fs.mkdir(archiveDir, { recursive: true });
    featureSettings = DEFAULT_FEATURE_SETTINGS;

    service = new TaskService({
      tasksDir,
      archiveDir,
      configService: {
        getFeatureSettings: async () => featureSettings,
      },
    });
  });

  it('restores once to a reviewed fallback when a column disappears', async () => {
    const task = await service.createTask({ title: 'Draft', project: 'Newsletter' });
    await service.archiveTask(task.id);
    const archived = await service.getArchivedTask(task.id);
    featureSettings = {
      ...DEFAULT_FEATURE_SETTINGS,
      board: {
        ...DEFAULT_FEATURE_SETTINGS.board,
        columns: [{ id: 'triage', title: 'Triage' }],
        defaultStatus: 'triage',
      },
    };
    const preview = { updated: archived?.updated ?? '', status: 'todo' };
    await expect(service.restoreTask(task.id, preview)).rejects.toThrow(/destination/);
    expect(await service.getTask(task.id)).toBeNull();
    const move = () => service.restoreTask(task.id, { ...preview, status: 'triage' });
    const restored = await Promise.all([move(), move()]);
    expect(restored.filter(Boolean)).toHaveLength(1);
    expect(await service.getTask(task.id)).toMatchObject({
      project: 'Newsletter',
      status: 'triage',
    });
  });

  it('retains an active run until stopped before archive and never revives it on restore', async () => {
    const task = await service.createTask({ title: 'Release review' });
    const attempt = {
      id: 'attempt-a',
      status: 'running' as const,
      agent: 'codex',
      admissionReservationId: 'reservation-a',
    };
    await service.updateTask(task.id, { attempt, expectedRevision: 1 });
    await expect(service.archiveTask(task.id)).rejects.toThrow(/stop the active run/);
    expect((await service.getTask(task.id))?.attempt?.id).toBe(attempt.id);
    await service.updateTask(task.id, {
      attempt: { ...attempt, status: 'complete' },
      expectedRevision: 2,
    });
    await expect(service.updateTask(task.id, { attempt, expectedRevision: 2 })).rejects.toThrow(
      /has changed/
    );
    await service.archiveTask(task.id);
    expect((await service.restoreTask(task.id))?.attempt?.status).toBe('complete');
  });

  it('reports file task history availability without inventing prior edits', async () => {
    const task = await service.createTask({ title: 'File task' });
    await service.updateTask(task.id, { title: 'New', expectedRevision: 1 });
    expect(await service.taskHistory(task.id, true)).toEqual({
      storage: 'file',
      currentRevision: 2,
      entries: [],
      nextBefore: null,
    });
  });

  it('retains local calendar dates across unrelated edits and clears only on request', async () => {
    const task = await service.createTask({ title: 'Prepare handoff', dueDate: '2028-02-29' });
    expect((await service.getTask(task.id))?.dueDate).toBe('2028-02-29');
    await service.updateTask(task.id, { title: 'Handoff', dueDate: undefined });
    expect((await service.getTask(task.id))?.dueDate).toBe('2028-02-29');
    await expect(service.updateTask(task.id, { dueDate: '2027-02-29' })).rejects.toThrow(
      /calendar date/
    );
    expect((await service.getTask(task.id))?.revision).toBe(2);
    await service.updateTask(task.id, { dueDate: null });
    expect((await service.getTask(task.id))?.dueDate).toBeUndefined();
  });

  afterEach(async () => {
    // Dispose watchers before removing directories
    service.dispose();
    // Clean up test directories
    if (testRoot) {
      await fs.rm(testRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  describe('Task file parsing', () => {
    it('should parse a valid task file', async () => {
      const taskContent = `---
id: task_20260126_abc123
title: Test Task
type: code
status: todo
priority: high
project: test-project
sprint: US-900
created: '2026-01-26T10:00:00.000Z'
updated: '2026-01-26T10:00:00.000Z'
---
This is the task description.

With multiple paragraphs.
`;
      await fs.writeFile(path.join(tasksDir, 'task_20260126_abc123-test-task.md'), taskContent);

      const tasks = await service.listTasks();
      expect(tasks).toHaveLength(1);

      const task = tasks[0];
      expect(task.id).toBe('task_20260126_abc123');
      expect(task.title).toBe('Test Task');
      expect(task.type).toBe('code');
      expect(task.status).toBe('todo');
      expect(task.priority).toBe('high');
      expect(task.project).toBe('test-project');
      expect(task.sprint).toBe('US-900');
      expect(task.description).toContain('This is the task description');
    });

    it('should parse a task with git metadata', async () => {
      const taskContent = `---
id: task_20260126_git123
title: Git Task
type: code
status: in-progress
priority: medium
created: '2026-01-26T10:00:00.000Z'
updated: '2026-01-26T10:00:00.000Z'
git:
  repo: my-repo
  branch: feature/test
  baseBranch: main
  worktreePath: /path/to/worktree
---
Code task with git info.
`;
      await fs.writeFile(path.join(tasksDir, 'task_20260126_git123-git-task.md'), taskContent);

      const tasks = await service.listTasks();
      const task = tasks[0];

      expect(task.git).toBeDefined();
      expect(task.git?.repo).toBe('my-repo');
      expect(task.git?.branch).toBe('feature/test');
      expect(task.git?.baseBranch).toBe('main');
      expect(task.git?.worktreePath).toBe('/path/to/worktree');
    });

    it('should parse a task with attempt history', async () => {
      const taskContent = `---
id: task_20260126_attempt123
title: Agent Task
type: code
status: blocked
priority: high
created: '2026-01-26T10:00:00.000Z'
updated: '2026-01-26T12:00:00.000Z'
attempt:
  id: attempt_001
  agent: claude-code
  status: complete
  started: '2026-01-26T11:00:00.000Z'
  ended: '2026-01-26T12:00:00.000Z'
attempts:
  - id: attempt_001
    agent: claude-code
    status: complete
    started: '2026-01-26T11:00:00.000Z'
    ended: '2026-01-26T12:00:00.000Z'
---
Task with agent attempt.
`;
      await fs.writeFile(
        path.join(tasksDir, 'task_20260126_attempt123-agent-task.md'),
        taskContent
      );

      const tasks = await service.listTasks();
      const task = tasks[0];

      expect(task.attempt).toBeDefined();
      expect(task.attempt?.agent).toBe('claude-code');
      expect(task.attempt?.status).toBe('complete');
      expect(task.attempts).toHaveLength(1);
    });

    it('should handle minimal task files', async () => {
      const taskContent = `---
id: task_minimal
title: Minimal Task
type: code
status: todo
priority: medium
created: '2026-01-26T10:00:00.000Z'
updated: '2026-01-26T10:00:00.000Z'
---
`;
      await fs.writeFile(path.join(tasksDir, 'task_minimal-minimal-task.md'), taskContent);

      const tasks = await service.listTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].description).toBe('');
    });

    it('should return empty array for empty directory', async () => {
      const tasks = await service.listTasks();
      expect(tasks).toEqual([]);
    });
  });

  describe('Task creation', () => {
    it('should create a task with all fields', async () => {
      const task = await service.createTask({
        title: 'New Task',
        description: 'Task description here',
        type: 'research',
        priority: 'high',
        project: 'my-project',
        sprint: 'US-900',
      });

      expect(task.id).toMatch(/^task_\d{8}_/);
      expect(task.title).toBe('New Task');
      expect(task.description).toBe('Task description here');
      expect(task.type).toBe('research');
      expect(task.status).toBe('todo');
      expect(task.priority).toBe('high');
      expect(task.project).toBe('my-project');
      expect(task.sprint).toBe('US-900');

      // Verify file was created
      const files = await fs.readdir(tasksDir);
      expect(files.some((f) => f.includes('new-task'))).toBe(true);
    });

    it('should create a task with minimal fields', async () => {
      const task = await service.createTask({
        title: 'Minimal',
      });

      expect(task.title).toBe('Minimal');
      expect(task.type).toBe('code'); // default
      expect(task.priority).toBe('medium'); // default
      expect(task.status).toBe('todo'); // default
    });

    it('should generate proper slugs for filenames', async () => {
      const task = await service.createTask({
        title: 'Test: Special Characters! & More?',
      });

      const files = await fs.readdir(tasksDir);
      const taskFile = files.find((f) => f.includes(task.id));
      expect(taskFile).toMatch(/test-special-characters-more/);
    });

    it('should use configured default status for new tasks', async () => {
      featureSettings = {
        ...DEFAULT_FEATURE_SETTINGS,
        board: {
          ...DEFAULT_FEATURE_SETTINGS.board,
          columns: [
            { id: 'triage', title: 'Triage' },
            { id: 'ready', title: 'Ready' },
          ],
          defaultStatus: 'triage',
        },
      };

      const task = await service.createTask({ title: 'Configured Default' });

      expect(task.status).toBe('triage');
    });

    it('should reject creates with statuses outside configured columns', async () => {
      featureSettings = {
        ...DEFAULT_FEATURE_SETTINGS,
        board: {
          ...DEFAULT_FEATURE_SETTINGS.board,
          columns: [{ id: 'triage', title: 'Triage' }],
          defaultStatus: 'triage',
        },
      };

      await expect(service.createTask({ title: 'Invalid Status', status: 'todo' })).rejects.toThrow(
        'Invalid task status'
      );
    });
  });

  describe('Task updates', () => {
    it('round-trips provider runtime manifests in current and historical attempts', async () => {
      const task = await service.createTask({ title: 'Manifest-backed attempt' });
      const manifest = providerRuntimeManifestFixture();
      const attempt = {
        id: 'attempt_manifest',
        agent: 'codex',
        status: 'complete' as const,
        provider: 'codex-cli',
        providerRuntimeManifest: manifest,
      };

      const updated = await service.updateTask(task.id, { attempt, attempts: [attempt] });
      const taskFile = (await fs.readdir(tasksDir)).find((file) => file.startsWith(`${task.id}-`));
      if (!taskFile) throw new Error('Expected the task file to be persisted');
      const persisted = await fs.readFile(path.join(tasksDir, taskFile), 'utf8');

      expect(updated?.attempt?.providerRuntimeManifest).toEqual(manifest);
      expect(updated?.attempts?.[0]?.providerRuntimeManifest?.digest).toBe(manifest.digest);
      expect(persisted).toContain('schemaVersion: provider-runtime-manifest/v1');
      expect(persisted).toContain(manifest.digest);
    });

    it('should update task fields', async () => {
      const task = await service.createTask({ title: 'Original' });

      // Small delay to ensure different timestamp
      await new Promise((r) => setTimeout(r, 10));

      const updated = await service.updateTask(task.id, {
        title: 'Updated Title',
        status: 'in-progress',
        priority: 'high',
      });

      expect(updated?.title).toBe('Updated Title');
      expect(updated?.status).toBe('in-progress');
      expect(updated?.priority).toBe('high');
      expect(new Date(updated!.updated).getTime()).toBeGreaterThanOrEqual(
        new Date(task.updated).getTime()
      );
    });

    it('should return null for non-existent task', async () => {
      const result = await service.updateTask('nonexistent', { title: 'Test' });
      expect(result).toBeNull();
    });

    it('should patch the current attempt without overwriting a newer status', async () => {
      const task = await service.createTask({ title: 'OpenClaw task' });
      await service.updateTask(task.id, {
        attempt: {
          id: 'attempt_001',
          agent: 'openclaw',
          status: 'complete',
          started: '2026-01-26T11:00:00.000Z',
          ended: '2026-01-26T11:01:00.000Z',
        },
      });

      const patched = await service.patchTaskAttempt(task.id, 'attempt_001', {
        sessionKey: 'agent:main:subagent:child-123',
      });

      expect(patched?.attempt).toMatchObject({
        id: 'attempt_001',
        status: 'complete',
        ended: '2026-01-26T11:01:00.000Z',
        sessionKey: 'agent:main:subagent:child-123',
      });
    });

    it('should reject an attempt patch when the current attempt has changed', async () => {
      const task = await service.createTask({ title: 'Retried OpenClaw task' });
      await service.updateTask(task.id, {
        attempt: {
          id: 'attempt_002',
          agent: 'openclaw',
          status: 'running',
          started: '2026-01-26T11:02:00.000Z',
        },
      });

      await expect(
        service.patchTaskAttempt(task.id, 'attempt_001', {
          sessionKey: 'agent:main:subagent:stale-child',
        })
      ).resolves.toBeNull();
    });

    it('should validate status updates against configured columns', async () => {
      featureSettings = {
        ...DEFAULT_FEATURE_SETTINGS,
        board: {
          ...DEFAULT_FEATURE_SETTINGS.board,
          columns: [
            { id: 'triage', title: 'Triage' },
            { id: 'ready', title: 'Ready' },
          ],
          defaultStatus: 'triage',
        },
      };
      const task = await service.createTask({ title: 'Config Status Move' });

      const moved = await service.updateTask(task.id, { status: 'ready' });
      await expect(service.updateTask(task.id, { status: 'done' })).rejects.toThrow(
        'Invalid task status'
      );

      expect(moved?.status).toBe('ready');
    });

    it('should clear checkpoint when task is marked done', async () => {
      const task = await service.createTask({ title: 'Checkpointed Task' });
      await service.updateTask(task.id, {
        checkpoint: {
          step: 2,
          state: { step: 'mid-run' },
          timestamp: new Date().toISOString(),
        },
      });

      const completed = await service.updateTask(task.id, { status: 'done' });

      expect(completed?.checkpoint).toBeUndefined();
    });

    it('should rename file when title changes', async () => {
      const task = await service.createTask({ title: 'Original Name' });
      const originalFiles = await fs.readdir(tasksDir);

      await service.updateTask(task.id, { title: 'New Name' });
      const newFiles = await fs.readdir(tasksDir);

      expect(originalFiles.some((f) => f.includes('original-name'))).toBe(true);
      expect(newFiles.some((f) => f.includes('new-name'))).toBe(true);
      expect(newFiles.some((f) => f.includes('original-name'))).toBe(false);
    });
  });

  describe('Task deletion', () => {
    it('should delete a task', async () => {
      const task = await service.createTask({ title: 'To Delete' });

      const result = await service.deleteTask(task.id);
      expect(result).toBe(true);

      const tasks = await service.listTasks();
      expect(tasks).toHaveLength(0);
    });

    it('should return false for non-existent task', async () => {
      const result = await service.deleteTask('nonexistent');
      expect(result).toBe(false);
    });
  });

  describe('Task archival', () => {
    it('should move task to archive', async () => {
      const task = await service.createTask({ title: 'To Archive' });

      const deletedAt = new Date().toISOString();
      const purgeAfter = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const result = await service.archiveTask(task.id, {
        deletedAt,
        deletedBy: 'test-user',
        purgeAfter,
      });
      expect(result).toBe(true);

      // Task should be gone from active
      const activeTasks = await service.listTasks();
      expect(activeTasks).toHaveLength(0);

      // Task should be in archive
      const archiveFiles = await fs.readdir(archiveDir);
      expect(archiveFiles.some((f) => f.includes('to-archive'))).toBe(true);

      const archivedTask = await service.getArchivedTask(task.id);
      expect(archivedTask?.deletedAt).toBe(deletedAt);
      expect(archivedTask?.deletedBy).toBe('test-user');
      expect(archivedTask?.purgeAfter).toBe(purgeAfter);
    });

    it('should return false for non-existent task', async () => {
      const result = await service.archiveTask('nonexistent');
      expect(result).toBe(false);
    });

    it('should reject restore after purge window has expired', async () => {
      const task = await service.createTask({ title: 'Expired Restore' });
      const result = await service.archiveTask(task.id, {
        deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
        deletedBy: 'test-user',
        purgeAfter: new Date(Date.now() - 1000).toISOString(),
      });
      expect(result).toBe(true);

      const restored = await service.restoreTask(task.id);
      expect(restored).toBeNull();
    });

    it('should cleanup all orphaned files when archiving tasks with title changes', async () => {
      // Create a task
      const task = await service.createTask({ title: 'Original Title' });
      const originalFilename = `${task.id}-original-title.md`;

      // Verify initial file exists
      let activeFiles = await fs.readdir(tasksDir);
      expect(activeFiles).toContain(originalFilename);

      // Change title twice, creating orphaned files
      await service.updateTask(task.id, { title: 'Updated Title' });
      await service.updateTask(task.id, { title: 'Final Title' });

      // Manually create orphaned files to simulate stale slugs
      const orphanedFile1 = path.join(tasksDir, `${task.id}-updated-title.md`);
      await fs.copyFile(path.join(tasksDir, `${task.id}-final-title.md`), orphanedFile1);

      // Verify we have multiple files for the same task
      activeFiles = await fs.readdir(tasksDir);
      const taskFiles = activeFiles.filter((f) => f.startsWith(`${task.id}-`));
      expect(taskFiles.length).toBeGreaterThan(1);

      // Archive the task
      const result = await service.archiveTask(task.id);
      expect(result).toBe(true);

      // Verify ALL files for this task are removed from active
      activeFiles = await fs.readdir(tasksDir);
      const remainingTaskFiles = activeFiles.filter((f) => f.startsWith(`${task.id}-`));
      expect(remainingTaskFiles.length).toBe(0);

      // Verify ALL files were moved to archive
      const archiveFiles = await fs.readdir(archiveDir);
      const archivedTaskFiles = archiveFiles.filter((f) => f.startsWith(`${task.id}-`));
      expect(archivedTaskFiles.length).toBeGreaterThan(1);
    });
  });

  describe('Task deletion with orphaned files', () => {
    it('should cleanup all orphaned files when deleting tasks with title changes', async () => {
      // Create a task
      const task = await service.createTask({ title: 'Original Title' });

      // Change title twice
      await service.updateTask(task.id, { title: 'Updated Title' });
      await service.updateTask(task.id, { title: 'Final Title' });

      // Manually create orphaned files to simulate stale slugs
      const orphanedFile1 = path.join(tasksDir, `${task.id}-updated-title.md`);
      await fs.copyFile(path.join(tasksDir, `${task.id}-final-title.md`), orphanedFile1);

      // Verify we have multiple files for the same task
      let activeFiles = await fs.readdir(tasksDir);
      const taskFiles = activeFiles.filter((f) => f.startsWith(`${task.id}-`));
      expect(taskFiles.length).toBeGreaterThan(1);

      // Delete the task
      const result = await service.deleteTask(task.id);
      expect(result).toBe(true);

      // Verify ALL files for this task are removed
      activeFiles = await fs.readdir(tasksDir);
      const remainingTaskFiles = activeFiles.filter((f) => f.startsWith(`${task.id}-`));
      expect(remainingTaskFiles.length).toBe(0);
    });
  });
});

function providerRuntimeManifestFixture() {
  return {
    schemaVersion: 'provider-runtime-manifest/v1' as const,
    probeRevision: 1 as const,
    provider: 'codex-cli',
    adapter: 'codex-cli',
    protocolVersion: 'codex-exec-json/v1',
    providerVersion: 'codex-cli 0.144.0',
    models: ['gpt-5.5'],
    capabilities: [
      {
        id: 'run.start',
        state: 'supported' as const,
        source: 'contract-test' as const,
        reason: 'Fixture launch support.',
      },
    ],
    probe: {
      state: 'ready' as const,
      probedAt: '2026-07-16T00:00:00.000Z',
      source: 'codex --version',
      diagnostics: [],
    },
    digest: `sha256:${'a'.repeat(64)}`,
  };
}
