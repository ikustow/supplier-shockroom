import type { DecisionCanvasData, GraphEdgeView, GraphNodeView, RiskLevel } from "./types.js";

export function selectedPath(nodeId: string, rootNodeId: string, edges: GraphEdgeView[]): string[] {
  const previous = new Map<string, string>();
  const queue = [rootNodeId];
  const visited = new Set(queue);
  while (queue.length) {
    const current = queue.shift();
    if (!current) break;
    if (current === nodeId) break;
    for (const edge of edges.filter(({ from }) => from === current)) {
      if (!visited.has(edge.to)) { visited.add(edge.to); previous.set(edge.to, current); queue.push(edge.to); }
    }
  }
  if (!visited.has(nodeId)) return [nodeId];
  const path = [nodeId];
  while (path[0] !== rootNodeId) {
    const prior = previous.get(path[0] ?? "");
    if (!prior) break;
    path.unshift(prior);
  }
  return path;
}

export function riskFor(data: DecisionCanvasData, nodeId: string): { level: RiskLevel; label: string } {
  return data.nodeRisks.find((risk) => risk.nodeId === nodeId) ?? { level: "normal", label: "Dependency" };
}

export function groupByKind(nodes: GraphNodeView[]): Array<{ kind: GraphNodeView["kind"]; nodes: GraphNodeView[] }> {
  const order: GraphNodeView["kind"][] = ["supplier", "part", "sku", "order"];
  return order.map((kind) => ({ kind, nodes: nodes.filter((node) => node.kind === kind) })).filter(({ nodes: values }) => values.length > 0);
}

export function selectionContext(data: DecisionCanvasData, nodeId: string, path: string[]): string {
  const node = data.graph.nodes.find((candidate) => candidate.nodeId === nodeId);
  const labels = path.map((id) => data.graph.nodes.find((candidate) => candidate.nodeId === id)?.label ?? id);
  const claims = data.selectionClaims[nodeId] ?? [];
  return `Supplier Shockroom selection: ${node?.label ?? nodeId} (${nodeId}). Active dependency path: ${labels.join(" → ")}. Evidence claims: ${claims.join(", ") || "none"}. CaseState version ${data.stateVersion}. Use this selection as context for the next question.`;
}
