import { describe, expect, it, vi } from 'vitest';
const getEvents = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock('../services/telemetry-service.js', () => ({
  getTelemetryService: () => ({ getEvents }),
}));
vi.mock('../services/task-service.js', () => ({ getTaskService: () => ({}) }));
import { getCostPredictionService } from '../services/cost-prediction-service.js';

describe('cost prediction subtask counts', () => {
  it.each([0, 1, 2, 3, 5, 6, 500])('preserves prediction factors for count %i', async (count) => {
    const service = getCostPredictionService();
    const scalar = await service.predict({ subtaskCount: count });
    const stored = await service.predict({ subtasks: Array.from({ length: count }) });
    expect(scalar.factors).toEqual(stored.factors);
    expect(scalar.estimatedCost).toBe(stored.estimatedCost);
  });

  it('uses actual task subtasks when both representations are present', async () => {
    const service = getCostPredictionService();
    const actual = await service.predict({ subtasks: [], subtaskCount: 500 });
    const empty = await service.predict({ subtasks: [] });
    expect(actual.factors).toEqual(empty.factors);
  });
});

it('ignores unpriced history and retains known zero costs for prediction', async () => {
  const event = { type: 'run.tokens', inputTokens: 100000, outputTokens: 0 };
  const unknown = { ...event, taskId: 'unknown', costSource: 'unknown' };
  const service = getCostPredictionService();
  getEvents.mockResolvedValueOnce([unknown]);
  expect(await service.predict({})).toMatchObject({ sampleSize: 0, factors: { baseCost: 0.15 } });

  const rows = [
    unknown,
    { ...event, taskId: 'unknown', cost: 0.8, costSource: 'estimated' },
    { ...event, taskId: 'zero', cost: 0, costSource: 'reported' },
  ];
  getEvents.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows);
  expect(await service.predict({ project: 'test' })).toMatchObject({
    sampleSize: 1,
    estimatedCost: 0,
    factors: { baseCost: 0, projectAdjustment: 1 },
  });
});
