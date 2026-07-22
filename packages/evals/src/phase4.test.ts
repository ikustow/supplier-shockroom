import type { AddressInfo } from "node:net";
import { apexConstraints, apexScenarios } from "@supplier-shockroom/data";
import { APPROVAL_CARD_URI, createApplicationDependencies, createSupplierShockroomHttpServer } from "@supplier-shockroom/mcp-server";
import { afterEach, describe, expect, it } from "vitest";

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });
const caseId = "case_apex_2026_07";

function fixture(options: Parameters<typeof createApplicationDependencies>[0] = {}) {
  const dependencies = createApplicationDependencies(options);
  cleanups.push(() => dependencies.close());
  const { service } = dependencies;
  service.getDisruptionEvent({ incidentId: "INC-APEX-0720" });
  const state = service.saveCaseState({ caseId, expectedVersion: 1, updateId: "phase4-constraints", patch: { goal: { objective: "Protect strategic accounts within budget", priorityMetric: "protect_strategic_accounts" }, constraints: apexConstraints } });
  if (!state.ok) throw new Error(state.error.message);
  return { ...dependencies, service, state: state.data.state };
}

function scenario(name: "SCN-PREMIUM" | "SCN-REALLOC" | "SCN-HYBRID") {
  const found = apexScenarios.find(({ scenarioId }) => scenarioId === name);
  if (!found) throw new Error(`Missing ${name}`);
  return structuredClone(found);
}

describe("Phase 4 scenario tools", () => {
  it("drafts natural language, requires clarification, versions simulations, and compares current constraints", () => {
    const { service } = fixture();
    const ambiguous = service.draftScenario({ caseId, description: "Сделай какой-нибудь вариант", originTurnId: "turn-ambiguous" });
    expect(ambiguous.ok ? "success" : ambiguous.error.code).toBe("INVALID_INPUT");
    const premiumDraft = service.draftScenario({ caseId, description: "Ускорь premium freight и проверь плюс 3 дня", originTurnId: "turn-premium", scenarioId: "SCN-PREMIUM-M4" });
    expect(premiumDraft.ok).toBe(true);
    if (!premiumDraft.ok) return;
    const premium = service.simulateMitigation({ caseId, expectedStateVersion: 2, originTurnId: "turn-premium", scenario: premiumDraft.data.spec, sensitivityDeltas: [-3, 0, 3] });
    expect(premium.ok).toBe(true);
    if (!premium.ok) return;
    expect(premium.data.scenario).toMatchObject({ scenarioVersion: 1, originTurnId: "turn-premium" });
    expect(premium.data.scenario.sensitivity).toHaveLength(3);
    expect(premium.data.scenario.result.provenance[0]?.inputHash).toBeTruthy();

    const reallocDraft = service.draftScenario({ caseId, description: "Перераспредели резерв Brno", originTurnId: "turn-realloc", scenarioId: "SCN-REALLOC-M4" });
    expect(reallocDraft.ok).toBe(true);
    if (!reallocDraft.ok) return;
    const realloc = service.simulateMitigation({ caseId, expectedStateVersion: 3, originTurnId: "turn-realloc", scenario: reallocDraft.data.spec });
    expect(realloc.ok).toBe(true);
    const comparison = service.compareScenarios({ caseId, expectedStateVersion: 4, scenarioIds: [premiumDraft.data.spec.scenarioId, reallocDraft.data.spec.scenarioId] });
    expect(comparison.ok).toBe(true);
    if (!comparison.ok) return;
    expect(comparison.data.metricBasis).toEqual(["spendUsd", "atRiskOrderCount", "protectedAtRiskOrderCount", "marginImpactPoints", "feasible"]);
    expect(comparison.data.scenarios).toHaveLength(2);

    const replay = service.simulateMitigation({ caseId, expectedStateVersion: 2, originTurnId: "turn-premium", scenario: premiumDraft.data.spec, sensitivityDeltas: [-3, 0, 3] });
    expect(replay.ok && replay.data.scenario.scenarioVersion).toBe(1);
    expect(service.getCaseState(caseId)?.version).toBe(4);
  });

  it("surfaces budget, forbidden supplier, and stale-constraint failures", () => {
    const { service } = fixture();
    const overBudget = scenario("SCN-PREMIUM");
    overBudget.scenarioId = "SCN-OVER-BUDGET";
    const premiumAction = overBudget.actions[0];
    if (!premiumAction || premiumAction.type !== "premium_freight") throw new Error("Premium fixture is malformed");
    overBudget.actions = [{ ...premiumAction, unitCostUsd: 500 }];
    const budget = service.simulateMitigation({ caseId, expectedStateVersion: 2, originTurnId: "turn-budget", scenario: overBudget });
    expect(budget.ok).toBe(true);
    if (!budget.ok) return;
    expect(budget.data.scenario.result.constraintChecks.find(({ constraint }) => constraint === "budget")?.passed).toBe(false);

    const forbidden = scenario("SCN-PREMIUM");
    forbidden.scenarioId = "SCN-FORBIDDEN";
    const forbiddenAction = forbidden.actions[0];
    if (!forbiddenAction || forbiddenAction.type !== "premium_freight") throw new Error("Premium fixture is malformed");
    forbidden.actions = [{ ...forbiddenAction, supplierId: "SUP-ROGUE" }];
    const blocked = service.simulateMitigation({ caseId, expectedStateVersion: 3, originTurnId: "turn-forbidden", scenario: forbidden });
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) return;
    expect(blocked.data.scenario.result.constraintChecks.find(({ constraint }) => constraint === "approved_suppliers")?.passed).toBe(false);

    const changed = service.saveCaseState({ caseId, expectedVersion: 4, updateId: "new-budget", patch: { constraints: { budgetUsd: 90000 } } });
    expect(changed.ok).toBe(true);
    const stale = service.compareScenarios({ caseId, expectedStateVersion: 5, scenarioIds: [overBudget.scenarioId, forbidden.scenarioId] });
    expect(stale.ok ? "success" : stale.error.code).toBe("STALE_STATE");
  });
});

