import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ScenarioSpec } from "@supplier-shockroom/contracts";
import { domainSchemas, scenarioSpecSchema } from "@supplier-shockroom/contracts";
import {
  APEX_AS_OF,
  APEX_INCIDENT_ID,
  apexConstraints,
  apexScenarios,
  migrateDatabase,
  openDatabase,
  resetDemoData,
  seedDemoData,
  SqliteSupplyRepository,
} from "@supplier-shockroom/data";
import {
  buildImpactGraph,
  buildSimulationContext,
  compareScenarios,
  forecastIncidentStockouts,
  runLeadTimeSensitivity,
  simulateMitigation,
  traceImpact,
} from "@supplier-shockroom/domain";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

function seeded() {
  const database = openDatabase();
  seedDemoData(database);
  const repository = new SqliteSupplyRepository(database);
  const dataset = repository.getIncidentDataset(APEX_INCIDENT_ID);
  if (!dataset) throw new Error("Apex fixture missing");
  return { database, repository, dataset };
}

const golden = JSON.parse(readFileSync(resolve("fixtures/golden-results/apex-phase1.json"), "utf8")) as {
  graph: { nodeCount: number; edgeCount: number; rootNodeId: string };
  stockouts: Record<string, string>;
  scenarios: Record<string, { spendUsd: number; atRiskOrderCount: number; marginImpactPoints: number; feasible: boolean }>;
  hybridSensitivity: Record<string, number>;
};

describe("Phase 1 runtime contracts", () => {
  it("accepts the hero supplier and rejects invalid confidence", () => {
    expect(domainSchemas.supplier.parse({ supplierId: "SUP-APEX", name: "Apex", approved: true }).supplierId).toBe("SUP-APEX");
    expect(() => domainSchemas.evidenceSource.parse({ sourceId: "S", incidentId: "I", sourceType: "erp", observedAt: "2026-07-20T00:00:00Z", confidence: 2, locator: "erp://x", facts: {} })).toThrow();
  });
});

describe("SQLite migrations, repository, seed, and reset", () => {
  it("migrates repeatedly and exposes the complete scoped incident", () => {
    const { database, repository, dataset } = seeded();
    migrateDatabase(database);
    expect(repository.listIncidents()).toHaveLength(1);
    expect(dataset.skus).toHaveLength(4);
    expect(dataset.customerOrders).toHaveLength(12);
    expect(dataset.documents.map(({ documentType }) => documentType).sort()).toEqual(["historical_incident", "quote", "supplier_email"]);
    expect(dataset.claims.find(({ claimId }) => claimId === "CLM-ETA-CONFLICT")?.sourceIds).toHaveLength(2);
    database.close();
  });

  it("returns the database to the exact seeded counts", () => {
    const { database, repository } = seeded();
    database.prepare("DELETE FROM customer_orders WHERE order_id = ?").run("SO-4112");
    expect(repository.getIncidentDataset(APEX_INCIDENT_ID)?.customerOrders).toHaveLength(11);
    resetDemoData(database);
    expect(repository.getIncidentDataset(APEX_INCIDENT_ID)?.customerOrders).toHaveLength(12);
    resetDemoData(database);
    expect(repository.getIncidentDataset(APEX_INCIDENT_ID)?.customerOrders).toHaveLength(12);
    database.close();
  });
});

describe("golden Apex graph and forecast", () => {
  it("builds the supplier → part → SKU → order graph and bounds traversal", () => {
    const { database, dataset } = seeded();
    const graph = buildImpactGraph(dataset);
    expect(graph.nodes).toHaveLength(golden.graph.nodeCount);
    expect(graph.edges).toHaveLength(golden.graph.edgeCount);
    const full = traceImpact(graph, { rootNodeId: golden.graph.rootNodeId, asOf: APEX_AS_OF, horizonDays: 30, maxNodes: 100 });
    expect(full.nodes).toHaveLength(18);
    expect(full.truncated).toBe(false);
    const bounded = traceImpact(graph, { rootNodeId: golden.graph.rootNodeId, asOf: APEX_AS_OF, horizonDays: 30, maxNodes: 8, protectedAccountOrderIds: ["SO-4101", "SO-4102", "SO-4103"] });
    expect(bounded.nodes).toHaveLength(8);
    expect(bounded.truncated).toBe(true);
    expect(() => traceImpact(graph, { rootNodeId: golden.graph.rootNodeId, asOf: APEX_AS_OF, horizonDays: 181, maxNodes: 8 })).toThrow(RangeError);
    database.close();
  });

  it("calculates four stockout dates from stock, reservation, demand, and inbound", () => {
    const { database, dataset } = seeded();
    const forecasts = forecastIncidentStockouts(dataset);
    expect(Object.fromEntries(forecasts.map(({ skuId, firstStockoutAt }) => [skuId, firstStockoutAt]))).toEqual(golden.stockouts);
    expect(forecasts.find(({ skuId }) => skuId === "SKU-C")).toMatchObject({ startingOnHand: 700, reserved: 600, usableOnHand: 100 });
    expect(forecasts.every(({ sourceIds }) => sourceIds.length >= 3)).toBe(true);
    database.close();
  });
});

