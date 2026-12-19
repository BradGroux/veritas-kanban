import { ownerTime } from '../services/metrics/owner-time.js';
import { getPeriodStart } from '../services/metrics/helpers.js';
import { getTaskService } from '../services/task-service.js';
import { getIdentityService } from '../services/identity-service.js';
import { authorizePermission } from '../middleware/auth.js';
import { Router, type Router as RouterType } from 'express';
import { getMetricsService } from '../services/metrics/index.js';
import { asyncHandler } from '../middleware/async-handler.js';
import { validate, type ValidatedRequest } from '../middleware/validate.js';
import {
  MetricsQuerySchema,
  TaskMetricsQuerySchema,
  BudgetMetricsQuerySchema,
  AgentComparisonQuerySchema,
  VelocityQuerySchema,
  type MetricsQuery,
  type TaskMetricsQuery,
  type BudgetMetricsQuery,
  type AgentComparisonQuery,
  type VelocityQuery,
} from '../schemas/metrics-schemas.js';

const router: RouterType = Router();

router.get(
  '/owner-time',
  authorizePermission('task:read'),
  authorizePermission('workspace:read'),
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { period, project, from, to } = req.validated.query;
    const now = Date.now();
    const since = getPeriodStart(period, from);
    const start = period === '24h' ? now - 86400000 : since ? Date.parse(since) : null;
    const end = period === 'custom' ? Date.parse(to ?? '') + 1 : now;
    if (
      (period === 'custom' && start === null) ||
      !Number.isFinite(new Date(end).getTime()) ||
      (start !== null && (!Number.isFinite(start) || start >= end))
    ) {
      res.status(400).json({ error: 'Choose a valid date range.' });
      return;
    }
    const { projectService } = await import('./projects.js');
    const [tasks, projects] = await Promise.all([
      getTaskService().listTasks(),
      projectService.list(true),
    ]);
    const hidden = new Set(projects.filter((p) => p.isHidden).map((p) => p.id));
    const result = ownerTime(
      tasks.filter(
        (t) =>
          !t.deletedAt &&
          (!project || t.project === project) &&
          (!t.project || !hidden.has(t.project))
      ),
      start,
      end,
      now
    );
    const owners = result.owners.map(({ id, ...totals }) => {
      let name = id ? 'Former member' : 'Unassigned';
      if (id) {
        try {
          name =
            getIdentityService().resolveActiveMembership(id, 'local')?.user.displayName ?? name;
        } catch {
          name = 'Unavailable member';
        }
      }
      return { name, ...totals };
    });
    res.json({ ...result, owners });
  })
);

/**
 * GET /api/metrics/tasks
 * Get task counts by status
 */
router.get(
  '/tasks',
  validate({ query: TaskMetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, TaskMetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { project, period, from } = req.validated.query;
    const since = getPeriodStart(period, from);
    const result = await metrics.getTaskMetrics(project, since);
    res.json(result);
  })
);

/**
 * GET /api/metrics/runs
 * Get run metrics (error rate, success rate) with per-agent breakdown
 */
router.get(
  '/runs',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;
    const result = await metrics.getRunMetrics(period, project, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/tokens
 * Get token usage metrics with per-agent breakdown
 */
router.get(
  '/tokens',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;
    const result = await metrics.getTokenMetrics(period, project, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/duration
 * Get run duration metrics with per-agent breakdown
 */
router.get(
  '/duration',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;
    const result = await metrics.getDurationMetrics(period, project, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/all
 * Get all metrics in one call (optimized for dashboard)
 */
router.get(
  '/all',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;
    const result = await metrics.getAllMetrics(period, project, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/failed-runs
 * Get list of failed runs with details
 */
router.get(
  '/failed-runs',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    const result = await metrics.getFailedRuns(period, project, limit, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/trends
 * Get historical trends data aggregated by day
 */
router.get(
  '/trends',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;

    const result = await metrics.getTrends(period, project, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/budget
 * Get monthly budget metrics (current month token/cost usage and projections)
 */
router.get(
  '/budget',
  validate({ query: BudgetMetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, BudgetMetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { project, tokenBudget, costBudget, warningThreshold } = req.validated.query;
    const result = await metrics.getBudgetMetrics(
      tokenBudget,
      costBudget,
      warningThreshold,
      project
    );
    res.json(result);
  })
);

/**
 * GET /api/metrics/agents/comparison
 * Get agent performance comparison with recommendations
 */
router.get(
  '/agents/comparison',
  validate({ query: AgentComparisonQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, AgentComparisonQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, minRuns } = req.validated.query;
    const result = await metrics.getAgentComparison(period, project, minRuns);
    res.json(result);
  })
);

/**
 * GET /api/metrics/velocity
 * Get sprint velocity metrics (tasks completed per sprint with trends)
 */
router.get(
  '/velocity',
  validate({ query: VelocityQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, VelocityQuery>, res) => {
    const metrics = getMetricsService();
    const { project, limit } = req.validated.query;
    const result = await metrics.getVelocityMetrics(project, limit);
    res.json(result);
  })
);

/**
 * GET /api/metrics/task-cost
 * Get cost breakdown per task
 */
router.get(
  '/task-cost',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, project, from, to } = req.validated.query;
    const result = await metrics.getTaskCost(period, project, from, to);
    res.json(result);
  })
);

/**
 * GET /api/metrics/utilization
 * Get agent utilization metrics (active vs idle time)
 */
router.get(
  '/utilization',
  validate({ query: MetricsQuerySchema }),
  asyncHandler(async (req: ValidatedRequest<unknown, MetricsQuery>, res) => {
    const metrics = getMetricsService();
    const { period, from, to, tz } = req.validated.query;
    const result = await metrics.getUtilization(period, from, to, tz);
    res.json(result);
  })
);

export default router;
