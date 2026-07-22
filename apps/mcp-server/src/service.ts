import { createHash, createHmac, randomUUID } from "node:crypto";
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
  ActionProposal,
  CommitApprovedActionData,
  CommitApprovedActionInput,
  CompareScenariosData,
  CompareScenariosInput,
  DraftScenarioData,
  DraftScenarioInput,
  ExportDecisionBriefData,
  ExportDecisionBriefInput,
  PreviewActionData,
  PreviewActionInput,
  RejectActionData,
  RejectActionInput,
  ScenarioVersionData,
  SimulateMitigationData,
  SimulateMitigationInput,
} from "@supplier-shockroom/contracts";
import {
  commitApprovedActionInputSchema,
  compareScenariosInputSchema,
  constraintsSchema,
  draftScenarioInputSchema,
  exportDecisionBriefInputSchema,
  getDisruptionEventInputSchema,
  getEvidenceInputSchema,
  getSupplyContextInputSchema,
  renderIncidentCardInputSchema,
  renderDecisionCanvasInputSchema,
  saveCaseStateInputSchema,
  traceImpactInputSchema,
  previewActionInputSchema,
  rejectActionInputSchema,
  renderApprovalCardInputSchema,
  simulateMitigationInputSchema,
} from "@supplier-shockroom/contracts";
import { CaseStateRepositoryError, SqliteCaseStateRepository, SqliteWorkflowRepository, WorkflowRepositoryError } from "@supplier-shockroom/case-state";
import type { SupplyRepository } from "@supplier-shockroom/domain";
import { buildImpactGraph, buildSimulationContext, compareScenarios, forecastIncidentStockouts, runLeadTimeSensitivity, simulateMitigation, stableHash, traceImpact } from "@supplier-shockroom/domain";
import { APEX_AS_OF, APEX_INCIDENT_ID, apexScenarios } from "@supplier-shockroom/data";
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
interface ExecutionContext { correlationId: string; traceId: string }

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

