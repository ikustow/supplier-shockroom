import type { DatabaseSync } from "node:sqlite";
import type {
  Account, BomEdge, Claim, CustomerOrder, EvidenceSource, Incident, InventoryLot, Part, PurchaseOrder, Reservation, Shipment, Sku, Supplier, SupplierDocument, Warehouse,
} from "@supplier-shockroom/contracts";
import { domainSchemas } from "@supplier-shockroom/contracts";
import type { IncidentDataset, SupplyRepository } from "@supplier-shockroom/domain";

type Row = Record<string, unknown>;
const boolean = (value: unknown) => Number(value) === 1;

export class SqliteSupplyRepository implements SupplyRepository {
  public constructor(private readonly database: DatabaseSync) {}

  public getIncident(incidentId: string): Incident | undefined {
    const row = this.database.prepare("SELECT incident_id, supplier_id, part_id, reported_at, reported_delay_days, status FROM incidents WHERE incident_id = ?").get(incidentId) as Row | undefined;
    return row === undefined ? undefined : domainSchemas.incident.parse({ incidentId: row.incident_id, supplierId: row.supplier_id, partId: row.part_id, reportedAt: row.reported_at, reportedDelayDays: row.reported_delay_days, status: row.status });
  }

  public listIncidents(): Incident[] {
    return (this.database.prepare("SELECT incident_id FROM incidents ORDER BY incident_id").all() as Row[]).map((row) => this.getIncident(String(row.incident_id))).filter((value): value is Incident => value !== undefined);
  }

