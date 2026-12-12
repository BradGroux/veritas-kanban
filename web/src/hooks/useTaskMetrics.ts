import { TokenCostAccumulator, type AggregateCostSource } from '@veritas-kanban/shared';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/helpers';
import type {
  AnyTelemetryEvent,
  RunTelemetryEvent,
  TokenTelemetryEvent,
} from '@veritas-kanban/shared';

const API_BASE = '/api';

export interface AttemptMetrics {
  attemptId: string;
  startTime: string;
  endTime?: string;
  agent: string;
  model?: string;
  durationMs?: number;
  success?: boolean;
  error?: string;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  totalTokens: number;
  cost: number;
  costSource: AggregateCostSource;
}

export interface AggregatedTaskMetrics {
  taskId: string;
  totalRuns: number;
  successfulRuns: number;
  failedRuns: number;
  successRate: number;
  totalDurationMs: number;
  avgDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheTokens: number;
  totalTokens: number;
  totalCost: number;
  costSource: AggregateCostSource;
  lastRun?: AttemptMetrics;
  attempts: AttemptMetrics[];
}

async function fetchTaskTelemetry(taskId: string): Promise<AnyTelemetryEvent[]> {
  return apiFetch<AnyTelemetryEvent[]>(
    `${API_BASE}/telemetry/events/task/${encodeURIComponent(taskId)}`
  );
}

export function aggregateMetrics(
  taskId: string,
  events: AnyTelemetryEvent[]
): AggregatedTaskMetrics {
  // Group events by attempt/session
  const attemptMap = new Map<
    string,
    {
      started?: RunTelemetryEvent;
      completed?: RunTelemetryEvent;
      error?: RunTelemetryEvent;
      tokens?: TokenTelemetryEvent[];
    }
  >();

  const overall = new TokenCostAccumulator();
  const latestStart = new Map<string, string>();
  // The API returns newest first. Resolve events without IDs after their starts,
  // including starts emitted at the same timestamp. Leave the query cache intact.
  const chronological = [...events].sort(
    (a, b) =>
      Date.parse(a.timestamp) - Date.parse(b.timestamp) ||
      Number(b.type === 'run.started') - Number(a.type === 'run.started')
  );
  for (const event of chronological) {
    if (!event.taskId || event.taskId !== taskId) continue;

    if (event.type === 'run.started') {
      const key = event.attemptId ?? event.id;
      const attempt = attemptMap.get(key) ?? {};
      attempt.started = event;
      if (!attempt.tokens) latestStart.set(event.agent, key);
      attemptMap.set(key, attempt);
    } else if (event.type === 'run.completed' || event.type === 'run.error') {
      let key = event.attemptId;
      if (!key) {
        for (const [candidate, attempt] of attemptMap) {
          if (attempt.started?.agent === event.agent && !attempt.completed && !attempt.error) {
            key = candidate;
            break;
          }
        }
      }
      key ??= event.id;
      const attempt = attemptMap.get(key) ?? {};
      if (event.type === 'run.completed') attempt.completed = event;
      else attempt.error = event;
      attemptMap.set(key, attempt);
    } else if (event.type === 'run.tokens') {
      // Count each token record exactly once, including multiple records per attempt.
      overall.add(event);
      const key = event.attemptId ?? latestStart.get(event.agent) ?? event.id;
      if (latestStart.get(event.agent) === key) latestStart.delete(event.agent);
      const attempt = attemptMap.get(key) ?? {};
      (attempt.tokens ??= []).push(event);
      attemptMap.set(key, attempt);
    }
  }

  // Convert to AttemptMetrics array
  const attempts: AttemptMetrics[] = [];

  for (const [key, data] of attemptMap.entries()) {
    const cost = new TokenCostAccumulator();
    const tokens = data.tokens ?? [];
    for (const event of tokens) cost.add(event);
    const attempt: AttemptMetrics = {
      attemptId: key,
      startTime:
        data.started?.timestamp ||
        data.completed?.timestamp ||
        data.error?.timestamp ||
        tokens[0]?.timestamp ||
        '',
      endTime: data.completed?.timestamp ?? data.error?.timestamp,
      agent:
        data.started?.agent ||
        data.completed?.agent ||
        data.error?.agent ||
        tokens[0]?.agent ||
        'unknown',
      model: data.started?.model || tokens[0]?.model,
      durationMs: data.completed?.durationMs,
      success: data.completed?.success ?? (data.error ? false : undefined),
      error: data.completed?.error || data.error?.error,
      inputTokens: tokens.reduce((sum, e) => sum + e.inputTokens, 0),
      outputTokens: tokens.reduce((sum, e) => sum + e.outputTokens, 0),
      cacheTokens: tokens.reduce((sum, e) => sum + (e.cacheTokens ?? 0), 0),
      totalTokens: tokens.reduce(
        (sum, e) => sum + (e.totalTokens ?? e.inputTokens + e.outputTokens),
        0
      ),
      cost: cost.amount,
      costSource: cost.source,
    };

    if (attempt.startTime) {
      attempts.push(attempt);
    }
  }

  // Sort by start time (newest first)
  attempts.sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime());

  // Calculate aggregates
  const runsWithOutcome = attempts.filter((a) => a.success !== undefined);
  const successfulRuns = runsWithOutcome.filter((a) => a.success === true).length;
  const failedRuns = runsWithOutcome.filter((a) => a.success === false).length;
  const totalRuns = runsWithOutcome.length || attempts.length;

  const durationsMs = attempts
    .map((a) => a.durationMs)
    .filter((duration) => duration !== undefined);
  const totalDurationMs = durationsMs.reduce((sum, d) => sum + d, 0);
  const avgDurationMs = durationsMs.length > 0 ? totalDurationMs / durationsMs.length : 0;

  const totalInputTokens = attempts.reduce((sum, a) => sum + a.inputTokens, 0);
  const totalOutputTokens = attempts.reduce((sum, a) => sum + a.outputTokens, 0);
  const totalCacheTokens = attempts.reduce((sum, a) => sum + a.cacheTokens, 0);
  const totalTokens = attempts.reduce((sum, a) => sum + a.totalTokens, 0);

  return {
    taskId,
    totalRuns,
    successfulRuns,
    failedRuns,
    successRate: totalRuns > 0 ? successfulRuns / totalRuns : 0,
    totalDurationMs,
    avgDurationMs,
    totalInputTokens,
    totalOutputTokens,
    totalCacheTokens,
    totalTokens,
    totalCost: overall.amount,
    costSource: overall.source,
    lastRun: attempts[0],
    attempts,
  };
}

export function useTaskMetrics(taskId: string | undefined) {
  return useQuery({
    queryKey: ['taskMetrics', taskId],
    queryFn: async () => {
      if (!taskId) return null;
      const events = await fetchTaskTelemetry(taskId);
      return aggregateMetrics(taskId, events);
    },
    enabled: !!taskId,
    staleTime: 30000, // 30 seconds
    refetchInterval: 60000, // Refresh every minute
  });
}
