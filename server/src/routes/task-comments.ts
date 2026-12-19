import { Router, type Router as RouterType } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getTaskService } from '../services/task-service.js';
import { activityService } from '../services/activity-service.js';
import { getGitHubSyncService } from '../services/github-sync-service.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { NotFoundError, ValidationError } from '../middleware/error-handler.js';
import { sanitizeCommentText, sanitizeAuthor } from '../utils/sanitize.js';
import { broadcastTaskChange } from '../services/broadcast-service.js';
import { hasPermission, type AuthenticatedRequest } from '../middleware/auth.js';
import {
  actorFromRequest,
  expectedRevisionFromRequest,
  setRevisionHeaders,
} from '../utils/concurrency.js';

const router: RouterType = Router();
const taskService = getTaskService();

// Validation schemas
const addCommentSchema = z.object({
  mentions: z.array(z.string().min(1).max(180)).max(10).optional(),
  author: z.string().min(1).max(100),
  text: z.string().min(1).max(2000),
});

// POST /api/tasks/:id/comments - Add comment
router.post(
  '/:id/comments',
  asyncHandler(async (req, res) => {
    let author: string, text: string, mentions: string[] | undefined;
    try {
      ({ author, text, mentions } = addCommentSchema.parse(req.body));
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }
    // Sanitize user-provided text fields to prevent stored XSS
    author = sanitizeAuthor(author);
    text = sanitizeCommentText(text);

    const auth = (req as AuthenticatedRequest).auth;
    if (
      mentions?.length &&
      (!auth || auth.workspaceId !== 'local' || !hasPermission(auth, 'workspace:read'))
    )
      throw new ValidationError('Mentions require workspace access');
    const actor = actorFromRequest(req as AuthenticatedRequest);

    const comment = {
      id: `comment_${randomUUID()}`,
      author,
      text,
      timestamp: new Date().toISOString(),
      revision: 1,
      createdBy: actor,
      updatedBy: actor,
    };

    const updatedTask = await taskService.mutateTaskChildren(
      req.params.id as string,
      (task) => ({ comments: [...(task.comments || []), comment], updatedBy: actor }),
      { expectedRevision: expectedRevisionFromRequest(req), mentions }
    );
    if (!updatedTask) {
      throw new NotFoundError('Task not found');
    }

    // Log activity
    await activityService.logActivity(
      'comment_added',
      updatedTask.id,
      updatedTask.title,
      {
        author,
        preview: text.slice(0, 50) + (text.length > 50 ? '...' : ''),
        actor,
      },
      updatedTask.agent,
      actor
    );

    // Broadcast update to all connected WebSocket clients
    broadcastTaskChange('updated', updatedTask.id);

    // Outbound sync: post comment to linked GitHub issue (fire-and-forget)
    if (updatedTask.github) {
      getGitHubSyncService()
        .syncCommentToGitHub(updatedTask, `**${author}:** ${text}`)
        .catch(() => {
          /* intentionally silent — don't fail the API call */
        });
    }

    setRevisionHeaders(res, 'task', updatedTask.id, updatedTask);
    res.status(201).json(updatedTask);
  })
);

// PATCH /api/tasks/:id/comments/:commentId - Edit comment
router.patch(
  '/:id/comments/:commentId',
  asyncHandler(async (req, res) => {
    let text: string;
    try {
      ({ text } = z.object({ text: z.string().min(1) }).parse(req.body));
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }
    // Sanitize user-provided text to prevent stored XSS
    text = sanitizeCommentText(text);

    const actor = actorFromRequest(req as AuthenticatedRequest);

    const updatedTask = await taskService.mutateTaskChildren(
      req.params.id as string,
      (task) => {
        const comments = [...(task.comments || [])];
        const commentIndex = comments.findIndex(
          (c: { id: string; author: string; text: string; timestamp: string }) =>
            c.id === (req.params.commentId as string)
        );
        if (commentIndex === -1) {
          throw new NotFoundError('Comment not found');
        }

        comments[commentIndex] = {
          ...comments[commentIndex],
          text,
          timestamp: comments[commentIndex].timestamp, // preserve original timestamp
          updated: new Date().toISOString(),
          updatedBy: actor,
          revision: (comments[commentIndex]?.revision ?? 1) + 1,
        };
        return { comments, updatedBy: actor };
      },
      { expectedRevision: expectedRevisionFromRequest(req) }
    );
    if (!updatedTask) {
      throw new NotFoundError('Task not found');
    }

    // Broadcast update to all connected WebSocket clients
    broadcastTaskChange('updated', req.params.id as string);

    setRevisionHeaders(res, 'task', updatedTask.id, updatedTask);
    res.json(updatedTask);
  })
);

// DELETE /api/tasks/:id/comments/:commentId - Delete comment
router.delete(
  '/:id/comments/:commentId',
  asyncHandler(async (req, res) => {
    const actor = actorFromRequest(req as AuthenticatedRequest);

    const updatedTask = await taskService.mutateTaskChildren(
      req.params.id as string,
      (task) => {
        const comments = task.comments || [];
        const filtered = comments.filter(
          (c: { id: string; author: string; text: string; timestamp: string }) =>
            c.id !== (req.params.commentId as string)
        );
        if (filtered.length === comments.length) {
          throw new NotFoundError('Comment not found');
        }
        return { comments: filtered, updatedBy: actor };
      },
      { expectedRevision: expectedRevisionFromRequest(req) }
    );
    if (!updatedTask) {
      throw new NotFoundError('Task not found');
    }

    await activityService.logActivity(
      'comment_deleted',
      updatedTask.id,
      updatedTask.title,
      {
        commentId: req.params.commentId as string,
        actor,
      },
      updatedTask.agent,
      actor
    );

    // Broadcast update to all connected WebSocket clients
    broadcastTaskChange('updated', updatedTask.id);

    setRevisionHeaders(res, 'task', updatedTask.id, updatedTask);
    res.json(updatedTask);
  })
);

export { router as taskCommentRoutes };
