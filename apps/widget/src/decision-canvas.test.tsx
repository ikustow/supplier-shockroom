// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { HostBridge } from "./bridge.js";
import { DecisionCanvas } from "./decision-canvas.js";
import { IncidentApp } from "./incident-app.js";
import { ApprovalCard } from "./approval-card.js";
import type { CaseStateView, DecisionCanvasData, IncidentData } from "./types.js";

class FakeBridge implements HostBridge {
  public calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  public contexts: string[] = [];
  public messages: string[] = [];
  public fullscreenRequests = 0;
  public persisted: unknown[] = [];
  public listener: ((value: unknown) => void) | undefined;
  public responder: (name: string, args: Record<string, unknown>) => unknown = () => ({ structuredContent: { ok: true, data: {} } });
  public async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> { this.calls.push({ name, args }); return this.responder(name, args) as T; }
  public async updateModelContext(text: string) { this.contexts.push(text); }
  public sendMessage(text: string) { this.messages.push(text); }
  public async requestFullscreen() { this.fullscreenRequests += 1; }
  public persistLocalState(state: unknown) { this.persisted.push(state); }
  public subscribe(listener: (value: unknown) => void) { this.listener = listener; return () => { this.listener = undefined; }; }
  public emit(value: unknown) { this.listener?.(value); }
}

afterEach(() => cleanup());

const baseState: CaseStateView = {
  caseId: "case_apex_2026_07", version: 1,
  goal: { objective: "Protect strategic accounts", priorityMetric: "protect_strategic_accounts" },
  constraints: { budgetUsd: 180000, protectedAccountIds: ["ACC-NORTHSTAR"], mustKeepRunningSkuIds: ["SKU-A"], approvedSuppliersOnly: true, horizonDays: 30 },
  graphSelection: { rootNodeId: "SUP-APEX", selectedNodeIds: [], highlightedPathIds: [], horizonDays: 30, maxNodes: 24 },
  evidenceSelection: { claimIds: [], sourceIds: [] },
  scenarios: [], activeScenarioId: null, approvals: [],
};

function canvasData(state = baseState): DecisionCanvasData {
  return {
    caseId: state.caseId, stateVersion: state.version, state,
    graph: { rootNodeId: "SUP-APEX", truncated: false, nodes: [
      { nodeId: "SUP-APEX", kind: "supplier", label: "Apex Components" },
      { nodeId: "MCU-47", kind: "part", label: "MCU-47" },
      { nodeId: "SKU-C", kind: "sku", label: "Product C" },
    ], edges: [
      { edgeId: "SUP-APEX->MCU-47", from: "SUP-APEX", to: "MCU-47", kind: "supplies" },
      { edgeId: "MCU-47->SKU-C", from: "MCU-47", to: "SKU-C", kind: "consumed_by" },
    ] },
    evidence: { claims: [], sources: [], conflicts: [] },
    nodeRisks: [{ nodeId: "SUP-APEX", level: "warning", label: "ETA source conflict" }, { nodeId: "SKU-C", level: "critical", label: "Shortage 2026-08-02" }],
    selectionClaims: { "SUP-APEX": ["CLM-ETA-CONFLICT"], "MCU-47": ["CLM-ETA-CONFLICT"], "SKU-C": ["CLM-BRNO-USABLE"] },
    scenarioComparison: null,
    scenarioNotice: "Simulate at least two scenarios to compare recovery options.",
  };
}

