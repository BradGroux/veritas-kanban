import { exceptionDecision } from '../services/task-service.js';
import { explainMove } from '../services/move-policy.js';
import { humanDecision } from '../services/human-review.js';
import { workLinks } from '../services/work-links.js';
import { isDirectLocalOwnerRequest } from '../utils/direct-loopback.js';
import { assignmentSchema } from '../services/task-assignment.js';
import { toBoardTask } from '@veritas-kanban/shared';
import { assertLegacyAttemptEditable } from '../utils/task-attempt-edit.js';
import { Router, type NextFunction, type Response, type Router as RouterType } from 'express';
import { z } from 'zod';
import { getTaskService } from '../services/task-service.js';
import { WorktreeService } from '../services/worktree-service.js';
import { activityService } from '../services/activity-service.js';
import { getBlockingService } from '../services/blocking-service.js';
import { getGitHubSyncService } from '../services/github-sync-service.js';
import { getDelegationService } from '../services/delegation-service.js';
import { getProgressService } from '../services/progress-service.js';
import {
  BOARD_COLUMN_ID_PATTERN,
  TASK_PRIORITIES,
  type CreateTaskInput,
  type UpdateTaskInput,
  type Task,
  type TaskBoardMoveReceipt,
  type TaskSummary,
  type MoveTaskInput,
} from '@veritas-kanban/shared';
import { broadcastTaskChange } from '../services/broadcast-service.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { requireLocalAgentCapability } from '../middleware/local-agent-capability.js';
import { resolveEvidence } from '../services/commit-evidence.js';
import {
  ForbiddenError,
  InternalError,
  NotFoundError,
  ValidationError,
} from '../middleware/error-handler.js';
import { sendPaginated } from '../middleware/response-envelope.js';
import { setLastModified } from '../middleware/cache-control.js';
import { sanitizeTaskFields, stripHtml } from '../utils/sanitize.js';
import { auditLog } from '../services/audit-service.js';
import {
  hasPermission,
  authorizePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import {
  actorFromRequest,
  assertFreshRevision,
  expectedRevisionFromRequest,
  setRevisionHeaders,
} from '../utils/concurrency.js';
import type { TaskIdentityDiagnostics } from '../services/task-identity-diagnostics.js';
import { TaskExecutionPolicySchema } from '../schemas/task-envelope-schemas.js';
import { MoveTaskBodySchema, ReorderTasksBodySchema } from '../schemas/task-mutation-schemas.js';
import { GitBranchNameSchema } from '../schemas/git-ref-schemas.js';
import { createLogger } from '../lib/logger.js';

const router: RouterType = Router();
const log = createLogger('tasks-route');
const taskService = getTaskService();
const worktreeService = new WorktreeService();
const blockingService = getBlockingService();
const delegationService = getDelegationService();
const progressService = getProgressService();
const BOARD_MOVE_ACTIVITY_RETRY_DELAYS_MS = [0, 100, 1_000, 5_000] as const;
// The durable receipt records completion. Only concurrent repairs need process-local state.
const boardMoveAuditReconciliations = new Map<string, Promise<boolean>>();

function writeBoardMoveActivity(task: Task, receipt: TaskBoardMoveReceipt) {
  const actor = task.updatedBy ?? 'system:unknown';
  return activityService.logActivityOnce(
    receipt.operationId,
    receipt.sourceStatus === task.status ? 'task_updated' : 'status_changed',
    task.id,
    task.title,
    {
      from: receipt.sourceStatus,
      status: task.status,
      position: task.position,
      actor,
    },
    task.agent,
    actor
  );
}

function waitForBoardMoveActivityRetry(delayMs: number): Promise<void> {
  if (delayMs === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, delayMs);
    timer.unref();
  });
}

async function retryBoardMoveActivity(
  task: Task,
  writeActivity: () => ReturnType<typeof activityService.logActivityOnce>
): Promise<void> {
  const operationId = task.lastBoardMove?.operationId;
  if (!operationId) return;
  for (const delayMs of BOARD_MOVE_ACTIVITY_RETRY_DELAYS_MS) {
    await waitForBoardMoveActivityRetry(delayMs);
    try {
      const repaired = await writeActivity();
      if (await finalizeBoardMoveAudit(task)) {
        if (repaired.created) {
          broadcastTaskChange('updated', task.id, undefined, { operationId });
        }
        return;
      }
    } catch {
      // Continue through the bounded retry schedule.
    }
  }
  log.error({ taskId: task.id, operationId }, 'Board move activity retry schedule exhausted');
}

async function finalizeBoardMoveAudit(task: Task): Promise<boolean> {
  const receipt = task.lastBoardMove;
  if (!receipt) return true;
  if (receipt.auditCompletedAt) return true;
  if (!(await taskService.reconcileBoardMoveTelemetry(task))) return false;
  const completed = await taskService.markBoardMoveAuditComplete(task.id, receipt.operationId);
  return (
    completed?.lastBoardMove?.operationId === receipt.operationId &&
    typeof completed.lastBoardMove.auditCompletedAt === 'string'
  );
}

async function reconcileBoardMoveAudit(task: Task): Promise<boolean> {
  const receipt = task.lastBoardMove;
  if (!receipt || receipt.auditCompletedAt) return true;
  const operationId = receipt.operationId;
  const reconciliationKey = `${task.id}:${operationId}`;
  const pending = boardMoveAuditReconciliations.get(reconciliationKey);
  if (pending) return pending;

  const reconciliation = (async () => {
    try {
      // Keep the repair registered until both projections settle, even if one fails.
      const [activity, telemetry] = await Promise.allSettled([
        writeBoardMoveActivity(task, receipt),
        taskService.reconcileBoardMoveTelemetry(task),
      ]);
      if (activity.status === 'rejected') throw activity.reason;
      if (telemetry.status === 'rejected') throw telemetry.reason;
      if (!telemetry.value) return false;
      const completed = await taskService.markBoardMoveAuditComplete(task.id, operationId);
      if (
        completed?.lastBoardMove?.operationId !== operationId ||
        !completed.lastBoardMove.auditCompletedAt
      ) {
        return false;
      }
      if (activity.value.created) {
        broadcastTaskChange('updated', task.id, undefined, { operationId });
      }
      return true;
    } catch (error) {
      log.warn(
        { taskId: task.id, operationId, err: error },
        'Board move audit reconciliation remains pending'
      );
      return false;
    }
  })();
  boardMoveAuditReconciliations.set(reconciliationKey, reconciliation);
  try {
    return await reconciliation;
  } finally {
    boardMoveAuditReconciliations.delete(reconciliationKey);
  }
}

function requireAdminForCleanupOverride(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (req.query.force !== 'true') {
    next();
    return;
  }
  authorizePermission('admin:manage')(req, res, next);
}

function attachTaskIdentityDiagnostics(res: Response, diagnostics: TaskIdentityDiagnostics): void {
  if (!diagnostics.hasConflicts) return;

  res.set('X-Veritas-Task-Identity-Conflicts', String(diagnostics.conflictCount));
  res.locals.taskIdentityDiagnostics = diagnostics;
}

async function getRouteTaskIdentityDiagnostics(): Promise<TaskIdentityDiagnostics> {
  const { getBacklogService } = await import('../services/backlog-service.js');
  return getBacklogService().getTaskIdentityDiagnostics();
}

// Validation schemas
const reviewCommentSchema = z.object({
  id: z.string(),
  file: z.string(),
  line: z.number(),
  content: z.string(),
  created: z.string(),
});

export const reviewScoresSchema = z.array(z.number().int().min(0).max(10)).length(4);

const subtaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  completed: z.boolean(),
  created: z.string(),
  acceptanceCriteria: z.array(z.string()).optional(),
  criteriaChecked: z.array(z.boolean()).optional(),
});

