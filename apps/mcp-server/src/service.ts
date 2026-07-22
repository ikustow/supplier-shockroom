import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { ZodError } from "zod";
import type {
  DisruptionEventData,
  DecisionCanvasData,
  ErrorCode,
  EvidenceData,
  GetDisruptionEventInput,
  GetEvidenceInput,
  GetSupplyContextInput,
  ImpactData,
  RenderIncidentCardInput,
  RenderDecisionCanvasInput,
  SaveCaseStateData,
  SaveCaseStateInput,
  SupplyContextData,
  ToolEnvelope,
  TraceImpactInput,
} from "@supplier-shockroom/contracts";
import {
  getDisruptionEventInputSchema,
  getEvidenceInputSchema,
  getSupplyContextInputSchema,
  renderIncidentCardInputSchema,
  renderDecisionCanvasInputSchema,
  saveCaseStateInputSchema,
  traceImpactInputSchema,
} from "@supplier-shockroom/contracts";
import { CaseStateRepositoryError, SqliteCaseStateRepository } from "@supplier-shockroom/case-state";
import type { SupplyRepository } from "@supplier-shockroom/domain";
import { buildImpactGraph, forecastIncidentStockouts, traceImpact } from "@supplier-shockroom/domain";
import { APEX_AS_OF, APEX_INCIDENT_ID } from "@supplier-shockroom/data";
import type { ToolLogger } from "./logger.js";

const APEX_CASE_ID = "case_apex_2026_07";

class ToolServiceError extends Error {
  public constructor(public readonly code: ErrorCode, message: string, public readonly retryable = false, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "ToolServiceError";
  }
}

export interface RequestContext { correlationId?: string; traceId?: string }

interface ExecutionResult<T> { data: T; caseId: string | null }

function conflictRecords(dataset: NonNullable<ReturnType<SupplyRepository["getIncidentDataset"]>>) {
  const byId = new Map(dataset.evidenceSources.map((source) => [source.sourceId, source]));
  return dataset.claims
    .filter((claim) => claim.claimId.includes("CONFLICT"))
    .map((claim) => ({
      conflictId: claim.claimId,
      field: claim.claimId === "CLM-ETA-CONFLICT" ? "eta" : "leadTimeDays",
      sourceIds: claim.sourceIds,
      values: claim.sourceIds.map((sourceId) => byId.get(sourceId)?.facts ?? null),
    }));
}

function inputCaseId(raw: unknown): string | null {
  if (raw && typeof raw === "object" && "caseId" in raw && typeof raw.caseId === "string") return raw.caseId;
  return null;
}

export class SupplierShockroomService {
  public constructor(
    private readonly supply: SupplyRepository,
    private readonly cases: SqliteCaseStateRepository,
    private readonly logger: ToolLogger,
  ) {}

  public getCaseState(caseId: string) {
    return this.cases.get(caseId);
  }

  private execute<I, O>(toolName: string, raw: unknown, schema: ZodType<I>, handler: (input: I) => ExecutionResult<O>, context: RequestContext = {}): ToolEnvelope<O> {
    const correlationId = context.correlationId ?? randomUUID();
    const traceId = context.traceId ?? randomUUID();
    const started = performance.now();
    let caseId = inputCaseId(raw);
    this.logger.write({ event: "tool.call.started", timestamp: new Date().toISOString(), toolName, correlationId, traceId, caseId });
    try {
      const result = handler(schema.parse(raw));
      caseId = result.caseId;
      const durationMs = Number((performance.now() - started).toFixed(3));
      this.logger.write({ event: "tool.call.completed", timestamp: new Date().toISOString(), toolName, correlationId, traceId, caseId, durationMs, status: "ok" });
      return { ok: true, data: result.data, meta: { correlationId, traceId, caseId, durationMs } };
    } catch (error) {
      let code: ErrorCode = "INTERNAL";
      let message = "Unexpected tool failure.";
      let retryable = false;
      let details: Record<string, unknown> | undefined;
      if (error instanceof ZodError) {
        code = "INVALID_INPUT";
        message = error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
        details = { issues: error.issues };
      } else if (error instanceof ToolServiceError) {
        ({ code, message, retryable, details } = error);
      } else if (error instanceof CaseStateRepositoryError) {
        code = error.code;
        message = error.message;
        details = error.details;
      }
      const durationMs = Number((performance.now() - started).toFixed(3));
      this.logger.write({ event: "tool.call.failed", timestamp: new Date().toISOString(), toolName, correlationId, traceId, caseId, durationMs, status: "error", errorCode: code });
      return { ok: false, error: { code, message, retryable, correlationId, ...(details ? { details } : {}) }, meta: { correlationId, traceId, caseId, durationMs } };
    }
  }

