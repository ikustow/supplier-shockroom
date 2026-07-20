import type { ImpactGraph, ImpactNode, ImpactSlice } from "@supplier-shockroom/contracts";
import type { IncidentDataset } from "./repository.js";
import { addDays } from "./utils.js";

export function buildImpactGraph(dataset: IncidentDataset): ImpactGraph {
  const partIds = new Set(dataset.parts.map(({ partId }) => partId));
  const skuIds = new Set(dataset.bomEdges.filter((edge) => partIds.has(edge.partId)).map((edge) => edge.skuId));
  const accounts = new Map(dataset.accounts.map((account) => [account.accountId, account]));

  const nodes: ImpactNode[] = [
    ...dataset.suppliers
      .filter((supplier) => supplier.supplierId === dataset.incident.supplierId)
      .map((supplier) => ({ nodeId: supplier.supplierId, kind: "supplier" as const, label: supplier.name })),
    ...dataset.parts.map((part) => ({ nodeId: part.partId, kind: "part" as const, label: part.description })),
    ...dataset.skus
      .filter((sku) => skuIds.has(sku.skuId))
      .map((sku) => ({ nodeId: sku.skuId, kind: "sku" as const, label: sku.name })),
    ...dataset.customerOrders
      .filter((order) => skuIds.has(order.skuId))
      .map((order) => ({
        nodeId: order.orderId,
        kind: "order" as const,
        label: `${order.orderId} · ${accounts.get(order.accountId)?.name ?? order.accountId}`,
        strategic: accounts.get(order.accountId)?.strategic ?? false,
        requiredAt: order.requiredAt,
      })),
  ];

  const edges = [
    ...dataset.parts.map((part) => ({ edgeId: `${dataset.incident.supplierId}->${part.partId}`, from: dataset.incident.supplierId, to: part.partId, kind: "supplies" as const })),
    ...dataset.bomEdges.map((edge) => ({ edgeId: `${edge.partId}->${edge.skuId}`, from: edge.partId, to: edge.skuId, kind: "consumed_by" as const })),
    ...dataset.customerOrders.map((order) => ({ edgeId: `${order.skuId}->${order.orderId}`, from: order.skuId, to: order.orderId, kind: "fulfills" as const })),
  ];

  return { nodes, edges };
}

export interface TraceImpactOptions {
  rootNodeId: string;
  asOf: string;
  horizonDays: number;
  maxNodes: number;
  protectedAccountOrderIds?: string[];
}

export function traceImpact(graph: ImpactGraph, options: TraceImpactOptions): ImpactSlice {
  if (options.horizonDays < 1 || options.horizonDays > 180) throw new RangeError("horizonDays must be between 1 and 180");
  if (options.maxNodes < 1 || options.maxNodes > 100) throw new RangeError("maxNodes must be between 1 and 100");
  if (!graph.nodes.some(({ nodeId }) => nodeId === options.rootNodeId)) throw new Error(`Unknown root node: ${options.rootNodeId}`);

  const horizonEnd = addDays(options.asOf, options.horizonDays);
  const protectedOrders = new Set(options.protectedAccountOrderIds ?? []);
  const nodeMap = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const outgoing = new Map<string, typeof graph.edges>();
  for (const edge of graph.edges) outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
  for (const edges of outgoing.values()) {
    edges.sort((left, right) => {
      const leftNode = nodeMap.get(left.to);
      const rightNode = nodeMap.get(right.to);
      const priority = Number(protectedOrders.has(right.to)) - Number(protectedOrders.has(left.to));
      return priority || (leftNode?.requiredAt ?? "").localeCompare(rightNode?.requiredAt ?? "") || left.to.localeCompare(right.to);
    });
  }

  const queue = [options.rootNodeId];
  const selected = new Set<string>();
  let discoveredEligible = 0;
  while (queue.length > 0) {
    const nodeId = queue.shift();
    if (!nodeId || selected.has(nodeId)) continue;
    const node = nodeMap.get(nodeId);
    if (!node || (node.requiredAt !== undefined && node.requiredAt > horizonEnd)) continue;
    discoveredEligible += 1;
    if (selected.size >= options.maxNodes) continue;
    selected.add(nodeId);
    for (const edge of outgoing.get(nodeId) ?? []) queue.push(edge.to);
  }

  return {
    rootNodeId: options.rootNodeId,
    horizonDays: options.horizonDays,
    maxNodes: options.maxNodes,
    truncated: discoveredEligible > selected.size || graph.edges.some((edge) => selected.has(edge.from) && !selected.has(edge.to) && (nodeMap.get(edge.to)?.requiredAt ?? horizonEnd) <= horizonEnd),
    nodes: graph.nodes.filter(({ nodeId }) => selected.has(nodeId)),
    edges: graph.edges.filter((edge) => selected.has(edge.from) && selected.has(edge.to)),
  };
}
