import type { TokenTelemetryEvent, TokenCostSource } from '../types/telemetry.types.js';

/** Cost in USD. A partial amount is the known subtotal only. */
export type AggregateCostSource = TokenCostSource | 'unattributed' | 'mixed' | 'partial';

export function incompleteCost(source?: AggregateCostSource): boolean {
  return source === 'unknown' || source === 'partial';
}

/** Aggregate without imputing rates or treating an explicit zero as missing. */
export class TokenCostAccumulator {
  amount = 0;
  unpriced = 0;
  private pricedSource?: Exclude<AggregateCostSource, 'unknown' | 'partial'>;

  add({ cost, costSource }: Pick<TokenTelemetryEvent, 'cost' | 'costSource'>): void {
    if (
      costSource === 'unknown' ||
      typeof cost !== 'number' ||
      !Number.isFinite(cost) ||
      cost < 0
    ) {
      this.unpriced++;
      return;
    }
    this.amount += cost;
    const source = costSource ?? 'unattributed';
    this.pricedSource = this.pricedSource && this.pricedSource !== source ? 'mixed' : source;
  }

  get source(): AggregateCostSource {
    if (!this.pricedSource) return 'unknown';
    return this.unpriced ? 'partial' : this.pricedSource;
  }
}

/** Preserve small USD amounts and distinguish a known subtotal from a complete total. */
export function formatTokenCost(amount: number | undefined, source?: AggregateCostSource): string {
  if (source === 'unknown' || amount === undefined || !Number.isFinite(amount)) return 'Unknown';
  const value =
    amount > 0 && amount < 0.0001
      ? '<$0.0001'
      : '$' + amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2);
  switch (source) {
    case 'estimated':
      return value + ' est.';
    case 'partial':
      return value + ' known';
    case 'mixed':
      return value + ' mixed';
    case 'reported':
      return value + ' reported';
    case 'unattributed':
      return value + ' unattributed';
    default:
      return value;
  }
}