  public getDisruptionEvent(raw: unknown, context?: RequestContext): ToolEnvelope<DisruptionEventData> {
    return this.execute("get_disruption_event", raw, getDisruptionEventInputSchema, (input: GetDisruptionEventInput) => {
      const searchText = `${input.query ?? ""}\n${input.supplierEmail ?? ""}`.toLowerCase();
      const direct = input.incidentId;
      const matchesApex = direct === APEX_INCIDENT_ID || /apex|mcu[- ]?47|po[- ]?1842|12 (?:day|дн)/i.test(searchText);
      if (direct && direct !== APEX_INCIDENT_ID) throw new ToolServiceError("NOT_FOUND", `Incident ${direct} was not found.`);
      if (!matchesApex) throw new ToolServiceError("NOT_FOUND", "No disruption matches the supplied description. Ask for a supplier, part, PO, or incident ID.");
      const dataset = this.supply.getIncidentDataset(APEX_INCIDENT_ID);
      if (!dataset) throw new ToolServiceError("INTERNAL", "The seeded Apex incident is unavailable.", true);
      const conflicts = conflictRecords(dataset).filter(({ conflictId }) => conflictId === "CLM-ETA-CONFLICT");
      const etaSources = dataset.evidenceSources.filter(({ sourceId }) => ["SRC-ERP-PO1842", "SRC-EMAIL-APEX-0720"].includes(sourceId));
      const state = this.cases.create({
        caseId: APEX_CASE_ID,
        incident: { incidentId: dataset.incident.incidentId, supplierId: dataset.incident.supplierId, partId: dataset.incident.partId, status: dataset.incident.status, reportedDelayDays: dataset.incident.reportedDelayDays, sourceIds: etaSources.map(({ sourceId }) => sourceId), conflictIds: conflicts.map(({ conflictId }) => conflictId) },
        updatedAt: "2026-07-20T09:15:00Z",
      });
      const forecasts = forecastIncidentStockouts(dataset);
      const accounts = new Map(dataset.accounts.map((account) => [account.accountId, account]));
      const totalExposureUsd = dataset.customerOrders.reduce((sum, order) => sum + order.valueUsd, 0);
      const strategicExposureUsd = dataset.customerOrders.filter((order) => accounts.get(order.accountId)?.strategic).reduce((sum, order) => sum + order.valueUsd, 0);
      const reservationUncertaintyUnits = dataset.reservations.reduce((sum, reservation) => sum + reservation.quantity, 0);
      return {
        caseId: state.caseId,
        data: {
          caseId: state.caseId,
          stateVersion: state.version,
          incident: { incidentId: dataset.incident.incidentId, supplier: dataset.suppliers.find(({ supplierId }) => supplierId === dataset.incident.supplierId)?.name ?? dataset.incident.supplierId, partId: dataset.incident.partId, reportedDelayDays: dataset.incident.reportedDelayDays, status: dataset.incident.status, erpEta: "2026-08-01", supplierEta: "2026-08-13" },
          impactSummary: { affectedSkuCount: dataset.skus.length, affectedOrderCount: dataset.customerOrders.length, strategicExposureUsd, totalExposureUsd, strategicExposurePercent: totalExposureUsd === 0 ? 0 : Math.round((strategicExposureUsd / totalExposureUsd) * 100), earliestStockoutAt: forecasts.map(({ firstStockoutAt }) => firstStockoutAt).filter((value): value is string => value !== null).sort()[0] ?? null, reservationUncertaintyUnits },
          sources: etaSources.map(({ sourceId, sourceType, observedAt, confidence, facts }) => ({ sourceId, sourceType, observedAt, confidence, facts })),
          conflicts,
        },
      };
    }, context);
  }

  private caseDataset(caseId: string) {
    const state = this.cases.get(caseId);
    if (!state) throw new ToolServiceError("NOT_FOUND", `Case ${caseId} was not found.`);
    const dataset = this.supply.getIncidentDataset(state.incident.incidentId);
    if (!dataset) throw new ToolServiceError("NOT_FOUND", `Incident ${state.incident.incidentId} was not found.`);
    return { state, dataset };
  }

