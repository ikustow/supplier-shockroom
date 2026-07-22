export type RiskLevel = "critical" | "warning" | "protected" | "normal";

export interface ToolEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

export interface CaseStateView {
  caseId: string;
  version: number;
  goal: { objective: string; priorityMetric: string } | null;
  constraints: {
    budgetUsd?: number;
    protectedAccountIds: string[];
    mustKeepRunningSkuIds: string[];
    approvedSuppliersOnly?: boolean;
    horizonDays: number;
  };
  graphSelection: {
    rootNodeId: string | null;
    selectedNodeIds: string[];
    highlightedPathIds: string[];
    horizonDays: number;
    maxNodes: number;
  };
  evidenceSelection: { claimIds: string[]; sourceIds: string[] };
  scenarios: Array<{ scenarioId: string; name: string; kind: string; status: string; specHash: string; resultVersion: string }>;
  activeScenarioId: string | null;
  approvals: Array<{ actionId: string; actionType: string; status: string; previewDiffHash: string; stateVersion: number; expiresAt: string; committedAt?: string | null }>;
}

export interface GraphNodeView {
  nodeId: string;
  kind: "supplier" | "part" | "sku" | "order";
  label: string;
  strategic?: boolean;
  requiredAt?: string;
}

export interface GraphEdgeView { edgeId: string; from: string; to: string; kind: string }
export interface EvidenceView {
  claims: Array<{ claimId: string; statement: string; calculated: boolean; sourceIds: string[] }>;
  sources: Array<{ sourceId: string; sourceType: string; observedAt: string; confidence: number; locator?: string; facts: Record<string, unknown> }>;
  conflicts: Array<{ conflictId: string; field: string; sourceIds: string[]; values: unknown[] }>;
}

export interface DecisionCanvasData {
  caseId: string;
  stateVersion: number;
  state: CaseStateView;
  graph: { rootNodeId: string; nodes: GraphNodeView[]; edges: GraphEdgeView[]; truncated: boolean };
  evidence: EvidenceView;
  nodeRisks: Array<{ nodeId: string; level: RiskLevel; label: string }>;
  selectionClaims: Record<string, string[]>;
  scenarioComparison: ScenarioComparison | null;
  scenarioNotice: string | null;
}

export interface ScenarioComparisonItem {
  scenarioId: string; scenarioVersion: number; name: string; kind: string;
  spendUsd: number; atRiskOrderCount: number; protectedAtRiskOrderCount: number;
  marginImpactPoints: number; feasible: boolean; tradeoff: string;
  constraintChecks: Array<{ constraint: string; passed: boolean; message: string }>;
  assumptions: string[];
  conflicts: Array<{ claimId: string; statement: string; sourceIds: string[] }>;
  sensitivity: Array<{ leadTimeDeltaDays: number; atRiskOrderCount: number; spendUsd: number; feasible: boolean }>;
}
export interface ScenarioComparison { caseId: string; stateVersion: number; constraintsHash: string; metricBasis: string[]; scenarios: ScenarioComparisonItem[]; recommendedScenarioId: string | null }

export interface ApprovalPreview {
  caseId: string; actionId: string; actionType: string; scenarioId: string | null; stateVersion: number;
  proposedDiff: Array<{ target: string; field: string; before: unknown; after: unknown }>;
  expectedEffect: string; costUsd: number; risks: string[]; approvalToken: string; diffHash: string;
  expiresAt: string; actor: string; action: Record<string, unknown> & { type: string };
}

export interface IncidentData {
  caseId: string;
  stateVersion: number;
  incident: { supplier: string; partId: string; erpEta: string; supplierEta: string };
  impactSummary: {
    affectedSkuCount: number;
    affectedOrderCount: number;
    strategicExposurePercent: number;
    earliestStockoutAt: string | null;
    reservationUncertaintyUnits: number;
  };
  conflicts: unknown[];
}
