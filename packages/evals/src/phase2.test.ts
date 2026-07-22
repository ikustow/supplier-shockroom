import type { AddressInfo } from "node:net";
import {
  createApplicationDependencies,
  createSupplierShockroomHttpServer,
  INCIDENT_CARD_URI,
  MemoryLogger,
  routeSmokePrompt,
} from "@supplier-shockroom/mcp-server";
import { resetDemoData } from "@supplier-shockroom/data";
import { afterEach, describe, expect, it } from "vitest";

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()?.(); });

function serviceFixture() {
  const logger = new MemoryLogger();
  const dependencies = createApplicationDependencies({ logger });
  cleanups.push(() => dependencies.close());
  return { logger, dependencies, service: dependencies.service };
}

describe("Phase 2 read-tool contracts", () => {
  it("resolves fuzzy, direct-ID, and pasted-email entry modes to the same case", () => {
    const { service } = serviceFixture();
    const results = [
      service.getDisruptionEvent({ query: "Apex задерживает MCU на 12 дней" }),
      service.getDisruptionEvent({ incidentId: "INC-APEX-0720" }),
      service.getDisruptionEvent({ supplierEmail: "From Apex: PO-1842 for MCU-47 is delayed until August 13." }),
    ];
    for (const result of results) {
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.data.caseId).toBe("case_apex_2026_07");
      expect(result.data.impactSummary).toMatchObject({ affectedSkuCount: 4, affectedOrderCount: 12, strategicExposurePercent: 78, earliestStockoutAt: "2026-07-27", reservationUncertaintyUnits: 600 });
      expect(result.data.conflicts[0]).toMatchObject({ conflictId: "CLM-ETA-CONFLICT", field: "eta" });
    }
  });

  it("returns distinct invalid and not-found envelopes", () => {
    const { service } = serviceFixture();
    const invalid = service.getDisruptionEvent({});
    const missing = service.getDisruptionEvent({ incidentId: "INC-MISSING" });
    expect(invalid.ok ? "success" : invalid.error.code).toBe("INVALID_INPUT");
    expect(missing.ok ? "success" : missing.error.code).toBe("NOT_FOUND");
    expect(invalid.ok ? "" : invalid.error.correlationId).toBeTruthy();
  });

  it("returns only requested supply sections and supports empty evidence results", () => {
    const { service } = serviceFixture();
    service.getDisruptionEvent({ incidentId: "INC-APEX-0720" });
    const context = service.getSupplyContext({ caseId: "case_apex_2026_07", horizonDays: 10, include: ["inventory", "reservations"] });
    expect(context.ok).toBe(true);
    if (context.ok) {
      expect(Object.keys(context.data.sections).sort()).toEqual(["inventory", "reservations"]);
      expect(context.data.entityCount).toBe(5);
    }
    const empty = service.getEvidence({ caseId: "case_apex_2026_07", claimIds: ["CLM-NOT-THERE"] });
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.data).toMatchObject({ claims: [], sources: [], conflicts: [] });
  });

  it("returns a bounded graph and exact evidence conflict", () => {
    const { service } = serviceFixture();
    service.getDisruptionEvent({ incidentId: "INC-APEX-0720" });
    const graph = service.traceImpact({ caseId: "case_apex_2026_07", rootNodeId: "SUP-APEX", horizonDays: 30, maxNodes: 8, goalAware: true });
    expect(graph.ok).toBe(true);
    if (graph.ok) {
      expect(graph.data.nodes).toHaveLength(8);
      expect(graph.data.truncated).toBe(true);
      expect(graph.data.summary.earliestStockoutAt).toBe("2026-07-27");
    }
    const evidence = service.getEvidence({ caseId: "case_apex_2026_07", claimIds: ["CLM-ETA-CONFLICT"] });
    expect(evidence.ok).toBe(true);
    if (evidence.ok) {
      expect(evidence.data.claims).toHaveLength(1);
      expect(evidence.data.sources).toHaveLength(2);
      expect(evidence.data.sources.map((source) => source.sourceId).sort()).toEqual(["SRC-EMAIL-APEX-0720", "SRC-ERP-PO1842"]);
      expect(evidence.data.conflicts).toHaveLength(1);
    }
  });

  it("validates partial state merge, stale writes, and idempotent replay", () => {
    const { service } = serviceFixture();
    service.getDisruptionEvent({ incidentId: "INC-APEX-0720" });
    const first = service.saveCaseState({
      caseId: "case_apex_2026_07", expectedVersion: 1, updateId: "turn-2-constraints",
      patch: { goal: { objective: "Protect strategic accounts", priorityMetric: "protect_strategic_accounts" }, constraints: { budgetUsd: 180000, protectedAccountIds: ["ACC-NORTHSTAR", "ACC-HELIOS", "ACC-VECTOR"], approvedSuppliersOnly: true } },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.version).toBe(2);
    const second = service.saveCaseState({ caseId: "case_apex_2026_07", expectedVersion: 2, updateId: "turn-2-horizon", patch: { constraints: { horizonDays: 45 } } });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.state.constraints).toMatchObject({ budgetUsd: 180000, horizonDays: 45, approvedSuppliersOnly: true, protectedAccountIds: ["ACC-NORTHSTAR", "ACC-HELIOS", "ACC-VECTOR"] });
    const replay = service.saveCaseState({ caseId: "case_apex_2026_07", expectedVersion: 2, updateId: "turn-2-horizon", patch: { constraints: { horizonDays: 45 } } });
    expect(replay.ok && replay.data.replayed).toBe(true);
    const conflict = service.saveCaseState({ caseId: "case_apex_2026_07", expectedVersion: 3, updateId: "turn-2-horizon", patch: { constraints: { horizonDays: 60 } } });
    expect(conflict.ok ? "success" : conflict.error.code).toBe("CONFLICT");
    const stale = service.saveCaseState({ caseId: "case_apex_2026_07", expectedVersion: 1, updateId: "stale-update", patch: { constraints: { horizonDays: 60 } } });
    expect(stale.ok ? "success" : stale.error.code).toBe("STALE_STATE");
  });

  it("resets domain and CaseState together", () => {
    const { dependencies, service } = serviceFixture();
    service.getDisruptionEvent({ incidentId: "INC-APEX-0720" });
    expect(service.getCaseState("case_apex_2026_07")).toBeDefined();
    resetDemoData(dependencies.database);
    expect(service.getCaseState("case_apex_2026_07")).toBeUndefined();
  });

  it("emits correlated start/completion logs with the resolved case", () => {
    const { logger, service } = serviceFixture();
    const result = service.getDisruptionEvent({ query: "Apex MCU-47 delay" }, { correlationId: "corr-test", traceId: "trace-test" });
    expect(result.ok).toBe(true);
    expect(logger.events).toHaveLength(2);
    expect(logger.events[0]).toMatchObject({ event: "tool.call.started", correlationId: "corr-test", traceId: "trace-test", caseId: null });
    expect(logger.events[1]).toMatchObject({ event: "tool.call.completed", correlationId: "corr-test", traceId: "trace-test", caseId: "case_apex_2026_07", status: "ok" });
  });
});