const createTaskSchema = z.object({
  startingChecks: z
    .array(z.string().max(500).transform(stripHtml).pipe(z.string().trim().min(1)))
    .max(50)
    .optional(),
  requireActiveProject: z.boolean().optional(),
  title: z.string().min(1).max(200),
  description: z.string().optional().default(''),
  type: z.string().optional().default('code'),
  status: z.string().min(1).max(50).regex(BOARD_COLUMN_ID_PATTERN).optional(),
  priority: z.enum(TASK_PRIORITIES).optional().default('medium'),
  project: z.string().optional(),
  sprint: z.string().optional(),
  dueDate: z.iso.date().nullish(),
  assignment: assignmentSchema.nullish(),
  agent: z.string().max(50).optional(), // "auto" | agent type slug
  executionPolicy: TaskExecutionPolicySchema.optional(),
  reviewScores: reviewScoresSchema.optional(),
  reviewComments: z.array(reviewCommentSchema).optional(),
  subtasks: z.array(subtaskSchema).optional(),
  blockedBy: z.array(z.string()).optional(),
});

const gitSchema = z
  .object({
    repo: z.string().optional(),
    branch: GitBranchNameSchema.optional(),
    baseBranch: GitBranchNameSchema.optional(),
    worktreePath: z.string().optional(),
  })
  .optional();

const attemptSchema = z
  .object({
    id: z.string(),
    agent: z.string().min(1).max(80),
    status: z.enum(['pending', 'running', 'complete', 'failed']),
    started: z.string().optional(),
    ended: z.string().optional(),
    provider: z.string().max(80).optional(),
    model: z.string().max(160).optional(),
    threadId: z.string().max(240).optional(),
    cloudUrl: z.string().max(500).optional(),
    cloudTarget: z.string().max(240).optional(),
    orchestration: z.unknown().optional(),
    // Authoritative run contracts are written only by launch/finalization services.
    taskEnvelope: z.never().optional(),
    completionResult: z.never().optional(),
  })
  .optional();

const createWorktreeRequestSchema = z
  .object({
    allowStaleBase: z.boolean().optional(),
    staleBaseAcknowledgement: z
      .object({
        reason: z.string().trim().min(1).max(1000),
      })
      .strict()
      .optional(),
    leaseSeconds: z
      .number()
      .int()
      .min(60)
      .max(365 * 24 * 60 * 60)
      .optional(),
  })
  .strict()
  .superRefine((request, context) => {
    if (request.allowStaleBase && !request.staleBaseAcknowledgement) {
      context.addIssue({
        code: 'custom',
        path: ['staleBaseAcknowledgement'],
        message: 'A reason is required when allowStaleBase is true.',
      });
    }
  });

const deleteWorktreeRequestSchema = z
  .object({
    force: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
    reason: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .superRefine((request, context) => {
    if (request.force && !request.reason) {
      context.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'An explicit reason is required when force=true.',
      });
    }
  });

function parseWorktreeRequest<T>(schema: z.ZodType<T>, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new ValidationError('Validation failed', error.issues);
    }
    throw error;
  }
}

const automationSchema = z
  .object({
    sessionKey: z.string().optional(),
    spawnedAt: z.string().optional(),
    completedAt: z.string().optional(),
    result: z.string().optional(),
  })
  .optional();

const applyTemplateSchema = z.object({
  templateId: z.string().min(1, 'Template ID is required'),
  templateName: z.string().optional(),
  fieldsChanged: z.array(z.string()).optional(),
});

// Task ID format validation (production: task_YYYYMMDD_XXXXXX)
const taskIdSchema = z
  .string()
  .regex(/^task_(\d{8}_[a-zA-Z0-9_-]{1,20}|[a-zA-Z0-9_-]+)$/, 'Invalid task ID format');

const addDependencySchema = z
  .object({
    depends_on: taskIdSchema.optional(),
    blocks: taskIdSchema.optional(),
  })
  .strict()
  .refine((data) => (data.depends_on && !data.blocks) || (!data.depends_on && data.blocks), {
    message: 'Must provide either depends_on or blocks (not both)',
  });

const blockedReasonSchema = z
  .object({
    category: z.enum(['waiting-on-feedback', 'technical-snag', 'prerequisite', 'other']),
    note: z.string().optional(),
  })
  .optional()
  .nullable();

const reviewStateSchema = z.object({
  decision: z.enum(['approved', 'changes-requested', 'rejected']).optional(),
  decidedAt: z.string().optional(),
  summary: z.string().optional(),
});

const githubSchema = z
  .object({
    issueNumber: z.number().int().positive(),
    repo: z.string().min(1),
  })
  .optional();

const updateTaskSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  type: z.string().optional(),
  status: z.string().min(1).max(50).regex(BOARD_COLUMN_ID_PATTERN).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  project: z.string().optional(),
  sprint: z.string().optional(),
  dueDate: z.iso.date().nullish(),
  assignment: assignmentSchema.nullish(),
  agent: z.string().max(50).optional(),
  executionPolicy: TaskExecutionPolicySchema.optional(),
  git: gitSchema,
  github: githubSchema,
  attempt: attemptSchema,
  reviewComments: z.array(reviewCommentSchema).optional(),
  reviewScores: reviewScoresSchema.optional(),
  review: reviewStateSchema.optional(),
  subtasks: z.array(subtaskSchema).optional(),
  autoCompleteOnSubtasks: z.boolean().optional(),
  blockedBy: z.array(z.string()).optional(),
  blockedReason: blockedReasonSchema,
  plan: z.string().optional(),
  automation: automationSchema,
  position: z.number().optional(),
  expectedRevision: z.number().int().min(0).optional(),
});

// Progress schemas
const appendProgressSchema = z.object({
  section: z.string().min(1),
  content: z.string().min(1),
});

// === Core CRUD Routes ===

const taskListQuerySchema = z.object({
  status: z.string().optional(),
  priority: z.string().optional(),
  type: z.string().optional(),
  project: z.string().optional(),
  agent: z.string().optional(),
  search: z.string().optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
  view: z.string().optional(),
  fields: z.string().optional(),
});