describe("Phase 4 approval and completion workflow", () => {
  it("runs the canonical incident-to-approved-action demo without leaving the MCP workflow", () => {
    const { service } = fixture();
    const first = service.simulateMitigation({ caseId, expectedStateVersion: 2, originTurnId: "demo-premium", scenario: scenario("SCN-PREMIUM"), sensitivityDeltas: [-2, 2] });
    expect(first.ok).toBe(true);
    const second = service.simulateMitigation({ caseId, expectedStateVersion: 3, originTurnId: "demo-hybrid", scenario: scenario("SCN-HYBRID"), sensitivityDeltas: [-2, 2] });
    expect(second.ok).toBe(true);
    const compared = service.compareScenarios({ caseId, expectedStateVersion: 4, scenarioIds: ["SCN-PREMIUM", "SCN-HYBRID"] });
    expect(compared.ok).toBe(true);
    if (!compared.ok) return;
    const selectedId = compared.data.recommendedScenarioId ?? "SCN-HYBRID";
    const selected = service.saveCaseState({ caseId, expectedVersion: 4, updateId: "demo-select", patch: { activeScenarioId: selectedId } });
    expect(selected.ok).toBe(true);
    const preview = service.previewAction({ caseId, expectedStateVersion: 5, scenarioId: selectedId, actor: "demo-operator", idempotencyKey: "demo-preview", action: { type: "freight_quote_request", supplierId: "SUP-APEX", partId: "MCU-47", quantity: 720, requestedBy: "2026-07-23" } });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    const committed = service.commitApprovedAction({ caseId, actionId: preview.data.actionId, approvalToken: preview.data.approvalToken, expectedStateVersion: 5, idempotencyKey: "demo-commit", actor: "demo-operator" });
    expect(committed.ok).toBe(true);
    const brief = service.exportDecisionBrief({ caseId, expectedStateVersion: 6, format: "markdown", audience: "coo", idempotencyKey: "demo-brief" });
    expect(brief.ok).toBe(true);
    if (brief.ok) {
      expect(String(brief.data.content)).toContain("Chosen scenario");
      expect(String(brief.data.content)).toContain(preview.data.actionId);
    }
  });

  it("keeps preview non-mutating, requires its token, commits once, audits failures, and exports a customer memo", () => {
    const { service } = fixture();
    const preview = service.previewAction({ caseId, expectedStateVersion: 2, scenarioId: undefined, actor: "ilia", idempotencyKey: "preview-realloc", action: { type: "inventory_reallocation", lotId: "LOT-C-BRNO", quantity: 240, destinationOrderIds: ["SO-4101", "SO-4102"] } });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(service.getCaseState(caseId)?.version).toBe(2);
    expect(preview.data.proposedDiff).toHaveLength(3);
    expect(service.renderApprovalCard({ preview: preview.data }).ok).toBe(true);

    const invalid = service.commitApprovedAction({ caseId, actionId: preview.data.actionId, approvalToken: "invalid", expectedStateVersion: 2, idempotencyKey: "commit-invalid", actor: "ilia" });
    expect(invalid.ok ? "success" : invalid.error.code).toBe("APPROVAL_REQUIRED");
    expect(service.getCaseState(caseId)?.version).toBe(2);

    const committed = service.commitApprovedAction({ caseId, actionId: preview.data.actionId, approvalToken: preview.data.approvalToken, expectedStateVersion: 2, idempotencyKey: "commit-realloc", actor: "ilia" });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(committed.data).toMatchObject({ status: "committed", previousStateVersion: 2, stateVersion: 3, replayed: false });
    const replay = service.commitApprovedAction({ caseId, actionId: preview.data.actionId, approvalToken: preview.data.approvalToken, expectedStateVersion: 2, idempotencyKey: "commit-realloc", actor: "ilia" });
    expect(replay.ok && replay.data.replayed).toBe(true);
    expect(service.getCaseState(caseId)?.version).toBe(3);
    expect(service.getAuditLog(caseId).map(({ event }) => event)).toEqual(["previewed", "failed", "approved", "committed"]);

    const memo = service.exportDecisionBrief({ caseId, expectedStateVersion: 3, format: "markdown", audience: "account_owners", idempotencyKey: "memo-m4" });
    expect(memo.ok).toBe(true);
    if (memo.ok) expect(String(memo.data.content)).toContain("Customer risk memo");
  });

  it("expires tokens and keeps a failed action distinguishable from a successful one", () => {
    let now = new Date("2026-07-22T10:00:00.000Z");
    const { service } = fixture({ clock: () => now });
    const first = service.previewAction({ caseId, expectedStateVersion: 2, actor: "operator", idempotencyKey: "expiry", action: { type: "order_exception", orderId: "SO-4104", newPromisedAt: "2026-08-20", reason: "Supplier disruption recovery" } });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    now = new Date("2026-07-22T10:16:00.000Z");
    const expired = service.commitApprovedAction({ caseId, actionId: first.data.actionId, approvalToken: first.data.approvalToken, expectedStateVersion: 2, idempotencyKey: "expiry-commit", actor: "operator" });
    expect(expired.ok ? "success" : expired.error.code).toBe("APPROVAL_EXPIRED");
    expect(service.getCaseState(caseId)?.version).toBe(2);
    expect(service.getAuditLog(caseId).at(-1)).toMatchObject({ event: "failed", payload: { code: "APPROVAL_EXPIRED" } });
  });

  it("exposes Phase 4 tools and a self-contained approval resource", async () => {
    const dependencies = fixture();
    const server = createSupplierShockroomHttpServer(dependencies);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.close());
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => (await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) })).json() as Promise<{ result: Record<string, unknown> }>;
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "phase4-test", version: "1" } }, 1);
    const listed = await rpc("tools/list", {}, 2);
    const tools = listed.result.tools as Array<{ name: string; annotations?: Record<string, unknown> }>;
    for (const name of ["draft_scenario", "simulate_mitigation", "compare_scenarios", "preview_action", "commit_approved_action", "reject_action", "render_approval_card", "export_decision_brief"]) expect(tools.some((tool) => tool.name === name)).toBe(true);
    expect(tools.find(({ name }) => name === "commit_approved_action")?.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false, idempotentHint: true });
    const resource = await rpc("resources/read", { uri: APPROVAL_CARD_URI }, 3);
    const html = (resource.result.contents as Array<{ text: string }>)[0]?.text ?? "";
    expect(html).toContain("<div id=\"root\"></div>");
    expect(html).toContain("commit_approved_action");
    expect(html).not.toMatch(/<textarea|<nav/i);
  });
});
