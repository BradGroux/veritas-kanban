/**
 * Dashboard and composite metrics: all-in-one dashboard, trends, and agent comparison.
 * These are performance-optimized methods that do single-pass file processing.
 */
import { TokenCostAccumulator, formatTokenCost, incompleteCost } from '@veritas-kanban/shared';
import type {
  RunTelemetryEvent,
  TokenTelemetryEvent,
  TelemetryEventType,
} from '@veritas-kanban/shared';
import { TaskService } from '../task-service.js';
import {
  getPeriodStart,
  getPreviousPeriodRange,
  calculateTrend,
  calculateChange,
  percentile,
  formatDurationForRecommendation,
  formatTokensForRecommendation,
  toLocalDateStr,
  getTodayStr,
  getElapsedTodayMs,
} from './helpers.js';
import { getTelemetryStartDate, visitTelemetryEvents } from './telemetry-reader.js';
import { addTokenEvent, createTokenAccumulator, finalizeTokenMetrics } from './token-metrics.js';
import { computeTaskMetrics } from './task-metrics.js';
import type {
  MetricsPeriod,
  TaskMetrics,
  RunMetrics,
  TokenMetrics,
  DurationMetrics,
  TrendComparison,
  AgentBreakdown,
  RunAccumulator,
  DailyTrendPoint,
  TrendsData,
  AgentComparisonData,
  AgentRecommendation,
  AgentComparisonResult,
} from './types.js';
const RUN_TOKEN_EVENT_TYPES: TelemetryEventType[] = ['run.completed', 'run.error', 'run.tokens'];
const DASHBOARD_TREND_EVENT_TYPES: TelemetryEventType[] = [
  'task.created',
  'task.status_changed',
  'task.archived',
  'run.completed',
  'run.error',
  'run.tokens',
];
const UTILIZATION_EVENT_TYPES: TelemetryEventType[] = ['run.started', 'run.completed'];

function getOrInitialize<K, V>(map: Map<K, V>, key: K, create: () => V): V {
  const existing = map.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created = create();
  map.set(key, created);
  return created;
}

/**
 * Get all metrics in one call (for dashboard).
 * Optimized: streams files once and extracts all metrics in single pass.
 */