  public getIncidentDataset(incidentId: string): IncidentDataset | undefined {
    const incident = this.getIncident(incidentId);
    if (!incident) return undefined;
    const suppliers = (this.database.prepare("SELECT * FROM suppliers").all() as Row[]).map((row) => domainSchemas.supplier.parse({ supplierId: row.supplier_id, name: row.name, approved: boolean(row.approved) })) as Supplier[];
    const parts = (this.database.prepare("SELECT * FROM parts WHERE part_id = ?").all(incident.partId) as Row[]).map((row) => domainSchemas.part.parse({ partId: row.part_id, description: row.description, unit: row.unit })) as Part[];
    const bomEdges = (this.database.prepare("SELECT * FROM bom_edges WHERE part_id = ? ORDER BY sku_id").all(incident.partId) as Row[]).map((row) => domainSchemas.bomEdge.parse({ partId: row.part_id, skuId: row.sku_id, quantityPerUnit: row.quantity_per_unit, effectiveFrom: row.effective_from, effectiveTo: row.effective_to })) as BomEdge[];
    const skuIds = new Set(bomEdges.map(({ skuId }) => skuId));
    const skus = (this.database.prepare("SELECT * FROM skus ORDER BY sku_id").all() as Row[]).filter((row) => skuIds.has(String(row.sku_id))).map((row) => domainSchemas.sku.parse({ skuId: row.sku_id, name: row.name, marginRate: row.margin_rate })) as Sku[];
    const warehouses = (this.database.prepare("SELECT * FROM warehouses ORDER BY warehouse_id").all() as Row[]).map((row) => domainSchemas.warehouse.parse({ warehouseId: row.warehouse_id, name: row.name, location: row.location })) as Warehouse[];
    const inventoryLots = (this.database.prepare("SELECT * FROM inventory_lots WHERE part_id = ? ORDER BY lot_id").all(incident.partId) as Row[]).map((row) => domainSchemas.inventoryLot.parse({ lotId: row.lot_id, warehouseId: row.warehouse_id, partId: row.part_id, skuId: row.sku_id, onHand: row.on_hand, availableAt: row.available_at })) as InventoryLot[];
    const lotIds = new Set(inventoryLots.map(({ lotId }) => lotId));
    const reservations = (this.database.prepare("SELECT * FROM reservations ORDER BY reservation_id").all() as Row[]).filter((row) => lotIds.has(String(row.lot_id))).map((row) => domainSchemas.reservation.parse({ reservationId: row.reservation_id, lotId: row.lot_id, quantity: row.quantity, purpose: row.purpose, priority: row.priority })) as Reservation[];
    const purchaseOrders = (this.database.prepare("SELECT * FROM purchase_orders WHERE part_id = ? ORDER BY po_id").all(incident.partId) as Row[]).map((row) => domainSchemas.purchaseOrder.parse({ poId: row.po_id, supplierId: row.supplier_id, partId: row.part_id, quantity: row.quantity, erpEta: row.erp_eta, status: row.status })) as PurchaseOrder[];
    const poIds = new Set(purchaseOrders.map(({ poId }) => poId));
    const shipments = (this.database.prepare("SELECT * FROM shipments ORDER BY shipment_id").all() as Row[]).filter((row) => poIds.has(String(row.po_id))).map((row) => domainSchemas.shipment.parse({ shipmentId: row.shipment_id, poId: row.po_id, skuId: row.sku_id, quantity: row.quantity, route: row.route, carrier: row.carrier, confirmedEta: row.confirmed_eta })) as Shipment[];
    const customerOrders = (this.database.prepare("SELECT * FROM customer_orders ORDER BY order_id").all() as Row[]).filter((row) => skuIds.has(String(row.sku_id))).map((row) => domainSchemas.customerOrder.parse({ orderId: row.order_id, accountId: row.account_id, skuId: row.sku_id, quantity: row.quantity, promisedAt: row.promised_at, requiredAt: row.required_at, valueUsd: row.value_usd, status: row.status })) as CustomerOrder[];
    const accountIds = new Set(customerOrders.map(({ accountId }) => accountId));
    const accounts = (this.database.prepare("SELECT * FROM accounts ORDER BY account_id").all() as Row[]).filter((row) => accountIds.has(String(row.account_id))).map((row) => domainSchemas.account.parse({ accountId: row.account_id, name: row.name, slaTier: row.sla_tier, strategic: boolean(row.strategic) })) as Account[];
    const evidenceSources = (this.database.prepare("SELECT * FROM evidence_sources WHERE incident_id = ? ORDER BY source_id").all(incidentId) as Row[]).map((row) => domainSchemas.evidenceSource.parse({ sourceId: row.source_id, incidentId: row.incident_id, sourceType: row.source_type, observedAt: row.observed_at, confidence: row.confidence, locator: row.locator, facts: JSON.parse(String(row.facts_json)) })) as EvidenceSource[];
    const claimRows = this.database.prepare("SELECT c.*, cs.source_id FROM claims c JOIN claim_sources cs ON cs.claim_id = c.claim_id WHERE c.incident_id = ? ORDER BY c.claim_id, cs.source_id").all(incidentId) as Row[];
    const claimsById = new Map<string, Claim>();
    for (const row of claimRows) {
      const claimId = String(row.claim_id);
      const existing = claimsById.get(claimId);
      if (existing) existing.sourceIds.push(String(row.source_id));
      else claimsById.set(claimId, { claimId, incidentId: String(row.incident_id), statement: String(row.statement), calculated: boolean(row.calculated), sourceIds: [String(row.source_id)] });
    }
    const claims = [...claimsById.values()].map((claim) => domainSchemas.claim.parse(claim));
    const documents = (this.database.prepare("SELECT * FROM supplier_documents WHERE incident_id = ? ORDER BY document_id").all(incidentId) as Row[]).map((row) => domainSchemas.supplierDocument.parse({ documentId: row.document_id, incidentId: row.incident_id, documentType: row.document_type, title: row.title, body: row.body, observedAt: row.observed_at, sourceId: row.source_id })) as SupplierDocument[];
    return { incident, suppliers, parts, skus, bomEdges, warehouses, inventoryLots, reservations, purchaseOrders, shipments, accounts, customerOrders, evidenceSources, claims, documents };
  }
}
