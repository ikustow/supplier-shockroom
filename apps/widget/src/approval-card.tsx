import { useState } from "react";
import type { HostBridge } from "./bridge.js";
import { McpHostBridge, unwrapToolEnvelope } from "./bridge.js";
import type { ApprovalPreview } from "./types.js";

export function ApprovalCard({ bridge: suppliedBridge, initialData }: { bridge?: HostBridge; initialData?: ApprovalPreview }) {
  const [bridge] = useState(() => suppliedBridge ?? new McpHostBridge());
  const [preview] = useState<ApprovalPreview | undefined>(() => initialData ?? initialPreview());
  const [status, setStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [busy, setBusy] = useState(false);
  if (!preview) return <main className="surface status error" role="alert">Approval preview is unavailable. Generate a new preview in conversation.</main>;

  async function approve() {
    setBusy(true); setStatus({ text: "Requesting approval and committing the exact preview…", error: false });
    try {
      const raw = await bridge.callTool<unknown>("commit_approved_action", { caseId: preview!.caseId, actionId: preview!.actionId, approvalToken: preview!.approvalToken, expectedStateVersion: preview!.stateVersion, idempotencyKey: `widget-commit-${preview!.actionId}`, actor: preview!.actor });
      const result = unwrapToolEnvelope<{ receiptId: string; replayed: boolean }>(raw);
      if (!result.ok) setStatus({ text: result.error.message, error: true });
      else { setStatus({ text: `Committed · receipt ${result.data.receiptId}${result.data.replayed ? " (replayed safely)" : ""}`, error: false }); await bridge.updateModelContext(`Action ${preview!.actionId} committed with receipt ${result.data.receiptId}.`); }
    } catch (error) { setStatus({ text: error instanceof Error ? error.message : "Commit failed.", error: true }); }
    finally { setBusy(false); }
  }
  async function reject() {
    setBusy(true); setStatus({ text: "Rejecting preview…", error: false });
    try {
      const raw = await bridge.callTool<unknown>("reject_action", { caseId: preview!.caseId, actionId: preview!.actionId, approvalToken: preview!.approvalToken, expectedStateVersion: preview!.stateVersion, actor: preview!.actor, reason: "Rejected from approval card" });
      const result = unwrapToolEnvelope<unknown>(raw);
      setStatus(result.ok ? { text: "Rejected. No business change was applied.", error: false } : { text: result.error.message, error: true });
    } catch (error) { setStatus({ text: error instanceof Error ? error.message : "Reject failed.", error: true }); }
    finally { setBusy(false); }
  }
  return <main className="surface approval" aria-label="Action approval"><header><h1>Approve one action · {preview.actionType.replaceAll("_", " ")}</h1><span className="expiry">Previewed at state v{preview.stateVersion} · expires {new Date(preview.expiresAt).toLocaleString()}</span></header><p className="effect">{preview.expectedEffect} Cost: ${preview.costUsd.toLocaleString()}.</p><table className="diff-table"><thead><tr><th>Target</th><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>{preview.proposedDiff.map((diff, index) => <tr key={`${diff.target}-${diff.field}-${index}`}><td>{diff.target}</td><td>{diff.field}</td><td><code>{show(diff.before)}</code></td><td><code>{show(diff.after)}</code></td></tr>)}</tbody></table>{preview.risks.length > 0 && <ul className="risks">{preview.risks.map((risk) => <li key={risk}>{risk}</li>)}</ul>}<div className="approval-actions"><button className="button primary" disabled={busy} onClick={() => void approve()}>Approve</button><button className="button" disabled={busy} onClick={() => bridge.sendMessage(`Измени действие ${preview.actionId}. Текущий diff: ${preview.diffHash}. Не выполняй его; сначала покажи новый preview.`)}>Edit</button><button className="button danger" disabled={busy} onClick={() => void reject()}>Reject</button></div><div className={`save-status${status.error ? " error" : ""}`} role="status" aria-live="polite">{status.text}</div></main>;
}

function show(value: unknown) { return typeof value === "string" ? value : JSON.stringify(value); }
function initialPreview(): ApprovalPreview | undefined { const envelope = unwrapToolEnvelope<ApprovalPreview>(window.openai?.toolOutput); return envelope?.ok ? envelope.data : undefined; }
