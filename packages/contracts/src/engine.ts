import { z } from "zod";

const id = z.string().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const constraintsSchema = z.object({
  budgetUsd: z.number().finite().nonnegative(),
  protectedAccountIds: z.array(id),
  approvedSuppliersOnly: z.boolean(),
  horizonDays: z.number().int().min(1).max(180),
  mustKeepRunningSkuIds: z.array(id),
  maxMarginImpactPoints: z.number().finite().nonnegative().nullable().optional(),
});

export const scenarioActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("premium_freight"), poId: id, supplierId: id, quantity: z.number().int().positive(), unitCostUsd: z.number().finite().nonnegative(), fixedCostUsd: z.number().finite().nonnegative(), availableAt: isoDate }),
  z.object({ type: z.literal("reallocation"), lotId: id, quantity: z.number().int().positive(), coordinationCostUsd: z.number().finite().nonnegative(), availableAt: isoDate }),
]);

export const scenarioSpecSchema = z.object({
  scenarioId: id,
  name: z.string().min(1),
  kind: z.enum(["premium_freight", "reallocation", "hybrid", "custom"]),
  actions: z.array(scenarioActionSchema).min(1).max(20),
  constraintsSnapshot: constraintsSchema,
  assumptions: z.array(z.string().min(1).max(500)).max(10),
  leadTimeDeltaDays: z.number().int().min(-30).max(30).default(0),
});

export const provenanceSchema = z.object({ metric: z.string().min(1), sourceIds: z.array(id), algorithmVersion: z.string().min(1), inputHash: z.string().min(1) });
export const constraintCheckSchema = z.object({
  constraint: z.enum(["budget", "approved_suppliers", "protected_accounts", "horizon", "must_keep_running", "stock_conservation"]),
  passed: z.boolean(),
  message: z.string().min(1),
});
export const scenarioResultSchema = z.object({
  scenarioId: id,
  name: z.string().min(1),
  kind: z.enum(["premium_freight", "reallocation", "hybrid", "custom"]),
  spendUsd: z.number().finite().nonnegative(),
  atRiskOrderCount: z.number().int().nonnegative(),
  protectedAtRiskOrderCount: z.number().int().nonnegative(),
  protectedOrderIds: z.array(id),
  residualAtRiskOrderIds: z.array(id),
  marginImpactPoints: z.number().finite().nonnegative(),
  constraintChecks: z.array(constraintCheckSchema),
  feasible: z.boolean(),
  provenance: z.array(provenanceSchema).min(1),
});

export type Constraints = z.infer<typeof constraintsSchema>;
export type ScenarioAction = z.infer<typeof scenarioActionSchema>;
export type ScenarioSpec = z.infer<typeof scenarioSpecSchema>;
export type Provenance = z.infer<typeof provenanceSchema>;
export type ConstraintCheck = z.infer<typeof constraintCheckSchema>;
export type ScenarioResult = z.infer<typeof scenarioResultSchema>;

export interface ForecastDemand { demandId: string; skuId: string; requiredAt: string; quantity: number; sourceId: string }
export interface ForecastSupply { supplyId: string; skuId: string; availableAt: string; quantity: number; sourceId: string }
export interface StockoutForecast { skuId: string; startingOnHand: number; reserved: number; usableOnHand: number; firstStockoutAt: string | null; lowestProjectedBalance: number; sourceIds: string[]; algorithmVersion: string }
export interface ImpactNode { nodeId: string; kind: "supplier" | "part" | "sku" | "order"; label: string; strategic?: boolean; requiredAt?: string }
export interface ImpactEdge { edgeId: string; from: string; to: string; kind: "supplies" | "consumed_by" | "fulfills" }
export interface ImpactGraph { nodes: ImpactNode[]; edges: ImpactEdge[] }
export interface ImpactSlice extends ImpactGraph { rootNodeId: string; horizonDays: number; maxNodes: number; truncated: boolean }
export interface SimulationContext {
  asOf: string;
  incidentId: string;
  affectedOrders: Array<{ orderId: string; accountId: string; skuId: string; quantity: number; requiredAt: string; valueUsd: number; marginRate: number; sourceId: string }>;
  suppliers: Array<{ supplierId: string; approved: boolean; sourceId: string }>;
  purchaseOrders: Array<{ poId: string; supplierId: string; quantity: number; sourceId: string }>;
  reallocatableLots: Array<{ lotId: string; quantity: number; sourceId: string }>;
  constraints: Constraints;
  constraintSourceIds: string[];
}
