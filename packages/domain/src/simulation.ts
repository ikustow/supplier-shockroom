import type { ConstraintCheck, ScenarioResult, ScenarioSpec, SimulationContext } from "@supplier-shockroom/contracts";
import { scenarioResultSchema, scenarioSpecSchema } from "@supplier-shockroom/contracts";
import { addDays, stableHash } from "./utils.js";

export const SIMULATION_ALGORITHM_VERSION = "mitigation-v1";

interface CapacityPool { availableAt: string; remaining: number; sourceIds: string[] }

export function simulateMitigation(rawSpec: ScenarioSpec, context: SimulationContext): ScenarioResult {
  const spec = scenarioSpecSchema.parse(rawSpec);
  const poById = new Map(context.purchaseOrders.map((po) => [po.poId, po]));
  const lotById = new Map(context.reallocatableLots.map((lot) => [lot.lotId, lot]));
  const supplierById = new Map(context.suppliers.map((supplier) => [supplier.supplierId, supplier]));
  const checks: ConstraintCheck[] = [];
  let spendUsd = 0;
  let stockConserved = true;
  const pools: CapacityPool[] = [];
  const sourceIds = new Set(context.constraintSourceIds);

  for (const action of spec.actions) {
    if (action.type === "premium_freight") {
      const po = poById.get(action.poId);
      const allowed = po?.quantity ?? 0;
      const quantity = Math.min(action.quantity, allowed);
      if (quantity !== action.quantity || po?.supplierId !== action.supplierId) stockConserved = false;
      spendUsd += action.quantity * action.unitCostUsd + action.fixedCostUsd;
      if (po) sourceIds.add(po.sourceId);
      const supplier = supplierById.get(action.supplierId);
      if (supplier) sourceIds.add(supplier.sourceId);
      pools.push({ availableAt: addDays(action.availableAt, spec.leadTimeDeltaDays), remaining: quantity, sourceIds: [po?.sourceId ?? action.poId] });
    } else {
      const lot = lotById.get(action.lotId);
      const allowed = lot?.quantity ?? 0;
      const quantity = Math.min(action.quantity, allowed);
      if (quantity !== action.quantity) stockConserved = false;
      spendUsd += action.coordinationCostUsd;
      if (lot) sourceIds.add(lot.sourceId);
      pools.push({ availableAt: addDays(action.availableAt, spec.leadTimeDeltaDays), remaining: quantity, sourceIds: [lot?.sourceId ?? action.lotId] });
    }
  }

  pools.sort((left, right) => left.availableAt.localeCompare(right.availableAt));
  const protectedAccounts = new Set(context.constraints.protectedAccountIds);
  const mustRunSkus = new Set(context.constraints.mustKeepRunningSkuIds);
  const orders = [...context.affectedOrders].sort((left, right) =>
    Number(protectedAccounts.has(right.accountId)) - Number(protectedAccounts.has(left.accountId)) ||
    Number(mustRunSkus.has(right.skuId)) - Number(mustRunSkus.has(left.skuId)) ||
    left.requiredAt.localeCompare(right.requiredAt) ||
    right.valueUsd - left.valueUsd ||
    left.orderId.localeCompare(right.orderId),
  );
  const protectedOrderIds: string[] = [];
  for (const order of orders) {
    let needed = order.quantity;
    for (const pool of pools) {
      if (pool.availableAt > order.requiredAt || pool.remaining <= 0) continue;
      const used = Math.min(needed, pool.remaining);
      pool.remaining -= used;
      needed -= used;
      if (needed === 0) break;
    }
    if (needed === 0) protectedOrderIds.push(order.orderId);
    sourceIds.add(order.sourceId);
  }

  const protectedSet = new Set(protectedOrderIds);
  const residual = context.affectedOrders.filter((order) => !protectedSet.has(order.orderId));
  const protectedAtRiskOrderCount = residual.filter((order) => protectedAccounts.has(order.accountId)).length;
  const mustRunAtRisk = residual.filter((order) => mustRunSkus.has(order.skuId)).length;
  const unapproved = spec.actions
    .filter((action) => action.type === "premium_freight")
    .filter((action) => !supplierById.get(action.supplierId)?.approved)
    .map((action) => action.supplierId);
  const horizonEnd = addDays(context.asOf, context.constraints.horizonDays);
  const outsideHorizon = pools.some((pool) => pool.availableAt > horizonEnd);
  const totalValue = context.affectedOrders.reduce((sum, order) => sum + order.valueUsd, 0);
  const marginImpactPoints = totalValue === 0 ? 0 : Number(((spendUsd / totalValue) * 10).toFixed(3));

  checks.push(
    { constraint: "budget", passed: spendUsd <= context.constraints.budgetUsd, message: `Spend $${spendUsd.toFixed(2)} ${spendUsd <= context.constraints.budgetUsd ? "is within" : "exceeds"} the $${context.constraints.budgetUsd.toFixed(2)} budget.` },
    { constraint: "approved_suppliers", passed: !context.constraints.approvedSuppliersOnly || unapproved.length === 0, message: unapproved.length === 0 ? "All referenced suppliers are approved." : `Unapproved suppliers: ${[...new Set(unapproved)].join(", ")}.` },
    { constraint: "protected_accounts", passed: protectedAtRiskOrderCount === 0, message: protectedAtRiskOrderCount === 0 ? "All protected-account orders are covered." : `${protectedAtRiskOrderCount} protected-account orders remain at risk.` },
    { constraint: "horizon", passed: !outsideHorizon, message: outsideHorizon ? `At least one action lands after ${horizonEnd}.` : `All actions land by ${horizonEnd}.` },
    { constraint: "must_keep_running", passed: mustRunAtRisk === 0, message: mustRunAtRisk === 0 ? "All must-run SKU orders are covered." : `${mustRunAtRisk} must-run SKU orders remain at risk.` },
    { constraint: "stock_conservation", passed: stockConserved, message: stockConserved ? "All requested quantities exist in their bounded sources." : "At least one action requests unavailable quantity or a mismatched source." },
  );
  if (context.constraints.maxMarginImpactPoints !== undefined && context.constraints.maxMarginImpactPoints !== null) {
    checks.push({ constraint: "budget", passed: marginImpactPoints <= context.constraints.maxMarginImpactPoints, message: `Margin impact ${marginImpactPoints} points ${marginImpactPoints <= context.constraints.maxMarginImpactPoints ? "is within" : "exceeds"} the limit.` });
  }

  const inputHash = stableHash({ spec, context });
  const provenance = ["spendUsd", "atRiskOrderCount", "marginImpactPoints", "constraintChecks"].map((metric) => ({
    metric,
    sourceIds: [...sourceIds].sort(),
    algorithmVersion: SIMULATION_ALGORITHM_VERSION,
    inputHash,
  }));

  return scenarioResultSchema.parse({
    scenarioId: spec.scenarioId,
    name: spec.name,
    kind: spec.kind,
    spendUsd: Number(spendUsd.toFixed(2)),
    atRiskOrderCount: residual.length,
    protectedAtRiskOrderCount,
    protectedOrderIds,
    residualAtRiskOrderIds: residual.map(({ orderId }) => orderId),
    marginImpactPoints,
    constraintChecks: checks,
    feasible: checks.every(({ passed }) => passed),
    provenance,
  });
}

