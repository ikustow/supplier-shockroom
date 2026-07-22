import { useEffect, useState } from "react";
import type { HostBridge } from "./bridge.js";
import { McpHostBridge, unwrapToolEnvelope } from "./bridge.js";
import type { IncidentData } from "./types.js";

export interface IncidentAppProps { bridge?: HostBridge & { subscribe?: (listener: (value: unknown) => void) => () => void }; initialData?: IncidentData }

export function IncidentApp({ bridge: suppliedBridge, initialData }: IncidentAppProps) {
  const [bridge] = useState(() => suppliedBridge ?? new McpHostBridge());
  const [data, setData] = useState<IncidentData | undefined>(() => initialData ?? unwrapInitial());
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (bridge instanceof McpHostBridge) void bridge.initialize("supplier-shockroom-incident-card");
    return bridge.subscribe?.((raw) => {
      const envelope = unwrapToolEnvelope<IncidentData>(raw);
      if (envelope.ok) { setData(envelope.data); setError(undefined); }
      else setError(envelope.error.message);
    });
  }, [bridge]);

  if (error) return <main className="surface status error" role="alert">{error}</main>;
  if (!data) return <main className="surface status" aria-busy="true"><span className="skeleton" aria-label="Loading incident" /></main>;
  return (
    <main className="surface incident" aria-label="Supplier disruption summary">
      <header><h1>{data.incident.supplier} · {data.incident.partId}</h1>{data.conflicts.length > 0 && <span className="badge">⚠ Source conflict</span>}</header>
      <p className="eta">Supplier ETA <strong>{data.incident.supplierEta}</strong> · ERP ETA <strong>{data.incident.erpEta}</strong></p>
      <section className="metrics" aria-label="Impact metrics">
        <Metric value={data.impactSummary.affectedSkuCount} label="affected SKUs" />
        <Metric value={data.impactSummary.affectedOrderCount} label="orders at risk" />
        <Metric value={data.impactSummary.earliestStockoutAt ?? "—"} label="earliest shortage" />
        <Metric value={`${data.impactSummary.strategicExposurePercent}%`} label="strategic exposure" />
      </section>
      <p className="uncertainty"><strong>Key uncertainty:</strong> {data.impactSummary.reservationUncertaintyUnits} units are reserved and may not be usable.</p>
      <div className="actions">
        <button className="button primary" onClick={() => bridge.sendMessage("Покажи активную цепочку зависимостей и открой decision canvas для этого инцидента.")}>Show dependency chain</button>
        <button className="button" onClick={() => bridge.sendMessage("Помоги задать цель, бюджет, защищаемые аккаунты, политику поставщиков и горизонт для этого инцидента.")}>Set priorities</button>
      </div>
    </main>
  );
}

function Metric({ value, label }: { value: string | number; label: string }) {
  return <div className="metric"><strong>{value}</strong><span>{label}</span></div>;
}

function unwrapInitial(): IncidentData | undefined {
  const envelope = unwrapToolEnvelope<IncidentData>(window.openai?.toolOutput);
  return envelope?.ok ? envelope.data : undefined;
}
