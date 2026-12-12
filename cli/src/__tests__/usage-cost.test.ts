import { Command } from 'commander';
import { afterEach, expect, it, vi } from 'vitest';
import { registerUsageCommands } from '../commands/usage.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('../utils/api.js', () => ({ api }));
vi.mock('../utils/find.js', () => ({
  findTask: async () => ({ id: 'task', title: 'Fixture' }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

async function usage(args: string[], totalCost?: number, costSource?: string) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const counts = {
    totalTokens: 100000,
    inputTokens: 100000,
    outputTokens: 0,
    cacheTokens: 0,
    runs: 1,
  };
  const tokens = { ...counts, totalCost, costSource };
  api.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/metrics/task-cost')) {
      return {
        tasks: [
          {
            ...counts,
            taskId: 'task',
            costSource,
            estimatedCost: totalCost,
            avgCostPerRun: totalCost,
          },
        ],
      };
    }
    if (path.startsWith('/api/metrics/duration'))
      return { avgMs: 5, p50Ms: 5, p95Ms: 5, byAgent: [] };
    return { ...tokens, byAgent: [{ ...tokens, agent: 'fixture' }] };
  });
  const program = new Command();
  registerUsageCommands(program);
  await program.parseAsync(['usage', ...args], { from: 'user' });
  return log.mock.calls.map(([line]) => line).join('\n');
}

for (const args of [[], ['--agent', 'fixture'], ['--task', 'task']]) {
  const label = args[0] ?? 'summary';
  it.each([
    ['unknown', 0, 'Unknown'],
    ['reported', 0, '$0.00 reported'],
    ['estimated', 0.0003, '$0.0003 est.'],
    ['partial', 0.3, '$0.30 known'],
  ] as const)(label + ' displays %s pricing', async (source, amount, expected) => {
    const output = await usage(args, amount, source);
    expect(output).toContain('100,000');
    expect(output).toContain(expected);
    expect(output).not.toContain('$1.00');
    if (source === 'unknown') expect(output).not.toContain('$0.00');
    if (source === 'partial' && label === '--task')
      expect(output).toMatch(/Avg Cost\/Run:.*Unknown/);
  });
}

it('does not invent a price for older responses without cost fields', async () => {
  expect(await usage([])).toContain('Unknown');
});

it('preserves the numeric subtotal and source in JSON output', async () => {
  const output = await usage(['--task', 'task', '--json'], 0, 'unknown');
  expect(JSON.parse(output).usage).toMatchObject({ estimatedCost: 0, costSource: 'unknown' });
});