export interface NormalizedScenario {
  scenarioId: string;
  name: string;
  kind: ScenarioResult["kind"];
  metrics: { spendUsd: number; atRiskOrderCount: number; protectedAtRiskOrderCount: number; marginImpactPoints: number; feasible: boolean };
  constraintChecks: ConstraintCheck[];
  provenance: ScenarioResult["provenance"];
}

export function compareScenarios(results: ScenarioResult[]): NormalizedScenario[] {
  if (results.length < 2) throw new Error("At least two scenarios are required for comparison");
  return results.map((result) => ({
    scenarioId: result.scenarioId,
    name: result.name,
    kind: result.kind,
    metrics: {
      spendUsd: result.spendUsd,
      atRiskOrderCount: result.atRiskOrderCount,
      protectedAtRiskOrderCount: result.protectedAtRiskOrderCount,
      marginImpactPoints: result.marginImpactPoints,
      feasible: result.feasible,
    },
    constraintChecks: result.constraintChecks,
    provenance: result.provenance,
  }));
}

export function runLeadTimeSensitivity(spec: ScenarioSpec, context: SimulationContext, deltas: number[]): ScenarioResult[] {
  return deltas.map((leadTimeDeltaDays) => simulateMitigation({ ...spec, scenarioId: `${spec.scenarioId}_${leadTimeDeltaDays >= 0 ? "+" : ""}${leadTimeDeltaDays}d`, leadTimeDeltaDays }, context));
}