export async function computeAllMetrics(
  taskService: TaskService,
  telemetryDir: string,
  period: MetricsPeriod = '7d',
  project?: string,
  from?: string,
  to?: string
): Promise<{
  tasks: TaskMetrics;
  runs: RunMetrics;
  tokens: TokenMetrics;
  duration: DurationMetrics;
  trends: TrendComparison;
}> {
  const since = getPeriodStart(period, from);

  // Combined accumulator for single-pass processing
  const runAcc: RunAccumulator = {
    successes: 0,
    failures: 0,
    errors: 0,
    durations: [],
    byAgent: new Map(),
  };

  const tokenAcc = createTokenAccumulator();

  await visitTelemetryEvents(telemetryDir, RUN_TOKEN_EVENT_TYPES, since, project, to, (event) => {
    const eventType = event.type;

    // Process run events
    if (eventType === 'run.completed' || eventType === 'run.error') {
      const runEvent = event as RunTelemetryEvent;
      const agent = runEvent.agent || 'veritas';

      const agentAcc = getOrInitialize(runAcc.byAgent, agent, () => ({
        successes: 0,
        failures: 0,
        errors: 0,
        durations: [],
      }));

      if (eventType === 'run.error') {
        runAcc.errors++;
        agentAcc.errors++;
      } else {
        const isSuccess =
          runEvent.success === true ||
          (runEvent as unknown as Record<string, unknown>).status === 'success';
        if (isSuccess) {
          runAcc.successes++;
          agentAcc.successes++;
        } else {
          runAcc.failures++;
          agentAcc.failures++;
        }
        if (runEvent.durationMs && runEvent.durationMs > 0) {
          runAcc.durations.push(runEvent.durationMs);
          agentAcc.durations.push(runEvent.durationMs);
        }
      }
    }

    if (event.type === 'run.tokens') addTokenEvent(tokenAcc, event);
  });

  // Get task metrics — always current state (not filtered by period).
  // Task status counts represent the current board state, not historical activity.
  // The period filter applies to telemetry events (runs, tokens, duration).
  const tasks = await computeTaskMetrics(taskService, project, null);

  // Build run metrics
  const totalRuns = runAcc.successes + runAcc.failures + runAcc.errors;
  const runByAgent: AgentBreakdown[] = [];
  for (const [agent, data] of runAcc.byAgent.entries()) {
    const agentRuns = data.successes + data.failures + data.errors;
    const avgDuration =
      data.durations.length > 0
        ? Math.round(data.durations.reduce((a, b) => a + b, 0) / data.durations.length)
        : 0;

    runByAgent.push({
      agent,
      runs: agentRuns,
      successes: data.successes,
      failures: data.failures,
      errors: data.errors,
      successRate: agentRuns > 0 ? data.successes / agentRuns : 0,
      avgDurationMs: avgDuration,
      totalTokens: tokenAcc.byAgent.get(agent)?.totalTokens || 0,
    });
  }
  runByAgent.sort((a, b) => b.runs - a.runs);

  const runs: RunMetrics = {
    period,
    runs: totalRuns,
    successes: runAcc.successes,
    failures: runAcc.failures,
    errors: runAcc.errors,
    errorRate: totalRuns > 0 ? (runAcc.failures + runAcc.errors) / totalRuns : 0,
    successRate: totalRuns > 0 ? runAcc.successes / totalRuns : 0,
    byAgent: runByAgent,
  };

  const tokens = finalizeTokenMetrics(tokenAcc, period);

  // Build duration metrics
  runAcc.durations.sort((a, b) => a - b);
  const durationByAgent: DurationMetrics['byAgent'] = [];
  for (const [agent, data] of runAcc.byAgent.entries()) {
    data.durations.sort((a, b) => a - b);
    const agentSum = data.durations.reduce((a, b) => a + b, 0);
    durationByAgent.push({
      agent,
      runs: data.durations.length,
      avgMs: data.durations.length > 0 ? Math.round(agentSum / data.durations.length) : 0,
      p50Ms: percentile(data.durations, 50),
      p95Ms: percentile(data.durations, 95),
    });
  }
  durationByAgent.sort((a, b) => b.runs - a.runs);

  const durationSum = runAcc.durations.reduce((a, b) => a + b, 0);
  const duration: DurationMetrics = {
    period,
    runs: runAcc.durations.length,
    avgMs: runAcc.durations.length > 0 ? Math.round(durationSum / runAcc.durations.length) : 0,
    p50Ms: percentile(runAcc.durations, 50),
    p95Ms: percentile(runAcc.durations, 95),
    byAgent: durationByAgent,
  };

  // Calculate trends by comparing with previous period
  const previousRange = getPreviousPeriodRange(period, from, to);

  // If trends can't be calculated for this period (e.g., 'all' or missing custom dates), use flat trends
  if (!previousRange) {
    const trends: TrendComparison = {
      runsTrend: 'flat',
      runsChange: 0,
      successRateTrend: 'flat',
      successRateChange: 0,
      tokensTrend: 'flat',
      tokensChange: 0,
      durationTrend: 'flat',
      durationChange: 0,
    };
    return { tasks, runs, tokens, duration, trends };
  }

  // Quick accumulator for previous period (runs, tokens, duration only)
  let prevRuns = 0,
    prevSuccesses = 0,
    prevTokens = 0,
    prevDurationSum = 0,
    prevDurationCount = 0;

  await visitTelemetryEvents(
    telemetryDir,
    RUN_TOKEN_EVENT_TYPES,
    previousRange.since,
    project,
    previousRange.until,
    (event) => {
      if (event.timestamp < previousRange.since || event.timestamp >= previousRange.until) return;

      if (event.type === 'run.completed') {
        const runEvent = event as RunTelemetryEvent;
        prevRuns++;
        const wasSuccess =
          runEvent.success === true ||
          (runEvent as unknown as Record<string, unknown>).status === 'success';
        if (wasSuccess) prevSuccesses++;
        if (runEvent.durationMs && runEvent.durationMs > 0) {
          prevDurationSum += runEvent.durationMs;
          prevDurationCount++;
        }
      } else if (event.type === 'run.error') {
        prevRuns++;
      } else if (event.type === 'run.tokens') {
        const tokenEvent = event as TokenTelemetryEvent;
        prevTokens += tokenEvent.totalTokens ?? tokenEvent.inputTokens + tokenEvent.outputTokens;
      }
    }
  );

  const prevSuccessRate = prevRuns > 0 ? prevSuccesses / prevRuns : 0;
  const prevAvgDuration = prevDurationCount > 0 ? prevDurationSum / prevDurationCount : 0;

  const trends: TrendComparison = {
    runsTrend: calculateTrend(runs.runs, prevRuns, true),
    runsChange: calculateChange(runs.runs, prevRuns),
    successRateTrend: calculateTrend(runs.successRate, prevSuccessRate, true),
    successRateChange: calculateChange(runs.successRate * 100, prevSuccessRate * 100),
    tokensTrend: calculateTrend(tokens.totalTokens, prevTokens, false), // Lower is better
    tokensChange: calculateChange(tokens.totalTokens, prevTokens),
    durationTrend: calculateTrend(duration.avgMs, prevAvgDuration, false), // Lower is better
    durationChange: calculateChange(duration.avgMs, prevAvgDuration),
  };

  return { tasks, runs, tokens, duration, trends };
}

