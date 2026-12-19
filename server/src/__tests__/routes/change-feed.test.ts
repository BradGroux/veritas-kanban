import { it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import * as tasks from '../../services/task-service.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { errorHandler } from '../../middleware/error-handler.js';
import { type AuthContext, type AuthenticatedRequest } from '../../middleware/auth.js';
import { taskReadAccess } from '../../routes/v1/permissions.js';
import { changesRoutes } from '../../routes/changes.js';

const projects = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock('../../routes/projects.js', () => ({ projectService: { list: projects } }));
it('replays committed revisions across restarts and rechecks authorization for every page', async () => {
  const fixture = createTestSqliteDatabase();
  const service = new tasks.TaskService({
    storageType: 'sqlite',
    sqliteDatabase: fixture.database,
    tasksDir: join(fixture.rootDir, 'active'),
    archiveDir: join(fixture.rootDir, 'archives'),
  });
  const spy = vi.spyOn(tasks, 'getTaskService').mockReturnValue(service);
  const auth: AuthContext = {
    workspaceId: 'local',
    workspaceRole: 'member',
    role: 'read-only',
    isLocalhost: false,
    permissions: ['task:read'],
  };
  const app = express();
  app.use((req: AuthenticatedRequest, _res, next) => {
    req.auth = auth;
    next();
  });
  app.use('/api/changes', taskReadAccess, changesRoutes);
  app.use(errorHandler);
  const client = request(app);
  const feed = (cursor: string) => client.get('/api/changes').query({ cursor, limit: 1 });
  try {
    const empty = (await feed('latest').expect(200)).body;
    const task = await service.createTask({
      title: 'private',
      project: 'Alpha',
      description: '/private/location',
      createdBy: 'agent:secret',
    });
    await service.updateTask(task.id, {
      title: 'updated',
      updatedBy: 'user:secret',
      expectedRevision: 1,
    });
    projects.mockResolvedValueOnce([{ id: 'Alpha', isHidden: true }]);
    expect((await feed(empty.nextCursor)).body.events).toEqual([]);
    const first = (await feed(empty.nextCursor).expect(200)).body;
    expect(first).toMatchObject({
      version: 1,
      workspaceId: 'local',
      hasMore: true,
      events: [{ taskId: task.id, sequence: 1, revision: 1, operation: 'create', actor: 'agent' }],
    });
    expect((await feed('start')).body).toEqual(first);
    fixture.database.close();
    const db = fixture.database.open();
    expect((await feed(empty.nextCursor)).body).toEqual(first);
    const second = (await feed(first.nextCursor).expect(200)).body;
    expect(second).toMatchObject({
      hasMore: false,
      events: [{ sequence: 2, revision: 2, operation: 'update', actor: 'user' }],
    });
    expect(JSON.stringify([first, second])).not.toMatch(/secret|private|location|claim|attempt/i);
    expect((await service.taskHistory(task.id, false))?.entries.map((e) => e.revision)).toEqual([
      2, 1,
    ]);
    db.exec(
      "CREATE TEMP TRIGGER fail_feed BEFORE INSERT ON task_changes BEGIN SELECT RAISE(ABORT,'history unavailable'); END;"
    );
    await expect(service.updateTask(task.id, { title: 'uncommitted' })).rejects.toThrow(
      /history unavailable/
    );
    expect((await feed(second.nextCursor)).body.events).toEqual([]);
    auth.permissions = [];
    await feed(first.nextCursor).expect(403);
    auth.permissions = ['task:read'];
    auth.workspaceId = 'elsewhere';
    await feed(first.nextCursor).expect(403);
    auth.workspaceId = 'local';
    await feed('bad').expect(400);
    await feed('v1.local.different.1').expect(410);
    await client.get('/api/changes?cursor=start&limit=101').expect(400);
    await client.get('/api/changes?cursor=start&since=2024-01-01').expect(400);
    const legacy = '/api/changes?since=2020-01-01&types=tasks';
    const poll = await client.get(legacy).expect(200);
    expect(poll.body.changes.tasks.created[0].revision).toBe(2);
    await client.get(legacy).set('If-None-Match', poll.headers.etag).expect(304);
    await service.archiveTask(task.id);
    expect((await feed('start')).body.events).toEqual([]);
    db.exec("UPDATE sqlite_sequence SET seq=10002 WHERE name='task_changes'");
    await feed(first.nextCursor).expect(410);
    await feed('latest').expect(200);
  } finally {
    spy.mockRestore();
    service.dispose();
    fixture.cleanup();
  }
});
