import type {
  Account,
  BomEdge,
  Claim,
  Constraints,
  CustomerOrder,
  EvidenceSource,
  Incident,
  InventoryLot,
  Part,
  PurchaseOrder,
  Reservation,
  ScenarioSpec,
  Shipment,
  Sku,
  Supplier,
  SupplierDocument,
  Warehouse,
} from "@supplier-shockroom/contracts";
import { domainSchemas, scenarioSpecSchema } from "@supplier-shockroom/contracts";

export const APEX_INCIDENT_ID = "INC-APEX-0720";
export const APEX_AS_OF = "2026-07-20";

const suppliers: Supplier[] = [
  { supplierId: "SUP-APEX", name: "Apex Semiconductors", approved: true },
  { supplierId: "SUP-NOVA", name: "Nova Components", approved: true },
  { supplierId: "SUP-ROGUE", name: "Rogue Components", approved: false },
];
const parts: Part[] = [{ partId: "MCU-47", description: "MCU-47 controller", unit: "each" }];
const skus: Sku[] = [
  { skuId: "SKU-A", name: "Product A", marginRate: 0.34 },
  { skuId: "SKU-B", name: "Product B", marginRate: 0.31 },
  { skuId: "SKU-C", name: "Product C", marginRate: 0.29 },
  { skuId: "SKU-D", name: "Product D", marginRate: 0.26 },
];
const bomEdges: BomEdge[] = skus.map(({ skuId }) => ({ partId: "MCU-47", skuId, quantityPerUnit: 1, effectiveFrom: "2026-01-01", effectiveTo: null }));
const warehouses: Warehouse[] = [
  { warehouseId: "WH-CENTRAL", name: "Central DC", location: "Prague" },
  { warehouseId: "WH-BRNO", name: "Brno Plant", location: "Brno" },
];
const inventoryLots: InventoryLot[] = [
  { lotId: "LOT-A-100", warehouseId: "WH-CENTRAL", partId: "MCU-47", skuId: "SKU-A", onHand: 100, availableAt: APEX_AS_OF },
  { lotId: "LOT-B-100", warehouseId: "WH-CENTRAL", partId: "MCU-47", skuId: "SKU-B", onHand: 100, availableAt: APEX_AS_OF },
  { lotId: "LOT-C-BRNO", warehouseId: "WH-BRNO", partId: "MCU-47", skuId: "SKU-C", onHand: 700, availableAt: APEX_AS_OF },
  { lotId: "LOT-D-100", warehouseId: "WH-CENTRAL", partId: "MCU-47", skuId: "SKU-D", onHand: 100, availableAt: APEX_AS_OF },
];
const reservations: Reservation[] = [{ reservationId: "RSV-882", lotId: "LOT-C-BRNO", quantity: 600, purpose: "Internal pilot launch", priority: "normal" }];
const purchaseOrders: PurchaseOrder[] = [{ poId: "PO-1842", supplierId: "SUP-APEX", partId: "MCU-47", quantity: 2400, erpEta: "2026-08-01", status: "delayed" }];
const shipments: Shipment[] = skus.map(({ skuId }, index) => ({ shipmentId: `SHP-1842-${index + 1}`, poId: "PO-1842", skuId, quantity: 600, route: "Shenzhen → Hamburg → Prague", carrier: "NorthSea Freight", confirmedEta: "2026-08-13" }));
const accounts: Account[] = [
  ["ACC-NORTHSTAR", "Northstar", "strategic", true], ["ACC-HELIOS", "Helios", "strategic", true], ["ACC-VECTOR", "Vector", "strategic", true],
  ["ACC-ATLAS", "Atlas Retail", "standard", false], ["ACC-CEDAR", "Cedar Labs", "standard", false], ["ACC-DELTA", "DeltaWorks", "standard", false],
  ["ACC-EMBER", "Ember Systems", "standard", false], ["ACC-FJORD", "Fjord Medical", "standard", false], ["ACC-GROVE", "Grove Auto", "standard", false],
  ["ACC-HARBOR", "Harbor Tech", "standard", false], ["ACC-ION", "Ion Devices", "standard", false], ["ACC-JUNIPER", "Juniper Ops", "standard", false],
].map(([accountId, name, slaTier, strategic]) => ({ accountId, name, slaTier, strategic })) as Account[];
const customerOrders: CustomerOrder[] = [
  ["SO-4101", "ACC-NORTHSTAR", "SKU-A", "2026-07-30", "2026-07-27", 320000],
  ["SO-4102", "ACC-HELIOS", "SKU-B", "2026-08-01", "2026-07-29", 260000],
  ["SO-4103", "ACC-VECTOR", "SKU-C", "2026-08-04", "2026-08-02", 200000],
  ["SO-4104", "ACC-ATLAS", "SKU-A", "2026-08-05", "2026-08-02", 40000],
  ["SO-4105", "ACC-CEDAR", "SKU-B", "2026-08-06", "2026-08-03", 35000],
  ["SO-4106", "ACC-DELTA", "SKU-C", "2026-08-08", "2026-08-05", 30000],
  ["SO-4107", "ACC-EMBER", "SKU-D", "2026-08-10", "2026-08-09", 25000],
  ["SO-4108", "ACC-FJORD", "SKU-A", "2026-08-11", "2026-08-08", 25000],
  ["SO-4109", "ACC-GROVE", "SKU-B", "2026-08-12", "2026-08-09", 20000],
  ["SO-4110", "ACC-HARBOR", "SKU-C", "2026-08-13", "2026-08-10", 20000],
  ["SO-4111", "ACC-ION", "SKU-D", "2026-08-14", "2026-08-11", 15000],
  ["SO-4112", "ACC-JUNIPER", "SKU-D", "2026-08-15", "2026-08-12", 10000],
].map(([orderId, accountId, skuId, promisedAt, requiredAt, valueUsd]) => ({ orderId, accountId, skuId, promisedAt, requiredAt, valueUsd, quantity: 120, status: "open" })) as CustomerOrder[];
const incident: Incident = { incidentId: APEX_INCIDENT_ID, supplierId: "SUP-APEX", partId: "MCU-47", reportedAt: "2026-07-20T09:15:00Z", reportedDelayDays: 12, status: "open" };

