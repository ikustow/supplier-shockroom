export const INCIDENT_CARD_URI = "ui://supplier-shockroom/incident-card-v1.html";

export const incidentCardHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Supplier disruption</title>
  <style>
    :root { color-scheme: light dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 12px; background: transparent; color: CanvasText; }
    main { max-width: 720px; padding: 16px; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); border-radius: 16px; background: Canvas; }
    header, .metrics, .actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    header { justify-content: space-between; }
    h2 { margin: 0; font-size: 1rem; }
    .badge { padding: 3px 8px; border-radius: 999px; background: color-mix(in srgb, #d97706 16%, Canvas); font-size: .75rem; font-weight: 700; }
    .eta { margin: 10px 0; font-size: .9rem; }
    .warning { color: #b45309; font-weight: 650; }
    .metric { min-width: 120px; flex: 1; padding: 10px; border-radius: 12px; background: color-mix(in srgb, CanvasText 6%, Canvas); }
    .metric strong { display: block; font-size: 1.15rem; }
    .metric span { font-size: .75rem; opacity: .75; }
    .uncertainty { margin: 12px 0; padding: 10px 12px; border-left: 3px solid #d97706; background: color-mix(in srgb, #d97706 8%, Canvas); font-size: .85rem; }
    button { border: 1px solid color-mix(in srgb, CanvasText 22%, transparent); border-radius: 10px; padding: 8px 12px; background: Canvas; color: CanvasText; cursor: pointer; font-weight: 650; }
    button.primary { background: #111827; color: #fff; }
    [hidden] { display: none !important; }
    #error { color: #b91c1c; }
  </style>
</head>
<body>
  <main aria-live="polite">
    <div id="loading">Loading incident…</div>
    <div id="error" hidden></div>
    <section id="card" hidden>
      <header><h2 id="title"></h2><span class="badge">SOURCE CONFLICT</span></header>
      <p class="eta"><span id="supplierEta"></span> <span class="warning" id="erpEta"></span></p>
      <div class="metrics">
        <div class="metric"><strong id="skuCount"></strong><span>affected SKUs</span></div>
        <div class="metric"><strong id="orderCount"></strong><span>orders at risk</span></div>
        <div class="metric"><strong id="shortage"></strong><span>earliest shortage</span></div>
        <div class="metric"><strong id="exposure"></strong><span>strategic exposure</span></div>
      </div>
      <div class="uncertainty" id="uncertainty"></div>
      <div class="actions">
        <button class="primary" data-message="Покажи цепочку зависимостей для этого инцидента">Show dependency chain</button>
        <button data-message="Помоги задать приоритеты и ограничения для этого инцидента">Set priorities</button>
      </div>
    </section>
  </main>
  <script type="module">
    let rpcId = 0;
    const pending = new Map();
    const request = (method, params) => new Promise((resolve, reject) => {
      const id = ++rpcId;
      pending.set(id, { resolve, reject });
      window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
    const notify = (method, params) => window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
    const text = (selector, value) => { document.querySelector(selector).textContent = String(value ?? "—"); };
    const render = (result) => {
      document.querySelector("#loading").hidden = true;
      if (!result?.structuredContent?.ok) {
        const error = document.querySelector("#error");
        error.hidden = false;
        error.textContent = result?.structuredContent?.error?.message ?? "Incident unavailable.";
        return;
      }
      const data = result.structuredContent.data;
      text("#title", data.incident.supplier + " · " + data.incident.partId);
      text("#supplierEta", "Supplier ETA " + data.incident.supplierEta);
      text("#erpEta", "ERP says " + data.incident.erpEta);
      text("#skuCount", data.impactSummary.affectedSkuCount);
      text("#orderCount", data.impactSummary.affectedOrderCount);
      text("#shortage", data.impactSummary.earliestStockoutAt);
      text("#exposure", data.impactSummary.strategicExposurePercent + "%");
      text("#uncertainty", data.impactSummary.reservationUncertaintyUnits + " units are reserved for a lower-priority internal launch.");
      document.querySelector("#card").hidden = false;
    };
    window.addEventListener("message", (event) => {
      if (event.source !== window.parent || event.data?.jsonrpc !== "2.0") return;
      const message = event.data;
      if (typeof message.id === "number" && pending.has(message.id)) {
        const item = pending.get(message.id); pending.delete(message.id);
        message.error ? item.reject(message.error) : item.resolve(message.result);
      } else if (message.method === "ui/notifications/tool-result") render(message.params);
    }, { passive: true });
    const bridgeReady = request("ui/initialize", { appInfo: { name: "supplier-shockroom-incident-card", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
      .then(() => notify("ui/notifications/initialized", {}))
      .catch(() => undefined);
    document.addEventListener("click", async (event) => {
      const button = event.target.closest("button[data-message]");
      if (!button) return;
      await bridgeReady;
      notify("ui/message", { role: "user", content: [{ type: "text", text: button.dataset.message }] });
    });
  </script>
</body>
</html>`;
