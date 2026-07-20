import { z } from "zod";

const id = z.string().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);
const nonNegative = z.number().finite().nonnegative();
const positiveInt = z.number().int().positive();

export const supplierSchema = z.object({ supplierId: id, name: z.string().min(1), approved: z.boolean() });
export const partSchema = z.object({ partId: id, description: z.string().min(1), unit: z.string().min(1) });
export const skuSchema = z.object({ skuId: id, name: z.string().min(1), marginRate: z.number().min(0).max(1) });
export const bomEdgeSchema = z.object({ partId: id, skuId: id, quantityPerUnit: positiveInt, effectiveFrom: isoDate, effectiveTo: isoDate.nullable() });
export const warehouseSchema = z.object({ warehouseId: id, name: z.string().min(1), location: z.string().min(1) });
export const inventoryLotSchema = z.object({ lotId: id, warehouseId: id, partId: id, skuId: id, onHand: nonNegative, availableAt: isoDate });
export const reservationSchema = z.object({ reservationId: id, lotId: id, quantity: nonNegative, purpose: z.string().min(1), priority: z.enum(["low", "normal", "high", "protected"]) });
export const purchaseOrderSchema = z.object({ poId: id, supplierId: id, partId: id, quantity: positiveInt, erpEta: isoDate, status: z.enum(["open", "confirmed", "delayed", "received"]) });
export const shipmentSchema = z.object({ shipmentId: id, poId: id, skuId: id, quantity: positiveInt, route: z.string().min(1), carrier: z.string().min(1), confirmedEta: isoDate });
export const accountSchema = z.object({ accountId: id, name: z.string().min(1), slaTier: z.enum(["strategic", "priority", "standard"]), strategic: z.boolean() });
export const customerOrderSchema = z.object({ orderId: id, accountId: id, skuId: id, quantity: positiveInt, promisedAt: isoDate, requiredAt: isoDate, valueUsd: nonNegative, status: z.enum(["open", "allocated", "shipped", "delayed"]) });
export const incidentSchema = z.object({ incidentId: id, supplierId: id, partId: id, reportedAt: isoDateTime, reportedDelayDays: z.number().int().nonnegative(), status: z.enum(["open", "mitigating", "resolved"]) });
export const evidenceSourceSchema = z.object({
  sourceId: id,
  incidentId: id,
  sourceType: z.enum(["erp", "supplier_email", "quote", "inventory", "reservation", "order", "historical_incident", "calculation"]),
  observedAt: isoDateTime,
  confidence: z.number().min(0).max(1),
  locator: z.string().min(1),
  facts: z.record(z.string(), z.unknown()),
});
export const claimSchema = z.object({ claimId: id, incidentId: id, statement: z.string().min(1), calculated: z.boolean(), sourceIds: z.array(id).min(1) });
export const supplierDocumentSchema = z.object({ documentId: id, incidentId: id, documentType: z.enum(["supplier_email", "quote", "historical_incident"]), title: z.string().min(1), body: z.string().min(1), observedAt: isoDateTime, sourceId: id });

export type Supplier = z.infer<typeof supplierSchema>;
export type Part = z.infer<typeof partSchema>;
export type Sku = z.infer<typeof skuSchema>;
export type BomEdge = z.infer<typeof bomEdgeSchema>;
export type Warehouse = z.infer<typeof warehouseSchema>;
export type InventoryLot = z.infer<typeof inventoryLotSchema>;
export type Reservation = z.infer<typeof reservationSchema>;
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;
export type Shipment = z.infer<typeof shipmentSchema>;
export type Account = z.infer<typeof accountSchema>;
export type CustomerOrder = z.infer<typeof customerOrderSchema>;
export type Incident = z.infer<typeof incidentSchema>;
export type EvidenceSource = z.infer<typeof evidenceSourceSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type SupplierDocument = z.infer<typeof supplierDocumentSchema>;

export const domainSchemas = {
  supplier: supplierSchema,
  part: partSchema,
  sku: skuSchema,
  bomEdge: bomEdgeSchema,
  warehouse: warehouseSchema,
  inventoryLot: inventoryLotSchema,
  reservation: reservationSchema,
  purchaseOrder: purchaseOrderSchema,
  shipment: shipmentSchema,
  account: accountSchema,
  customerOrder: customerOrderSchema,
  incident: incidentSchema,
  evidenceSource: evidenceSourceSchema,
  claim: claimSchema,
  supplierDocument: supplierDocumentSchema,
} as const;
