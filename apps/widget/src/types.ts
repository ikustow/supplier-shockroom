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