describe("Phase 3 widget interactions", () => {
  it("persists a selected node, loads evidence, and publishes model context", async () => {
    const bridge = new FakeBridge();
    const savedState = { ...baseState, version: 2, graphSelection: { ...baseState.graphSelection, selectedNodeIds: ["SKU-C"], highlightedPathIds: ["SUP-APEX->MCU-47", "MCU-47->SKU-C"] }, evidenceSelection: { claimIds: ["CLM-BRNO-USABLE"], sourceIds: [] } };
    bridge.responder = (name) => name === "save_case_state"
      ? { structuredContent: { ok: true, data: { version: 2, state: savedState } } }
      : { structuredContent: { ok: true, data: { stateVersion: 2, claims: [{ claimId: "CLM-BRNO-USABLE", statement: "Only 100 units are unreserved.", calculated: true, sourceIds: ["SRC-RSV-882"] }], sources: [{ sourceId: "SRC-RSV-882", sourceType: "reservation", observedAt: "2026-07-20T09:01:00Z", confidence: .99, facts: {} }], conflicts: [] } } };
    render(<DecisionCanvas bridge={bridge} initialData={canvasData()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /Product C/ }));
    await waitFor(() => expect(screen.getByText("Only 100 units are unreserved.")).toBeTruthy());
    expect(bridge.calls.map(({ name }) => name)).toEqual(["save_case_state", "get_evidence"]);
    expect(bridge.calls[0]?.args).toMatchObject({ expectedVersion: 1, patch: { graphSelection: { selectedNodeIds: ["SKU-C"] }, evidenceSelection: { claimIds: ["CLM-BRNO-USABLE"] } } });
    expect(bridge.contexts[0]).toContain("Apex Components → MCU-47 → Product C");
    expect(screen.getByText("State v2")).toBeTruthy();
  });

  it("reloads current state instead of silently losing a stale selection", async () => {
    const bridge = new FakeBridge();
    const current = { ...baseState, version: 3, constraints: { ...baseState.constraints, horizonDays: 45 } };
    bridge.responder = (name) => name === "save_case_state"
      ? { structuredContent: { ok: false, error: { code: "STALE_STATE", message: "stale", details: { currentVersion: 3 } } } }
      : { structuredContent: { ok: true, data: canvasData(current) } };
    render(<DecisionCanvas bridge={bridge} initialData={canvasData()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: /Product C/ }));
    await waitFor(() => expect(screen.getByText("State v3")).toBeTruthy());
    expect(bridge.calls.map(({ name }) => name)).toEqual(["save_case_state", "render_decision_canvas"]);
    expect(screen.getByText("45 days")).toBeTruthy();
  });

  it("applies conversation-originated constraint updates to the mounted canvas", async () => {
    const bridge = new FakeBridge();
    render(<DecisionCanvas bridge={bridge} initialData={canvasData()} />);
    bridge.emit({ structuredContent: { ok: true, data: { version: 2, state: { ...baseState, version: 2, constraints: { ...baseState.constraints, budgetUsd: 95000, horizonDays: 60 } } } } });
    await waitFor(() => expect(screen.getByText("Budget $95,000")).toBeTruthy());
    expect(screen.getByText("60 days")).toBeTruthy();
    expect(bridge.calls[0]).toMatchObject({ name: "trace_impact", args: { horizonDays: 60, goalAware: true } });
  });

  it("shows loading and host error states through an accessible live region", async () => {
    const bridge = new FakeBridge();
    render(<DecisionCanvas bridge={bridge} />);
    expect(screen.getByLabelText("Loading decision canvas")).toBeTruthy();
    bridge.emit({ structuredContent: { ok: false, error: { code: "INTERNAL", message: "Evidence temporarily unavailable" } } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Evidence temporarily unavailable"));
  });

  it("keeps the inline card to two conversation actions", async () => {
    const bridge = new FakeBridge();
    const incident: IncidentData = { caseId: "case_apex_2026_07", stateVersion: 1, incident: { supplier: "Apex", partId: "MCU-47", erpEta: "2026-08-01", supplierEta: "2026-08-13" }, impactSummary: { affectedSkuCount: 4, affectedOrderCount: 12, strategicExposurePercent: 78, earliestStockoutAt: "2026-07-27", reservationUncertaintyUnits: 600 }, conflicts: [{}] };
    render(<IncidentApp bridge={bridge} initialData={incident} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    await userEvent.setup().click(buttons[0]!);
    expect(bridge.messages[0]).toContain("decision canvas");
    expect(document.querySelector("input, textarea, nav")).toBeNull();
  });

  it("selects a scenario and publishes its trade-off, assumptions, and conflicts", async () => {
    const bridge = new FakeBridge();
    const withScenarios: DecisionCanvasData = { ...canvasData({ ...baseState, scenarios: [{ scenarioId: "SCN-HYBRID", name: "Hybrid", kind: "hybrid", status: "calculated", specHash: "spec", resultVersion: "v1" }] }), scenarioNotice: null, scenarioComparison: { caseId: baseState.caseId, stateVersion: 1, constraintsHash: "constraints", metricBasis: ["spendUsd"], recommendedScenarioId: "SCN-HYBRID", scenarios: [{ scenarioId: "SCN-HYBRID", scenarioVersion: 1, name: "Hybrid", kind: "hybrid", spendUsd: 102000, atRiskOrderCount: 3, protectedAtRiskOrderCount: 0, marginImpactPoints: .8, feasible: true, constraintChecks: [], tradeoff: "Balances coverage and spend.", assumptions: ["Premium capacity is available."], conflicts: [{ claimId: "CLM-NOVA", statement: "Lead time sources conflict.", sourceIds: ["SRC-1", "SRC-2"] }], sensitivity: [{ leadTimeDeltaDays: 3, atRiskOrderCount: 4, spendUsd: 102000, feasible: true }] }] } };
    bridge.responder = () => ({ structuredContent: { ok: true, data: { version: 2, state: { ...withScenarios.state, version: 2, activeScenarioId: "SCN-HYBRID" } } } });
    render(<DecisionCanvas bridge={bridge} initialData={withScenarios} />);
    expect(screen.getByText("Lead time sources conflict.")).toBeTruthy();
    expect(screen.getByText("+3d → 4 at risk, $102,000")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Use scenario" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Active" })).toBeTruthy());
    expect(bridge.calls[0]).toMatchObject({ name: "save_case_state", args: { patch: { activeScenarioId: "SCN-HYBRID" } } });
    expect(bridge.contexts[0]).toContain("Lead time sources conflict");
  });

  it("keeps one side effect per approval card with approve, edit, and reject controls", async () => {
    const bridge = new FakeBridge();
    bridge.responder = (name) => name === "commit_approved_action" ? { structuredContent: { ok: true, data: { receiptId: "RCP-1", replayed: false } } } : { structuredContent: { ok: true, data: { status: "rejected" } } };
    render(<ApprovalCard bridge={bridge} initialData={{ caseId: baseState.caseId, actionId: "ACT-1", actionType: "order_exception", scenarioId: null, stateVersion: 2, proposedDiff: [{ target: "SO-4104", field: "promisedAt", before: "2026-08-05", after: "2026-08-20" }], expectedEffect: "Move the customer promise.", costUsd: 0, risks: ["Account-owner review required."], approvalToken: "token", diffHash: "hash", expiresAt: "2026-07-22T11:00:00.000Z", actor: "ilia", action: { type: "order_exception" } }} />);
    expect(screen.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["Approve", "Edit", "Reject"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByText(/receipt RCP-1/)).toBeTruthy());
    expect(bridge.calls[0]).toMatchObject({ name: "commit_approved_action", args: { actionId: "ACT-1", expectedStateVersion: 2 } });
  });
});