describe("five conversation smoke evals", () => {
  const cases = [
    ["Apex задерживает MCU на 12 дней. Что под угрозой?", false, ["get_disruption_event", "render_incident_card"], false],
    ["Разбери INC-APEX-0720", false, ["get_disruption_event", "render_incident_card"], false],
    ["Письмо от Apex: PO-1842 и MCU-47 задержаны", true, ["get_disruption_event", "render_incident_card"], false],
    ["Почему Product C красный? Покажи источник", true, ["trace_impact", "get_evidence"], false],
    ["Поставщик задержал поставку, разберись", false, [], true],
  ] as const;
  for (const [prompt, active, tools, clarification] of cases) {
    it(prompt, () => expect(routeSmokePrompt(prompt, active)).toMatchObject({ tools: [...tools], clarification }));
  }
});

describe("MCP HTTP and inline resource", () => {
  it("answers initialize/list tools and renders the versioned incident resource", async () => {
    const { dependencies } = serviceFixture();
    const server = createSupplierShockroomHttpServer(dependencies);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.close());
    const port = (server.address() as AddressInfo).port;
    const endpoint = `http://127.0.0.1:${port}/mcp`;
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
      expect(response.status).toBe(200);
      return response.json() as Promise<{ result: Record<string, unknown> }>;
    };
    const initialized = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "phase2-test", version: "1.0.0" } }, 1);
    expect(initialized.result.serverInfo).toMatchObject({ name: "supplier-shockroom", version: "0.4.0" });
    const listed = await rpc("tools/list", {}, 2);
    const tools = listed.result.tools as Array<{ name: string; annotations: Record<string, unknown>; _meta?: Record<string, unknown> }>;
    expect(tools.map(({ name }) => name).sort()).toEqual(["commit_approved_action", "compare_scenarios", "draft_scenario", "export_decision_brief", "get_disruption_event", "get_evidence", "get_supply_context", "preview_action", "reject_action", "render_approval_card", "render_decision_canvas", "render_incident_card", "save_case_state", "simulate_mitigation", "trace_impact"]);
    expect(tools.every(({ annotations }) => typeof annotations.readOnlyHint === "boolean" && typeof annotations.destructiveHint === "boolean" && typeof annotations.openWorldHint === "boolean")).toBe(true);
    expect(tools.find(({ name }) => name === "render_incident_card")?._meta).toMatchObject({ ui: { resourceUri: INCIDENT_CARD_URI } });
    const called = await rpc("tools/call", { name: "get_disruption_event", arguments: { query: "Apex MCU-47 delay" } }, 3);
    expect(called.result.structuredContent).toMatchObject({ ok: true, data: { caseId: "case_apex_2026_07", impactSummary: { affectedSkuCount: 4, affectedOrderCount: 12, strategicExposurePercent: 78 } } });
    const read = await rpc("resources/read", { uri: INCIDENT_CARD_URI }, 4);
    const contents = read.result.contents as Array<{ uri: string; mimeType: string; text: string }>;
    expect(contents[0]).toMatchObject({ uri: INCIDENT_CARD_URI, mimeType: "text/html;profile=mcp-app" });
    expect(contents[0]?.text).toContain("ui/notifications/tool-result");
    expect(contents[0]?.text).toContain("ui/message");
  });
});