/**
 * Get historical trends data aggregated by day
 */
export async function computeTrends(
  telemetryDir: string,
  period: MetricsPeriod,
  project?: string,
  from?: string,
  to?: string
): Promise<TrendsData> {
  const since = getPeriodStart(period, from);

  // Accumulator per day
  const dailyData = new Map<
    string,
    {
      runs: number;
      successes: number;
      failures: number;
      errors: number;
      totalTokens: number;
      inputTokens: number;
      outputTokens: number;
      durations: number[];
      cost: TokenCostAccumulator;
      tasksCreated: number;
      statusChanges: number;
      tasksArchived: number;
    }
  >();

  // Initialize all days in the period
  if (period === 'custom' && (!from || !to)) {
    throw new Error('Custom trends require from/to');
  }

  let startDate: Date;
  if (since) {
    startDate = new Date(since);
  } else {
    // 'all' period: infer start from the active telemetry backend.
    const firstDate = await getTelemetryStartDate(telemetryDir);
    startDate = firstDate ? new Date(`${firstDate}T00:00:00.000Z`) : new Date();
  }

  const endDate = to ? new Date(to) : new Date();
  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().slice(0, 10);
    dailyData.set(dateStr, {
      runs: 0,
      successes: 0,
      failures: 0,
      errors: 0,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      durations: [],
      cost: new TokenCostAccumulator(),
      tasksCreated: 0,
      statusChanges: 0,
      tasksArchived: 0,
    });
  }

  await visitTelemetryEvents(
    telemetryDir,
    DASHBOARD_TREND_EVENT_TYPES,
    since,
    project,
    to,
    (event) => {
      const dateStr = event.timestamp.slice(0, 10);
      const dayAcc = getOrInitialize(dailyData, dateStr, () => ({
        runs: 0,
        successes: 0,
        failures: 0,
        errors: 0,
        totalTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        durations: [],
        cost: new TokenCostAccumulator(),
        tasksCreated: 0,
        statusChanges: 0,
        tasksArchived: 0,
      }));

      // Count task activity events
      if (event.type === 'task.created') {
        dayAcc.tasksCreated++;
      } else if (event.type === 'task.status_changed') {
        dayAcc.statusChanges++;
      } else if (event.type === 'task.archived') {
        dayAcc.tasksArchived++;
      }

      if (event.type === 'run.completed') {
        const runEvent = event as RunTelemetryEvent;
        dayAcc.runs++;
        const isSuccess =
          runEvent.success === true ||
          (runEvent as unknown as Record<string, unknown>).status === 'success';
        if (isSuccess) {
          dayAcc.successes++;
        } else {
          dayAcc.failures++;
        }
        if (runEvent.durationMs && runEvent.durationMs > 0) {
          dayAcc.durations.push(runEvent.durationMs);
        }
      } else if (event.type === 'run.error') {
        dayAcc.runs++;
        dayAcc.errors++;
      } else if (event.type === 'run.tokens') {
        const tokenEvent = event as TokenTelemetryEvent;
        const totalTokens =
          tokenEvent.totalTokens ?? tokenEvent.inputTokens + tokenEvent.outputTokens;
        dayAcc.totalTokens += totalTokens;
        dayAcc.inputTokens += tokenEvent.inputTokens;
        dayAcc.outputTokens += tokenEvent.outputTokens;
        dayAcc.cost.add(tokenEvent);
      }
    }
  );

  // Convert to sorted array
  const daily: DailyTrendPoint[] = [];
  const sortedDates = [...dailyData.keys()].sort();

  for (const date of sortedDates) {
    const data = dailyData.get(date);
    if (!data) continue;
    const avgDurationMs =
      data.durations.length > 0
        ? Math.round(data.durations.reduce((a, b) => a + b, 0) / data.durations.length)
        : 0;

    daily.push({
      date,
      runs: data.runs,
      successes: data.successes,
      failures: data.failures,
      errors: data.errors,
      successRate: data.runs > 0 ? data.successes / data.runs : 0,
      totalTokens: data.totalTokens,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      costSource: data.cost.source,
      costEstimate: data.cost.amount,
      avgDurationMs,
      tasksCreated: data.tasksCreated,
      statusChanges: data.statusChanges,
      tasksArchived: data.tasksArchived,
    });
  }

  return { period, daily };
}

