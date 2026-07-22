import type { AddressInfo } from "node:net";
import { createApplicationDependencies, createSupplierShockroomHttpServer, DECISION_CANVAS_URI, INCIDENT_CARD_URI } from "@supplier-shockroom/mcp-server";
import { afterEach, describe, expect, it } from "vitest";

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });

function fixture() {
  const dependencies = createApplicationDependencies();
  cleanups.push(() => dependencies.close());
  dependencies.service.getDisruptionEvent({ incidentId: "INC-APEX-0720" });
  return dependencies;
}

describe("Phase 3 shared decision canvas gate", () => {
  it("keeps two conversational constraint changes in one coherent canvas state", () => {
    const { service } = fixture();
    const saved = service.saveCaseState({ caseId: "case_apex_2026_07", expectedVersion: 1, updateId: "chat-constraints-m3", patch: { constraints: { budgetUsd: 180000, protectedAccountIds: ["ACC-NORTHSTAR", "ACC-HELIOS"], approvedSuppliersOnly: true, horizonDays: 45 } } });
    expect(saved.ok).toBe(true);
    const rendered = service.renderDecisionCanvas({ caseId: "case_apex_2026_07", expectedStateVersion: 2, maxNodes: 24 });
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(rendered.data.state.constraints).toMatchObject({ budgetUsd: 180000, protectedAccountIds: ["ACC-NORTHSTAR", "ACC-HELIOS"], approvedSuppliersOnly: true, horizonDays: 45 });
    expect(rendered.data.graph.nodes.length).toBeGreaterThan(4);
    expect(rendered.data.nodeRisks.some(({ level }) => level === "protected")).toBe(true);
  });

  it("hydrates a selected claim with timestamp, confidence, and preserved conflict", () => {
    const { service } = fixture();
    const saved = service.saveCaseState({ caseId: "case_apex_2026_07", expectedVersion: 1, updateId: "widget-select-m3", patch: { graphSelection: { selectedNodeIds: ["SUP-APEX"] }, evidenceSelection: { claimIds: ["CLM-ETA-CONFLICT"], sourceIds: [] } } });
    expect(saved.ok).toBe(true);
    const rendered = service.renderDecisionCanvas({ caseId: "case_apex_2026_07", expectedStateVersion: 2 });
    expect(rendered.ok).toBe(true);
    if (!rendered.ok) return;
    expect(rendered.data.evidence.claims).toHaveLength(1);
    expect(rendered.data.evidence.sources.every((source) => typeof source.observedAt === "string" && typeof source.confidence === "number")).toBe(true);
    expect(rendered.data.evidence.conflicts).toHaveLength(1);
  });

  it("serves both self-contained widget resources and the canvas descriptor", async () => {
    const dependencies = fixture();
    const server = createSupplierShockroomHttpServer(dependencies);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.close());
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => (await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) })).json() as Promise<{ result: Record<string, unknown> }>;
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "phase3-test", version: "1" } }, 1);
    const listed = await rpc("tools/list", {}, 2);
    const tools = listed.result.tools as Array<{ name: string; _meta?: Record<string, unknown> }>;
    expect(tools.find(({ name }) => name === "render_decision_canvas")?._meta).toMatchObject({ ui: { resourceUri: DECISION_CANVAS_URI, visibility: ["model", "app"] } });
    for (const uri of [INCIDENT_CARD_URI, DECISION_CANVAS_URI]) {
      const read = await rpc("resources/read", { uri }, uri === INCIDENT_CARD_URI ? 3 : 4);
      const html = (read.result.contents as Array<{ text: string }>)[0]?.text ?? "";
      expect(html).toContain("<div id=\"root\"></div>");
      expect(html).toContain("ui/update-model-context");
      expect(html).not.toMatch(/<textarea|<nav/i);
    }
  });
});
