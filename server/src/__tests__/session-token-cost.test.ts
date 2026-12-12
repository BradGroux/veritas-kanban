import { describe, expect, it, vi } from 'vitest';
import { TelemetryEventIngestionSchema } from '../schemas/telemetry-schemas.js';
import { TelemetryService } from '../services/telemetry-service.js';
import {
  computeTaskCost,
  computeAllMetrics,
  computeAgentComparison,
  computeTrends,
} from '../services/metrics/dashboard-metrics.js';
import { computeBudgetMetrics, computeTokenMetrics } from '../services/metrics/token-metrics.js';
import type { TaskService } from '../services/task-service.js';
import { createTestSqliteDatabase } from '../storage/sqlite/test-helpers.js';

const usage = {
  type: 'run.tokens',
  inputTokens: 100000,
  outputTokens: 0,
  agent: 'fixture',
  taskId: 'example',
};

describe('session token cost attribution', () => {
  it('keeps legacy amounts and rejects inconsistent new source fields', () => {
    for (const extra of [{}, { cost: 0 }, { cost: 0.5 }]) {
      expect(TelemetryEventIngestionSchema.parse({ ...usage, ...extra })).toEqual({
        ...usage,
        ...extra,
      });
    }
    for (const extra of [
      { costSource: 'unknown', cost: 0 },
      { costSource: 'estimated' },
      { costSource: 'reported' },
      { cost: -1 },
    ]) {
      expect(TelemetryEventIngestionSchema.safeParse({ ...usage, ...extra }).success).toBe(false);
    }
  });

  it.each(['file', 'sqlite'] as const)(
    'retains unknown, estimated and zero costs in %s metrics',
    async (storageType) => {
      const fixture = createTestSqliteDatabase();
      vi.stubEnv('VERITAS_STORAGE', storageType);
      vi.stubEnv('VERITAS_SQLITE_PATH', fixture.databasePath);
      const dir = fixture.rootDir;
      const telemetry = new TelemetryService({
        telemetryDir: dir,
        storageType,
        sqliteDatabase: fixture.database,
      });
      const taskService = {
        listTasks: async () => [],
        listArchivedTasks: async () => [],
      } as unknown as TaskService;
      try {
        for (const pricing of [
          { costSource: 'unknown' },
          { costSource: 'reported', cost: 0 },
          { costSource: 'estimated', cost: 0.3 },
        ]) {
          const fields = {
            taskId: pricing.costSource,
            agent: pricing.costSource,
            project: pricing.costSource,
          };
          const record = TelemetryEventIngestionSchema.parse({ ...usage, ...fields, ...pricing });
          await telemetry.emit(record);
          await telemetry.emit(
            TelemetryEventIngestionSchema.parse({
              ...fields,
              type: 'run.completed',
              success: true,
              durationMs: 12,
            })
          );
        }

        const tokens = await computeTokenMetrics(dir, 'all');
        expect(tokens).toMatchObject({
          totalTokens: 300000,
          totalCost: 0.3,
          costSource: 'partial',
        });
        expect((await computeAllMetrics(taskService, dir, 'all')).tokens).toEqual(tokens);
        const tasks = await computeTaskCost(dir, taskService, 'all');
        expect(tasks).toMatchObject({
          totalCost: 0.3,
          costSource: 'partial',
          avgCostPerTask: 0.15,
        });
        expect(tasks.tasks).toHaveLength(3);
        const comparison = await computeAgentComparison(dir, 'all', undefined, 1);
        for (const [source, amount] of [
          ['unknown', 0],
          ['reported', 0],
          ['estimated', 0.3],
        ] as const) {
          expect(tokens.byAgent.find((a) => a.agent === source)).toMatchObject({
            costSource: source,
            totalCost: amount,
            totalTokens: 100000,
          });
          expect(tasks.tasks.find((t) => t.taskId === source)).toMatchObject({
            costSource: source,
            estimatedCost: amount,
            totalTokens: 100000,
          });
          expect(comparison.agents.find((a) => a.agent === source)).toMatchObject({
            costSource: source,
            totalCost: amount,
            avgCostPerRun: amount,
          });
          const budget = await computeBudgetMetrics(dir, 0, 100, 90, source);
          expect(budget).toMatchObject({
            costSource: source,
            estimatedCost: amount,
            totalTokens: 100000,
            status: source === 'unknown' ? 'warning' : 'ok',
          });
        }
        expect(comparison.recommendations.find((r) => r.category === 'cost')).toMatchObject({
          agent: 'reported',
          value: '$0.00 reported/run',
        });
        expect((await computeTrends(dir, 'all')).daily).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              costSource: 'partial',
              costEstimate: 0.3,
              totalTokens: 300000,
            }),
          ])
        );
        expect(await computeBudgetMetrics(dir, 0, 0.2, 90)).toMatchObject({
          costSource: 'partial',
          estimatedCost: 0.3,
          status: 'danger',
        });
        const micro = { project: 'micro', taskId: 'example', agent: 'fixture' };
        await telemetry.emit(
          TelemetryEventIngestionSchema.parse({
            ...usage,
            ...micro,
            inputTokens: 100,
            costSource: 'estimated',
            cost: 0.0003,
          })
        );
        await telemetry.emit(
          TelemetryEventIngestionSchema.parse({
            ...micro,
            type: 'run.completed',
            success: true,
            durationMs: 12,
          })
        );
        const tiny = await computeAgentComparison(dir, 'all', 'micro', 1);
        expect(tiny.recommendations.find((r) => r.category === 'cost')?.value).toBe(
          '$0.0003 est./run'
        );
      } finally {
        telemetry.dispose();
        vi.unstubAllEnvs();
        fixture.cleanup();
      }
    }
  );
});
