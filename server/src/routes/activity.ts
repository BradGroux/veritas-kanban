import { timeline } from '../services/activity-timeline.js';
import { getTaskService } from '../services/task-service.js';
import { getIdentityService } from '../services/identity-service.js';
import { statusHistoryService } from '../services/status-history-service.js';
import {
  authorizePermission,
  hasPermission,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { Router, type Router as RouterType } from 'express';
import {
  activityService,
  type ActivityType,
  type ActivityFilters,
} from '../services/activity-service.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { sendPaginated } from '../middleware/response-envelope.js';
import { authorize } from '../middleware/auth.js';
import { qStr, qNumD } from '../lib/query-helpers.js';

const router: RouterType = Router();

router.get(
  '/completions',
  authorizePermission('task:read'),
  asyncHandler(async (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { projectService } = await import('./projects.js');
    const [activities, tasks, projects] = await Promise.all([
      activityService.getActivities(5000),
      getTaskService().listTasks(),
      projectService.list(true),
    ]);
    const hidden = new Set(projects.filter((p) => p.isHidden).map((p) => p.id));
    const latest = new Map<string, string>();
    for (const a of activities) {
      if (a.type !== 'status_changed' || a.details?.status !== 'done' || a.details?.from === 'done')
        continue;
      const time = Date.parse(a.timestamp);
      if (
        Number.isFinite(time) &&
        (!latest.has(a.taskId) || time > Date.parse(latest.get(a.taskId)!))
      )
        latest.set(a.taskId, a.timestamp);
    }
    res.json(
      tasks
        .filter((t) => !t.deletedAt && (!t.project || !hidden.has(t.project)))
        .map((t) => ({ id: t.id, completed: t.status === 'done' ? latest.get(t.id) : undefined }))
    );
  })
);

router.get(
  '/timeline',
  authorizePermission('task:read'),
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { projectService } = await import('./projects.js');
    const [activities, statuses, tasks, projects] = await Promise.all([
      activityService.getActivities(5000),
      statusHistoryService.getHistory(5000, 0),
      getTaskService().listTasks(),
      projectService.list(true),
    ]);
    const hidden = new Set(projects.filter((p) => p.isHidden).map((p) => p.id));
    const titles = new Map(
      tasks
        .filter((task) => !task.deletedAt && (!task.project || !hidden.has(task.project)))
        .map((t) => [t.id, t.title])
    );
    const human = (id: string) => {
      if (!id || !hasPermission(req.auth, 'workspace:read')) return;
      try {
        return getIdentityService().resolveActiveMembership(id, 'local')?.user.displayName;
      } catch {
        return undefined;
      }
    };
    res.json(
      timeline(activities, statuses, titles, human, qStr(req.query.actor), qStr(req.query.before))
    );
  })
);

// GET /api/activity - Get activities with optional filters
// Query params:
//   ?limit=50        — max items to return (default 50)
//   ?page=1          — page number (1-indexed; 0 or omitted = no pagination wrapper)
//   ?agent=Veritas   — filter by agent name
//   ?type=task_created — filter by activity type
//   ?taskId=task_123 — filter by specific task
//   ?since=ISO       — only activities at or after this timestamp
//   ?until=ISO       — only activities at or before this timestamp
// All filters are combinable.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const limit = qNumD(req.query.limit, 50);
    const page = qNumD(req.query.page, 0);

    const filters: ActivityFilters = {};
    const agent = qStr(req.query.agent);
    const type = qStr(req.query.type);
    const taskId = qStr(req.query.taskId);
    const since = qStr(req.query.since);
    const until = qStr(req.query.until);
    if (agent) filters.agent = agent;
    if (type) filters.type = type as ActivityType;
    if (taskId) filters.taskId = taskId;
    if (since) filters.since = since;
    if (until) filters.until = until;

    const hasFilters = Object.keys(filters).length > 0;

    // If pagination is requested, use the sendPaginated helper
    if (page > 0) {
      const offset = (page - 1) * limit;
      const { items, total } = await activityService.getActivitiesPage(
        limit,
        hasFilters ? filters : undefined,
        offset
      );
      sendPaginated(res, items, { page, limit, total });
    } else {
      const activities = await activityService.getActivities(
        limit,
        hasFilters ? filters : undefined
      );
      res.json(activities);
    }
  })
);

// GET /api/activity/filters - Get available filter options (distinct agents and types)
router.get(
  '/filters',
  asyncHandler(async (_req, res) => {
    const [agents, types] = await Promise.all([
      activityService.getDistinctAgents(),
      activityService.getDistinctTypes(),
    ]);
    res.json({ agents, types });
  })
);

// DELETE /api/activity - Clear all activities
router.delete(
  '/',
  authorize('admin'),
  asyncHandler(async (_req, res) => {
    await activityService.clearActivities();
    res.status(204).send();
  })
);

export default router;
