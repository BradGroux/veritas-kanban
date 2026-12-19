import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { DEFAULT_FEATURE_SETTINGS } from '@veritas-kanban/shared';
import { TaskService } from '../../services/task-service.js';
import { TelemetryService } from '../../services/telemetry-service.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';
import { errorHandler } from '../../middleware/error-handler.js';
import { automationRoutes } from '../../routes/automation.js';

let tasks: TaskService;
vi.mock('../../services/task-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/task-service.js')>()),
  getTaskService: () => ({
    getTask: (id: string) => tasks.getTask(id),
    updateTask: (...args: Parameters<TaskService['updateTask']>) => tasks.updateTask(...args),
  }),
}));

describe.each(['file', 'sqlite'] as const)('legacy automation ownership on %s', (storageType) => {
  const app = express();
  app.use(express.json());
  app.use('/automation', automationRoutes);
  app.use(errorHandler);
  let fixture: TestSqliteDatabase;
  let id: string;
  function connect() {
    tasks = new TaskService({
      storageType,
      sqliteDatabase: storageType === 'sqlite' ? fixture.database : undefined,
      tasksDir: join(fixture.rootDir, 'active'),
      archiveDir: join(fixture.rootDir, 'archive'),
      configService: { getFeatureSettings: async () => DEFAULT_FEATURE_SETTINGS },
      telemetryService: new TelemetryService({
        telemetryDir: join(fixture.rootDir, 'telemetry'),
        config: { enabled: false },
      }),
    });
  }
  beforeEach(async () => {
    vi.stubEnv('VERITAS_REQUIRE_AUTOMATION_ATTEMPT_ID', 'false');
    fixture = createTestSqliteDatabase();
    connect();
    id = (await tasks.createTask({ title: 'Legacy fixture', type: 'automation' })).id;
  });
  afterEach(() => {
    tasks.dispose();
    fixture.cleanup();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const start = async () =>
    (
      await request(app)
        .post('/automation/' + id + '/start')
        .send({})
        .expect(200)
    ).body.attemptId as string;
  const finish = (attemptId?: string, result = 'ready') =>
    request(app)
      .post('/automation/' + id + '/complete')
      .send({ attemptId, result });

  it('ignores delayed and conflicting results and acknowledges matching retries once', async () => {
    const first = await start();
    const second = await start();
    expect(first).not.toBe(second);
    const running = await tasks.getTask(id);
    await finish(first).expect(409);
    await finish().expect(409);
    expect(await tasks.getTask(id)).toEqual(running);
    const accepted = await finish(second).expect(200);
    expect(accepted.body.attemptId).toBe(second);
    const completed = await tasks.getTask(id);
    expect(completed?.revision).toBe((running?.revision ?? 0) + 1);
    expect(completed?.status).toBe('done');
    await finish(first).expect(409);
    await finish(second, 'different').expect(409);
    expect((await finish(second).expect(200)).body).toEqual(accepted.body);
    expect(await tasks.getTask(id)).toEqual(completed);
  });

  it('rechecks the revision after a completion read races a later start', async () => {
    const first = await start();
    const stale = await tasks.getTask(id);
    const second = await start();
    vi.spyOn(tasks, 'getTask').mockResolvedValueOnce(stale);
    await finish(first).expect(409);
    expect((await tasks.getTask(id))?.attempt).toMatchObject({ id: second, status: 'running' });
  });

  it('preserves a first old client across reopen and a reversible strict rollout', async () => {
    const attemptId = await start();
    tasks.dispose();
    connect();
    vi.stubEnv('VERITAS_REQUIRE_AUTOMATION_ATTEMPT_ID', 'true');
    const denied = await finish().expect(409);
    expect(JSON.stringify(denied.body)).toContain('--attempt');
    vi.stubEnv('VERITAS_REQUIRE_AUTOMATION_ATTEMPT_ID', 'false');
    await finish()
      .expect('Warning', /attemptId/)
      .expect(200);
    expect((await tasks.getTask(id))?.attempt?.id).toBe(attemptId);
    await start();
    await finish().expect(409);
  });

  it('commits only one of two simultaneous conflicting completions', async () => {
    const attemptId = await start();
    const running = await tasks.getTask(id);
    const replies = await Promise.all([finish(attemptId, 'one'), finish(attemptId, 'two')]);
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = replies.find((r) => r.status === 200);
    const saved = await tasks.getTask(id);
    expect(saved?.revision).toBe((running?.revision ?? 0) + 1);
    expect(saved?.automation?.result).toBe(winner?.body.automation.result);
  });
  it('requires identity when the active legacy attempt predates the compatibility marker', async () => {
    await tasks.updateTask(id, {
      attempt: { id: 'old', agent: 'veritas', status: 'running' },
      status: 'in-progress',
    });
    await finish().expect(409);
    await finish('old').expect(200);
  });
  it('does not replace or complete managed execution', async () => {
    const attemptId = await start();
    const current = await tasks.getTask(id);
    if (!current?.attempt) throw new Error('Missing fixture attempt');
    await tasks.updateTask(id, {
      attempt: { ...current.attempt, runLaunchManifestTraceId: 'managed' },
    });
    const managed = await tasks.getTask(id);
    await finish(attemptId).expect(400);
    await request(app)
      .post('/automation/' + id + '/start')
      .send({})
      .expect(400);
    expect(await tasks.getTask(id)).toEqual(managed);
  });
});
