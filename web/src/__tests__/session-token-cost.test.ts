import { expect, it } from 'vitest';
import { aggregateMetrics } from '@/hooks/useTaskMetrics';
import { formatTokenCost } from '@veritas-kanban/shared';
import type { AnyTelemetryEvent, TokenTelemetryEvent } from '@veritas-kanban/shared';

const event: TokenTelemetryEvent = {
  id: 'usage',
  type: 'run.tokens',
  taskId: 'fixture',
  agent: 'worker',
  timestamp: '2026-01-01T00:00:01Z',
  inputTokens: 100000,
  outputTokens: 0,
};

it('distinguishes unavailable pricing, reported zero and estimates in task detail', () => {
  expect(formatTokenCost(0, 'unknown')).toBe('Unknown');
  expect(formatTokenCost(0, 'reported')).toBe('$0.00 reported');
  expect(formatTokenCost(0.3, 'estimated')).toBe('$0.30 est.');
  expect(formatTokenCost(0.000001, 'estimated')).toBe('<$0.0001 est.');
  expect(formatTokenCost(0.3, 'partial')).toBe('$0.30 known');
});

it('counts a session event only once even when it has no attempt ID', () => {
  const newestFirst: AnyTelemetryEvent[] = [
    { ...event, cost: 0, costSource: 'reported' },
    {
      type: 'run.started',
      id: 'start',
      taskId: 'fixture',
      agent: 'worker',
      timestamp: '2026-01-01T00:00:00Z',
    },
  ];
  const metrics = aggregateMetrics('fixture', newestFirst);
  expect(newestFirst[0].id).toBe('usage');
  expect(metrics.attempts).toHaveLength(1);
  expect(aggregateMetrics('fixture', [...newestFirst].reverse())).toEqual(metrics);
  expect(metrics).toMatchObject({
    totalRuns: 1,
    totalCost: 0,
    costSource: 'reported',
    totalTokens: 100000,
  });
});

it('accumulates multiple token records for one attempt without losing unknown prices', () => {
  const metrics = aggregateMetrics('fixture', [
    { ...event, attemptId: 'one', costSource: 'estimated', cost: 0.3 },
    { ...event, attemptId: 'one', id: 'extra', costSource: 'unknown' },
  ]);
  expect(metrics).toMatchObject({
    totalRuns: 1,
    totalCost: 0.3,
    costSource: 'partial',
    totalTokens: 200000,
  });
  expect(metrics.attempts).toMatchObject([{ cost: 0.3, costSource: 'partial' }]);
});

it('honors explicit outcome IDs for overlapping runs on one agent', () => {
  const base = { taskId: 'fixture', agent: 'worker' };
  const metrics = aggregateMetrics('fixture', [
    {
      ...base,
      type: 'run.error',
      id: 'error',
      attemptId: 'a',
      error: 'stopped',
      timestamp: '2026-01-01T00:00:04Z',
    },
    {
      ...base,
      type: 'run.completed',
      id: 'done',
      attemptId: 'b',
      success: true,
      timestamp: '2026-01-01T00:00:03Z',
    },
    {
      ...event,
      attemptId: 'b',
      timestamp: '2026-01-01T00:00:02Z',
      cost: 0,
      costSource: 'reported',
    },
    {
      ...base,
      type: 'run.started',
      id: 'start-b',
      attemptId: 'b',
      timestamp: '2026-01-01T00:00:01Z',
    },
    {
      ...base,
      type: 'run.started',
      id: 'start-a',
      attemptId: 'a',
      timestamp: '2026-01-01T00:00:00Z',
    },
  ]);
  expect(metrics).toMatchObject({ totalRuns: 2, successfulRuns: 1, failedRuns: 1 });
  expect(metrics.attempts).toMatchObject([
    { attemptId: 'b', success: true, costSource: 'reported', totalTokens: 100000 },
    { attemptId: 'a', success: false, error: 'stopped', costSource: 'unknown', totalTokens: 0 },
  ]);
});
