import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AnyTelemetryEvent } from '@veritas-kanban/shared';
import { SqliteDatabase } from '../storage/sqlite/database.js';
import { SqliteTaskRepository } from '../storage/sqlite/task-repository.js';
import { VeritasContextService } from '../services/veritas-context-service.js';
import { SearchService } from '../services/search-service.js';

const taskServiceMock = vi.hoisted(() => vi.fn());
vi.mock('../services/task-service.js', () => ({ getTaskService: taskServiceMock }));

const execFileMock = vi.hoisted(() => vi.fn());
const telemetryEventsMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  execFile: execFileMock,
}));

vi.mock('../services/telemetry-service.js', () => ({
  getTelemetryService: () => ({
    getEvents: telemetryEventsMock,
  }),
}));

describe('SearchService', () => {
  let root: string;
  let oldEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    oldEnv = { ...process.env };
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'vk-search-'));
    await fs.mkdir(path.join(root, 'tasks', 'active'), { recursive: true });
    await fs.mkdir(path.join(root, 'tasks', 'archive'), { recursive: true });
    await fs.mkdir(path.join(root, 'docs'), { recursive: true });
    process.env.VERITAS_STORAGE = 'file';
    taskServiceMock.mockReset();
    process.env.VERITAS_SEARCH_ROOT = root;
    process.env.VERITAS_SEARCH_BACKEND = 'keyword';
    execFileMock.mockReset();
    telemetryEventsMock.mockReset();
    telemetryEventsMock.mockResolvedValue([]);
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
    process.env = oldEnv;
  });

  it('searches task and docs markdown with keyword fallback', async () => {
    await fs.writeFile(
      path.join(root, 'tasks', 'active', 'task_1.md'),
      '# Add semantic search\n\nWire QMD retrieval into Veritas.',
      'utf-8'
    );
    await fs.writeFile(
      path.join(root, 'docs', 'search.md'),
      '# Search Guide\n\nQMD setup notes.',
      'utf-8'
    );

    const result = await new SearchService().search({ query: 'QMD retrieval', limit: 5 });

    expect(result.backend).toBe('keyword');
    expect(result.degraded).toBe(false);
    expect(result.results).toHaveLength(2);
    expect(result.results[0].path).toContain('tasks/active/task_1.md');
  });

  it('searches expanded local collections with redacted snippets and targets', async () => {
    await fs.mkdir(path.join(root, 'tasks', 'backlog'), { recursive: true });
    await fs.mkdir(path.join(root, 'prompt-registry'), { recursive: true });
    await fs.mkdir(path.join(root, '.veritas-kanban', 'logs'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'tasks', 'backlog', 'task_20260601_abc123-recovery.md'),
      '# Recovery task\n\nInvestigate recovery flow.',
      'utf-8'
    );
    await fs.writeFile(
      path.join(root, 'prompt-registry', 'recovery.md'),
      '# Recovery Prompt\n\nUse this prompt for recovery handoffs.',
      'utf-8'
    );
    await fs.writeFile(
      path.join(root, '.veritas-kanban', 'logs', 'server.log'),
      'recovery failed token=super-secret-value',
      'utf-8'
    );

    const result = await new SearchService().search({
      query: 'recovery',
      collections: ['tasks-backlog', 'prompts', 'logs-diagnostics'],
      limit: 10,
    });

    expect(result.results.map((item) => item.collection)).toEqual(
      expect.arrayContaining(['tasks-backlog', 'prompts', 'logs-diagnostics'])
    );
    expect(
      result.results.find((item) => item.collection === 'tasks-backlog')?.metadata?.target
    ).toMatchObject({
      type: 'task',
      taskId: 'task_20260601_abc123',
    });
    expect(result.results.find((item) => item.collection === 'logs-diagnostics')?.snippet).toBe(
      'recovery failed token: [redacted]'
    );
  });

  it('keeps the full hyphenated task ID when a file slug follows it', async () => {
    const id = 'task_20261212_73-Zmo';
    await fs.writeFile(
      path.join(root, 'tasks', 'active', id + '-orchid.md'),
      `---\nid: ${id}\ntitle: Orchid\n---\n`
    );
    const result = await new SearchService().search({
      query: 'Orchid',
      collections: ['tasks-active'],
    });
    expect(result.results[0].metadata?.target).toMatchObject({ taskId: id });
  });

  it.each([
    ['tasks-active', 'tasks-archive'],
    ['tasks-archive', 'tasks-active'],
  ] as const)(
    'accepts URI-only %s hits and rejects conflicting or unrelated labels',
    async (collection, other) => {
      const id = 'task_20261212_73-Zmo';
      const file = `qmd://${collection}/${id}-orchid.md`;
      execFileMock.mockImplementation((_bin, _args, _opts, cb) =>
        cb(
          null,
          JSON.stringify([
            { file: `qmd://${other}/other.md` },
            { file, collection: 'docs' },
            { file, source: other },
            { file, collection, source: other },
            { file, path: 'docs/unrelated.md' },
            { file: 'qmd://docs/doc.md', collection },
            { file },
          ]),
          ''
        )
      );
      const result = await new SearchService().search({
        query: 'Orchid',
        backend: 'qmd',
        collections: [collection],
      });
      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toMatchObject({
        collection,
        path: file,
        metadata: { target: { type: 'task', taskId: id } },
      });
      expect(result.results[0].metadata?.collection).toBeUndefined();
    }
  );

  it('keeps actual docs when QMD also returns retired or conflicting task URIs', async () => {
    process.env.VERITAS_STORAGE = 'sqlite';
    const docs = 'qmd://docs/readme.md';
    execFileMock.mockImplementation((_bin, _args, _opts, cb) =>
      cb(
        null,
        JSON.stringify([
          { file: 'qmd://tasks-active/stale.md' },
          { file: 'qmd://tasks-archive/stale.md', collection: 'docs' },
          { file: 'qmd://tasks-active/stale.md', path: 'docs/display.md' },
          { file: docs, collection: 'tasks-archive' },
          { file: 'qmd://unrelated/not-docs.md' },
          { file: docs },
        ]),
        ''
      )
    );
    const result = await new SearchService().search({
      query: 'Orchid',
      backend: 'qmd',
      collections: ['docs'],
    });
    expect(result.results.map((r) => r.path)).toEqual([docs]);
    expect(taskServiceMock).not.toHaveBeenCalled();
  });

  it('uses scoped SQLite task records and ignores stale markdown and QMD hits', async () => {
    process.env.VERITAS_STORAGE = 'sqlite';
    const db = new SqliteDatabase({ databasePath: ':memory:' });
    const connection = db.open();
    try {
      const repo = new SqliteTaskRepository(db);
      taskServiceMock.mockReturnValue({
        listTasks: () => repo.findAll(),
        listArchivedTasks: () => repo.listArchived(),
      });
      const id = 'task_20261212_73-Zmo';
      const date = '2026-01-01T00:00:00.000Z';
      for (const key of [id, 'task_archive', 'task_other', 'task_deleted']) {
        await repo.create({
          id: key,
          title: 'Orchid',
          description: 'Jasmine token=redact-me',
          created: date,
          updated: date,
          type: 'task',
          priority: 'low',
          status: 'todo',
        });
      }
      await repo.archive('task_archive');
      connection.exec(`
        INSERT INTO workspaces(id,slug,name) VALUES ('other','other','Other');
        UPDATE tasks SET workspace_id='other' WHERE id='task_other';
        UPDATE tasks SET deleted_at='2026-01-02' WHERE id='task_deleted';
      `);
      for (const state of ['active', 'archive'])
        await fs.writeFile(path.join(root, 'tasks', state, 'task_old.md'), 'Orchid retired');
      const service = new SearchService();
      const access = { readLocalSqliteTasks: true };
      const active = await service.search(
        { query: 'Jasmine', collections: ['tasks-active'] },
        access
      );
      expect(active.results).toHaveLength(1);
      expect(active.results[0]).toMatchObject({
        id,
        title: 'Orchid',
        metadata: { source: 'sqlite', target: { type: 'task', taskId: id } },
        snippet: 'Jasmine token: [redacted]',
      });
      const both = await service.search(
        { query: 'Orchid', collections: ['tasks-active', 'tasks-archive'] },
        access
      );
      expect(both.results.map((r) => r.id).sort()).toEqual([id, 'task_archive']);
      const archived = await service.search(
        { query: 'Orchid', collections: ['tasks-archive'], backend: 'qmd' },
        access
      );
      expect(archived.backend).toBe('keyword');
      expect(archived.results.map((r) => r.id)).toEqual(['task_archive']);
      expect(execFileMock).not.toHaveBeenCalled();
      const limited = await service.search(
        { query: 'Orchid', collections: ['tasks-archive', 'tasks-active'], limit: 1 },
        access
      );
      expect(limited.results).toHaveLength(1);
      const stale = {
        collection: 'tasks-active',
        path: 'tasks/active/task_old.md',
        title: 'Orchid retired',
      };
      execFileMock.mockImplementation((_bin, _args, _opts, cb) =>
        cb(
          null,
          JSON.stringify([
            stale,
            { file: 'qmd://tasks-active/stale.md' },
            { file: 'qmd://tasks-archive/stale.md', collection: 'docs' },
            { file: 'qmd://docs/guide.md', id: 'guide', title: 'Orchid guide' },
            { ...stale, collection: 'docs' },
            { ...stale, collection: 'docs', path: 'tasks\\archive\\task_old.md' },
          ]),
          ''
        )
      );
      const mixed = await service.search(
        { query: 'Orchid', collections: ['tasks-active', 'docs'], backend: 'auto' },
        access
      );
      expect(mixed.results.map((r) => r.id).sort()).toEqual(['guide', id]);
      expect(execFileMock.mock.lastCall?.[1]).toEqual([
        'query',
        'Orchid',
        '--json',
        '-n',
        '10',
        '-c',
        'docs',
      ]);
    } finally {
      db.close();
    }
  });

  it('keeps SQLite tasks out of automatic chat context and QMD fallback', async () => {
    process.env.VERITAS_STORAGE = 'sqlite';
    await fs.writeFile(path.join(root, 'tasks', 'active', 'task_old.md'), 'Orchid retired');
    const service = new SearchService();
    expect(
      (await service.search({ query: 'Orchid', collections: ['tasks-active'] })).results
    ).toEqual([]);
    const context = new VeritasContextService();
    execFileMock.mockImplementationOnce((_bin, _args, _opts, cb) =>
      cb(
        null,
        JSON.stringify([
          { collection: 'tasks-active', path: 'tasks/active/task_old.md' },
          { file: 'qmd://tasks-active/retired.md', snippet: 'Orchid retired' },
          { file: 'qmd://tasks-archive/retired.md', collection: 'docs', snippet: 'Orchid retired' },
        ]),
        ''
      )
    );
    expect((await context.buildContext({ message: 'Orchid' })).contextBlock).toBe('');
    execFileMock.mockImplementationOnce((_bin, _args, _opts, cb) =>
      cb(new Error('unavailable'), '', '')
    );
    const fallback = await context.buildContext({ message: 'Orchid' });
    expect(fallback.degraded).toBe(true);
    expect(fallback.contextBlock).toBe('');
    expect(taskServiceMock).not.toHaveBeenCalled();
  });

  it('falls back to keyword search when qmd fails', async () => {
    process.env.VERITAS_SEARCH_BACKEND = 'qmd';
    execFileMock.mockImplementation((_bin, _args, _options, callback) => {
      callback(new Error('qmd not found'), '', '');
    });
    await fs.writeFile(path.join(root, 'docs', 'qmd.md'), '# QMD\n\nlocal retrieval', 'utf-8');

    const result = await new SearchService().search({ query: 'retrieval', limit: 5 });

    expect(result.backend).toBe('keyword');
    expect(result.degraded).toBe(true);
    expect(result.reason).toContain('qmd not found');
    expect(result.results[0].path).toContain('docs/qmd.md');
  });

  it('normalizes qmd json results', async () => {
    process.env.VERITAS_SEARCH_BACKEND = 'qmd';
    execFileMock.mockImplementation((_bin, _args, _options, callback) => {
      callback(
        null,
        JSON.stringify({
          results: [
            {
              path: 'tasks/active/task_1.md',
              title: 'Semantic search',
              snippet: 'QMD result',
              score: 0.92,
              collection: 'tasks-active',
            },
          ],
        }),
        ''
      );
    });

    const result = await new SearchService().search({
      query: 'semantic search',
      collections: ['tasks-active'],
    });

    expect(result.backend).toBe('qmd');
    expect(result.degraded).toBe(false);
    expect(result.results[0]).toMatchObject({
      title: 'Semantic search',
      score: 0.92,
      collection: 'tasks-active',
    });
    expect(execFileMock).toHaveBeenCalledWith(
      'qmd',
      ['query', 'semantic search', '--json', '-n', '10', '-c', 'tasks-active'],
      expect.objectContaining({ cwd: root }),
      expect.any(Function)
    );
  });

  it('searches telemetry events as agent run results with timeline targets', async () => {
    const telemetryEvents: AnyTelemetryEvent[] = [
      {
        id: 'evt-error-1',
        type: 'run.error',
        timestamp: '2026-06-04T18:00:00.000Z',
        taskId: 'task_20260604_search',
        project: 'veritas',
        agent: 'codex',
        attemptId: 'attempt-search-1',
        error: 'Playwright login failed token=super-secret-value',
        stackTrace: 'Error: Playwright login failed',
      },
      {
        id: 'evt-tokens-1',
        type: 'run.tokens',
        timestamp: '2026-06-04T18:01:00.000Z',
        taskId: 'task_20260604_search',
        project: 'veritas',
        agent: 'codex',
        attemptId: 'attempt-search-1',
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
      },
    ];
    telemetryEventsMock.mockResolvedValue(telemetryEvents);

    const result = await new SearchService().search({
      query: 'playwright login',
      collections: ['agent-runs'],
      limit: 5,
    });

    expect(telemetryEventsMock).toHaveBeenCalledWith({ limit: 250 });
    expect(result.results[0]).toMatchObject({
      id: 'telemetry:evt-error-1',
      title: 'codex run.error for task_20260604_search',
      collection: 'agent-runs',
      metadata: {
        source: 'telemetry-event',
        eventId: 'evt-error-1',
        eventType: 'run.error',
        taskId: 'task_20260604_search',
        agent: 'codex',
        attemptId: 'attempt-search-1',
        target: {
          type: 'task',
          taskId: 'task_20260604_search',
          tab: 'timeline',
          timelineAttemptId: 'attempt-search-1',
          timelineEventId: 'evt-error-1',
        },
      },
    });
    expect(result.results[0].snippet).toContain('Playwright login failed');
    expect(result.results[0].snippet).toContain('token: [redacted]');
    expect(result.results[0].snippet).not.toContain('super-secret-value');
  });

  it('refreshes qmd index and embeddings', async () => {
    execFileMock.mockImplementation((_bin, _args, _options, callback) => {
      callback(null, '', '');
    });

    const result = await new SearchService().refreshIndex();

    expect(result).toMatchObject({
      backend: 'qmd',
      updated: true,
      embedded: true,
      commands: ['update', 'embed'],
    });
    expect(execFileMock).toHaveBeenNthCalledWith(
      1,
      'qmd',
      ['update'],
      expect.objectContaining({ cwd: root }),
      expect.any(Function)
    );
    expect(execFileMock).toHaveBeenNthCalledWith(
      2,
      'qmd',
      ['embed'],
      expect.objectContaining({ cwd: root }),
      expect.any(Function)
    );
  });

  it('can refresh qmd index without embedding', async () => {
    execFileMock.mockImplementation((_bin, _args, _options, callback) => {
      callback(null, '', '');
    });

    const result = await new SearchService().refreshIndex({ embed: false });

    expect(result.embedded).toBe(false);
    expect(result.commands).toEqual(['update']);
    expect(execFileMock).toHaveBeenCalledTimes(1);
  });
});