  public getSupplyContext(raw: unknown, context?: RequestContext): ToolEnvelope<SupplyContextData> {
    return this.execute("get_supply_context", raw, getSupplyContextInputSchema, (input: GetSupplyContextInput) => {
      const { state, dataset } = this.caseDataset(input.caseId);
      const horizonEnd = new Date(`${APEX_AS_OF}T00:00:00Z`);
      horizonEnd.setUTCDate(horizonEnd.getUTCDate() + input.horizonDays);
      const end = horizonEnd.toISOString().slice(0, 10);
      const sections: Record<string, Array<Record<string, unknown>>> = {};
      if (input.include.includes("bom")) sections.bom = dataset.bomEdges.map((edge) => ({ partId: edge.partId, skuId: edge.skuId, quantityPerUnit: edge.quantityPerUnit }));
      if (input.include.includes("inventory")) sections.inventory = dataset.inventoryLots.map((lot) => ({ lotId: lot.lotId, warehouseId: lot.warehouseId, skuId: lot.skuId, onHand: lot.onHand, sourceId: `SRC-INV-${lot.lotId}` }));
      if (input.include.includes("reservations")) sections.reservations = dataset.reservations.map((reservation) => ({ reservationId: reservation.reservationId, lotId: reservation.lotId, quantity: reservation.quantity, purpose: reservation.purpose, sourceId: `SRC-${reservation.reservationId}` }));
      if (input.include.includes("purchase_orders")) sections.purchaseOrders = dataset.purchaseOrders.map((po) => ({ poId: po.poId, quantity: po.quantity, erpEta: po.erpEta, status: po.status, sourceId: `SRC-ERP-${po.poId.replace("-", "")}` }));
      if (input.include.includes("customer_orders")) sections.customerOrders = dataset.customerOrders.filter((order) => order.requiredAt <= end).map((order) => ({ orderId: order.orderId, accountId: order.accountId, skuId: order.skuId, quantity: order.quantity, requiredAt: order.requiredAt, valueUsd: order.valueUsd, sourceId: `SRC-ORDER-${order.orderId}` }));
      const entityCount = Object.values(sections).reduce((sum, values) => sum + values.length, 0);
      return { caseId: state.caseId, data: { caseId: state.caseId, stateVersion: state.version, horizonDays: input.horizonDays, sections, entityCount, truncated: false } };
    }, context);
  }

  public traceImpact(raw: unknown, context?: RequestContext): ToolEnvelope<ImpactData> {
    return this.execute("trace_impact", raw, traceImpactInputSchema, (input: TraceImpactInput) => {
      const { state, dataset } = this.caseDataset(input.caseId);
      const accounts = new Map(dataset.accounts.map((account) => [account.accountId, account]));
      const protectedOrderIds = input.goalAware ? dataset.customerOrders.filter((order) => state.constraints.protectedAccountIds.includes(order.accountId)).map(({ orderId }) => orderId) : [];
      const graph = buildImpactGraph(dataset);
      const slice = traceImpact(graph, { rootNodeId: input.rootNodeId ?? state.incident.supplierId, asOf: APEX_AS_OF, horizonDays: input.horizonDays, maxNodes: input.maxNodes, protectedAccountOrderIds: protectedOrderIds });
      const forecasts = forecastIncidentStockouts(dataset);
      return {
        caseId: state.caseId,
        data: {
          caseId: state.caseId,
          stateVersion: state.version,
          rootNodeId: slice.rootNodeId,
          nodes: slice.nodes.map((node) => ({ ...node })),
          edges: slice.edges.map((edge) => ({ ...edge })),
          summary: { affectedSkuCount: slice.nodes.filter(({ kind }) => kind === "sku").length, affectedOrderCount: slice.nodes.filter(({ kind }) => kind === "order").length, strategicOrderCount: dataset.customerOrders.filter((order) => accounts.get(order.accountId)?.strategic).length, earliestStockoutAt: forecasts.map(({ firstStockoutAt }) => firstStockoutAt).filter((value): value is string => value !== null).sort()[0] ?? null },
          claimIds: dataset.claims.map(({ claimId }) => claimId),
          truncated: slice.truncated,
        },
      };
    }, context);
  }

  public getEvidence(raw: unknown, context?: RequestContext): ToolEnvelope<EvidenceData> {
    return this.execute("get_evidence", raw, getEvidenceInputSchema, (input: GetEvidenceInput) => {
      const { state, dataset } = this.caseDataset(input.caseId);
      const requestedClaims = new Set(input.claimIds ?? []);
      const requestedSources = new Set(input.sourceIds ?? []);
      const claims = dataset.claims.filter((claim) => requestedClaims.has(claim.claimId));
      for (const claim of claims) for (const sourceId of claim.sourceIds) requestedSources.add(sourceId);
      const sources = dataset.evidenceSources.filter((source) => requestedSources.has(source.sourceId));
      const conflicts = conflictRecords(dataset).filter((conflict) => requestedClaims.has(conflict.conflictId) || conflict.sourceIds.some((sourceId) => requestedSources.has(sourceId)));
      return { caseId: state.caseId, data: { caseId: state.caseId, stateVersion: state.version, claims: claims.map((claim) => ({ ...claim })), sources: sources.map((source) => ({ sourceId: source.sourceId, sourceType: source.sourceType, observedAt: source.observedAt, confidence: source.confidence, locator: source.locator, facts: source.facts })), conflicts: conflicts.map((conflict) => ({ ...conflict })) } };
    }, context);
  }

