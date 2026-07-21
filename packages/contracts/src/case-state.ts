import { z } from "zod";
import { constraintsSchema } from "./engine.js";

const id = z.string().min(1);
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);

export const caseIncidentSchema = z.object({
  incidentId: id,
  supplierId: id,
  partId: id,
  status: z.enum(["open", "mitigating", "resolved"]),
  reportedDelayDays: z.number().int().nonnegative(),
  sourceIds: z.array(id),
  conflictIds: z.array(id),
});

export const caseGoalSchema = z.object({
  objective: z.string().min(1).max(500),
  priorityMetric: z.enum(["protect_strategic_accounts", "protect_margin", "minimize_late_orders"]),
});

export const caseConstraintsSchema = constraintsSchema.partial().extend({
  horizonDays: z.number().int().min(1).max(180).default(30),
  protectedAccountIds: z.array(id).default([]),
  mustKeepRunningSkuIds: z.array(id).default([]),
});

export const graphSelectionSchema = z.object({
  rootNodeId: id.nullable(),
  selectedNodeIds: z.array(id),
  highlightedPathIds: z.array(id),
  horizonDays: z.number().int().min(1).max(180),
  maxNodes: z.number().int().min(1).max(100),
});

export const caseScenarioSchema = z.object({
  scenarioId: id,
  name: z.string().min(1),
  kind: z.enum(["premium_freight", "reallocation", "hybrid", "custom"]),
  status: z.enum(["draft", "calculated", "invalid", "selected", "rejected"]),
  specHash: id,
  resultVersion: id,
});

export const evidenceSelectionSchema = z.object({ claimIds: z.array(id), sourceIds: z.array(id) });

export const approvalStateSchema = z.object({
  actionId: id,
  actionType: z.enum(["inventory_reallocation", "freight_quote_request", "order_exception", "account_owner_memo"]),
  status: z.enum(["previewed", "approved", "rejected", "committed", "expired", "failed"]),
  previewDiffHash: id,
  stateVersion: z.number().int().positive(),
  approvalToken: id.nullable().optional(),
  expiresAt: isoDateTime,
  committedAt: isoDateTime.nullable().optional(),
});

export const caseStateSchema = z.object({
  caseId: id,
  version: z.number().int().positive(),
  incident: caseIncidentSchema,
  goal: caseGoalSchema.nullable(),
  constraints: caseConstraintsSchema,
  graphSelection: graphSelectionSchema,
  scenarios: z.array(caseScenarioSchema).max(10),
  activeScenarioId: id.nullable(),
  evidenceSelection: evidenceSelectionSchema,
  approvals: z.array(approvalStateSchema).max(25),
  updatedAt: isoDateTime,
});

export const caseStatePatchSchema = z.object({
  goal: caseGoalSchema.nullable().optional(),
  constraints: constraintsSchema.partial().optional(),
  graphSelection: graphSelectionSchema.partial().optional(),
  scenarios: z.array(caseScenarioSchema).max(10).optional(),
  activeScenarioId: id.nullable().optional(),
  evidenceSelection: evidenceSelectionSchema.partial().optional(),
  approvals: z.array(approvalStateSchema).max(25).optional(),
}).refine((patch) => Object.keys(patch).length > 0, "Patch must contain at least one field");

export type CaseState = z.infer<typeof caseStateSchema>;
export type CaseStatePatch = z.infer<typeof caseStatePatchSchema>;