/**
 * Get agent comparison metrics for recommendations.
 * Aggregates performance data per agent with minimum run threshold.
 */
export async function computeAgentComparison(
  telemetryDir: string,
  period: MetricsPeriod,
  project?: string,
  minRuns = 3
): Promise<AgentComparisonResult> {
  const since = getPeriodStart(period);

  // Per-agent accumulator
  const agentData = new Map<
    string,
    {
      runs: number;
      successes: number;
      failures: number;
      errors: number;
      durations: number[];
      totalTokens: number;
      inputTokens: number;
      outputTokens: number;
      cost: TokenCostAccumulator;
    }
  >();

  await visitTelemetryEvents(
    telemetryDir,
    RUN_TOKEN_EVENT_TYPES,
    since,
    project,
    undefined,
    (event) => {
      const eventType = event.type;

      // Process run events
      if (eventType === 'run.completed' || eventType === 'run.error') {
        const runEvent = event as RunTelemetryEvent;
        const agent = runEvent.agent || 'veritas';

        const acc = getOrInitialize(agentData, agent, () => ({
          runs: 0,
          successes: 0,
          failures: 0,
          errors: 0,
          durations: [],
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cost: new TokenCostAccumulator(),
        }));

        if (eventType === 'run.error') {
          acc.runs++;
          acc.errors++;
        } else {
          acc.runs++;
          const isSuccess =
            runEvent.success === true ||
            (runEvent as unknown as Record<string, unknown>).status === 'success';
          if (isSuccess) {
            acc.successes++;
          } else {
            acc.failures++;
          }
          if (runEvent.durationMs && runEvent.durationMs > 0) {
            acc.durations.push(runEvent.durationMs);
          }
        }
      }

      // Process token events
      if (eventType === 'run.tokens') {
        const tokenEvent = event as TokenTelemetryEvent;
        const agent = tokenEvent.agent || 'veritas';

        const acc = getOrInitialize(agentData, agent, () => ({
          runs: 0,
          successes: 0,
          failures: 0,
          errors: 0,
          durations: [],
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cost: new TokenCostAccumulator(),
        }));
        const totalTokens =
          tokenEvent.totalTokens ?? tokenEvent.inputTokens + tokenEvent.outputTokens;

        acc.totalTokens += totalTokens;
        acc.inputTokens += tokenEvent.inputTokens;
        acc.outputTokens += tokenEvent.outputTokens;
        acc.cost.add(tokenEvent);
      }
    }
  );

  // Build comparison data for agents meeting minimum runs threshold
  const agents: AgentComparisonData[] = [];

  for (const [agent, data] of agentData.entries()) {
    if (data.runs < minRuns) continue;

    const avgDurationMs =
      data.durations.length > 0
        ? Math.round(data.durations.reduce((a, b) => a + b, 0) / data.durations.length)
        : 0;
    const successRate = data.runs > 0 ? data.successes / data.runs : 0;
    const avgTokensPerRun = data.runs > 0 ? Math.round(data.totalTokens / data.runs) : 0;
    const avgCostPerRun = data.runs > 0 ? data.cost.amount / data.runs : 0;

    agents.push({
      agent,
      runs: data.runs,
      successes: data.successes,
      failures: data.failures + data.errors,
      successRate: Math.round(successRate * 1000) / 10, // e.g., 95.5%
      avgDurationMs,
      avgTokensPerRun,
      totalTokens: data.totalTokens,
      avgCostPerRun,
      costSource: data.cost.source,
      totalCost: data.cost.amount,
    });
  }

  // Sort by runs descending by default
  agents.sort((a, b) => b.runs - a.runs);

  // Generate recommendations
  const recommendations: AgentRecommendation[] = [];

  if (agents.length > 0) {
    // Most reliable (highest success rate)
    const mostReliable = [...agents].sort((a, b) => b.successRate - a.successRate)[0];
    if (mostReliable.successRate >= 80) {
      recommendations.push({
        category: 'reliability',
        agent: mostReliable.agent,
        value: `${mostReliable.successRate}% success rate`,
        reason: `Highest success rate among agents with ${minRuns}+ runs`,
      });
    }

    // Fastest (lowest avg duration)
    const fastest = [...agents]
      .filter((a) => a.avgDurationMs > 0)
      .sort((a, b) => a.avgDurationMs - b.avgDurationMs)[0];
    if (fastest) {
      recommendations.push({
        category: 'speed',
        agent: fastest.agent,
        value: formatDurationForRecommendation(fastest.avgDurationMs),
        reason: 'Shortest average run duration',
      });
    }

    // Cheapest (lowest avg cost)
    const cheapest = [...agents]
      .filter((a) => !incompleteCost(a.costSource) && a.runs > 0)
      .sort((a, b) => a.avgCostPerRun - b.avgCostPerRun)[0];
    if (cheapest) {
      recommendations.push({
        category: 'cost',
        agent: cheapest.agent,
        value: `${formatTokenCost(cheapest.avgCostPerRun, cheapest.costSource)}/run`,
        reason: 'Lowest average among agents with priced token events',
      });
    }

    // Most efficient (tokens per successful run)
    const efficientAgents = agents
      .filter((a) => a.successes > 0)
      .map((a) => ({
        ...a,
        tokensPerSuccess: Math.round(a.totalTokens / a.successes),
      }))
      .sort((a, b) => a.tokensPerSuccess - b.tokensPerSuccess);

    if (efficientAgents.length > 0) {
      const mostEfficient = efficientAgents[0];
      recommendations.push({
        category: 'efficiency',
        agent: mostEfficient.agent,
        value: `${formatTokensForRecommendation(mostEfficient.tokensPerSuccess)}/success`,
        reason: 'Fewest tokens per successful run',
      });
    }
  }

  return {
    period,
    minRuns,
    agents,
    recommendations,
    totalAgents: agentData.size,
    qualifyingAgents: agents.length,
  };
}

