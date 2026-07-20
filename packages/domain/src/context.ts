import type { Constraints, ForecastDemand, ForecastSupply, SimulationContext } from "@supplier-shockroom/contracts";
import type { IncidentDataset } from "./repository.js";
import { forecastStockout, type ForecastInput } from "./forecast.js";

function sourceIdByLocator(dataset: IncidentDataset, locator: string, fallback: string): string {
  return dataset.evidenceSources.find((source) => source.locator === locator)?.sourceId ?? fallback;
}

export function buildIncidentForecastInputs(dataset: IncidentDataset): ForecastInput[] {
  const emailEtaSource = dataset.evidenceSources.find((source) => source.sourceType === "supplier_email")?.sourceId ?? "SOURCE-MISSING-SUPPLIER-ETA";
  return dataset.skus.map((sku) => {
    const lots = dataset.inventoryLots.filter((lot) => lot.skuId === sku.skuId);
    const lotIds = new Set(lots.map(({ lotId }) => lotId));
    const demands: ForecastDemand[] = dataset.customerOrders
      .filter((order) => order.skuId === sku.skuId)
      .map((order) => ({ demandId: order.orderId, skuId: sku.skuId, requiredAt: order.requiredAt, quantity: order.quantity, sourceId: sourceIdByLocator(dataset, `order://${order.orderId}`, `SOURCE-MISSING-${order.orderId}`) }));
    const inbound: ForecastSupply[] = dataset.shipments
      .filter((shipment) => shipment.skuId === sku.skuId)
      .map((shipment) => ({ supplyId: shipment.shipmentId, skuId: sku.skuId, availableAt: shipment.confirmedEta, quantity: shipment.quantity, sourceId: emailEtaSource }));
    return {
      skuId: sku.skuId,
      onHand: lots.map((lot) => ({ quantity: lot.onHand, sourceId: sourceIdByLocator(dataset, `inventory://${lot.lotId}`, `SOURCE-MISSING-${lot.lotId}`) })),
      reservations: dataset.reservations.filter((reservation) => lotIds.has(reservation.lotId)).map((reservation) => ({ quantity: reservation.quantity, sourceId: sourceIdByLocator(dataset, `reservation://${reservation.reservationId}`, `SOURCE-MISSING-${reservation.reservationId}`) })),
      demands,
      inbound,
    };
  });
}

export function forecastIncidentStockouts(dataset: IncidentDataset) {
  return buildIncidentForecastInputs(dataset).map(forecastStockout);
}

export function buildSimulationContext(dataset: IncidentDataset, constraints: Constraints, asOf: string): SimulationContext {
  const skuById = new Map(dataset.skus.map((sku) => [sku.skuId, sku]));
  return {
    asOf,
    incidentId: dataset.incident.incidentId,
    affectedOrders: dataset.customerOrders.map((order) => ({
      orderId: order.orderId,
      accountId: order.accountId,
      skuId: order.skuId,
      quantity: order.quantity,
      requiredAt: order.requiredAt,
      valueUsd: order.valueUsd,
      marginRate: skuById.get(order.skuId)?.marginRate ?? 0,
      sourceId: sourceIdByLocator(dataset, `order://${order.orderId}`, `SOURCE-MISSING-${order.orderId}`),
    })),
    suppliers: dataset.suppliers.map((supplier) => ({ supplierId: supplier.supplierId, approved: supplier.approved, sourceId: `MASTER-SUPPLIER-${supplier.supplierId}` })),
    purchaseOrders: dataset.purchaseOrders.map((po) => ({ poId: po.poId, supplierId: po.supplierId, quantity: po.quantity, sourceId: sourceIdByLocator(dataset, `erp://purchase-orders/${po.poId}`, `SOURCE-MISSING-${po.poId}`) })),
    reallocatableLots: dataset.reservations.map((reservation) => ({ lotId: reservation.lotId, quantity: reservation.quantity, sourceId: sourceIdByLocator(dataset, `reservation://${reservation.reservationId}`, `SOURCE-MISSING-${reservation.reservationId}`) })),
    constraints,
    constraintSourceIds: dataset.evidenceSources.filter((source) => source.locator.startsWith("case://")).map(({ sourceId }) => sourceId),
  };
}
