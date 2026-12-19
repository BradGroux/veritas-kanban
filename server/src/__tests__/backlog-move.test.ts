import { it, expect, vi } from 'vitest';
import path from 'node:path';
import { TaskService } from '../services/task-service.js';
import { BacklogService } from '../services/backlog-service.js';
import { BacklogRepository } from '../storage/backlog-repository.js';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';
import { activityService } from '../services/activity-service.js';
import { TelemetryService } from '../services/telemetry-service.js';

it.each(['file', 'sqlite'] as const)(
  'preserves project, links, estimates and prior edits on a single move in %s',
  async (storageType) => {
    const f = createTestSqliteDatabase();
    const backlogDir = path.join(f.rootDir, 'backlog');
    const telemetry = new TelemetryService({ telemetryDir: path.join(f.rootDir, 'events') });
    const tasks = new TaskService({
      storageType,
      sqliteDatabase: storageType === 'sqlite' ? f.database : undefined,
      tasksDir: path.join(f.rootDir, 'active'),
      archiveDir: path.join(f.rootDir, 'archive'),
      backlogDir,
      telemetryService: telemetry,
    });
    const backlog = new BacklogService({
      taskService: tasks,
      telemetry,
      backlogRepo: new BacklogRepository({ backlogDir }),
    });
    vi.spyOn(activityService, 'logActivity').mockImplementation(vi.fn());
    try {
      const parent = await tasks.createTask({ title: 'Draft' });
      const a = await tasks.createTask({
        title: 'Publish',
        project: 'Newsletter',
        estimateMinutes: 45,
      });
      await tasks.updateTask(a.id, { title: 'Publish this week' });
      await tasks.addDependency(a.id, parent.id, 'depends_on');
      const previous = await tasks.taskHistory(a.id, true);
      await backlog.demoteToBacklog(a.id);
      expect(await tasks.getTask(a.id)).toBeNull();
      expect(await backlog.getBacklogCount()).toBe(1);
      await expect(backlog.promoteToActive(a.id, 'removed')).rejects.toThrow();
      expect((await backlog.getBacklogTask(a.id))?.project).toBe('Newsletter');
      const results = await Promise.allSettled([
        backlog.promoteToActive(a.id, 'todo'),
        backlog.promoteToActive(a.id, 'todo'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await tasks.getTask(a.id)).toMatchObject({
        title: 'Publish this week',
        project: 'Newsletter',
        estimateMinutes: 45,
        dependencies: { depends_on: [parent.id] },
      });
      expect((await tasks.taskHistory(a.id, true))?.entries).toEqual(previous?.entries);
      expect(await backlog.getBacklogCount()).toBe(0);
      const fresh = await backlog.createBacklogTask({ title: 'Another task', estimateMinutes: 10 });
      await backlog.updateBacklogTask(fresh.id, { title: 'New draft' });
      const result = await backlog.promoteToActive(fresh.id);
      expect(result).toMatchObject({ title: 'New draft', estimateMinutes: 10 });
      expect(await tasks.getTask(fresh.id)).toMatchObject({
        id: fresh.id,
        revision: result.revision,
      });
    } finally {
      vi.restoreAllMocks();
      tasks.dispose();
      f.cleanup();
    }
  }
);