/**
 * @openapi
 * /api/tasks:
 *   get:
 *     summary: List tasks
 *     description: >
 *       List tasks with optional pagination, filtering, and field selection.
 *       When page/limit are omitted, returns all tasks as a flat array (backward-compatible).
 *       When page or limit is provided, returns a paginated response with Link headers.
 *     tags: [Tasks]
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1 }
 *         description: Page number (1-indexed). Enables paginated response.
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200, default: 50 }
 *         description: Items per page
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *         description: Filter by status (comma-separated, e.g. "todo,in-progress")
 *       - in: query
 *         name: priority
 *         schema: { type: string }
 *         description: Filter by priority (comma-separated, e.g. "high,medium")
 *       - in: query
 *         name: type
 *         schema: { type: string }
 *         description: Filter by type (comma-separated)
 *       - in: query
 *         name: project
 *         schema: { type: string }
 *         description: Filter by project name (exact match)
 *       - in: query
 *         name: agent
 *         schema: { type: string }
 *         description: Filter by agent name (exact match)
 *       - in: query
 *         name: view
 *         schema: { type: string, enum: [summary, board] }
 *         description: '"summary" returns TaskSummary objects; "board" returns bounded card content'
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Case-insensitive search across full title, description and ID
 *       - in: query
 *         name: fields
 *         schema: { type: string }
 *         description: Comma-separated field names to include (always includes "id")
 *     responses:
 *       200:
 *         description: Task list (flat array or paginated object)
 *         content:
 *           application/json:
 *             schema:
 *               oneOf:
 *                 - type: array
 *                   items:
 *                     $ref: '#/components/schemas/Task'
 *                 - $ref: '#/components/schemas/PaginatedResponse'
 */
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const parsed = taskListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new ValidationError('Invalid task list query', parsed.error.issues);
    const query = parsed.data;
    if (query.view === 'quick-find') {
      const { projectService } = await import('./projects.js');
      const { taskTypeService } = await import('./task-types.js');
      const { findActiveTasks } = await import('../services/quick-find.js');
      const [tasks, projects, types] = await Promise.all([
        taskService.listTasks(),
        projectService.visibleDirectory(),
        taskTypeService.list(false),
      ]);
      res.set('Cache-Control', 'private, no-store');
      res.json(
        findActiveTasks(
          tasks,
          query.search ?? '',
          new Map(projects.map((p) => [p.id, p.label])),
          new Map(types.filter((t) => !t.isHidden).map((t) => [t.id, t.label]))
        )
      );
      return;
    }
    // Preserve the flat response when neither pagination parameter is present.
    const paginate = query.page !== undefined || query.limit !== undefined;
    const page = Math.max(1, parseInt(query.page || '1', 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(query.limit || '50', 10) || 50));
    const offset = (page - 1) * limit;

    const splitFilter = (value?: string) =>
      value ? value.split(',').map((part) => part.trim()) : undefined;
    const statuses = splitFilter(query.status);
    const priorities = splitFilter(query.priority);
    const types = splitFilter(query.type);
    const project = query.project;
    const agent = query.agent?.trim().slice(0, 100);
    const search = query.search?.toLowerCase();
    const sqlitePage = paginate
      ? taskService.listTaskPage({
          offset,
          limit,
          statuses,
          priorities,
          types,
          project,
          agent,
          search,
        })
      : undefined;

    let tasks = sqlitePage?.tasks ?? (await taskService.listTasks());
    for (const task of sqlitePage?.pendingBoardMoves ?? tasks) {
      if (task.lastBoardMove) void reconcileBoardMoveAudit(task);
    }
    attachTaskIdentityDiagnostics(res, await getRouteTaskIdentityDiagnostics());

    // The unpaginated and file-backed paths retain the existing filters and search.
    if (!sqlitePage) {
      if (statuses) tasks = tasks.filter((task) => statuses.includes(task.status));
      if (priorities) tasks = tasks.filter((task) => priorities.includes(task.priority));
      if (types) tasks = tasks.filter((task) => types.includes(task.type));
      if (project) tasks = tasks.filter((task) => task.project === project);
      if (agent) tasks = tasks.filter((task) => task.agent === agent);
      if (search) {
        tasks = tasks.filter(
          (task) =>
            task.title.toLowerCase().includes(search) ||
            task.description.toLowerCase().includes(search) ||
            task.id.toLowerCase().includes(search)
        );
      }
    }

    const total = sqlitePage?.total ?? tasks.length;
    if (sqlitePage) {
      setLastModified(res, sqlitePage.lastModified);
    } else {
      if (tasks.length > 0) {
        const newest = tasks.reduce((a, b) =>
          new Date(a.updated || a.created) > new Date(b.updated || b.created) ? a : b
        );
        setLastModified(res, newest.updated || newest.created);
      }
      if (paginate) tasks = tasks.slice(offset, offset + limit);
    }

    // --- Field selection / summary view ---
    const viewParam = query.view;
    const fieldsParam = query.fields;

    let result: unknown[];

    if (fieldsParam) {
      // Explicit field selection — always include "id"
      const requestedFields = new Set(fieldsParam.split(',').map((f) => f.trim()));
      requestedFields.add('id');

      result = tasks.map((task) => {
        const picked: Record<string, unknown> = {};
        for (const field of requestedFields) {
          if (field in task) {
            picked[field] = (task as unknown as Record<string, unknown>)[field];
          }
        }
        return picked;
      });
    } else if (viewParam === 'board') {
      result = tasks.map((task) => {
        const row = toBoardTask(task);
        if (task.assignment?.assigneeId)
          row.boardSummary.assigneeName = taskService.assigneeName(task);
        return row;
      });
    } else if (viewParam === 'summary') {
      // Summary mode: lightweight board-view payload
      result = tasks.map((task): TaskSummary => ({
        id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
        type: task.type,
        project: task.project,
        sprint: task.sprint,
        dueDate: task.dueDate,
        assignment: task.assignment,
        created: task.created,
        updated: task.updated,
        subtasks: task.subtasks,
        verificationSteps: task.verificationSteps,
        blockedBy: task.blockedBy,
        blockedReason: task.blockedReason,
        position: task.position,
        boardRank: task.boardRank,
        attachmentCount: task.attachments?.length ?? 0,
        deliverableCount: task.deliverables?.length ?? 0,
        github: task.github,
        timeTracking: task.timeTracking
          ? {
              totalSeconds: task.timeTracking.totalSeconds,
              isRunning: task.timeTracking.isRunning,
            }
          : undefined,
        attempt: task.attempt,
      }));
    } else {
      // Full response — strip empty arrays to reduce payload
      result = tasks.map((task) => {
        const out: Record<string, unknown> = { ...task };
        // Remove empty reviewComments
        if (Array.isArray(out.reviewComments) && (out.reviewComments as unknown[]).length === 0) {
          delete out.reviewComments;
        }
        return out;
      });
    }

    // --- Response ---
    if (paginate) {
      const totalPages = Math.ceil(total / limit);

      // RFC 5988 Link headers for pagination
      const links: string[] = [];
      const baseUrl = `${req.protocol}://${req.get('host')}${req.baseUrl}${req.path}`;
      const buildLink = (p: number, rel: string) => {
        const url = new URL(baseUrl);
        // Preserve existing query params
        for (const [k, v] of Object.entries(req.query)) {
          if (k !== 'page') url.searchParams.set(k, String(v));
        }
        url.searchParams.set('page', String(p));
        links.push(`<${url.toString()}>; rel="${rel}"`);
      };

      if (page > 1) buildLink(1, 'first');
      if (page > 1) buildLink(page - 1, 'prev');
      if (page < totalPages) buildLink(page + 1, 'next');
      if (totalPages > 0) buildLink(totalPages, 'last');

      if (links.length > 0) {
        res.set('Link', links.join(', '));
      }

      sendPaginated(res, result, { page, limit, total });
    } else {
      // Backward-compatible flat array response
      res.json(result);
    }
  })
);

/**
 * @openapi
 * /api/tasks/counts:
 *   get:
 *     summary: Get task counts by status
 *     description: >
 *       Returns total task counts for each status (backlog, todo, in-progress, blocked, done)
 *       and archived count. NO time filtering — counts ALL tasks across entire history.
 *       Optimized for sidebar display.
 *     tags: [Tasks]
 *     responses:
 *       200:
 *         description: Task counts by status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 backlog:
 *                   type: number
 *                   description: Number of tasks in backlog
 *                 todo:
 *                   type: number
 *                   description: Number of tasks in todo status
 *                 in-progress:
 *                   type: number
 *                   description: Number of tasks in in-progress status
 *                 blocked:
 *                   type: number
 *                   description: Number of tasks in blocked status
 *                 done:
 *                   type: number
 *                   description: Number of tasks in done status
 *                 archived:
 *                   type: number
 *                   description: Number of archived tasks
 */
router.get(
  '/counts',
  asyncHandler(async (_req, res) => {
    const { getBacklogService } = await import('../services/backlog-service.js');
    const backlogService = getBacklogService();

    // Get all active tasks and count by status
    const tasks = await taskService.listTasks();
    const counts: Record<string, number> = {
      backlog: 0,
      todo: 0,
      'in-progress': 0,
      blocked: 0,
      done: 0,
      archived: 0,
    };

    // Count active tasks by status
    for (const task of tasks) {
      counts[task.status] ??= 0;
      counts[task.status]++;
    }

    // Get backlog count
    counts.backlog = await backlogService.getBacklogCount();

    // Get archived count
    const archived = await taskService.listArchivedTasks();
    counts.archived = archived.length;

    res.json(counts);
  })
);

// POST /api/tasks/reorder - Reorder tasks within a column
router.post(
  '/reorder',
  asyncHandler(async (req, res) => {
    let orderedIds: string[];
    try {
      ({ orderedIds } = ReorderTasksBodySchema.parse(req.body));
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }
    const updated = await taskService.reorderTasks(orderedIds);
    broadcastTaskChange('reordered');
    res.json({ updated: updated.length });
  })
);

/**
 * @openapi
 * /api/tasks/{id}/move:
 *   post:
 *     summary: Atomically move a task on the board
 *     tags: [Tasks]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: If-Match
 *         required: true
 *         schema: { type: string }
 *         description: ETag containing the task revision loaded by the client
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [operationId, sourceStatus, sourcePosition, destinationStatus, destinationIndex]
 *             properties:
 *               operationId: { type: string, format: uuid }
 *               sourceStatus: { type: string }
 *               sourcePosition: { type: number, nullable: true }
 *               destinationStatus: { type: string }
 *               destinationIndex: { type: integer, minimum: 0 }
 *     responses:
 *       200:
 *         description: Committed or idempotently replayed board move
 *       409:
 *         description: Stale task state or reused operation ID
 */
