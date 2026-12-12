/**
 * Token-related metrics: token usage and budget tracking.
 */
import { TokenCostAccumulator, type TokenTelemetryEvent } from '@veritas-kanban/shared';
import { getPeriodStart, percentile } from './helpers.js';
import { visitTelemetryEvents } from './telemetry-reader.js';
import type { MetricsPeriod, TokenMetrics, TokenAccumulator, BudgetMetrics } from './types.js';

/**
 * Get token metrics with per-agent breakdown
 */
export async function computeTokenMetrics(
  telemetryDir: string,
  period: MetricsPeriod,
  project?: string,
  from?: string,
  to?: string
): Promise<TokenMetrics> {
  const since = getPeriodStart(period, from);
  const accumulator = createTokenAccumulator();
  await visitTelemetryEvents(telemetryDir, ['run.tokens'], since, project, to, (event) => {
    if (event.type === 'run.tokens') addTokenEvent(accumulator, event);
  });
  return finalizeTokenMetrics(accumulator, period);
}

export function createTokenAccumulator(): TokenAccumulator {
  return {
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheTokens: 0,
    cost: new TokenCostAccumulator(),
    tokensPerRun: [],
    byAgent: new Map(),
  };
}

export function addTokenEvent(acc: TokenAccumulator, event: TokenTelemetryEvent): void {
  const agent = event.agent || 'veritas';
  const total = event.totalTokens ?? event.inputTokens + event.outputTokens;
  let agentAcc = acc.byAgent.get(agent);
  if (!agentAcc) {
    agentAcc = {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      runs: 0,
      cost: new TokenCostAccumulator(),
    };
    acc.byAgent.set(agent, agentAcc);
  }

  for (const totals of [acc, agentAcc]) {
    totals.totalTokens += total;
    totals.inputTokens += event.inputTokens;
    totals.outputTokens += event.outputTokens;
    totals.cacheTokens += event.cacheTokens ?? 0;
    totals.cost.add(event);
  }
  acc.tokensPerRun.push(total);
  agentAcc.runs++;
}

export function finalizeTokenMetrics(
  accumulator: TokenAccumulator,
  period: MetricsPeriod
): TokenMetrics {
  // Sort for percentile calculations
  accumulator.tokensPerRun.sort((a, b) => a - b);

  const runs = accumulator.tokensPerRun.length;
  const avg = runs > 0 ? accumulator.totalTokens / runs : 0;
  const p50 = percentile(accumulator.tokensPerRun, 50);
  const p95 = percentile(accumulator.tokensPerRun, 95);

  // Build per-agent breakdown
  const byAgent: TokenMetrics['byAgent'] = [];
  for (const [agent, data] of accumulator.byAgent.entries()) {
    byAgent.push({
      agent,
      totalTokens: data.totalTokens,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      cacheTokens: data.cacheTokens,
      runs: data.runs,
      totalCost: data.cost.amount,
      costSource: data.cost.source,
    });
  }

  // Sort by totalTokens descending
  byAgent.sort((a, b) => b.totalTokens - a.totalTokens);

  return {
    period,
    totalTokens: accumulator.totalTokens,
    inputTokens: accumulator.inputTokens,
    outputTokens: accumulator.outputTokens,
    cacheTokens: accumulator.cacheTokens,
    totalCost: accumulator.cost.amount,
    costSource: accumulator.cost.source,
    runs,
    perSuccessfulRun: {
      avg: Math.round(avg),
      p50,
      p95,
    },
    byAgent,
  };
}

/**
 * Get monthly budget metrics for the current month
 */
export async function computeBudgetMetrics(
  telemetryDir: string,
  tokenBudget: number,
  costBudget: number,
  warningThreshold: number,
  project?: string
): Promise<BudgetMetrics> {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();

  // Calculate period boundaries
  const periodStart = new Date(year, month, 1);
  const periodEnd = new Date(year, month + 1, 0); // Last day of month
  const daysInMonth = periodEnd.getDate();
  const daysElapsed = now.getDate();
  const daysRemaining = daysInMonth - daysElapsed;

  const since = periodStart.toISOString();
  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const cost = new TokenCostAccumulator();
  await visitTelemetryEvents(telemetryDir, ['run.tokens'], since, project, undefined, (event) => {
    if (event.type !== 'run.tokens') return;
    totalTokens += event.totalTokens ?? event.inputTokens + event.outputTokens;
    inputTokens += event.inputTokens;
    outputTokens += event.outputTokens;
    cost.add(event);
  });
  const estimatedCost = cost.amount;

  // Burn rate calculations
  const tokensPerDay = daysElapsed > 0 ? totalTokens / daysElapsed : 0;
  const costPerDay = daysElapsed > 0 ? estimatedCost / daysElapsed : 0;

  // Projections
  const projectedMonthlyTokens = Math.round(tokensPerDay * daysInMonth);
  const projectedMonthlyCost = costPerDay * daysInMonth;

  // Budget percentages
  const tokenBudgetUsed = tokenBudget > 0 ? (totalTokens / tokenBudget) * 100 : 0;
  const costBudgetUsed = costBudget > 0 ? (estimatedCost / costBudget) * 100 : 0;
  const projectedTokenOverage = tokenBudget > 0 ? (projectedMonthlyTokens / tokenBudget) * 100 : 0;
  const projectedCostOverage = costBudget > 0 ? (projectedMonthlyCost / costBudget) * 100 : 0;

  // Determine status based on highest usage percentage
  let status: 'ok' | 'warning' | 'danger' = 'ok';
  const maxUsage = Math.max(
    tokenBudget > 0 ? tokenBudgetUsed : 0,
    costBudget > 0 ? costBudgetUsed : 0,
    tokenBudget > 0 ? projectedTokenOverage : 0,
    costBudget > 0 ? projectedCostOverage : 0
  );

  if (maxUsage >= 100) {
    status = 'danger';
  } else if (maxUsage >= warningThreshold || (costBudget > 0 && cost.unpriced > 0)) {
    status = 'warning';
  }

  return {
    periodStart: periodStart.toISOString().slice(0, 10),
    periodEnd: periodEnd.toISOString().slice(0, 10),
    daysInMonth,
    daysElapsed,
    daysRemaining,
    totalTokens,
    inputTokens,
    outputTokens,
    costSource: cost.source,
    estimatedCost,
    tokensPerDay: Math.round(tokensPerDay),
    costPerDay: Math.round(costPerDay * 100) / 100,
    projectedMonthlyTokens,
    projectedMonthlyCost: Math.round(projectedMonthlyCost * 100) / 100,
    tokenBudget,
    costBudget,
    tokenBudgetUsed: Math.round(tokenBudgetUsed * 10) / 10,
    costBudgetUsed: Math.round(costBudgetUsed * 10) / 10,
    projectedTokenOverage: Math.round(projectedTokenOverage * 10) / 10,
    projectedCostOverage: Math.round(projectedCostOverage * 10) / 10,
    status,
  };
}
