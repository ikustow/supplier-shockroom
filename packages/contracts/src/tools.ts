import { z } from "zod";
import { caseStatePatchSchema, caseStateSchema } from "./case-state.js";
import { compareScenariosDataSchema } from "./workflow.js";

const id = z.string().min(1);
const toolMetaSchema = z.object({ correlationId: id, traceId: id, caseId: id.nullable(), durationMs: z.number().nonnegative() });

export const errorCodeSchema = z.enum(["INVALID_INPUT", "NOT_FOUND", "CONFLICT", "STALE_STATE", "APPROVAL_REQUIRED", "APPROVAL_EXPIRED", "CONSTRAINT_VIOLATION", "INTERNAL"]);
export const errorEnvelopeSchema = z.object({ code: errorCodeSchema, message: z.string().min(1), retryable: z.boolean(), correlationId: id, details: z.record(z.string(), z.unknown()).optional() });

export const getDisruptionEventInputSchema = z.object({
  incidentId: id.optional(),
  query: z.string().min(3).max(2000).optional(),
  supplierEmail: z.string().min(10).max(20000).optional(),
}).refine((value) => Boolean(value.incidentId || value.query || value.supplierEmail), "Provide incidentId, query, or supplierEmail");

export const getSupplyContextInputSchema = z.object({
  caseId: id,
  horizonDays: z.number().int().min(1).max(180).default(30),
  include: z.array(z.enum(["bom", "inventory", "reservations", "purchase_orders", "customer_orders"])).min(1).max(5),
});

export const traceImpactInputSchema = z.object({ caseId: id, rootNodeId: id.optional(), horizonDays: z.number().int().min(1).max(180).default(30), maxNodes: z.number().int().min(1).max(100).default(40), goalAware: z.boolean().default(true) });
export const getEvidenceInputSchema = z.object({ caseId: id, claimIds: z.array(id).max(25).optional(), sourceIds: z.array(id).max(25).optional() }).refine((value) => (value.claimIds?.length ?? 0) + (value.sourceIds?.length ?? 0) > 0, "Provide at least one claimId or sourceId");
export const saveCaseStateInputSchema = z.object({ caseId: id, expectedVersion: z.number().int().positive(), updateId: id, patch: caseStatePatchSchema });
export const renderIncidentCardInputSchema = z.object({ caseId: id, expectedStateVersion: z.number().int().positive() });
export const renderDecisionCanvasInputSchema = z.object({
  caseId: id,
  expectedStateVersion: z.number().int().positive(),
  rootNodeId: id.optional(),
  maxNodes: z.number().int().min(4).max(40).default(24),
});

export const disruptionEventDataSchema = z.object({
  caseId: id,
  stateVersion: z.number().int().positive(),
  incident: z.object({ incidentId: id, supplier: z.string(), partId: id, reportedDelayDays: z.number().int(), status: z.string(), erpEta: z.string(), supplierEta: z.string() }),
  impactSummary: z.object({ affectedSkuCount: z.number().int(), affectedOrderCount: z.number().int(), strategicExposureUsd: z.number(), totalExposureUsd: z.number(), strategicExposurePercent: z.number(), earliestStockoutAt: z.string().nullable(), reservationUncertaintyUnits: z.number() }),
  sources: z.array(z.object({ sourceId: id, sourceType: z.string(), observedAt: z.string(), confidence: z.number(), facts: z.record(z.string(), z.unknown()) })),
  conflicts: z.array(z.object({ conflictId: id, field: z.string(), sourceIds: z.array(id), values: z.array(z.unknown()) })),
});
export const supplyContextDataSchema = z.object({ caseId: id, stateVersion: z.number().int(), horizonDays: z.number().int(), sections: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))), entityCount: z.number().int(), truncated: z.boolean() });
export const impactDataSchema = z.object({ caseId: id, stateVersion: z.number().int(), rootNodeId: id, nodes: z.array(z.record(z.string(), z.unknown())), edges: z.array(z.record(z.string(), z.unknown())), summary: z.object({ affectedSkuCount: z.number().int(), affectedOrderCount: z.number().int(), strategicOrderCount: z.number().int(), earliestStockoutAt: z.string().nullable() }), claimIds: z.array(id), truncated: z.boolean() });
export const evidenceDataSchema = z.object({ caseId: id, stateVersion: z.number().int(), claims: z.array(z.record(z.string(), z.unknown())), sources: z.array(z.record(z.string(), z.unknown())), conflicts: z.array(z.record(z.string(), z.unknown())) });
export const saveCaseStateDataSchema = z.object({ caseId: id, previousVersion: z.number().int(), version: z.number().int(), changedFields: z.array(z.string()), replayed: z.boolean(), state: caseStateSchema });
export const decisionCanvasDataSchema = z.object({
  caseId: id,
  stateVersion: z.number().int().positive(),
  state: caseStateSchema,
  graph: impactDataSchema,
  evidence: evidenceDataSchema,
  nodeRisks: z.array(z.object({ nodeId: id, level: z.enum(["critical", "warning", "protected", "normal"]), label: z.string().min(1) })),
  selectionClaims: z.record(z.string(), z.array(id)),
  scenarioComparison: compareScenariosDataSchema.nullable(),
  scenarioNotice: z.string().nullable(),
});

export function toolEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data: dataSchema, meta: toolMetaSchema }),
    z.object({ ok: z.literal(false), error: errorEnvelopeSchema, meta: toolMetaSchema }),
  ]);
}

export function toolEnvelopeOutputShape<T extends z.ZodType>(dataSchema: T) {
  return {
    ok: z.boolean(),
    data: dataSchema.optional(),
    error: errorEnvelopeSchema.optional(),
    meta: toolMetaSchema,
  };
}

export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
export type ToolMeta = z.infer<typeof toolMetaSchema>;
export type GetDisruptionEventInput = z.infer<typeof getDisruptionEventInputSchema>;
export type GetSupplyContextInput = z.infer<typeof getSupplyContextInputSchema>;
export type TraceImpactInput = z.infer<typeof traceImpactInputSchema>;
export type GetEvidenceInput = z.infer<typeof getEvidenceInputSchema>;
export type SaveCaseStateInput = z.infer<typeof saveCaseStateInputSchema>;
export type RenderIncidentCardInput = z.infer<typeof renderIncidentCardInputSchema>;
export type RenderDecisionCanvasInput = z.infer<typeof renderDecisionCanvasInputSchema>;
export type DisruptionEventData = z.infer<typeof disruptionEventDataSchema>;
export type SupplyContextData = z.infer<typeof supplyContextDataSchema>;
export type ImpactData = z.infer<typeof impactDataSchema>;
export type EvidenceData = z.infer<typeof evidenceDataSchema>;
export type SaveCaseStateData = z.infer<typeof saveCaseStateDataSchema>;
export type DecisionCanvasData = z.infer<typeof decisionCanvasDataSchema>;
export type ToolEnvelope<T> = { ok: true; data: T; meta: z.infer<typeof toolMetaSchema> } | { ok: false; error: ErrorEnvelope; meta: z.infer<typeof toolMetaSchema> };