router.post(
  '/:id/move',
  asyncHandler(async (req, res) => {
    let parsed: Omit<MoveTaskInput, 'updatedBy'>;
    try {
      parsed = MoveTaskBodySchema.parse(req.body) as Omit<MoveTaskInput, 'updatedBy'>;
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    const taskId = req.params.id as string;
    const oldTask = await taskService.getTask(taskId);
    if (!oldTask) throw new NotFoundError('Task not found');
    if (
      oldTask.lastBoardMove &&
      oldTask.lastBoardMove.operationId !== parsed.operationId &&
      !(await reconcileBoardMoveAudit(oldTask))
    ) {
      throw new InternalError(
        'The previous board move is committed but its audit record is still pending. Retry shortly.'
      );
    }
    const expectedRevision = expectedRevisionFromRequest(req);
    if (expectedRevision === undefined) {
      throw new ValidationError('A task revision is required for board moves', [
        {
          code: 'EXPECTED_REVISION_REQUIRED',
          message: 'Send the current task revision with If-Match',
          path: ['expectedRevision'],
        },
      ]);
    }

    if (
      parsed.destinationStatus === 'in-progress' &&
      oldTask.status !== 'in-progress' &&
      (oldTask.blockedBy?.length || oldTask.dependencies?.depends_on?.length)
    ) {
      const allTasks = await taskService.listTasks();
      const { allowed, blockers } = blockingService.canMoveToInProgress(oldTask, allTasks);
      if (!allowed) throw new ValidationError('Task is blocked', { blockedBy: blockers });
    }

    const actor = actorFromRequest(req as AuthenticatedRequest);
    const result = await taskService.moveTask(taskId, {
      ...parsed,
      expectedRevision,
      updatedBy: actor,
    });
    if (!result) throw new NotFoundError('Task not found');

    const moveSourceStatus = result.task.lastBoardMove?.sourceStatus ?? oldTask.status;
    let activityCreated = false;
    const writeMoveActivity = () =>
      writeBoardMoveActivity(result.task, {
        ...(result.task.lastBoardMove ?? parsed),
        operationId: result.operationId,
        sourceStatus: moveSourceStatus,
        completedAt: result.task.lastBoardMove?.completedAt ?? result.task.updated,
      });
    try {
      const moveActivity = await writeMoveActivity();
      activityCreated = moveActivity.created;
      await finalizeBoardMoveAudit(result.task);
    } catch (error) {
      log.warn(
        { taskId: result.task.id, operationId: result.operationId, err: error },
        'Board move activity will be retried in the background'
      );
      void retryBoardMoveActivity(result.task, writeMoveActivity);
    }

    if (!result.replayed) {
      broadcastTaskChange('moved', result.task.id, undefined, {
        operationId: result.operationId,
      });
    } else if (activityCreated) {
      broadcastTaskChange('updated', result.task.id, undefined, {
        operationId: result.operationId,
      });
    }

    if (moveSourceStatus !== result.task.status && result.task.github) {
      getGitHubSyncService()
        .syncTaskStatusToGitHub(result.task)
        .catch(() => {
          /* intentionally silent - don't fail the API call */
        });
    }

    setRevisionHeaders(res, 'task', result.task.id, result.task);
    res.json(result);
  })
);

router.get(
  '/execution/summary',
  authorizePermission('task:read'),
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { auth } = req as AuthenticatedRequest;
    if (auth?.workspaceId && auth.workspaceId !== 'local')
      throw new NotFoundError('Workspace not found');
    const { getAdmissionControlService } = await import('../services/admission-control-service.js');
    const { executionSummaries } = await import('../services/task-execution-summary.js');
    const { reservations, queue } = await getAdmissionControlService().executionSnapshot();
    const ids = new Set([...reservations, ...queue].map((entry) => entry.request.taskId));
    const tasks = ids.size
      ? (await taskService.listTasks()).filter((task) => ids.has(task.id))
      : [];
    res.json(executionSummaries(tasks, reservations, queue, Date.now()));
  })
);

router.post(
  '/:id/commits',
  authorizePermission('task:write'),
  requireLocalAgentCapability,
  asyncHandler(async (req, res) => {
    const request = req as AuthenticatedRequest;
    const auth = request.auth;
    if (
      !auth ||
      !isDirectLocalOwnerRequest(req) ||
      (auth.workspaceId && auth.workspaceId !== 'local')
    )
      throw new ForbiddenError('Use a local session to change commit evidence.');
    const parsed = z
      .discriminatedUnion('action', [
        z
          .object({
            action: z.literal('link'),
            id: z.string().regex(/^[a-f0-9]{4,64}$/i),
            repo: z.string().min(1),
          })
          .strict(),
        z
          .object({
            action: z.literal('unlink'),
            id: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
          })
          .strict(),
      ])
      .safeParse(req.body);
    if (!parsed.success) throw new ValidationError('Provide a valid commit ID and action.');
    const input = parsed.data;
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);
    if (!task) throw new NotFoundError('Task not found');
    const expectedRevision = expectedRevisionFromRequest(req);
    if (expectedRevision === undefined)
      throw new ValidationError('Refresh the task before editing evidence.');
    const actor = actorFromRequest(request);
    const stamp = { actor, at: new Date().toISOString() };
    async function resolveLink(repoName: string) {
      if (task?.git?.repo !== repoName)
        throw new ValidationError('Save the selected repository first.');
      const { getConfigService } = await import('../services/config-service.js');
      const repo = (await getConfigService().getConfig()).repos.find((r) => r.name === repoName);
      if (!repo) throw new ValidationError('Check the repository in Settings.');
      return resolveEvidence(repo.path, input.id);
    }
    const link = input.action === 'link' ? await resolveLink(input.repo) : undefined;
    const updated = await taskService.mutateTaskChildren(
      taskId,
      (current) => {
        const entries = current.commitEvidence ?? [];
        const active = entries.find(
          (entry) => entry.id === (link?.id ?? input.id) && !entry.unlinked
        );
        if (link) {
          if (current.git?.repo !== task.git?.repo || active)
            throw new ValidationError('Repository changed or commit already linked.');
          return { commitEvidence: [...entries, { ...link, linked: stamp }], updatedBy: actor };
        }
        if (!active) throw new NotFoundError('Linked commit not found');
        return {
          commitEvidence: entries.map((entry) =>
            entry === active ? { ...entry, unlinked: stamp } : entry
          ),
          updatedBy: actor,
        };
      },
      { expectedRevision }
    );
    if (!updated) throw new NotFoundError('Task not found');
    broadcastTaskChange('updated', updated.id);
    setRevisionHeaders(res, 'task', updated.id, updated);
    res.json(updated);
  })
);

router.get(
  '/:id/history',
  authorizePermission('task:read'),
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { auth } = req as AuthenticatedRequest;
    if (auth?.workspaceId && auth.workspaceId !== 'local')
      throw new NotFoundError('Task not found');
    const cursor = req.query.before;
    if (
      cursor !== undefined &&
      (typeof cursor !== 'string' ||
        !/^[1-9]\d*$/.test(cursor) ||
        !Number.isSafeInteger(Number(cursor)))
    )
      throw new ValidationError('Invalid history revision');
    const showValues =
      hasPermission(auth, 'task:write') &&
      auth?.role !== 'agent' &&
      auth?.workspaceRole !== 'agent' &&
      (auth?.actorType === 'user' ||
        (auth?.isLocalhost === true &&
          auth.role === 'admin' &&
          (auth.authMethod === 'disabled' || auth.authMethod === 'localhost-bypass')));
    const page = await taskService.taskHistory(
      req.params.id as string,
      showValues,
      cursor === undefined ? undefined : Number(cursor)
    );
    if (!page) throw new NotFoundError('Task not found');
    res.json(page);
  })
);

