import { z } from "zod";
import { caseStateSchema } from "./case-state.js";
import { constraintCheckSchema, scenarioResultSchema, scenarioSpecSchema } from "./engine.js";

const id = z.string().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);

export const draftScenarioInputSchema = z.object({
  caseId: id,
  description: z.string().min(5).max(2000),
  originTurnId: id,
  scenarioId: id.optional(),
});
export const draftScenarioDataSchema = z.object({ caseId: id, stateVersion: z.number().int().positive(), spec: scenarioSpecSchema, clarification: z.string().nullable() });

export const simulateMitigationInputSchema = z.object({
  caseId: id,
  expectedStateVersion: z.number().int().positive(),
  originTurnId: id,
  scenario: scenarioSpecSchema,
  sensitivityDeltas: z.array(z.number().int().min(-30).max(30)).min(1).max(5).optional(),
});
export const scenarioVersionDataSchema = z.object({
  scenarioId: id,
  scenarioVersion: z.number().int().positive(),
  originTurnId: id,
  constraintsHash: id,
  spec: scenarioSpecSchema,
  result: scenarioResultSchema,
  sensitivity: z.array(z.object({ leadTimeDeltaDays: z.number().int(), result: scenarioResultSchema })),
  assumptions: z.array(z.string()),
  conflicts: z.array(z.object({ claimId: id, statement: z.string(), sourceIds: z.array(id) })),
  createdAt: isoDateTime,
});
export const simulateMitigationDataSchema = z.object({ caseId: id, previousStateVersion: z.number().int().positive(), stateVersion: z.number().int().positive(), scenario: scenarioVersionDataSchema, state: caseStateSchema });

export const compareScenariosInputSchema = z.object({ caseId: id, expectedStateVersion: z.number().int().positive(), scenarioIds: z.array(id).min(2).max(5) });
export const scenarioComparisonItemSchema = z.object({
  scenarioId: id,
  scenarioVersion: z.number().int().positive(),
  name: z.string(),
  kind: z.string(),
  spendUsd: z.number(),
  atRiskOrderCount: z.number().int(),
  protectedAtRiskOrderCount: z.number().int(),
  marginImpactPoints: z.number(),
  feasible: z.boolean(),
  constraintChecks: z.array(constraintCheckSchema),
  tradeoff: z.string(),
  assumptions: z.array(z.string()),
  conflicts: z.array(z.object({ claimId: id, statement: z.string(), sourceIds: z.array(id) })),
  sensitivity: z.array(z.object({ leadTimeDeltaDays: z.number().int(), atRiskOrderCount: z.number().int(), spendUsd: z.number(), feasible: z.boolean() })),
});
export const compareScenariosDataSchema = z.object({ caseId: id, stateVersion: z.number().int().positive(), constraintsHash: id, metricBasis: z.array(z.string()), scenarios: z.array(scenarioComparisonItemSchema).min(2).max(5), recommendedScenarioId: id.nullable() });

