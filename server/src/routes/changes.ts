import { z } from 'zod';
import { getTaskService } from '../services/task-service.js';
import { type AuthenticatedRequest, hasPermission } from '../middleware/auth.js';
import { AppError, ForbiddenError } from '../middleware/error-handler.js';
/**
 * Changes Routes
 * Efficient agent polling endpoint for incremental change detection.
 */

import { Router } from 'express';
import { getChangesService } from '../services/changes-service.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { validate } from '../middleware/validate.js';
import { changesQuerySchema } from '../schemas/changes-schemas.js';
import { createHash } from 'crypto';
import { createLogger } from '../lib/logger.js';

const log = createLogger('changes-routes');
const router = Router();
const changesService = getChangesService();

router.get(
  '/inbox',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const auth = req.auth;
    if (
      !auth?.userId ||
      auth.workspaceId !== 'local' ||
      auth.role === 'agent' ||
      auth.workspaceRole === 'agent' ||
      auth.authMethod === 'api-key' ||
      !hasPermission(auth, 'workspace:read') ||
      !hasPermission(auth, 'task:read')
    )
      throw new ForbiddenError('Personal workspace access required');
    const { projectService } = await import('./projects.js');
    const hidden = (await projectService.list(true)).filter((p) => p.isHidden).map((p) => p.id);
    res.json({ items: getTaskService().personalInbox(auth.userId, hidden) });
  })
);

const pageQuery = z.strictObject({
  cursor: z
    .string()
    .max(180)
    .regex(/^(?:start|latest|v1[.]local[.][A-Za-z0-9_-]+[.](?:0|[1-9][0-9]*))$/),
  limit: z
    .string()
    .regex(/^(?:[1-9][0-9]?|100)$/)
    .default('50')
    .transform(Number),
});

router.get(
  '/',
  asyncHandler(async (req: AuthenticatedRequest, res, next) => {
    if (!('cursor' in req.query)) return next('route');
    res.set('Cache-Control', 'private, no-store');
    const auth = req.auth;
    if (
      !auth ||
      !hasPermission(auth, 'task:read') ||
      (auth.workspaceId !== undefined && auth.workspaceId !== 'local') ||
      ((auth.workspaceRole || auth.deviceSessionId || auth.apiTokenId) && !auth.workspaceId)
    )
      throw new ForbiddenError('Workspace task access required');
    const parsed = pageQuery.safeParse(req.query);
    if (!parsed.success)
      throw new AppError(
        400,
        'Use a valid cursor and an optional limit from 1 to 100.',
        'INVALID_CURSOR'
      );
    const { cursor, limit } = parsed.data;
    const { projectService } = await import('./projects.js');
    const hidden = (await projectService.list(true)).filter((p) => p.isHidden).map((p) => p.id);
    const page = getTaskService().taskChangePage(cursor, limit, hidden);
    if (!page)
      throw new AppError(
        409,
        'Ordered changes require SQLite. Use timestamp polling for file storage.',
        'CURSOR_UNAVAILABLE'
      );
    res.json(page);
  })
);

/**
 * GET /api/changes
 * Returns all changes (tasks, comments, activity, broadcasts) since a given timestamp.
 *
 * Query params:
 *   - since (required): ISO 8601 timestamp
 *   - full (optional): boolean — return full objects vs summaries (default: true)
 *   - types (optional): comma-separated list of change types to include
 *                       (default: tasks,comments,activity,broadcasts)
 *
 * ETag support:
 *   - Generates ETag from response hash
 *   - Returns 304 Not Modified if If-None-Match matches
 */
router.get(
  '/',
  validate({ query: changesQuerySchema }),
  asyncHandler(async (req, res) => {
    const {
      since,
      full = true,
      types,
    } = req.query as unknown as {
      since: string;
      full?: boolean;
      types?: string;
    };

    // Get changes from service
    const changes = await changesService.getChangesSince({ since, full, types });

    // Generate ETag from response hash
    // The poll clock advances even when the requested representation is unchanged.
    const responseJson = JSON.stringify({ ...changes, until: undefined });
    res.set('Cache-Control', 'private, no-cache');
    const etag = `W/"${createHash('sha256').update(responseJson).digest('hex').slice(0, 16)}"`;

    // Check If-None-Match header
    const clientEtag = req.headers['if-none-match'];
    if (clientEtag && clientEtag === etag) {
      log.debug({ since, etag }, 'Changes poll: 304 Not Modified');
      return res.status(304).end();
    }

    // Set ETag and return response
    res.setHeader('ETag', etag);

    // Log polling activity
    log.info(
      {
        since,
        until: changes.until,
        totalChanges: changes.summary.totalChanges,
        breakdown: changes.summary.breakdown,
        etag,
      },
      'Changes polled'
    );

    res.json(changes);
  })
);

export { router as changesRoutes };