/**
 * @openapi
 * /api/tasks/{id}:
 *   get:
 *     summary: Get a single task
 *     description: Retrieve a task by its ID, including all details.
 *     tags: [Tasks]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: Task ID
 *     responses:
 *       200:
 *         description: Task details
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Task'
 *       404:
 *         description: Task not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const task = await taskService.getTask(req.params.id as string);
    if (!task) {
      throw new NotFoundError('Task not found');
    }
    setLastModified(res, task.updated || task.created);
    setRevisionHeaders(res, 'task', task.id, task);
    res.json(task);
  })
);

// GET /api/tasks/:id/blocking-status - Get task blocking status
router.get(
  '/:id/blocking-status',
  asyncHandler(async (req, res) => {
    const task = await taskService.getTask(req.params.id as string);
    if (!task) {
      throw new NotFoundError('Task not found');
    }

    const allTasks = await taskService.listTasks();
    const blockingStatus = blockingService.getBlockingStatus(task, allTasks);

    res.json(blockingStatus);
  })
);

/**
 * @openapi
 * /api/tasks:
 *   post:
 *     summary: Create a new task
 *     description: Create a task with the given title, type, priority, and optional project/sprint.
 *     tags: [Tasks]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreateTaskInput'
 *     responses:
 *       201:
 *         description: Task created successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Task'
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.post(
  '/',
  asyncHandler(async (req, res) => {
    try {
      var input = createTaskSchema.parse(req.body) as CreateTaskInput;
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }
    if (req.body.playbookChecklist !== undefined) {
      const { checklistInput } = await import('../services/playbook-checklist.js');
      input = await checklistInput(
        (req as AuthenticatedRequest).auth,
        input.title,
        req.body.playbookChecklist
      );
    }
    // Sanitize user-provided text fields to prevent stored XSS
    sanitizeTaskFields(input);
    const authReq = req as AuthenticatedRequest;
    const actor = actorFromRequest(authReq);
    input = { ...input, createdBy: actor, updatedBy: actor };
    if (input.requireActiveProject) {
      const { projectService } = await import('./projects.js');
      if (
        !(await projectService.visibleDirectory()).some((project) => project.id === input.project)
      )
        throw new ValidationError('Project unavailable. Choose another project or No project.');
    }
    const task = await taskService.createTask(input);
    broadcastTaskChange('created', task.id);

    // Log activity
    await activityService.logActivity(
      'task_created',
      task.id,
      task.title,
      {
        type: task.type,
        priority: task.priority,
        project: task.project,
        actor,
      },
      task.agent,
      actor
    );

    // Audit log
    await auditLog({
      action: 'task.create',
      actor,
      resource: task.id,
      details: { title: task.title, type: task.type, priority: task.priority },
    });

    setRevisionHeaders(res, 'task', task.id, task);
    res.status(201).json(task);
  })
);

/**
 * @openapi
 * /api/tasks/{id}:
 *   patch:
 *     summary: Update a task
 *     description: >
 *       Partially update a task. Supports changing status, priority, title, description,
 *       and more. Moving a blocked task to in-progress checks blockedBy dependencies.
 *       Moving out of blocked status auto-clears blockedReason.
 *     tags: [Tasks]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: Task ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/UpdateTaskInput'
 *     responses:
 *       200:
 *         description: Updated task
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Task'
 *       400:
 *         description: Validation error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 *       404:
 *         description: Task not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    let input: UpdateTaskInput;
    try {
      input = updateTaskSchema.parse(req.body) as UpdateTaskInput;
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }
    // Sanitize user-provided text fields to prevent stored XSS
    sanitizeTaskFields(input);

    const oldTask = await taskService.getTask(req.params.id as string);
    if (!oldTask) {
      throw new NotFoundError('Task not found');
    }
    if (input.attempt) assertLegacyAttemptEditable(oldTask.attempt);
    assertFreshRevision(req, 'task', oldTask.id, oldTask);
    // Carry the same precondition to the storage lock. Another client can
    // commit while delegation and dependency checks are in flight.
    const expectedRevision = expectedRevisionFromRequest(req);
    if (expectedRevision !== undefined) input.expectedRevision = expectedRevision;

    const authReq = req as AuthenticatedRequest;
    const actor = actorFromRequest(authReq);
    input = { ...input, updatedBy: actor };

    if (input.review && (oldTask.assignment?.reviewerId || input.assignment?.reviewerId))
      throw new ForbiddenError('Use the assigned human review action.');

    // Check delegation if moving to 'done'
    if (input.status === 'done' && oldTask.status !== 'done') {
      const agentName = authReq.auth?.keyName || actor;

      const delegationCheck = await delegationService.canApprove(agentName, {
        id: oldTask.id,
        priority: oldTask.priority,
        project: oldTask.project,
        tags: [], // Tasks don't have tags yet, but delegation supports them
      });

      if (delegationCheck.allowed) {
        // Log delegated approval
        await delegationService.logApproval({
          taskId: oldTask.id,
          taskTitle: oldTask.title,
          agent: agentName,
        });

        // Add activity log entry noting delegation
        await activityService.logActivity(
          'status_changed',
          oldTask.id,
          oldTask.title,
          {
            from: oldTask.status,
            status: 'done',
            delegated: true,
            delegateAgent: agentName,
            actor,
          },
          agentName,
          actor
        );
      }
      // If delegation check fails, no special handling — the request proceeds normally
      // (human users can still approve, or API keys with admin/agent role)
    }

    // Check if trying to move a blocked task to in-progress.
    // Enforce both legacy blockedBy and canonical dependencies.depends_on (#787).
    if (
      input.status === 'in-progress' &&
      oldTask.status !== 'in-progress' &&
      (oldTask.blockedBy?.length || oldTask.dependencies?.depends_on?.length)
    ) {
      const allTasks = await taskService.listTasks();
      const { allowed, blockers } = blockingService.canMoveToInProgress(oldTask, allTasks);

      if (!allowed) {
        throw new ValidationError('Task is blocked', { blockedBy: blockers });
      }
    }

    // Auto-clear blockedReason when task moves out of blocked status
    if (input.status && input.status !== 'blocked' && oldTask.status === 'blocked') {
      input.blockedReason = null;
    }

    const task = input.attempt
      ? await taskService.updateTask(req.params.id as string, input, {
          protectManagedAttempt: true,
        })
      : await taskService.updateTask(req.params.id as string, input);
    if (!task) {
      throw new NotFoundError('Task not found');
    }
    broadcastTaskChange('updated', task.id);

    // Log activity for status changes
    if (input.status && oldTask.status !== input.status) {
      await activityService.logActivity(
        'status_changed',
        task.id,
        task.title,
        {
          from: oldTask.status,
          status: input.status,
          actor,
        },
        task.agent,
        actor
      );

      // Outbound sync: push status change to linked GitHub issue (fire-and-forget)
      if (task.github) {
        getGitHubSyncService()
          .syncTaskStatusToGitHub(task)
          .catch(() => {
            /* intentionally silent — don't fail the API call */
          });
      }
    } else {
      await activityService.logActivity(
        'task_updated',
        task.id,
        task.title,
        { actor },
        task.agent,
        actor
      );
    }

    setRevisionHeaders(res, 'task', task.id, task);
    res.json(task);
  })
);