export const actionProposalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("inventory_reallocation"), lotId: id, quantity: z.number().int().positive(), destinationOrderIds: z.array(id).min(1).max(12) }),
  z.object({ type: z.literal("freight_quote_request"), supplierId: id, partId: id, quantity: z.number().int().positive(), requestedBy: isoDate }),
  z.object({ type: z.literal("order_exception"), orderId: id, newPromisedAt: isoDate, reason: z.string().min(5).max(500) }),
  z.object({ type: z.literal("account_owner_memo"), accountIds: z.array(id).min(1).max(12), subject: z.string().min(1).max(200), body: z.string().min(10).max(5000) }),
]);
export const proposedDiffSchema = z.object({ target: id, field: id, before: z.unknown(), after: z.unknown() });
export const previewActionInputSchema = z.object({ caseId: id, expectedStateVersion: z.number().int().positive(), scenarioId: id.optional(), action: actionProposalSchema, actor: id, idempotencyKey: id });
export const previewActionDataSchema = z.object({
  caseId: id,
  actionId: id,
  action: actionProposalSchema,
  actionType: z.enum(["inventory_reallocation", "freight_quote_request", "order_exception", "account_owner_memo"]),
  scenarioId: id.nullable(),
  stateVersion: z.number().int().positive(),
  proposedDiff: z.array(proposedDiffSchema).min(1),
  expectedEffect: z.string(),
  costUsd: z.number().nonnegative(),
  risks: z.array(z.string()),
  approvalToken: id,
  diffHash: id,
  expiresAt: isoDateTime,
  actor: id,
});
export const commitApprovedActionInputSchema = z.object({ caseId: id, actionId: id, approvalToken: id, expectedStateVersion: z.number().int().positive(), idempotencyKey: id, actor: id });
export const commitApprovedActionDataSchema = z.object({ caseId: id, actionId: id, status: z.literal("committed"), receiptId: id, committedAt: isoDateTime, previousStateVersion: z.number().int().positive(), stateVersion: z.number().int().positive(), replayed: z.boolean(), appliedDiff: z.array(proposedDiffSchema) });
export const rejectActionInputSchema = z.object({ caseId: id, actionId: id, approvalToken: id, expectedStateVersion: z.number().int().positive(), actor: id, reason: z.string().min(1).max(500) });
export const rejectActionDataSchema = z.object({ caseId: id, actionId: id, status: z.literal("rejected"), rejectedAt: isoDateTime });
export const renderApprovalCardInputSchema = z.object({ preview: previewActionDataSchema });

export const exportDecisionBriefInputSchema = z.object({ caseId: id, expectedStateVersion: z.number().int().positive(), format: z.enum(["markdown", "json"]), audience: z.enum(["operations", "cfo", "coo", "account_owners"]), idempotencyKey: id });
export const exportDecisionBriefDataSchema = z.object({ artifactId: id, caseId: id, sourceStateVersion: z.number().int().positive(), format: z.enum(["markdown", "json"]), audience: z.enum(["operations", "cfo", "coo", "account_owners"]), content: z.union([z.string(), z.record(z.string(), z.unknown())]), createdAt: isoDateTime, replayed: z.boolean() });

export const auditEventSchema = z.object({ auditId: id, caseId: id, actionId: id.nullable(), event: z.enum(["previewed", "approved", "committed", "rejected", "failed", "artifact_exported"]), actor: id, correlationId: id, timestamp: isoDateTime, payload: z.record(z.string(), z.unknown()) });

export type DraftScenarioInput = z.infer<typeof draftScenarioInputSchema>;
export type DraftScenarioData = z.infer<typeof draftScenarioDataSchema>;
export type SimulateMitigationInput = z.infer<typeof simulateMitigationInputSchema>;
export type ScenarioVersionData = z.infer<typeof scenarioVersionDataSchema>;
export type SimulateMitigationData = z.infer<typeof simulateMitigationDataSchema>;
export type CompareScenariosInput = z.infer<typeof compareScenariosInputSchema>;
export type CompareScenariosData = z.infer<typeof compareScenariosDataSchema>;
export type ActionProposal = z.infer<typeof actionProposalSchema>;
export type PreviewActionInput = z.infer<typeof previewActionInputSchema>;
export type PreviewActionData = z.infer<typeof previewActionDataSchema>;
export type CommitApprovedActionInput = z.infer<typeof commitApprovedActionInputSchema>;
export type CommitApprovedActionData = z.infer<typeof commitApprovedActionDataSchema>;
export type RejectActionInput = z.infer<typeof rejectActionInputSchema>;
export type RejectActionData = z.infer<typeof rejectActionDataSchema>;
export type ExportDecisionBriefInput = z.infer<typeof exportDecisionBriefInputSchema>;
export type ExportDecisionBriefData = z.infer<typeof exportDecisionBriefDataSchema>;
export type AuditEvent = z.infer<typeof auditEventSchema>;