/**
 * Compute cost per task — aggregates token usage and cost by taskId.
 */
export async function computeTaskCost(
  telemetryDir: string,
  taskService: TaskService,
  period: MetricsPeriod,
  project?: string,
  from?: string,
  to?: string
): Promise<import('./types.js').TaskCostMetrics> {
  const since = getPeriodStart(period, from);

  const createEntry = () => ({
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cost: new TokenCostAccumulator(),
    runs: 0,
    totalDurationMs: 0,
  });
  const taskCosts = new Map<string, ReturnType<typeof createEntry>>();
  const overall = new TokenCostAccumulator();

  await visitTelemetryEvents(
    telemetryDir,
    ['run.tokens', 'run.completed'],
    since,
    project,
    to,
    (event) => {
      if (!event.taskId) return;
      if (event.type === 'run.tokens') {
        const existing = getOrInitialize(taskCosts, event.taskId, createEntry);
        existing.inputTokens += event.inputTokens;
        existing.outputTokens += event.outputTokens;
        existing.totalTokens += event.totalTokens ?? event.inputTokens + event.outputTokens;
        existing.cost.add(event);
        overall.add(event);
        existing.runs++;
      } else if (event.type === 'run.completed' && event.durationMs && event.durationMs > 0) {
        getOrInitialize(taskCosts, event.taskId, createEntry).totalDurationMs += event.durationMs;
      }
    }
  );

  // Look up task titles and projects
  const allTasks = await taskService.listTasks();
  const taskMap = new Map(allTasks.map((t) => [t.id, { title: t.title, project: t.project }]));

  let pricedTasks = 0;
  let pricedTotal = 0;
  const tasks: import('./types.js').TaskCostEntry[] = [];

  for (const [taskId, data] of taskCosts) {
    const cost = data.cost.amount;
    if (!data.runs) overall.add({});
    if (!incompleteCost(data.cost.source)) {
      pricedTasks++;
      pricedTotal += cost;
    }
    const taskInfo = taskMap.get(taskId);
    tasks.push({
      taskId,
      taskTitle: taskInfo?.title,
      project: taskInfo?.project || 'unassigned',
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      totalTokens: data.totalTokens,
      costSource: data.cost.source,
      estimatedCost: cost,
      totalDurationMs: data.totalDurationMs,
      runs: data.runs,
      avgCostPerRun: data.runs > 0 ? cost / data.runs : 0,
    });
  }

  // Sort by cost descending
  tasks.sort((a, b) => b.estimatedCost - a.estimatedCost);

  return {
    period,
    tasks,
    costSource: overall.source,
    totalCost: overall.amount,
    avgCostPerTask: pricedTasks ? pricedTotal / pricedTasks : 0,
  };
}