const coreSources: EvidenceSource[] = [
  { sourceId: "SRC-ERP-PO1842", incidentId: APEX_INCIDENT_ID, sourceType: "erp", observedAt: "2026-07-20T08:00:00Z", confidence: 0.6, locator: "erp://purchase-orders/PO-1842", facts: { eta: "2026-08-01", quantity: 2400 } },
  { sourceId: "SRC-EMAIL-APEX-0720", incidentId: APEX_INCIDENT_ID, sourceType: "supplier_email", observedAt: "2026-07-20T09:15:00Z", confidence: 0.85, locator: "document://DOC-APEX-EMAIL", facts: { eta: "2026-08-13", delayDays: 12 } },
  { sourceId: "SRC-QUOTE-NOVA-0410", incidentId: APEX_INCIDENT_ID, sourceType: "quote", observedAt: "2026-04-10T12:00:00Z", confidence: 0.45, locator: "document://DOC-NOVA-QUOTE", facts: { leadTimeDays: 9, approved: true } },
  { sourceId: "SRC-HISTORY-NOVA-0326", incidentId: APEX_INCIDENT_ID, sourceType: "historical_incident", observedAt: "2026-03-18T16:00:00Z", confidence: 0.9, locator: "document://DOC-MARCH-INCIDENT", facts: { actualLeadTimeDays: 17 } },
  ...inventoryLots.map((lot) => ({ sourceId: `SRC-INV-${lot.lotId}`, incidentId: APEX_INCIDENT_ID, sourceType: "inventory" as const, observedAt: "2026-07-20T09:00:00Z", confidence: 0.98, locator: `inventory://${lot.lotId}`, facts: { onHand: lot.onHand, skuId: lot.skuId } })),
  { sourceId: "SRC-RSV-882", incidentId: APEX_INCIDENT_ID, sourceType: "reservation", observedAt: "2026-07-20T09:01:00Z", confidence: 0.99, locator: "reservation://RSV-882", facts: { quantity: 600, purpose: "Internal pilot launch" } },
  ...customerOrders.map((order) => ({ sourceId: `SRC-ORDER-${order.orderId}`, incidentId: APEX_INCIDENT_ID, sourceType: "order" as const, observedAt: "2026-07-20T08:30:00Z", confidence: 0.99, locator: `order://${order.orderId}`, facts: { requiredAt: order.requiredAt, quantity: order.quantity, valueUsd: order.valueUsd } })),
  { sourceId: "SRC-CONSTRAINTS-DEMO", incidentId: APEX_INCIDENT_ID, sourceType: "calculation", observedAt: "2026-07-20T09:30:00Z", confidence: 1, locator: "case://demo/constraints-v1", facts: { budgetUsd: 180000, horizonDays: 30 } },
];
const claims: Claim[] = [
  { claimId: "CLM-ETA-CONFLICT", incidentId: APEX_INCIDENT_ID, statement: "The ERP ETA is 2026-08-01 while the newer supplier email ETA is 2026-08-13.", calculated: false, sourceIds: ["SRC-ERP-PO1842", "SRC-EMAIL-APEX-0720"] },
  { claimId: "CLM-BRNO-USABLE", incidentId: APEX_INCIDENT_ID, statement: "Brno has 700 MCU gross but only 100 unreserved units.", calculated: true, sourceIds: ["SRC-INV-LOT-C-BRNO", "SRC-RSV-882"] },
  { claimId: "CLM-NOVA-CONFLICT", incidentId: APEX_INCIDENT_ID, statement: "Nova quote says 9 days while the last comparable delivery took 17 days.", calculated: false, sourceIds: ["SRC-QUOTE-NOVA-0410", "SRC-HISTORY-NOVA-0326"] },
];
const documents: SupplierDocument[] = [
  { documentId: "DOC-APEX-EMAIL", incidentId: APEX_INCIDENT_ID, documentType: "supplier_email", title: "Apex delay notice for PO-1842", observedAt: "2026-07-20T09:15:00Z", sourceId: "SRC-EMAIL-APEX-0720", body: "Apex confirms MCU-47 shipment ETA 13 August 2026, twelve days after the ERP date. Quantity remains 2,400 units." },
  { documentId: "DOC-NOVA-QUOTE", incidentId: APEX_INCIDENT_ID, documentType: "quote", title: "Nova MCU-47 quote Q-4471", observedAt: "2026-04-10T12:00:00Z", sourceId: "SRC-QUOTE-NOVA-0410", body: "Indicative quote: 9 calendar-day lead time for up to 1,000 MCU-47 units. Quote validity expired 10 May 2026." },
  { documentId: "DOC-MARCH-INCIDENT", incidentId: APEX_INCIDENT_ID, documentType: "historical_incident", title: "March MCU recovery record", observedAt: "2026-03-18T16:00:00Z", sourceId: "SRC-HISTORY-NOVA-0326", body: "Nova was approved, but the comparable delivery arrived in 17 days versus a quoted 10 days." },
];

