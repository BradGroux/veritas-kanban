import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AuthContext, AuthenticatedRequest } from '../../middleware/auth.js';
import { searchRoutes } from '../../routes/search.js';
import { errorHandler } from '../../middleware/error-handler.js';

const { mockSearch, mockRefreshIndex } = vi.hoisted(() => ({
  mockSearch: vi.fn(),
  mockRefreshIndex: vi.fn(),
}));

vi.mock('../../services/search-service.js', () => ({
  SEARCH_COLLECTIONS: [
    'tasks-active',
    'tasks-archive',
    'tasks-backlog',
    'docs',
    'prompts',
    'work-products',
    'workflows',
    'workflow-runs',
    'policies',
    'decisions',
    'settings',
    'logs-diagnostics',
    'agent-runs',
    'notifications',
    'maintenance',
    'scheduled-runs',
  ],
  getSearchService: () => ({
    search: mockSearch,
    refreshIndex: mockRefreshIndex,
  }),
}));

describe('searchRoutes', () => {
  let app: express.Express;
  let auth: AuthContext;

  beforeEach(() => {
    vi.clearAllMocks();
    app = express();
    app.use(express.json());
    auth = {
      role: 'read-only',
      isLocalhost: false,
      workspaceId: 'local',
      permissions: ['task:read'],
    };
    app.use((req: AuthenticatedRequest, _res, next) => {
      req.auth = auth;
      next();
    });
    app.use('/api/search', searchRoutes);
    app.use(errorHandler);
  });

  it('POST /api/search returns search results', async () => {
    mockSearch.mockResolvedValue({
      query: 'qmd',
      backend: 'keyword',
      degraded: false,
      elapsedMs: 3,
      results: [],
    });

    const res = await request(app)
      .post('/api/search')
      .send({ query: 'qmd', collections: ['docs'], backend: 'keyword' });

    expect(res.status).toBe(200);
    expect(res.body.backend).toBe('keyword');
    expect(mockSearch).toHaveBeenCalledWith(
      {
        query: 'qmd',
        limit: undefined,
        collections: ['docs'],
        backend: 'keyword',
        minScore: undefined,
      },
      { readLocalSqliteTasks: true }
    );
  });

  it.each([
    { workspaceId: 'remote', permission: 'task:read' },
    { workspaceId: 'local', permission: 'work_product:read' },
  ] as const)(
    'excludes local task collections for $workspaceId / $permission',
    async ({ workspaceId, permission }) => {
      auth.workspaceId = workspaceId;
      auth.permissions = [permission];
      const body = {
        query: 'probe',
        collections: ['tasks-active', 'tasks-archive', 'tasks-backlog'],
        readLocalSqliteTasks: true,
        workspaceId: 'local',
      };
      await request(app).post('/api/search').send(body).expect(403);
      expect(mockSearch).not.toHaveBeenCalled();
      mockSearch.mockResolvedValue({ results: [] });
      await request(app)
        .post('/api/search')
        .send({ ...body, collections: ['docs', 'tasks-active'] })
        .expect(200);
      expect(mockSearch).toHaveBeenCalledWith(expect.objectContaining({ collections: ['docs'] }), {
        readLocalSqliteTasks: false,
      });
      await request(app).post('/api/search').send({ query: 'probe' }).expect(200);
      expect(
        mockSearch.mock.lastCall?.[0].collections.some((name: string) => name.startsWith('tasks-'))
      ).toBe(false);
    }
  );

  it('POST /api/search validates query', async () => {
    const res = await request(app).post('/api/search').send({ query: '' });
    expect(res.status).toBe(400);
    expect(mockSearch).not.toHaveBeenCalled();
  });

  it('POST /api/search accepts expanded universal search collections', async () => {
    mockSearch.mockResolvedValue({
      query: 'runs',
      backend: 'keyword',
      degraded: false,
      elapsedMs: 3,
      results: [],
    });

    const res = await request(app)
      .post('/api/search')
      .send({ query: 'runs', collections: ['workflow-runs', 'logs-diagnostics', 'settings'] });

    expect(res.status).toBe(200);
    expect(mockSearch).toHaveBeenCalledWith(
      {
        query: 'runs',
        limit: undefined,
        collections: ['workflow-runs', 'logs-diagnostics', 'settings'],
        backend: undefined,
        minScore: undefined,
      },
      { readLocalSqliteTasks: true }
    );
  });

  it('POST /api/search/index/refresh refreshes the qmd index', async () => {
    mockRefreshIndex.mockResolvedValue({
      backend: 'qmd',
      updated: true,
      embedded: false,
      elapsedMs: 8,
      commands: ['update'],
    });

    const res = await request(app).post('/api/search/index/refresh').send({ embed: false });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ backend: 'qmd', updated: true, embedded: false });
    expect(mockRefreshIndex).toHaveBeenCalledWith({ embed: false });
  });
});