  public saveCaseState(raw: unknown, context?: RequestContext): ToolEnvelope<SaveCaseStateData> {
    return this.execute("save_case_state", raw, saveCaseStateInputSchema, (input: SaveCaseStateInput) => {
      const result = this.cases.save(input);
      return { caseId: input.caseId, data: { caseId: input.caseId, previousVersion: result.previousVersion, version: result.state.version, changedFields: result.changedFields, replayed: result.replayed, state: result.state } };
    }, context);
  }

  public renderIncidentCard(raw: unknown, context?: RequestContext): ToolEnvelope<DisruptionEventData> {
    return this.execute("render_incident_card", raw, renderIncidentCardInputSchema, (input: RenderIncidentCardInput) => {
      const state = this.cases.get(input.caseId);
      if (!state) throw new ToolServiceError("NOT_FOUND", `Case ${input.caseId} was not found.`);
      if (state.version !== input.expectedStateVersion) throw new ToolServiceError("STALE_STATE", `Expected CaseState version ${input.expectedStateVersion}, current version is ${state.version}.`, false, { expectedVersion: input.expectedStateVersion, currentVersion: state.version });
      const event = this.getDisruptionEvent({ incidentId: state.incident.incidentId }, context);
      if (!event.ok) throw new ToolServiceError(event.error.code, event.error.message, event.error.retryable, event.error.details);
      return { caseId: state.caseId, data: event.data };
    }, context);
  }

  public renderDecisionCanvas(raw: unknown, context?: RequestContext): ToolEnvelope<DecisionCanvasData> {
    return this.execute("render_decision_canvas", raw, renderDecisionCanvasInputSchema, (input: RenderDecisionCanvasInput) => {
      const { state, dataset } = this.caseDataset(input.caseId);
      if (state.version !== input.expectedStateVersion) throw new ToolServiceError("STALE_STATE", `Expected CaseState version ${input.expectedStateVersion}, current version is ${state.version}.`, false, { expectedVersion: input.expectedStateVersion, currentVersion: state.version });
      const graphResult = this.traceImpact({ caseId: state.caseId, rootNodeId: input.rootNodeId ?? state.graphSelection.rootNodeId ?? state.incident.supplierId, horizonDays: state.constraints.horizonDays, maxNodes: input.maxNodes, goalAware: true }, context);
      if (!graphResult.ok) throw new ToolServiceError(graphResult.error.code, graphResult.error.message, graphResult.error.retryable, graphResult.error.details);
      const selectedClaimIds = state.evidenceSelection.claimIds.length > 0 ? state.evidenceSelection.claimIds : ["CLM-ETA-CONFLICT"];
      const evidenceResult = this.getEvidence({ caseId: state.caseId, claimIds: selectedClaimIds }, context);
      if (!evidenceResult.ok) throw new ToolServiceError(evidenceResult.error.code, evidenceResult.error.message, evidenceResult.error.retryable, evidenceResult.error.details);

      const forecasts = new Map(forecastIncidentStockouts(dataset).map((forecast) => [forecast.skuId, forecast]));
      const orders = new Map(dataset.customerOrders.map((order) => [order.orderId, order]));
      const accounts = new Map(dataset.accounts.map((account) => [account.accountId, account]));
      const nodeRisks = graphResult.data.nodes.map((node) => {
        const nodeId = String(node.nodeId);
        const kind = String(node.kind);
        if (kind === "supplier" || kind === "part") return { nodeId, level: "warning" as const, label: "ETA source conflict" };
        if (kind === "sku" && forecasts.get(nodeId)?.firstStockoutAt) return { nodeId, level: "critical" as const, label: `Shortage ${forecasts.get(nodeId)?.firstStockoutAt}` };
        if (kind === "order") {
          const order = orders.get(nodeId);
          const protectedAccount = order ? state.constraints.protectedAccountIds.includes(order.accountId) : false;
          if (protectedAccount) return { nodeId, level: "protected" as const, label: "Protected-account order" };
          if (order && accounts.get(order.accountId)?.strategic) return { nodeId, level: "critical" as const, label: "Strategic order at risk" };
        }
        return { nodeId, level: "normal" as const, label: "Active dependency" };
      });
      const selectionClaims = Object.fromEntries(graphResult.data.nodes.map((node) => [String(node.nodeId), [String(node.kind) === "supplier" || String(node.kind) === "part" ? "CLM-ETA-CONFLICT" : "CLM-BRNO-USABLE"]]));
      return { caseId: state.caseId, data: { caseId: state.caseId, stateVersion: state.version, state, graph: graphResult.data, evidence: evidenceResult.data, nodeRisks, selectionClaims } };
    }, context);
  }
}

export { APEX_CASE_ID };
