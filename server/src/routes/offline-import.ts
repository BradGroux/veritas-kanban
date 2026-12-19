import { Router, type Router as RouterType } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { maxImportRows } from '@veritas-kanban/shared';
import { asyncHandler } from '../middleware/async-handler.js';
import { ValidationError, ForbiddenError } from '../middleware/error-handler.js';
import { type AuthenticatedRequest } from '../middleware/auth.js';
import { actorFromRequest } from '../utils/concurrency.js';
import { getTaskService } from '../services/task-service.js';
import { getBacklogService } from '../services/backlog-service.js';
import { projectService } from './projects.js';
import { auditLog } from '../services/audit-service.js';
import { broadcastTaskChange } from '../services/broadcast-service.js';

const router: RouterType = Router();
const project = z.string().min(1).max(200);
const batch = z.uuid();
const data = z
  .object({
    project,
    origin: z.enum(['github', 'jira', 'linear']),
    rows: z
      .array(
        z
          .object({
            row: z.number().int().positive(),
            externalId: z.string().max(120),
            title: z.string().max(200),
            repository: z.string().max(200).optional(),
            error: z.string().max(180).optional(),
          })
          .strict()
      )
      .min(1)
      .max(maxImportRows),
  })
  .strict();
const request = z.discriminatedUnion('action', [
  data.extend({ action: z.literal('preview') }),
  data.extend({ action: z.literal('apply'), batch }),
  z.object({ action: z.literal('undo'), project, batch }).strict(),
]);
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success)
      throw new ValidationError('Invalid import. Review fields and the row limit.');
    const input = parsed.data;
    if (!(await projectService.visibleDirectory()).some((p) => p.id === input.project))
      throw new ForbiddenError('Project unavailable');
    const actor = actorFromRequest(req as AuthenticatedRequest);
    const tasks = getTaskService();
    if (input.action === 'undo') {
      const result = await tasks.undoIssueImport(input.batch, actor, input.project);
      for (const id of result.archived) broadcastTaskChange('archived', id);
      await auditLog({
        action: 'tasks.import.undo',
        actor,
        resource: input.batch,
        details: { count: result.archived.length },
      });
      res.json(result);
      return;
    }
    const apply = input.action === 'apply';
    const report = await tasks.importIssues(
      { ...input, batch: input.action === 'apply' ? input.batch : randomUUID() },
      actor,
      apply,
      async () =>
        (await getBacklogService().listBacklogTasks({ limit: Number.MAX_SAFE_INTEGER })).tasks
    );
    if (apply) {
      const created = report.rows.filter((row) => row.result === 'created');
      for (const row of created) if (row.taskId) broadcastTaskChange('created', row.taskId);
      await auditLog({
        action: 'tasks.import.apply',
        actor,
        resource: report.batch,
        details: { origin: report.origin, count: created.length },
      });
    }
    res.json(report);
  })
);
export default router;