/**
 * Compute agent utilization — active vs idle time from status history.
 */
export async function computeUtilization(
  telemetryDir: string,
  period: MetricsPeriod,
  from?: string,
  to?: string,
  utcOffsetHours?: number
): Promise<import('./types.js').UtilizationMetrics> {
  const since = getPeriodStart(period, from);

  // Track time between run.started and run.completed events per day
  const dailyActive = new Map<string, number>();
  const runStarts = new Map<string, string>(); // agent → start timestamp

  await visitTelemetryEvents(
    telemetryDir,
    UTILIZATION_EVENT_TYPES,
    since,
    undefined,
    to,
    (event) => {
      if (event.type === 'run.started') {
        const agent = event.agent || 'unknown';
        runStarts.set(agent, event.timestamp);
      } else if (event.type === 'run.completed') {
        const runEvent = event as RunTelemetryEvent;
        const agent = runEvent.agent || 'unknown';
        const durationMs = runEvent.durationMs || 0;
        if (durationMs > 0) {
          const dateStr = toLocalDateStr(event.timestamp, utcOffsetHours);
          dailyActive.set(dateStr, (dailyActive.get(dateStr) || 0) + durationMs);
        }
        runStarts.delete(agent);
      }
    }
  );

  // Build daily utilization
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const daily: import('./types.js').DailyUtilization[] = [];
  let totalActiveMs = 0;
  let totalAvailableMs = 0;

  const sortedDates = [...dailyActive.keys()].sort();
  const todayStr = getTodayStr(utcOffsetHours);

  for (const date of sortedDates) {
    const activeMs = dailyActive.get(date) || 0;

    // For the current day, use elapsed time since midnight instead of full 24h
    let availableMs = MS_PER_DAY;
    if (date === todayStr) {
      availableMs = getElapsedTodayMs(utcOffsetHours);
      availableMs = Math.max(availableMs, activeMs); // At least as much as active time
    }

    const idleMs = availableMs - activeMs;
    totalActiveMs += activeMs;
    totalAvailableMs += availableMs;
    daily.push({
      date,
      activeMs,
      idleMs: Math.max(0, idleMs),
      errorMs: 0,
      utilizationPercent: Math.round((activeMs / availableMs) * 10000) / 100,
    });
  }

  const totalMs = totalAvailableMs || 1;
  const totalIdleMs = totalMs - totalActiveMs;

  return {
    period,
    totalActiveMs,
    totalIdleMs: Math.max(0, totalIdleMs),
    totalErrorMs: 0,
    utilizationPercent: Math.round((totalActiveMs / totalMs) * 10000) / 100,
    daily,
  };
}