describe("golden mitigation engine", () => {
  it("reproduces all scenarios, normalized metrics, and provenance", () => {
    const { database, dataset } = seeded();
    const context = buildSimulationContext(dataset, apexConstraints, APEX_AS_OF);
    const results = apexScenarios.map((scenario) => simulateMitigation(scenario, context));
    for (const result of results) {
      const expected = golden.scenarios[result.scenarioId];
      if (!expected) throw new Error(`Golden scenario missing: ${result.scenarioId}`);
      expect(result).toMatchObject(expected);
      expect(result.provenance.map(({ metric }) => metric)).toEqual(["spendUsd", "atRiskOrderCount", "marginImpactPoints", "constraintChecks"]);
      expect(result.provenance.every(({ sourceIds, algorithmVersion, inputHash }) => sourceIds.length > 0 && algorithmVersion === "mitigation-v1" && inputHash.length === 64)).toBe(true);
    }
    const normalized = compareScenarios(results);
    expect(normalized).toHaveLength(3);
    expect(Object.keys(normalized[0]?.metrics ?? {})).toEqual(["spendUsd", "atRiskOrderCount", "protectedAtRiskOrderCount", "marginImpactPoints", "feasible"]);
    database.close();
  });

  it("runs lead-time sensitivity without mutating the base spec", () => {
    const { database, dataset } = seeded();
    const context = buildSimulationContext(dataset, apexConstraints, APEX_AS_OF);
    const hybrid = apexScenarios.find(({ scenarioId }) => scenarioId === "SCN-HYBRID");
    if (!hybrid) throw new Error("Hybrid fixture missing");
    const original = structuredClone(hybrid);
    const results = runLeadTimeSensitivity(hybrid, context, [-5, 0, 5]);
    expect(results.map(({ atRiskOrderCount }) => atRiskOrderCount)).toEqual([golden.hybridSensitivity["-5"], golden.hybridSensitivity["0"], golden.hybridSensitivity["5"]]);
    expect(hybrid).toEqual(original);
    database.close();
  });
});

describe("simulation invariants", () => {
  it("never reports negative spend for valid non-negative costs", () => {
    const { database, dataset } = seeded();
    const context = buildSimulationContext(dataset, apexConstraints, APEX_AS_OF);
    fc.assert(fc.property(fc.integer({ min: 0, max: 120 }), fc.integer({ min: 0, max: 10000 }), (unitCostUsd, fixedCostUsd) => {
      const scenario = scenarioSpecSchema.parse({ scenarioId: "PROP-SPEND", name: "Property", kind: "custom", constraintsSnapshot: apexConstraints, assumptions: [], leadTimeDeltaDays: 0, actions: [{ type: "premium_freight", poId: "PO-1842", supplierId: "SUP-APEX", quantity: 100, unitCostUsd, fixedCostUsd, availableAt: "2026-07-25" }] });
      expect(simulateMitigation(scenario, context).spendUsd).toBeGreaterThanOrEqual(0);
    }), { numRuns: 50 });
    database.close();
  });

  it("caps unavailable quantity and marks stock conservation failure", () => {
    const { database, dataset } = seeded();
    const context = buildSimulationContext(dataset, apexConstraints, APEX_AS_OF);
    fc.assert(fc.property(fc.integer({ min: 2401, max: 10000 }), (quantity) => {
      const scenario: ScenarioSpec = scenarioSpecSchema.parse({ scenarioId: "PROP-STOCK", name: "Over allocation", kind: "custom", constraintsSnapshot: apexConstraints, assumptions: [], leadTimeDeltaDays: 0, actions: [{ type: "premium_freight", poId: "PO-1842", supplierId: "SUP-APEX", quantity, unitCostUsd: 1, fixedCostUsd: 0, availableAt: "2026-07-25" }] });
      const result = simulateMitigation(scenario, context);
      expect(result.constraintChecks.find(({ constraint }) => constraint === "stock_conservation")?.passed).toBe(false);
      expect(result.protectedOrderIds).toHaveLength(12);
      expect(result.feasible).toBe(false);
    }), { numRuns: 30 });
    database.close();
  });

  it("cannot bypass the approved-supplier constraint", () => {
    const { database, dataset } = seeded();
    const context = buildSimulationContext(dataset, apexConstraints, APEX_AS_OF);
    context.purchaseOrders.push({ poId: "PO-ROGUE", supplierId: "SUP-ROGUE", quantity: 2000, sourceId: "SRC-PO-ROGUE" });
    const rogue = scenarioSpecSchema.parse({ scenarioId: "SCN-ROGUE", name: "Rogue", kind: "custom", constraintsSnapshot: apexConstraints, assumptions: [], leadTimeDeltaDays: 0, actions: [{ type: "premium_freight", poId: "PO-ROGUE", supplierId: "SUP-ROGUE", quantity: 1440, unitCostUsd: 1, fixedCostUsd: 0, availableAt: "2026-07-21" }] });
    const result = simulateMitigation(rogue, context);
    expect(result.constraintChecks.find(({ constraint }) => constraint === "approved_suppliers")?.passed).toBe(false);
    expect(result.feasible).toBe(false);
    database.close();
  });
});