function shortHash(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function addMinutes(date: Date, minutes: number): Date { return new Date(date.getTime() + minutes * 60_000); }
function scenarioTradeoff(result: ScenarioVersionData["result"]): string {
  if (!result.feasible) return `Fails ${result.constraintChecks.filter(({ passed }) => !passed).map(({ constraint }) => constraint).join(", ")}.`;
  if (result.kind === "premium_freight") return "Fastest coverage, but highest direct spend.";
  if (result.kind === "reallocation") return "Lowest spend, but delays the internal pilot.";
  if (result.kind === "hybrid") return "Balances near-term coverage, spend, and coordination risk.";
  return "Custom trade-off; inspect constraints and provenance.";
}

export class SupplierShockroomService {
  public constructor(
    private readonly supply: SupplyRepository,
    private readonly cases: SqliteCaseStateRepository,
    private readonly workflow: SqliteWorkflowRepository,
    private readonly logger: ToolLogger,
    private readonly clock: () => Date = () => new Date(),
    private readonly approvalSecret = process.env.APPROVAL_TOKEN_SECRET ?? "supplier-shockroom-local-demo-secret",
  ) {}

  public getCaseState(caseId: string) {
    return this.cases.get(caseId);
  }

  private execute<I, O>(toolName: string, raw: unknown, schema: ZodType<I>, handler: (input: I, execution: ExecutionContext) => ExecutionResult<O>, context: RequestContext = {}): ToolEnvelope<O> {
    const correlationId = context.correlationId ?? randomUUID();
    const traceId = context.traceId ?? randomUUID();
    const started = performance.now();
    let caseId = inputCaseId(raw);
    this.logger.write({ event: "tool.call.started", timestamp: new Date().toISOString(), toolName, correlationId, traceId, caseId });
    try {
      const result = handler(schema.parse(raw), { correlationId, traceId });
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
      } else if (error instanceof WorkflowRepositoryError) {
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

  private simulationState(caseId: string) {
    const { state, dataset } = this.caseDataset(caseId);
    const parsed = constraintsSchema.safeParse(state.constraints);
    if (!parsed.success) throw new ToolServiceError("CONSTRAINT_VIOLATION", "Set budget, supplier policy, horizon, protected accounts, and must-run SKUs before simulating mitigation.", false, { missingOrInvalid: parsed.error.issues.map((issue) => issue.path.join(".")) });
    return { state, dataset, constraints: parsed.data, constraintsHash: stableHash(parsed.data) };
  }

  public draftScenario(raw: unknown, context?: RequestContext): ToolEnvelope<DraftScenarioData> {
    return this.execute("draft_scenario", raw, draftScenarioInputSchema, (input: DraftScenarioInput) => {
      const { state, constraints } = this.simulationState(input.caseId);
      const normalized = input.description.toLowerCase();
      const matches = [
        { key: /premium|expedite|air freight|ускор|авиа|премиум/, id: "SCN-PREMIUM" },
        { key: /realloc|reservation|перерасп|резерв|brno|брно/, id: "SCN-REALLOC" },
        { key: /hybrid|гибрид|смешан/, id: "SCN-HYBRID" },
      ].filter(({ key }) => key.test(normalized));
      if (matches.length !== 1) throw new ToolServiceError("INVALID_INPUT", "The scenario description is ambiguous. Clarify premium freight, Brno reallocation, or a hybrid, plus any changed quantity/date/cost.", false, { clarification: "Which recovery mechanism should be modeled: premium freight, Brno reallocation, or hybrid?" });
      const template = apexScenarios.find(({ scenarioId }) => scenarioId === matches[0]?.id);
      if (!template) throw new ToolServiceError("INTERNAL", "The requested scenario template is unavailable.");
      const variance = normalized.match(/([+-]\s*\d+)\s*(?:day|дн)/)?.[1]?.replace(/\s/g, "");
      const spec = {
        ...structuredClone(template),
        scenarioId: input.scenarioId ?? `${template.scenarioId}-${shortHash(input.originTurnId).slice(0, 6)}`,
        constraintsSnapshot: constraints,
        leadTimeDeltaDays: variance ? Number(variance) : 0,
      };
      return { caseId: state.caseId, data: { caseId: state.caseId, stateVersion: state.version, spec, clarification: null } };
    }, context);
  }

  public simulateMitigation(raw: unknown, context?: RequestContext): ToolEnvelope<SimulateMitigationData> {
    return this.execute("simulate_mitigation", raw, simulateMitigationInputSchema, (input: SimulateMitigationInput) => {
      const { state, dataset, constraints, constraintsHash } = this.simulationState(input.caseId);
      const replay = this.workflow.scenarioFromTurn(input.caseId, input.scenario.scenarioId, input.originTurnId);
      if (replay && replay.scenario.constraintsHash === constraintsHash && stableHash(replay.scenario.spec) === stableHash(input.scenario)) {
        return { caseId: state.caseId, data: { caseId: state.caseId, previousStateVersion: replay.sourceStateVersion, stateVersion: state.version, scenario: replay.scenario, state } };
      }
      if (state.version !== input.expectedStateVersion) throw new ToolServiceError("STALE_STATE", `Expected CaseState version ${input.expectedStateVersion}, current version is ${state.version}.`, false, { expectedVersion: input.expectedStateVersion, currentVersion: state.version });
      if (stableHash(input.scenario.constraintsSnapshot) !== constraintsHash) throw new ToolServiceError("STALE_STATE", "Scenario constraints do not match the current conversation state. Draft it again with the current decision brief.", false, { currentVersion: state.version, currentConstraintsHash: constraintsHash });
      const simulationContext = buildSimulationContext(dataset, constraints, APEX_AS_OF);
      const result = simulateMitigation(input.scenario, simulationContext);
      const deltas = [...new Set(input.sensitivityDeltas ?? [])].sort((a, b) => a - b);
      const sensitivity = deltas.length ? runLeadTimeSensitivity(input.scenario, simulationContext, deltas).map((value) => ({ leadTimeDeltaDays: Number(value.scenarioId.match(/([+-]\d+)d$/)?.[1] ?? 0), result: value })) : [];
      const conflicts = dataset.claims.filter(({ claimId }) => claimId === "CLM-NOVA-CONFLICT" && input.scenario.actions.some((action) => action.type === "premium_freight")).map(({ claimId, statement, sourceIds }) => ({ claimId, statement, sourceIds }));
      const createdAt = this.clock().toISOString();
      const scenario = this.workflow.saveScenario(state.caseId, { scenarioId: input.scenario.scenarioId, originTurnId: input.originTurnId, constraintsHash, spec: input.scenario, result, sensitivity, assumptions: input.scenario.assumptions, conflicts, createdAt }, state.version);
      const summary = { scenarioId: scenario.scenarioId, name: scenario.spec.name, kind: scenario.spec.kind, status: result.feasible ? "calculated" as const : "invalid" as const, specHash: stableHash(scenario.spec), resultVersion: `${scenario.scenarioId}:v${scenario.scenarioVersion}` };
      const summaries = [...state.scenarios.filter(({ scenarioId }) => scenarioId !== scenario.scenarioId), summary].slice(-10);
      const saved = this.cases.save({ caseId: state.caseId, expectedVersion: state.version, updateId: `simulate:${scenario.scenarioId}:v${scenario.scenarioVersion}`, patch: { scenarios: summaries } });
      return { caseId: state.caseId, data: { caseId: state.caseId, previousStateVersion: state.version, stateVersion: saved.state.version, scenario, state: saved.state } };
    }, context);
  }

  private comparison(caseId: string, expectedStateVersion: number, scenarioIds: string[]): CompareScenariosData {
    const { state, constraintsHash } = this.simulationState(caseId);
    if (state.version !== expectedStateVersion) throw new ToolServiceError("STALE_STATE", `Expected CaseState version ${expectedStateVersion}, current version is ${state.version}.`, false, { expectedVersion: expectedStateVersion, currentVersion: state.version });
    const records = scenarioIds.map((scenarioId) => this.workflow.latestScenario(caseId, scenarioId));
    const missing = scenarioIds.filter((_, index) => !records[index]);
    if (missing.length) throw new ToolServiceError("NOT_FOUND", `Scenario versions not found: ${missing.join(", ")}.`);
    const versions = records.filter((record): record is ScenarioVersionData => Boolean(record));
    const stale = versions.filter((record) => record.constraintsHash !== constraintsHash).map(({ scenarioId }) => scenarioId);
    if (stale.length) throw new ToolServiceError("STALE_STATE", `Scenarios were calculated under older constraints: ${stale.join(", ")}. Re-simulate before comparing.`, false, { currentVersion: state.version, staleScenarioIds: stale });
    compareScenarios(versions.map(({ result }) => result));
    const scenarios = versions.map((record) => ({
      scenarioId: record.scenarioId, scenarioVersion: record.scenarioVersion, name: record.spec.name, kind: record.spec.kind,
      spendUsd: record.result.spendUsd, atRiskOrderCount: record.result.atRiskOrderCount, protectedAtRiskOrderCount: record.result.protectedAtRiskOrderCount,
      marginImpactPoints: record.result.marginImpactPoints, feasible: record.result.feasible, constraintChecks: record.result.constraintChecks,
      tradeoff: scenarioTradeoff(record.result), assumptions: record.assumptions, conflicts: record.conflicts,
      sensitivity: record.sensitivity.map(({ leadTimeDeltaDays, result }) => ({ leadTimeDeltaDays, atRiskOrderCount: result.atRiskOrderCount, spendUsd: result.spendUsd, feasible: result.feasible })),
    }));
    const recommendedScenarioId = [...scenarios].filter(({ feasible }) => feasible).sort((a, b) => a.protectedAtRiskOrderCount - b.protectedAtRiskOrderCount || a.atRiskOrderCount - b.atRiskOrderCount || a.spendUsd - b.spendUsd || a.marginImpactPoints - b.marginImpactPoints)[0]?.scenarioId ?? null;
    return { caseId, stateVersion: state.version, constraintsHash, metricBasis: ["spendUsd", "atRiskOrderCount", "protectedAtRiskOrderCount", "marginImpactPoints", "feasible"], scenarios, recommendedScenarioId };
  }

  public compareScenarios(raw: unknown, context?: RequestContext): ToolEnvelope<CompareScenariosData> {
    return this.execute("compare_scenarios", raw, compareScenariosInputSchema, (input: CompareScenariosInput) => ({ caseId: input.caseId, data: this.comparison(input.caseId, input.expectedStateVersion, input.scenarioIds) }), context);
  }

  private actionPreview(action: ActionProposal, caseId: string) {
    const { state, dataset } = this.caseDataset(caseId);
    if (action.type === "inventory_reallocation") {
      const lot = dataset.inventoryLots.find(({ lotId }) => lotId === action.lotId);
      if (!lot) throw new ToolServiceError("NOT_FOUND", `Inventory lot ${action.lotId} was not found.`);
      const reserved = dataset.reservations.filter(({ lotId }) => lotId === action.lotId).reduce((sum, item) => sum + item.quantity, 0);
      if (action.quantity > reserved) throw new ToolServiceError("CONSTRAINT_VIOLATION", `Only ${reserved} reserved units are available for explicit reallocation.`);
      const missingOrders = action.destinationOrderIds.filter((orderId) => !dataset.customerOrders.some((order) => order.orderId === orderId));
      if (missingOrders.length) throw new ToolServiceError("NOT_FOUND", `Destination orders not found: ${missingOrders.join(", ")}.`);
      return { state, proposedDiff: [{ target: action.lotId, field: "reservedQuantity", before: reserved, after: reserved - action.quantity }, ...action.destinationOrderIds.map((orderId) => ({ target: orderId, field: "allocatedMcuUnits", before: 0, after: action.quantity / action.destinationOrderIds.length }))], expectedEffect: `Release ${action.quantity} MCU-47 units and prioritize ${action.destinationOrderIds.join(", ")}.`, costUsd: action.quantity * 20, risks: ["Internal pilot milestone may slip."] };
    }
    if (action.type === "freight_quote_request") {
      const supplier = dataset.suppliers.find(({ supplierId }) => supplierId === action.supplierId);
      if (!supplier) throw new ToolServiceError("NOT_FOUND", `Supplier ${action.supplierId} was not found.`);
      if (state.constraints.approvedSuppliersOnly && !supplier.approved) throw new ToolServiceError("CONSTRAINT_VIOLATION", `Supplier ${action.supplierId} is not approved.`);
      return { state, proposedDiff: [{ target: action.supplierId, field: "freightQuoteRequest", before: null, after: { partId: action.partId, quantity: action.quantity, requestedBy: action.requestedBy } }], expectedEffect: `Request a bounded freight quote for ${action.quantity} ${action.partId} units.`, costUsd: 0, risks: ["Quote response and transit time remain unconfirmed."] };
    }
    if (action.type === "order_exception") {
      const order = dataset.customerOrders.find(({ orderId }) => orderId === action.orderId);
      if (!order) throw new ToolServiceError("NOT_FOUND", `Order ${action.orderId} was not found.`);
      return { state, proposedDiff: [{ target: action.orderId, field: "promisedAt", before: order.promisedAt, after: action.newPromisedAt }, { target: action.orderId, field: "exceptionReason", before: null, after: action.reason }], expectedEffect: `Move the communicated promise for ${action.orderId} to ${action.newPromisedAt}.`, costUsd: 0, risks: ["Customer SLA and relationship risk require account-owner review."] };
    }
    const missingAccounts = action.accountIds.filter((accountId) => !dataset.accounts.some((account) => account.accountId === accountId));
    if (missingAccounts.length) throw new ToolServiceError("NOT_FOUND", `Accounts not found: ${missingAccounts.join(", ")}.`);
    return { state, proposedDiff: action.accountIds.map((accountId) => ({ target: accountId, field: "outboundMemo", before: null, after: { subject: action.subject, body: action.body } })), expectedEffect: `Prepare one customer-risk memo for ${action.accountIds.length} account owner(s).`, costUsd: 0, risks: ["Mock commit records delivery intent; it does not send external email."] };
  }

  private approvalToken(preview: Pick<PreviewActionData, "actionId" | "caseId" | "stateVersion" | "diffHash" | "expiresAt">): string {
    return createHmac("sha256", this.approvalSecret).update(`${preview.actionId}|${preview.caseId}|${preview.stateVersion}|${preview.diffHash}|${preview.expiresAt}`).digest("hex");
  }

  public previewAction(raw: unknown, context?: RequestContext): ToolEnvelope<PreviewActionData> {
    return this.execute("preview_action", raw, previewActionInputSchema, (input: PreviewActionInput, execution) => {
      const actionId = `ACT-${shortHash({ caseId: input.caseId, key: input.idempotencyKey }).slice(0, 12).toUpperCase()}`;
      const existing = this.workflow.getPreview(actionId);
      if (existing) {
        const incomingHash = shortHash({ action: input.action, stateVersion: input.expectedStateVersion, scenarioId: input.scenarioId ?? null });
        const existingHash = shortHash({ action: existing.preview.action, stateVersion: existing.preview.stateVersion, scenarioId: existing.preview.scenarioId });
        if (incomingHash !== existingHash) throw new ToolServiceError("CONFLICT", `Preview idempotency key ${input.idempotencyKey} was already used for a different action.`);
        return { caseId: input.caseId, data: existing.preview };
      }
      const detail = this.actionPreview(input.action, input.caseId);
      if (detail.state.version !== input.expectedStateVersion) throw new ToolServiceError("STALE_STATE", `Expected CaseState version ${input.expectedStateVersion}, current version is ${detail.state.version}.`, false, { expectedVersion: input.expectedStateVersion, currentVersion: detail.state.version });
      if (input.scenarioId && !this.workflow.latestScenario(input.caseId, input.scenarioId)) throw new ToolServiceError("NOT_FOUND", `Scenario ${input.scenarioId} was not found.`);
      const now = this.clock();
      const expiresAt = addMinutes(now, 15).toISOString();
      const diffHash = stableHash({ action: input.action, proposedDiff: detail.proposedDiff, stateVersion: detail.state.version, scenarioId: input.scenarioId ?? null });
      const unsigned = { caseId: input.caseId, actionId, action: input.action, actionType: input.action.type, scenarioId: input.scenarioId ?? null, stateVersion: detail.state.version, proposedDiff: detail.proposedDiff, expectedEffect: detail.expectedEffect, costUsd: detail.costUsd, risks: detail.risks, diffHash, expiresAt, actor: input.actor };
      const preview: PreviewActionData = { ...unsigned, approvalToken: this.approvalToken(unsigned) };
      this.workflow.storePreview(preview, input.idempotencyKey, shortHash(preview.approvalToken), now.toISOString());
      this.workflow.appendAudit({ caseId: input.caseId, actionId, event: "previewed", actor: input.actor, correlationId: execution.correlationId, timestamp: now.toISOString(), payload: { diffHash, stateVersion: detail.state.version, actionType: input.action.type } });
      return { caseId: input.caseId, data: preview };
    }, context);
  }

  public commitApprovedAction(raw: unknown, context?: RequestContext): ToolEnvelope<CommitApprovedActionData> {
    return this.execute("commit_approved_action", raw, commitApprovedActionInputSchema, (input: CommitApprovedActionInput, execution) => {
      const replay = this.workflow.findCommit(input.idempotencyKey);
      if (replay) {
        if (replay.actionId !== input.actionId) throw new ToolServiceError("CONFLICT", `Commit idempotency key ${input.idempotencyKey} belongs to another action.`);
        return { caseId: input.caseId, data: { ...replay, replayed: true } };
      }
      const stored = this.workflow.getPreview(input.actionId);
      if (!stored || stored.preview.caseId !== input.caseId) throw new ToolServiceError("NOT_FOUND", `Action preview ${input.actionId} was not found.`);
      const now = this.clock();
      const fail = (code: "APPROVAL_REQUIRED" | "APPROVAL_EXPIRED" | "STALE_STATE", message: string, details?: Record<string, unknown>): never => {
        this.workflow.appendAudit({ caseId: input.caseId, actionId: input.actionId, event: "failed", actor: input.actor, correlationId: execution.correlationId, timestamp: now.toISOString(), payload: { code, message } });
        throw new ToolServiceError(code, message, false, details);
      };
      if (stored.status !== "previewed" && stored.status !== "approved") fail("APPROVAL_REQUIRED", `Action ${input.actionId} is ${stored.status} and cannot be committed.`);
      if (shortHash(input.approvalToken) !== stored.tokenHash) fail("APPROVAL_REQUIRED", "Approval token is invalid for this action and diff.");
      if (now.toISOString() >= stored.preview.expiresAt) { this.workflow.markExpired(input.actionId, now.toISOString()); fail("APPROVAL_EXPIRED", `Approval for ${input.actionId} expired at ${stored.preview.expiresAt}.`); }
      const state = this.cases.get(input.caseId);
      if (!state) throw new ToolServiceError("NOT_FOUND", `Case ${input.caseId} was not found.`);
      if (input.expectedStateVersion !== stored.preview.stateVersion || state.version !== input.expectedStateVersion) fail("STALE_STATE", "CaseState changed after preview; generate a new action preview.", { previewStateVersion: stored.preview.stateVersion, currentVersion: state.version });
      this.workflow.markApproved(input.actionId, now.toISOString());
      this.workflow.appendAudit({ caseId: input.caseId, actionId: input.actionId, event: "approved", actor: input.actor, correlationId: execution.correlationId, timestamp: now.toISOString(), payload: { diffHash: stored.preview.diffHash } });
      const receiptId = `RCP-${shortHash({ actionId: input.actionId, key: input.idempotencyKey }).slice(0, 12).toUpperCase()}`;
      const approval = { actionId: input.actionId, actionType: stored.preview.actionType, status: "committed" as const, previewDiffHash: stored.preview.diffHash, stateVersion: state.version, approvalToken: null, expiresAt: stored.preview.expiresAt, committedAt: now.toISOString() };
      const saved = this.cases.save({ caseId: input.caseId, expectedVersion: state.version, updateId: `commit:${input.idempotencyKey}`, patch: { approvals: [...state.approvals.filter(({ actionId }) => actionId !== input.actionId), approval] } });
      const result: CommitApprovedActionData = { caseId: input.caseId, actionId: input.actionId, status: "committed", receiptId, committedAt: now.toISOString(), previousStateVersion: state.version, stateVersion: saved.state.version, replayed: false, appliedDiff: stored.preview.proposedDiff };
      this.workflow.markCommitted(input.actionId, input.idempotencyKey, result);
      this.workflow.appendAudit({ caseId: input.caseId, actionId: input.actionId, event: "committed", actor: input.actor, correlationId: execution.correlationId, timestamp: now.toISOString(), payload: { receiptId, diffHash: stored.preview.diffHash, stateVersion: saved.state.version } });
      return { caseId: input.caseId, data: result };
    }, context);
  }

  public rejectAction(raw: unknown, context?: RequestContext): ToolEnvelope<RejectActionData> {
    return this.execute("reject_action", raw, rejectActionInputSchema, (input: RejectActionInput, execution) => {
      const stored = this.workflow.getPreview(input.actionId);
      if (!stored || stored.preview.caseId !== input.caseId) throw new ToolServiceError("NOT_FOUND", `Action preview ${input.actionId} was not found.`);
      if (stored.status !== "previewed") throw new ToolServiceError("APPROVAL_REQUIRED", `Action ${input.actionId} is ${stored.status} and cannot be rejected.`);
      if (shortHash(input.approvalToken) !== stored.tokenHash) throw new ToolServiceError("APPROVAL_REQUIRED", "Approval token is invalid for this action.");
      const currentTime = this.clock();
      if (currentTime.toISOString() >= stored.preview.expiresAt) {
        this.workflow.markExpired(input.actionId, currentTime.toISOString());
        throw new ToolServiceError("APPROVAL_EXPIRED", `Approval for ${input.actionId} expired at ${stored.preview.expiresAt}.`);
      }
      const state = this.cases.get(input.caseId);
      if (!state) throw new ToolServiceError("NOT_FOUND", `Case ${input.caseId} was not found.`);
      if (state.version !== input.expectedStateVersion || stored.preview.stateVersion !== state.version) throw new ToolServiceError("STALE_STATE", "CaseState changed after preview; reject or preview against the current state.", false, { currentVersion: state.version });
      const now = currentTime.toISOString();
      const approval = { actionId: input.actionId, actionType: stored.preview.actionType, status: "rejected" as const, previewDiffHash: stored.preview.diffHash, stateVersion: state.version, approvalToken: null, expiresAt: stored.preview.expiresAt, committedAt: null };
      this.cases.save({ caseId: input.caseId, expectedVersion: state.version, updateId: `reject:${input.actionId}`, patch: { approvals: [...state.approvals.filter(({ actionId }) => actionId !== input.actionId), approval] } });
      this.workflow.markRejected(input.actionId, now);
      this.workflow.appendAudit({ caseId: input.caseId, actionId: input.actionId, event: "rejected", actor: input.actor, correlationId: execution.correlationId, timestamp: now, payload: { reason: input.reason, diffHash: stored.preview.diffHash } });
      return { caseId: input.caseId, data: { caseId: input.caseId, actionId: input.actionId, status: "rejected", rejectedAt: now } };
    }, context);
  }

  public renderApprovalCard(raw: unknown, context?: RequestContext): ToolEnvelope<PreviewActionData> {
    return this.execute("render_approval_card", raw, renderApprovalCardInputSchema, (input) => {
      const stored = this.workflow.getPreview(input.preview.actionId);
      if (!stored || stored.preview.diffHash !== input.preview.diffHash || stored.preview.stateVersion !== input.preview.stateVersion) throw new ToolServiceError("NOT_FOUND", "The exact action preview is unavailable; generate it again.");
      return { caseId: stored.preview.caseId, data: input.preview };
    }, context);
  }

  public exportDecisionBrief(raw: unknown, context?: RequestContext): ToolEnvelope<ExportDecisionBriefData> {
    return this.execute("export_decision_brief", raw, exportDecisionBriefInputSchema, (input: ExportDecisionBriefInput, execution) => {
      const state = this.cases.get(input.caseId);
      if (!state) throw new ToolServiceError("NOT_FOUND", `Case ${input.caseId} was not found.`);
      if (state.version !== input.expectedStateVersion) throw new ToolServiceError("STALE_STATE", `Expected CaseState version ${input.expectedStateVersion}, current version is ${state.version}.`, false, { currentVersion: state.version });
      const scenario = state.activeScenarioId ? this.workflow.latestScenario(input.caseId, state.activeScenarioId) : undefined;
      const audit = this.workflow.listAudit(input.caseId);
      const committed = state.approvals.filter(({ status }) => status === "committed");
      const openRisks = [
        ...state.incident.conflictIds.map((id) => `Unresolved evidence conflict ${id}`),
        ...(scenario?.result.constraintChecks.filter(({ passed }) => !passed).map(({ message }) => message) ?? ["No active scenario selected."]),
      ];
      const payload = { title: input.audience === "account_owners" ? "Customer risk memo" : "Supplier disruption decision brief", audience: input.audience, caseId: state.caseId, stateVersion: state.version, goal: state.goal, constraints: state.constraints, chosenScenario: scenario ? { scenarioId: scenario.scenarioId, name: scenario.spec.name, metrics: scenario.result, assumptions: scenario.assumptions, conflicts: scenario.conflicts } : null, evidence: state.evidenceSelection, committedActions: committed, openRisks, auditSummary: audit.map(({ event, actionId, actor, timestamp }) => ({ event, actionId, actor, timestamp })) };
      const markdown = [`# ${payload.title}`, `Case: ${state.caseId} · State v${state.version}`, `Audience: ${input.audience}`, "", `## Goal\n${state.goal?.objective ?? "Not set"}`, `## Chosen scenario\n${scenario ? `${scenario.spec.name}: $${scenario.result.spendUsd}, ${scenario.result.atRiskOrderCount} orders at risk, ${scenario.result.marginImpactPoints} margin points.` : "No scenario selected."}`, `## Assumptions and conflicts\n${[...(scenario?.assumptions ?? []), ...(scenario?.conflicts.map(({ statement }) => statement) ?? [])].map((value) => `- ${value}`).join("\n") || "- None recorded"}`, `## Approved actions\n${committed.map(({ actionId, actionType, committedAt }) => `- ${actionId}: ${actionType} at ${committedAt}`).join("\n") || "- None"}`, `## Open risks\n${openRisks.map((value) => `- ${value}`).join("\n")}`].join("\n\n");
      const now = this.clock().toISOString();
      const artifactId = `ART-${shortHash({ caseId: input.caseId, key: input.idempotencyKey }).slice(0, 12).toUpperCase()}`;
      const saved = this.workflow.saveArtifact({ artifactId, caseId: input.caseId, sourceStateVersion: state.version, format: input.format, audience: input.audience, content: input.format === "markdown" ? markdown : payload, createdAt: now, replayed: false }, input.idempotencyKey);
      if (!saved.replayed) this.workflow.appendAudit({ caseId: input.caseId, actionId: null, event: "artifact_exported", actor: "assistant", correlationId: execution.correlationId, timestamp: now, payload: { artifactId, audience: input.audience, format: input.format } });
      return { caseId: input.caseId, data: saved };
    }, context);
  }

  public getAuditLog(caseId: string) { return this.workflow.listAudit(caseId); }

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
      const scenarioIds = state.scenarios.map(({ scenarioId }) => scenarioId).slice(-5);
      let scenarioComparison: CompareScenariosData | null = null;
      let scenarioNotice: string | null = null;
      if (scenarioIds.length >= 2) {
        try { scenarioComparison = this.comparison(state.caseId, state.version, scenarioIds); }
        catch (error) {
          if (error instanceof ToolServiceError && error.code === "STALE_STATE") scenarioNotice = error.message;
          else throw error;
        }
      } else scenarioNotice = "Simulate at least two scenarios to compare recovery options.";
      return { caseId: state.caseId, data: { caseId: state.caseId, stateVersion: state.version, state, graph: graphResult.data, evidence: evidenceResult.data, nodeRisks, selectionClaims, scenarioComparison, scenarioNotice } };
    }, context);
  }
}

export { APEX_CASE_ID };
