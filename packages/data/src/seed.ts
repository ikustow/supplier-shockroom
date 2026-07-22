import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { apexFixture } from "./apex-fixture.js";

function insertMany<T>(statement: StatementSync, values: T[], bind: (value: T) => SQLInputValue[]): void {
  for (const value of values) statement.run(...bind(value));
}

export function seedDemoData(database: DatabaseSync): void {
  const fixture = apexFixture;
  database.exec("BEGIN IMMEDIATE");
  try {
    insertMany(database.prepare("INSERT INTO suppliers VALUES (?, ?, ?)"), fixture.suppliers, (value) => [value.supplierId, value.name, Number(value.approved)]);
    insertMany(database.prepare("INSERT INTO parts VALUES (?, ?, ?)"), fixture.parts, (value) => [value.partId, value.description, value.unit]);
    insertMany(database.prepare("INSERT INTO skus VALUES (?, ?, ?)"), fixture.skus, (value) => [value.skuId, value.name, value.marginRate]);
    insertMany(database.prepare("INSERT INTO bom_edges VALUES (?, ?, ?, ?, ?)"), fixture.bomEdges, (value) => [value.partId, value.skuId, value.quantityPerUnit, value.effectiveFrom, value.effectiveTo]);
    insertMany(database.prepare("INSERT INTO warehouses VALUES (?, ?, ?)"), fixture.warehouses, (value) => [value.warehouseId, value.name, value.location]);
    insertMany(database.prepare("INSERT INTO inventory_lots VALUES (?, ?, ?, ?, ?, ?)"), fixture.inventoryLots, (value) => [value.lotId, value.warehouseId, value.partId, value.skuId, value.onHand, value.availableAt]);
    insertMany(database.prepare("INSERT INTO reservations VALUES (?, ?, ?, ?, ?)"), fixture.reservations, (value) => [value.reservationId, value.lotId, value.quantity, value.purpose, value.priority]);
    insertMany(database.prepare("INSERT INTO purchase_orders VALUES (?, ?, ?, ?, ?, ?)"), fixture.purchaseOrders, (value) => [value.poId, value.supplierId, value.partId, value.quantity, value.erpEta, value.status]);
    insertMany(database.prepare("INSERT INTO shipments VALUES (?, ?, ?, ?, ?, ?, ?)"), fixture.shipments, (value) => [value.shipmentId, value.poId, value.skuId, value.quantity, value.route, value.carrier, value.confirmedEta]);
    insertMany(database.prepare("INSERT INTO accounts VALUES (?, ?, ?, ?)"), fixture.accounts, (value) => [value.accountId, value.name, value.slaTier, Number(value.strategic)]);
    insertMany(database.prepare("INSERT INTO customer_orders VALUES (?, ?, ?, ?, ?, ?, ?, ?)"), fixture.customerOrders, (value) => [value.orderId, value.accountId, value.skuId, value.quantity, value.promisedAt, value.requiredAt, value.valueUsd, value.status]);
    database.prepare("INSERT INTO incidents VALUES (?, ?, ?, ?, ?, ?)").run(fixture.incident.incidentId, fixture.incident.supplierId, fixture.incident.partId, fixture.incident.reportedAt, fixture.incident.reportedDelayDays, fixture.incident.status);
    insertMany(database.prepare("INSERT INTO evidence_sources VALUES (?, ?, ?, ?, ?, ?, ?)"), fixture.evidenceSources, (value) => [value.sourceId, value.incidentId, value.sourceType, value.observedAt, value.confidence, value.locator, JSON.stringify(value.facts)]);
    insertMany(database.prepare("INSERT INTO claims VALUES (?, ?, ?, ?)"), fixture.claims, (value) => [value.claimId, value.incidentId, value.statement, Number(value.calculated)]);
    const claimSource = database.prepare("INSERT INTO claim_sources VALUES (?, ?)");
    for (const claim of fixture.claims) for (const sourceId of claim.sourceIds) claimSource.run(claim.claimId, sourceId);
    insertMany(database.prepare("INSERT INTO supplier_documents VALUES (?, ?, ?, ?, ?, ?, ?)"), fixture.documents, (value) => [value.documentId, value.incidentId, value.documentType, value.title, value.body, value.observedAt, value.sourceId]);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

const deleteOrder = [
  "claim_sources", "supplier_documents", "claims", "evidence_sources", "incidents", "customer_orders", "accounts", "shipments", "purchase_orders", "reservations", "inventory_lots", "warehouses", "bom_edges", "skus", "parts", "suppliers",
];

export function resetDemoData(database: DatabaseSync): void {
  database.exec("BEGIN IMMEDIATE");
  try {
    const stateTables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('decision_artifacts', 'workflow_audit', 'action_commits', 'action_previews', 'scenario_versions', 'case_state_updates', 'case_states')").all().map((row) => String(row.name));
    for (const table of ["decision_artifacts", "workflow_audit", "action_commits", "action_previews", "scenario_versions"]) if (stateTables.includes(table)) database.exec(`DELETE FROM ${table}`);
    if (stateTables.includes("case_state_updates")) database.exec("DELETE FROM case_state_updates");
    if (stateTables.includes("case_states")) database.exec("DELETE FROM case_states");
    for (const table of deleteOrder) database.exec(`DELETE FROM ${table}`);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  seedDemoData(database);
}
