import type {
  Account,
  BomEdge,
  Claim,
  CustomerOrder,
  EvidenceSource,
  Incident,
  InventoryLot,
  Part,
  PurchaseOrder,
  Reservation,
  Shipment,
  Sku,
  Supplier,
  SupplierDocument,
  Warehouse,
} from "@supplier-shockroom/contracts";

export interface IncidentDataset {
  incident: Incident;
  suppliers: Supplier[];
  parts: Part[];
  skus: Sku[];
  bomEdges: BomEdge[];
  warehouses: Warehouse[];
  inventoryLots: InventoryLot[];
  reservations: Reservation[];
  purchaseOrders: PurchaseOrder[];
  shipments: Shipment[];
  accounts: Account[];
  customerOrders: CustomerOrder[];
  evidenceSources: EvidenceSource[];
  claims: Claim[];
  documents: SupplierDocument[];
}

export interface SupplyRepository {
  getIncident(incidentId: string): Incident | undefined;
  getIncidentDataset(incidentId: string): IncidentDataset | undefined;
  listIncidents(): Incident[];
}
