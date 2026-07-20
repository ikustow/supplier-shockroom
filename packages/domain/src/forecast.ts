import type { ForecastDemand, ForecastSupply, StockoutForecast } from "@supplier-shockroom/contracts";

export const FORECAST_ALGORITHM_VERSION = "stockout-v1";

export interface ForecastInput {
  skuId: string;
  onHand: Array<{ quantity: number; sourceId: string }>;
  reservations: Array<{ quantity: number; sourceId: string }>;
  demands: ForecastDemand[];
  inbound: ForecastSupply[];
}

export function forecastStockout(input: ForecastInput): StockoutForecast {
  const startingOnHand = input.onHand.reduce((sum, item) => sum + item.quantity, 0);
  const reserved = input.reservations.reduce((sum, item) => sum + item.quantity, 0);
  const usableOnHand = Math.max(0, startingOnHand - reserved);
  const events = [
    ...input.inbound.map((item) => ({ at: item.availableAt, delta: item.quantity, sourceId: item.sourceId, rank: 0 })),
    ...input.demands.map((item) => ({ at: item.requiredAt, delta: -item.quantity, sourceId: item.sourceId, rank: 1 })),
  ].sort((left, right) => left.at.localeCompare(right.at) || left.rank - right.rank || left.sourceId.localeCompare(right.sourceId));

  let balance = usableOnHand;
  let lowestProjectedBalance = balance;
  let firstStockoutAt: string | null = null;
  for (const event of events) {
    balance += event.delta;
    lowestProjectedBalance = Math.min(lowestProjectedBalance, balance);
    if (balance < 0 && firstStockoutAt === null) firstStockoutAt = event.at;
  }

  return {
    skuId: input.skuId,
    startingOnHand,
    reserved,
    usableOnHand,
    firstStockoutAt,
    lowestProjectedBalance,
    sourceIds: [...new Set([...input.onHand, ...input.reservations, ...input.demands, ...input.inbound].map(({ sourceId }) => sourceId))].sort(),
    algorithmVersion: FORECAST_ALGORITHM_VERSION,
  };
}