export const apexFixture = {
  suppliers: suppliers.map((value) => domainSchemas.supplier.parse(value)),
  parts: parts.map((value) => domainSchemas.part.parse(value)),
  skus: skus.map((value) => domainSchemas.sku.parse(value)),
  bomEdges: bomEdges.map((value) => domainSchemas.bomEdge.parse(value)),
  warehouses: warehouses.map((value) => domainSchemas.warehouse.parse(value)),
  inventoryLots: inventoryLots.map((value) => domainSchemas.inventoryLot.parse(value)),
  reservations: reservations.map((value) => domainSchemas.reservation.parse(value)),
  purchaseOrders: purchaseOrders.map((value) => domainSchemas.purchaseOrder.parse(value)),
  shipments: shipments.map((value) => domainSchemas.shipment.parse(value)),
  accounts: accounts.map((value) => domainSchemas.account.parse(value)),
  customerOrders: customerOrders.map((value) => domainSchemas.customerOrder.parse(value)),
  incident: domainSchemas.incident.parse(incident),
  evidenceSources: coreSources.map((value) => domainSchemas.evidenceSource.parse(value)),
  claims: claims.map((value) => domainSchemas.claim.parse(value)),
  documents: documents.map((value) => domainSchemas.supplierDocument.parse(value)),
};

export const apexConstraints: Constraints = {
  budgetUsd: 180000,
  protectedAccountIds: ["ACC-NORTHSTAR", "ACC-HELIOS", "ACC-VECTOR"],
  approvedSuppliersOnly: true,
  horizonDays: 30,
  mustKeepRunningSkuIds: ["SKU-A"],
  maxMarginImpactPoints: 1.8,
};

export const apexScenarios: ScenarioSpec[] = [
  { scenarioId: "SCN-PREMIUM", name: "Premium freight", kind: "premium_freight", leadTimeDeltaDays: 0, actions: [{ type: "premium_freight", poId: "PO-1842", supplierId: "SUP-APEX", quantity: 1440, unitCostUsd: 110, fixedCostUsd: 5000, availableAt: "2026-07-25" }] },
  { scenarioId: "SCN-REALLOC", name: "Reallocation", kind: "reallocation", leadTimeDeltaDays: 0, actions: [{ type: "reallocation", lotId: "LOT-C-BRNO", quantity: 600, coordinationCostUsd: 18000, availableAt: "2026-07-21" }] },
  { scenarioId: "SCN-HYBRID", name: "Hybrid", kind: "hybrid", leadTimeDeltaDays: 0, actions: [{ type: "reallocation", lotId: "LOT-C-BRNO", quantity: 600, coordinationCostUsd: 18000, availableAt: "2026-07-21" }, { type: "premium_freight", poId: "PO-1842", supplierId: "SUP-APEX", quantity: 720, unitCostUsd: 110, fixedCostUsd: 5000, availableAt: "2026-08-04" }] },
].map((scenario) => scenarioSpecSchema.parse({
  ...scenario,
  constraintsSnapshot: apexConstraints,
  assumptions: scenario.kind === "reallocation"
    ? ["The internal pilot reservation can be released after explicit approval."]
    : ["Premium capacity is available at the quoted unit cost.", "Supplier arrival dates remain uncertain."],
}));