/**
 * @openapi
 * /api/tasks/{id}:
 *   delete:
 *     summary: Delete a task
 *     description: Delete (archive) a task by ID.
 *     tags: [Tasks]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: Task ID
 *     responses:
 *       204:
 *         description: Task deleted successfully
 *       404:
 *         description: Task not found
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const task = await taskService.getTask(req.params.id as string);
    const authReqDel = req as AuthenticatedRequest;
    const actor = actorFromRequest(authReqDel);
    const deletedAt = new Date().toISOString();
    const purgeAfter = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const success = await taskService.archiveTask(req.params.id as string, {
      deletedAt,
      deletedBy: actor,
      purgeAfter,
    });
    if (!success) {
      throw new NotFoundError('Task not found');
    }
    broadcastTaskChange('deleted', req.params.id as string);

    // Log activity
    if (task) {
      await activityService.logActivity(
        'task_deleted',
        task.id,
        task.title,
        { actor, deletedAt, deletedBy: actor, purgeAfter, recovery: 'recycle-bin' },
        task.agent,
        actor
      );
    }

    // Audit log
    await auditLog({
      action: 'task.delete',
      actor,
      resource: req.params.id as string,
      details: task
        ? { title: task.title, deletedAt, purgeAfter, recovery: 'recycle-bin' }
        : undefined,
    });

    res.status(204).send();
  })
);

// === Worktree Routes ===

// GET /api/tasks/worktrees/cleanup-preview - Preview stale cleanup candidates
router.get(
  '/worktrees/cleanup-preview',
  asyncHandler(async (_req, res) => {
    res.json(await worktreeService.previewCleanupCandidates());
  })
);

// POST /api/tasks/:id/worktree/adopt - Adopt a validated pre-6.0 worktree
router.post(
  '/:id/worktree/adopt',
  authorizePermission('admin:manage'),
  asyncHandler(async (req, res) => {
    res.status(201).json(await worktreeService.adoptLegacyWorktree(req.params.id as string));
  })
);

// POST /api/tasks/:id/worktree - Create worktree
router.post(
  '/:id/worktree',
  asyncHandler(async (req, res) => {
    const request = parseWorktreeRequest(createWorktreeRequestSchema, req.body ?? {});
    const actor = actorFromRequest(req as AuthenticatedRequest);
    const worktree = await worktreeService.createWorktree(req.params.id as string, {
      ...request,
      ...(request.staleBaseAcknowledgement
        ? {
            staleBaseAcknowledgement: {
              ...request.staleBaseAcknowledgement,
              actor,
            },
          }
        : {}),
    });
    res.status(201).json(worktree);
  })
);

// GET /api/tasks/:id/worktree - Get worktree status
router.get(
  '/:id/worktree',
  asyncHandler(async (req, res) => {
    const status = await worktreeService.getWorktreeStatus(req.params.id as string);
    res.json(status);
  })
);

// GET /api/tasks/:id/worktree/cleanup-preview - Preview cleanup safety
router.get(
  '/:id/worktree/cleanup-preview',
  asyncHandler(async (req, res) => {
    res.json(await worktreeService.previewCleanup(req.params.id as string));
  })
);

// DELETE /api/tasks/:id/worktree - Delete worktree
router.delete(
  '/:id/worktree',
  requireAdminForCleanupOverride,
  asyncHandler(async (req, res) => {
    const request = parseWorktreeRequest(deleteWorktreeRequestSchema, {
      force: typeof req.query.force === 'string' ? req.query.force : undefined,
      reason: typeof req.query.reason === 'string' ? req.query.reason : undefined,
    });
    await worktreeService.deleteWorktree(req.params.id as string, {
      ...request,
      actor: actorFromRequest(req as AuthenticatedRequest),
    });
    res.status(204).send();
  })
);

// POST /api/tasks/:id/worktree/rebase - Rebase worktree
router.post(
  '/:id/worktree/rebase',
  asyncHandler(async (req, res) => {
    const status = await worktreeService.rebaseWorktree(req.params.id as string);
    res.json(status);
  })
);

// POST /api/tasks/:id/worktree/merge - Merge worktree to base branch
router.post(
  '/:id/worktree/merge',
  asyncHandler(async (req, res) => {
    res.json(await worktreeService.mergeWorktree(req.params.id as string));
  })
);

// GET /api/tasks/:id/worktree/open - Get VS Code open command
router.get(
  '/:id/worktree/open',
  asyncHandler(async (req, res) => {
    const command = await worktreeService.openInVSCode(req.params.id as string);
    res.json({ command });
  })
);

// === Template Application Route ===

// POST /api/tasks/:id/apply-template - Apply template to existing task
router.post(
  '/:id/apply-template',
  asyncHandler(async (req, res) => {
    let templateId: string;
    let templateName: string | undefined;
    let fieldsChanged: string[] | undefined;
    try {
      ({ templateId, templateName, fieldsChanged } = applyTemplateSchema.parse(req.body));
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    const task = await taskService.getTask(req.params.id as string);
    if (!task) {
      throw new NotFoundError('Task not found');
    }

    // Log activity for template application
    await activityService.logActivity(
      'template_applied',
      task.id,
      task.title,
      {
        templateId,
        templateName: templateName || 'Unknown',
        fieldsChanged: fieldsChanged || [],
      },
      task.agent
    );

    res.json({ success: true });
  })
);

// === Attachment Context Route ===

// GET /api/tasks/:id/context - Get full task context for agent consumption
router.get(
  '/:id/context',
  asyncHandler(async (req, res) => {
    const { getAttachmentService } = await import('../services/attachment-service.js');
    const attachmentService = getAttachmentService();

    const task = await taskService.getTask(req.params.id as string);
    if (!task) {
      throw new NotFoundError('Task not found');
    }

    // Collect all extracted text and image paths
    const attachments = task.attachments || [];
    const extractedTexts: { filename: string; text: string }[] = [];
    const imagePaths: string[] = [];

    for (const attachment of attachments) {
      // Get extracted text if available
      const text = await attachmentService.getExtractedText(task.id, attachment.id);
      if (text) {
        extractedTexts.push({
          filename: attachment.originalName,
          text,
        });
      }

      // Collect image paths (return download URLs, not filesystem paths)
      if (attachment.mimeType.startsWith('image/')) {
        const url = `/api/tasks/${task.id}/attachments/${attachment.filename}`;
        imagePaths.push(url);
      }
    }

    // Build context object
    const context = {
      taskId: task.id,
      title: task.title,
      description: task.description,
      type: task.type,
      status: task.status,
      priority: task.priority,
      project: task.project,
      sprint: task.sprint,
      dueDate: task.dueDate,
      attachments: {
        count: attachments.length,
        documents: extractedTexts,
        images: imagePaths,
      },
      created: task.created,
      updated: task.updated,
    };

    res.json(context);
  })
);

// POST /api/tasks/:id/demote - Move active task to backlog
router.post(
  '/:id/demote',
  asyncHandler(async (req, res) => {
    const { getBacklogService } = await import('../services/backlog-service.js');
    const backlogService = getBacklogService();

    const task = await backlogService.demoteToBacklog(req.params.id as string);

    // Broadcast change to websocket clients
    broadcastTaskChange('deleted', task.id);

    // Audit log
    const authReq = req as AuthenticatedRequest;
    await auditLog({
      action: 'task.demoted',
      actor: authReq.auth?.keyName || 'unknown',
      resource: task.id,
      details: { title: task.title },
    });

    res.json({ success: true, data: task });
  })
);

// === Bulk Operations ===

const bulkUpdateSchema = z.object({
  ids: z
    .array(z.string())
    .min(1, 'At least one task ID is required')
    .max(100, 'Maximum 100 tasks per bulk operation'),
  status: z.string().min(1).max(50).regex(BOARD_COLUMN_ID_PATTERN),
});

const bulkArchiveSchema = z.object({
  ids: z
    .array(z.string())
    .min(1, 'At least one task ID is required')
    .max(100, 'Maximum 100 tasks per bulk operation'),
});

// POST /api/tasks/bulk-update - Bulk update task status
router.post(
  '/bulk-update',
  asyncHandler(async (req, res) => {
    let input: { ids: string[]; status: string };
    try {
      input = bulkUpdateSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    const updated: string[] = [];
    const failed: string[] = [];

    // Update tasks in parallel for better performance
    const results = await Promise.allSettled(
      input.ids.map(async (id) => {
        const task = await taskService.updateTask(id, { status: input.status });
        if (task) {
          // Log activity for status change
          await activityService.logActivity(
            'status_changed',
            task.id,
            task.title,
            {
              from: task.status,
              status: input.status,
            },
            task.agent
          );
          return { id, success: true };
        }
        return { id, success: false };
      })
    );

    // Collect results
    results.forEach((result, index) => {
      const id = input.ids[index];
      if (result.status === 'fulfilled' && result.value.success) {
        updated.push(id);
      } else {
        failed.push(id);
      }
    });

    // Single broadcast for all changes
    broadcastTaskChange('updated');

    // Audit log
    const authReq = req as AuthenticatedRequest;
    await auditLog({
      action: 'tasks.bulk_update',
      actor: authReq.auth?.keyName || 'unknown',
      resource: 'bulk',
      details: { updated: updated.length, failed: failed.length, status: input.status },
    });

    res.json({ updated, count: updated.length, failed });
  })
);

// POST /api/tasks/bulk-archive-by-ids - Bulk archive tasks by ID list
router.post(
  '/bulk-archive-by-ids',
  asyncHandler(async (req, res) => {
    let input: { ids: string[] };
    try {
      input = bulkArchiveSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    const archived: string[] = [];
    const failed: string[] = [];

    // Archive tasks in parallel for better performance
    const results = await Promise.allSettled(
      input.ids.map(async (id) => {
        const task = await taskService.getTask(id);
        if (task) {
          const success = await taskService.archiveTask(id);
          if (success) {
            // Log activity
            await activityService.logActivity(
              'task_archived',
              task.id,
              task.title,
              undefined,
              task.agent
            );
            return { id, success: true, task };
          }
        }
        return { id, success: false };
      })
    );

    // Collect results
    results.forEach((result, index) => {
      const id = input.ids[index];
      if (result.status === 'fulfilled' && result.value.success) {
        archived.push(id);
      } else {
        failed.push(id);
      }
    });

    // Single broadcast for all changes
    broadcastTaskChange('deleted');

    // Audit log
    const authReq = req as AuthenticatedRequest;
    await auditLog({
      action: 'tasks.bulk_archive',
      actor: authReq.auth?.keyName || 'unknown',
      resource: 'bulk',
      details: { archived: archived.length, failed: failed.length },
    });

    res.json({ archived, count: archived.length, failed });
  })
);

// === Dependency Routes ===

const linkEdit = z
  .object({
    version: z.literal(1),
    workspaceId: z.literal('local'),
    action: z.enum(['add', 'remove']),
    kind: z.enum(['depends_on', 'blocks']),
    targetId: taskIdSchema,
  })
  .strict();

router.get(
  '/:id/helper-context',
  authorizePermission('task:read'),
  authorizePermission('agent:read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const task = await taskService.getTask(taskIdSchema.parse(req.params.id));
    if (!task || task.deletedAt || (req.auth?.workspaceId && req.auth.workspaceId !== 'local'))
      throw new NotFoundError('Task unavailable');
    const { projectService } = await import('./projects.js');
    const project = task.project
      ? (await projectService.visibleDirectory()).find((p) => p.id === task.project)
      : undefined;
    if (task.project && !project) throw new NotFoundError('Task unavailable');
    const { getAgentRegistryService, registeredAgentIsLive } =
      await import('../services/agent-registry-service.js');
    const { verifiedOutput } = await import('../services/task-proof.js');
    const signals = new Map<string, import('@veritas-kanban/shared').HelperSignal>();
    function signal(agent: string) {
      const entry = signals.get(agent) ?? { agent, working: 0, demonstrated: 0 };
      signals.set(agent, entry);
      return entry;
    }
    for (const reg of getAgentRegistryService().list())
      signal(reg.id).registry = registeredAgentIsLive(reg) ? reg.status : 'offline';
    for (const other of await taskService.listTasks()) {
      if (
        other.deletedAt ||
        !other.attempt ||
        other.project !== task.project ||
        other.id === task.id
      )
        continue;
      const current = signal(other.attempt.agent);
      if (['pending', 'running'].includes(other.attempt.status)) current.working++;
      if (other.type === task.type && verifiedOutput(other)) current.demonstrated++;
    }
    res.json({ signals: [...signals.values()], handling: project?.guide?.policy });
  })
);
router.get(
  '/:id/result-history',
  authorizePermission('task:read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const task = await taskService.getTask(taskIdSchema.parse(req.params.id));
    if (!task || task.deletedAt) throw new NotFoundError('Task unavailable');
    if (task.project) {
      const { projectService } = await import('./projects.js');
      if (!(await projectService.visibleDirectory()).some((p) => p.id === task.project))
        throw new NotFoundError('Task unavailable');
    }
    const { resultHistory } = await import('../services/result-history.js');
    const { getIdentityService } = await import('../services/identity-service.js');
    const artifacts: import('@veritas-kanban/shared').WorkProductArtifactMetadata[] = [];
    let files: import('@veritas-kanban/shared').ResultHistory['files'] = 'restricted';
    if (hasPermission(req.auth, 'work_product:read')) {
      try {
        const { getWorkProductArtifactService } =
          await import('../services/work-product-artifact-service.js');
        const service = getWorkProductArtifactService();
        const workspaceId = req.auth?.workspaceId ?? 'local';
        const products = await service.list({ workspaceId, taskId: task.id, limit: 200 });
        for (const product of products) {
          const versions = await service.listVersions({ workspaceId, productId: product.id });
          for (const item of versions)
            if (item.productId === product.id && item.workspaceId === workspaceId)
              artifacts.push(item);
        }
        files = 'available';
      } catch {
        files = 'unavailable';
      }
    }
    res.json(
      resultHistory(task, files, artifacts, (id) => {
        if (!hasPermission(req.auth, 'workspace:read')) return;
        try {
          return getIdentityService().resolveActiveMembership(id, 'local')?.user.displayName;
        } catch {
          return;
        }
      })
    );
  })
);
router.get(
  '/:id/transition-checks',
  authorizePermission('task:read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const target = z.string().max(50).regex(BOARD_COLUMN_ID_PATTERN).parse(req.query.to);
    const task = await taskService.getTask(String(req.params.id));
    if (!task) throw new NotFoundError('Task not found');
    const result = await taskService.previewMove(task, target);
    res.json({
      taskId: task.id,
      revision: task.revision ?? 0,
      target,
      allowed: result.allowed,
      policy: explainMove(req.auth, result, taskService.moveReviewer(task, req.auth)),
      checks: result.gateResults.map(({ gate, passed, message, waivable, exception, source }) => ({
        source,
        id: gate.id,
        waivable,
        exception,
        name: gate.name,
        passed,
        message,
        advisory: !!gate.advisory,
      })),
    });
  })
);

// A reviewer can decide this request without acquiring general task write access.
router.post(
  '/:id/human-review',
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    const input = z.union([humanDecision, exceptionDecision]).parse(req.body);
    const task =
      input.action === 'review-work'
        ? await taskService.reviewWork(String(req.params.id), input, req.auth)
        : await taskService.decideException(String(req.params.id), input, req.auth);
    if (!task) throw new NotFoundError('Task not found');
    broadcastTaskChange('updated', task.id);
    res.json(task);
  })
);

router.get(
  '/:id/links',
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (auth?.workspaceId && auth.workspaceId !== 'local')
      throw new ForbiddenError('Workspace unavailable');
    res.json(workLinks(await taskService.listTasks(), req.params.id as string));
  })
);

router.post(
  '/:id/links',
  asyncHandler(async (req, res) => {
    const auth = (req as AuthenticatedRequest).auth;
    if (auth?.workspaceId && auth.workspaceId !== 'local')
      throw new ForbiddenError('Workspace unavailable');
    const parsed = linkEdit.safeParse(req.body);
    if (!parsed.success) throw new ValidationError('Invalid workspace or relationship');
    const { action, kind, targetId } = parsed.data;
    const id = req.params.id as string;
    const actor = auth?.userId || auth?.keyName || 'unknown';
    const { changed } = await taskService.changeDependency(
      id,
      targetId,
      kind,
      action === 'remove',
      actor
    );
    if (changed) {
      broadcastTaskChange('updated', id);
      broadcastTaskChange('updated', targetId);
      await auditLog({
        action: action === 'add' ? 'tasks.add_dependency' : 'tasks.remove_dependency',
        actor,
        resource: id,
        details: { type: kind, targetId },
      });
    }
    res.json(workLinks(await taskService.listTasks(), id));
  })
);

/**
 * POST /api/tasks/:id/dependencies - Add a dependency
 * Body: { depends_on?: string, blocks?: string }
 */
