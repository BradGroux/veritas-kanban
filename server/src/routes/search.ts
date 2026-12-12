import { Router, type Router as RouterType } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/async-handler.js';
import { hasPermission, type AuthenticatedRequest } from '../middleware/auth.js';
import { ForbiddenError, ValidationError } from '../middleware/error-handler.js';
import { getSearchService } from '../services/search-service.js';
import {
  SEARCH_COLLECTIONS,
  type SearchBackend,
  type SearchCollection,
} from '../services/search-service.js';

const router: RouterType = Router();

const SearchBodySchema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(50).optional(),
  collections: z.array(z.enum(SEARCH_COLLECTIONS)).min(1).max(SEARCH_COLLECTIONS.length).optional(),
  backend: z.enum(['auto', 'qmd', 'keyword']).optional(),
  minScore: z.number().min(0).max(1).optional(),
});

const RefreshBodySchema = z
  .object({
    embed: z.boolean().optional(),
  })
  .optional();

router.post(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const parsed = SearchBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        'Validation failed',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        }))
      );
    }

    const body = parsed.data;
    // The shared search route also accepts work-product readers. The board and
    // task repositories currently serve only the local workspace.
    const canReadTasks =
      (req.auth?.workspaceId ?? 'local') === 'local' && hasPermission(req.auth, 'task:read');
    const collections = canReadTasks
      ? body.collections
      : (body.collections ?? SEARCH_COLLECTIONS).filter((name) => !name.startsWith('tasks-'));
    // An empty selection means all collections in the service.
    if (collections?.length === 0)
      throw new ForbiddenError('Task search requires local task read access');
    const service = getSearchService();
    const result = await service.search(
      {
        query: body.query,
        limit: body.limit,
        collections: collections as SearchCollection[] | undefined,
        backend: body.backend as SearchBackend | undefined,
        minScore: body.minScore,
      },
      { readLocalSqliteTasks: canReadTasks }
    );
    res.json(result);
  })
);

router.post(
  '/index/refresh',
  asyncHandler(async (req, res) => {
    const parsed = RefreshBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(
        'Validation failed',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        }))
      );
    }

    const result = await getSearchService().refreshIndex({ embed: parsed.data?.embed });
    res.json(result);
  })
);

export { router as searchRoutes };
