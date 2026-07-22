import { useCallback, useEffect, useMemo, useState } from "react";
import type { HostBridge } from "./bridge.js";
import { McpHostBridge, unwrapToolEnvelope } from "./bridge.js";
import { groupByKind, riskFor, selectedPath, selectionContext } from "./model.js";
import type { CaseStateView, DecisionCanvasData, EvidenceView, GraphNodeView, ScenarioComparisonItem } from "./types.js";

type SubscribingBridge = HostBridge & { subscribe?: (listener: (value: unknown) => void) => () => void };
export interface DecisionCanvasProps { bridge?: SubscribingBridge; initialData?: DecisionCanvasData }

export function DecisionCanvas({ bridge: suppliedBridge, initialData }: DecisionCanvasProps) {
  const [bridge] = useState<SubscribingBridge>(() => suppliedBridge ?? new McpHostBridge());
  const [data, setData] = useState<DecisionCanvasData | undefined>(() => initialData ?? unwrapInitial());
  const [status, setStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [saving, setSaving] = useState(false);

  const applyIncoming = useCallback((raw: unknown) => {
    const envelope = unwrapToolEnvelope<Record<string, unknown>>(raw);
    if (!envelope?.ok) {
      if (envelope?.error) setStatus({ text: envelope.error.message, error: true });
      return;
    }
    const incoming = envelope.data;
    setData((current) => {
      if (!current) return isCanvasData(incoming) ? incoming as unknown as DecisionCanvasData : current;
      if (isCanvasData(incoming)) return incoming as unknown as DecisionCanvasData;
      if (isSavedState(incoming)) return { ...current, stateVersion: incoming.version as number, state: incoming.state as CaseStateView };
      if (isGraph(incoming)) return { ...current, stateVersion: incoming.stateVersion as number, graph: incoming as unknown as DecisionCanvasData["graph"] };
      if (isEvidence(incoming)) return { ...current, evidence: incoming as unknown as EvidenceView };
      return current;
    });
  }, []);

  useEffect(() => {
    if (bridge instanceof McpHostBridge) void bridge.initialize("supplier-shockroom-decision-canvas");
    return bridge.subscribe?.((raw) => {
      applyIncoming(raw);
      const envelope = unwrapToolEnvelope<Record<string, unknown>>(raw);
      if (envelope?.ok && isSavedState(envelope.data)) {
        const state = envelope.data.state as CaseStateView;
        void bridge.callTool<unknown>("trace_impact", { caseId: state.caseId, rootNodeId: state.graphSelection.rootNodeId ?? undefined, horizonDays: state.constraints.horizonDays, maxNodes: state.graphSelection.maxNodes, goalAware: true }).then(applyIncoming).catch(() => setStatus({ text: "State updated, but the graph refresh failed. Retry from the conversation.", error: true }));
      }
    });
  }, [applyIncoming, bridge]);

  const selectedId = data?.state.graphSelection.selectedNodeIds[0];
  const path = useMemo(() => data && selectedId ? selectedPath(selectedId, data.graph.rootNodeId, data.graph.edges) : [], [data, selectedId]);

  async function refreshAtVersion(currentVersion: number) {
    if (!data) return;
    const result = await bridge.callTool<unknown>("render_decision_canvas", { caseId: data.caseId, expectedStateVersion: currentVersion });
    applyIncoming(result);
  }

  async function selectNode(node: GraphNodeView) {
    if (!data || saving) return;
    const base = data;
    const nodePath = selectedPath(node.nodeId, base.graph.rootNodeId, base.graph.edges);
    const edgePath = base.graph.edges.filter((edge) => nodePath.some((id, index) => id === edge.from && nodePath[index + 1] === edge.to)).map(({ edgeId }) => edgeId);
    const claimIds = base.selectionClaims[node.nodeId] ?? [];
    setSaving(true);
    setStatus({ text: `Saving selection ${node.label}…`, error: false });
    setData({ ...base, state: { ...base.state, graphSelection: { ...base.state.graphSelection, selectedNodeIds: [node.nodeId], highlightedPathIds: edgePath }, evidenceSelection: { claimIds, sourceIds: [] } } });
    bridge.persistLocalState({ caseId: base.caseId, selectedNodeId: node.nodeId, stateVersion: base.stateVersion });
    try {
      const savedRaw = await bridge.callTool<unknown>("save_case_state", {
        caseId: base.caseId,
        expectedVersion: base.stateVersion,
        updateId: `widget-select-${base.stateVersion}-${node.nodeId}`,
        patch: { graphSelection: { selectedNodeIds: [node.nodeId], highlightedPathIds: edgePath }, evidenceSelection: { claimIds, sourceIds: [] } },
      });
      const saved = unwrapToolEnvelope<{ version: number; state: CaseStateView }>(savedRaw);
      if (!saved.ok) {
        if (saved.error.code === "STALE_STATE" && typeof saved.error.details?.currentVersion === "number") {
          setStatus({ text: "Case changed in conversation. Reloading the latest state…", error: true });
          await refreshAtVersion(saved.error.details.currentVersion);
        } else {
          setData(base);
          setStatus({ text: saved.error.message, error: true });
        }
        return;
      }
      const next = { ...base, stateVersion: saved.data.version, state: saved.data.state };
      setData(next);
      if (claimIds.length) {
        const evidenceRaw = await bridge.callTool<unknown>("get_evidence", { caseId: base.caseId, claimIds });
        const evidence = unwrapToolEnvelope<EvidenceView & { stateVersion: number }>(evidenceRaw);
        if (evidence.ok) setData((current) => current ? { ...current, evidence: evidence.data } : current);
      }
      await bridge.updateModelContext(selectionContext(next, node.nodeId, nodePath));
      setStatus({ text: `${node.label} is now shared conversation context.`, error: false });
    } catch (error) {
      setData(base);
      setStatus({ text: error instanceof Error ? error.message : "Could not save selection.", error: true });
    } finally { setSaving(false); }
  }

  async function selectScenario(scenario: ScenarioComparisonItem) {
    if (!data || saving) return;
    const base = data;
    setSaving(true);
    setStatus({ text: `Selecting ${scenario.name}…`, error: false });
    setData({ ...base, state: { ...base.state, activeScenarioId: scenario.scenarioId } });
    try {
      const savedRaw = await bridge.callTool<unknown>("save_case_state", { caseId: base.caseId, expectedVersion: base.stateVersion, updateId: `widget-scenario-${base.stateVersion}-${scenario.scenarioId}`, patch: { activeScenarioId: scenario.scenarioId } });
      const saved = unwrapToolEnvelope<{ version: number; state: CaseStateView }>(savedRaw);
      if (!saved.ok) {
        setData(base);
        if (saved.error.code === "STALE_STATE" && typeof saved.error.details?.currentVersion === "number") await refreshAtVersion(saved.error.details.currentVersion);
        setStatus({ text: saved.error.code === "STALE_STATE" ? "Case changed. Latest scenarios reloaded." : saved.error.message, error: true });
        return;
      }
      const next = { ...base, stateVersion: saved.data.version, state: saved.data.state };
      setData(next);
      await bridge.updateModelContext(`Active mitigation scenario: ${scenario.name} (${scenario.scenarioId}). Spend $${scenario.spendUsd}; ${scenario.atRiskOrderCount} orders at risk; margin impact ${scenario.marginImpactPoints} points. Trade-off: ${scenario.tradeoff}. Assumptions: ${scenario.assumptions.join("; ") || "none"}. Conflicts: ${scenario.conflicts.map(({ statement }) => statement).join("; ") || "none"}.`);
      setStatus({ text: `${scenario.name} is now the active scenario and shared conversation context.`, error: false });
    } catch (error) {
      setData(base);
      setStatus({ text: error instanceof Error ? error.message : "Could not select scenario.", error: true });
    } finally { setSaving(false); }
  }

  if (!data && status.error) return <main className="surface status error" role="alert">{status.text}</main>;
  if (!data) return <main className="surface status" aria-busy="true"><span className="skeleton" aria-label="Loading decision canvas" /></main>;
  if (data.graph.nodes.length === 0) return <main className="surface status">No dependencies in the active horizon. Change the horizon in conversation.</main>;
  return (
    <main className="surface canvas" aria-label="Supplier Shockroom decision canvas">
      <DecisionBrief state={data.state} />
      <div className={`save-status${status.error ? " error" : ""}`} role="status" aria-live="polite">{status.text}</div>
      <ScenarioPanel comparison={data.scenarioComparison} notice={data.scenarioNotice} activeScenarioId={data.state.activeScenarioId} disabled={saving} onSelect={(scenario) => void selectScenario(scenario)} />
      <div className="workspace">
        <section className="graph" aria-label="Active dependency graph">
          <div className="graph-head">
            <div><h2>Active dependency slice</h2><div className="legend" aria-label="Risk legend"><span className="dot critical">Shortage</span><span className="dot warning">Conflict</span><span className="dot protected">Protected account</span></div></div>
            <button className="button" onClick={() => void bridge.requestFullscreen()} aria-label="Expand decision canvas to fullscreen">Expand</button>
          </div>
          <div className="graph-columns">
            {groupByKind(data.graph.nodes).map((group) => <div className="column" key={group.kind}><span className="column-label">{group.kind}</span>{group.nodes.map((node) => {
              const risk = riskFor(data, node.nodeId);
              return <button key={node.nodeId} className="node" data-risk={risk.level} aria-pressed={selectedId === node.nodeId} aria-label={`${node.label}. ${risk.label}`} disabled={saving} onClick={() => void selectNode(node)}><strong>{node.label}</strong><small>{riskSymbol(risk.level)} {risk.label}</small></button>;
            })}</div>)}
          </div>
          <ol className="edges" aria-label="Active dependency links">{data.graph.edges.map((edge) => <li key={edge.edgeId}>{data.graph.nodes.find(({ nodeId }) => nodeId === edge.from)?.label ?? edge.from}<span aria-hidden="true"> → </span>{data.graph.nodes.find(({ nodeId }) => nodeId === edge.to)?.label ?? edge.to}<small>{edge.kind.replaceAll("_", " ")}</small></li>)}</ol>
          <div className="path"><strong>Selected path:</strong> {path.length ? path.map((id) => data.graph.nodes.find((node) => node.nodeId === id)?.label ?? id).join(" → ") : "Select a node to share its path with the conversation."}</div>
        </section>
        <EvidencePanel evidence={data.evidence} selected={data.graph.nodes.find(({ nodeId }) => nodeId === selectedId)} onAsk={() => bridge.sendMessage(`Почему ${data.graph.nodes.find(({ nodeId }) => nodeId === selectedId)?.label ?? "выбранный узел"} под риском? Объясни по выбранному пути и процитируй evidence.`)} />
      </div>
    </main>
  );
}

function ScenarioPanel({ comparison, notice, activeScenarioId, disabled, onSelect }: { comparison: DecisionCanvasData["scenarioComparison"]; notice: string | null; activeScenarioId: string | null; disabled: boolean; onSelect: (scenario: ScenarioComparisonItem) => void }) {
  return <section className="scenarios" aria-label="Scenario comparison"><div className="scenario-head"><h2>Recovery scenarios</h2>{comparison?.recommendedScenarioId && <span>Recommended from current constraints: {comparison.scenarios.find(({ scenarioId }) => scenarioId === comparison.recommendedScenarioId)?.name}</span>}</div>{!comparison ? <p className="scenario-notice">{notice}</p> : <div className="scenario-grid">{comparison.scenarios.map((scenario) => <article className="scenario-card" data-feasible={scenario.feasible} data-active={activeScenarioId === scenario.scenarioId} key={scenario.scenarioId}><header><strong>{scenario.name}</strong><span>{scenario.feasible ? "Feasible" : "Constraint conflict"}</span></header><dl><div><dt>Spend</dt><dd>${scenario.spendUsd.toLocaleString()}</dd></div><div><dt>Orders at risk</dt><dd>{scenario.atRiskOrderCount}</dd></div><div><dt>Margin</dt><dd>{scenario.marginImpactPoints} pts</dd></div></dl><p>{scenario.tradeoff}</p>{scenario.sensitivity.length > 0 && <details><summary>ETA sensitivity</summary><ul>{scenario.sensitivity.map((item) => <li key={item.leadTimeDeltaDays}>{item.leadTimeDeltaDays >= 0 ? "+" : ""}{item.leadTimeDeltaDays}d → {item.atRiskOrderCount} at risk, ${item.spendUsd.toLocaleString()}</li>)}</ul></details>}<details><summary>Assumptions and conflicts</summary><ul>{scenario.assumptions.map((item) => <li key={item}>{item}</li>)}{scenario.conflicts.map((item) => <li className="conflict" key={item.claimId}>{item.statement}</li>)}{scenario.constraintChecks.filter(({ passed }) => !passed).map((item) => <li className="conflict" key={item.constraint}>{item.message}</li>)}</ul></details><button className="button" aria-pressed={activeScenarioId === scenario.scenarioId} disabled={disabled || activeScenarioId === scenario.scenarioId} onClick={() => onSelect(scenario)}>{activeScenarioId === scenario.scenarioId ? "Active" : "Use scenario"}</button></article>)}</div>}</section>;
}

function DecisionBrief({ state }: { state: CaseStateView }) {
  const constraints = state.constraints;
  return <header className="brief" aria-label="Decision brief"><strong>{state.goal?.objective ?? "Goal not set"}</strong><span>Budget {constraints.budgetUsd === undefined ? "not set" : `$${constraints.budgetUsd.toLocaleString()}`}</span><span>Protected: {constraints.protectedAccountIds.join(", ") || "none"}</span><span>{constraints.approvedSuppliersOnly ? "Approved suppliers only" : "Supplier policy not set"}</span><span>{constraints.horizonDays} days</span><span className="version">State v{state.version}</span></header>;
}

function EvidencePanel({ evidence, selected, onAsk }: { evidence: EvidenceView; selected: GraphNodeView | undefined; onAsk: () => void }) {
  return <aside className="evidence" aria-label="Evidence panel"><h2>Evidence{selected ? ` · ${selected.label}` : ""}</h2>{evidence.claims.length === 0 ? <p className="claim">Select a node to load its supporting claim.</p> : evidence.claims.map((claim) => <p className="claim" key={claim.claimId}>{claim.statement}<br /><small>{claim.calculated ? "Calculated claim" : "Observed claim"}</small></p>)}{evidence.sources.map((source) => <article className="source" key={source.sourceId}><strong>{source.sourceType} · {source.sourceId}</strong><div>{source.observedAt} · confidence {Math.round(source.confidence * 100)}%</div></article>)}{evidence.conflicts.length > 0 && <p className="conflict">⚠ {evidence.conflicts.length} source conflict{evidence.conflicts.length === 1 ? "" : "s"} preserved</p>}<button className="button" disabled={!selected} onClick={onAsk}>Ask about selection</button></aside>;
}

function riskSymbol(level: string) { return level === "critical" ? "!" : level === "warning" ? "⚠" : level === "protected" ? "◆" : "•"; }
function unwrapInitial(): DecisionCanvasData | undefined { const value = unwrapToolEnvelope<DecisionCanvasData>(window.openai?.toolOutput); return value?.ok ? value.data : undefined; }
function isCanvasData(value: Record<string, unknown>): boolean { return "graph" in value && "state" in value && "nodeRisks" in value; }
function isSavedState(value: Record<string, unknown>): boolean { return typeof value.version === "number" && "state" in value && !("graph" in value); }
function isGraph(value: Record<string, unknown>): boolean { return Array.isArray(value.nodes) && Array.isArray(value.edges) && typeof value.stateVersion === "number"; }
function isEvidence(value: Record<string, unknown>): boolean { return Array.isArray(value.claims) && Array.isArray(value.sources) && Array.isArray(value.conflicts); }