router.post(
  '/:id/dependencies',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;

    // Validate request body with Zod
    let input: { depends_on?: string; blocks?: string };
    try {
      input = addDependencySchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    const { depends_on, blocks } = input;
    const targetId = depends_on ?? blocks;
    if (!targetId) {
      throw new ValidationError('Must provide either depends_on or blocks');
    }
    const type: 'depends_on' | 'blocks' = depends_on ? 'depends_on' : 'blocks';
    if (!targetId) {
      throw new ValidationError('Either depends_on or blocks is required');
    }

    const task = await taskService.addDependency(taskId, targetId, type);

    // Log activity
    await activityService.logActivity(
      'dependency_added',
      task.id,
      task.title,
      { type, targetId },
      task.agent
    );

    // Broadcast change
    broadcastTaskChange('updated', taskId);

    // Audit log
    const authReq = req as AuthenticatedRequest;
    await auditLog({
      action: 'tasks.add_dependency',
      actor: authReq.auth?.keyName || 'unknown',
      resource: taskId,
      details: { type, targetId },
    });

    setLastModified(res, task.updated);
    res.json(task);
  })
);

/**
 * DELETE /api/tasks/:id/dependencies/:targetId - Remove a dependency
 */
router.delete(
  '/:id/dependencies/:targetId',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const targetId = req.params.targetId as string;

    const task = await taskService.removeDependency(taskId, targetId);

    // Log activity
    await activityService.logActivity(
      'dependency_removed',
      task.id,
      task.title,
      { targetId },
      task.agent
    );

    // Broadcast change
    broadcastTaskChange('updated', taskId);

    // Audit log
    const authReq = req as AuthenticatedRequest;
    await auditLog({
      action: 'tasks.remove_dependency',
      actor: authReq.auth?.keyName || 'unknown',
      resource: taskId,
      details: { targetId },
    });

    setLastModified(res, task.updated);
    res.json(task);
  })
);

/**
 * GET /api/tasks/:id/dependencies - Get all dependencies (both directions)
 */
router.get(
  '/:id/dependencies',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const dependencies = await taskService.getTaskDependencies(taskId);
    res.json(dependencies);
  })
);

/**
 * GET /api/tasks/:id/dependency-graph - Get full dependency tree (recursive)
 */
router.get(
  '/:id/dependency-graph',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const graph = await taskService.getTaskDependencyGraph(taskId);
    res.json(graph);
  })
);

// === Progress Routes ===

/**
 * GET /api/tasks/:id/progress - Get progress file for a task
 */
router.get(
  '/:id/progress',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    const progress = await progressService.getProgress(taskId);

    // Return empty string if no progress file exists yet
    res.json({ content: progress || '' });
  })
);

/**
 * PUT /api/tasks/:id/progress - Update (overwrite) progress file
 */
router.put(
  '/:id/progress',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    const { content } = req.body;

    if (typeof content !== 'string') {
      throw new ValidationError('Content must be a string');
    }

    await progressService.updateProgress(taskId, content);

    res.json({ success: true });
  })
);

/**
 * POST /api/tasks/:id/progress/append - Append content to progress file section
 */
router.post(
  '/:id/progress/append',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    let input: { section: string; content: string };
    try {
      input = appendProgressSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    await progressService.appendProgress(taskId, input.section, input.content);

    res.json({ success: true });
  })
);

// === Checkpoint Routes ===

/**
 * Sanitize checkpoint state: remove any field containing sensitive keywords
 * and redact values matching secret patterns
 */
function sanitizeCheckpointState(state: Record<string, any>): Record<string, any> {
  const sensitiveKeys = [
    'key',
    'token',
    'secret',
    'password',
    'apikey',
    'api_key',
    'bearer',
    'auth',
    'authorization',
    'credential',
    'private',
    'jwt',
    'session',
    'cookie',
    'oauth',
    'client_secret',
    'access_token',
    'refresh_token',
    'api_token',
    'webhook',
  ];

  // Patterns for detecting secret-like values
  const SECRET_VALUE_PATTERNS = [
    /ghp_[a-zA-Z0-9]{36}/, // GitHub PAT
    /sk-[a-zA-Z0-9-]{20,}/, // OpenAI key
    /xox[a-z]-[0-9]+-/, // Slack token
    /Bearer\s+[a-zA-Z0-9\-._~+/]+=*/i, // Bearer token
    /[a-zA-Z0-9+/]{40,}={0,2}/, // Base64 tokens (40+ chars)
  ];

  const sanitized: Record<string, any> = {};

  for (const [key, value] of Object.entries(state)) {
    // Check if key contains any sensitive keyword (case-insensitive)
    const keyLower = key.toLowerCase();
    const isSensitive = sensitiveKeys.some((keyword) => keyLower.includes(keyword));

    if (isSensitive) {
      continue; // Skip sensitive fields
    }

    // Handle arrays: recursively sanitize each item (including primitive strings)
    if (Array.isArray(value)) {
      sanitized[key] = value.map((item) => {
        if (item && typeof item === 'object') {
          return sanitizeCheckpointState(item);
        }
        if (typeof item === 'string') {
          const matchesSecretPattern = SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(item));
          return matchesSecretPattern ? '[REDACTED]' : item;
        }
        return item;
      });
    }
    // Recursively sanitize nested objects
    else if (value && typeof value === 'object') {
      sanitized[key] = sanitizeCheckpointState(value as Record<string, any>);
    }
    // Check string values for secret patterns
    else if (typeof value === 'string') {
      const matchesSecretPattern = SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
      sanitized[key] = matchesSecretPattern ? '[REDACTED]' : value;
    }
    // Non-sensitive primitive values
    else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

const checkpointSchema = z
  .object({
    step: z.number().int().min(0),
    state: z.record(z.string(), z.any()),
  })
  .refine(
    (data) => {
      const stateStr = JSON.stringify(data.state);
      return stateStr.length <= 1024 * 1024; // 1MB limit
    },
    {
      message: 'Checkpoint state exceeds 1MB limit',
    }
  );

/**
 * POST /api/tasks/:id/checkpoint - Save checkpoint data
 */
router.post(
  '/:id/checkpoint',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    let input: { step: number; state: Record<string, any> };
    try {
      input = checkpointSchema.parse(req.body);
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new ValidationError('Validation failed', error.issues);
      }
      throw error;
    }

    // Sanitize the state to remove secrets
    const sanitizedState = sanitizeCheckpointState(input.state);

    // Prepare checkpoint data
    const checkpoint = {
      step: input.step,
      state: sanitizedState,
      timestamp: new Date().toISOString(),
      resumeCount: task.checkpoint?.resumeCount || 0,
    };

    // Update task with checkpoint
    const updatedTask = await taskService.updateTask(taskId, { checkpoint });

    if (!updatedTask) {
      return res.status(404).json({ error: 'Task update failed - task not found' });
    }

    // Broadcast change
    broadcastTaskChange('updated', updatedTask.id);

    res.json({ success: true, checkpoint });
  })
);

/**
 * GET /api/tasks/:id/checkpoint - Get latest checkpoint
 */
router.get(
  '/:id/checkpoint',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    if (!task.checkpoint) {
      res.json({ checkpoint: null });
      return;
    }

    // Check if checkpoint is expired (older than 24h)
    const checkpointTime = new Date(task.checkpoint.timestamp).getTime();

    // Handle invalid timestamps
    if (isNaN(checkpointTime)) {
      await taskService.updateTask(taskId, { checkpoint: undefined });
      res.json({ checkpoint: null, invalid: true });
      return;
    }

    const now = Date.now();
    const age = now - checkpointTime;
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

    if (age > maxAge) {
      // Clear expired checkpoint
      await taskService.updateTask(taskId, { checkpoint: undefined });
      broadcastTaskChange('updated', taskId);
      res.json({ checkpoint: null, expired: true });
      return;
    }

    res.json({ checkpoint: task.checkpoint });
  })
);

/**
 * DELETE /api/tasks/:id/checkpoint - Clear checkpoint
 */
router.delete(
  '/:id/checkpoint',
  asyncHandler(async (req, res) => {
    const taskId = req.params.id as string;
    const task = await taskService.getTask(taskId);

    if (!task) {
      throw new NotFoundError('Task not found');
    }

    // Clear checkpoint by setting it to undefined
    const updatedTask = await taskService.updateTask(taskId, { checkpoint: undefined });

    if (!updatedTask) {
      return res.status(404).json({ error: 'Task update failed - task not found' });
    }

    // Broadcast change
    broadcastTaskChange('updated', updatedTask.id);

    res.json({ success: true });
  })
);

export { router as taskRoutes };
