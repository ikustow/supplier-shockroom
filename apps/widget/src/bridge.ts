export interface HostBridge {
  callTool<T>(name: string, args: Record<string, unknown>): Promise<T>;
  updateModelContext(text: string): Promise<void>;
  sendMessage(text: string): void;
  requestFullscreen(): Promise<void>;
  persistLocalState(state: unknown): void;
}

type Listener = (result: unknown) => void;

declare global {
  interface Window {
    openai?: {
      toolOutput?: unknown;
      widgetState?: unknown;
      callTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
      sendFollowUpMessage?: (input: { prompt: string; scrollToBottom?: boolean }) => Promise<void>;
      requestDisplayMode?: (input: { mode: "inline" | "pip" | "fullscreen" }) => Promise<void>;
      setWidgetState?: (state: unknown) => void;
    };
  }
}

export class McpHostBridge implements HostBridge {
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: unknown) => void }>();
  private readonly listeners = new Set<Listener>();

  public constructor() {
    window.addEventListener("message", (event) => {
      if (event.source !== window.parent || !event.data || event.data.jsonrpc !== "2.0") return;
      const message = event.data as { id?: number; result?: unknown; error?: unknown; method?: string; params?: unknown };
      if (typeof message.id === "number" && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) pending?.reject(message.error); else pending?.resolve(message.result);
      } else if (message.method === "ui/notifications/tool-result") {
        for (const listener of this.listeners) listener(message.params);
      } else if (message.method === "ui/notifications/host-context-changed") {
        applyHostContext(message.params);
      }
    }, { passive: true });
  }

  public async initialize(appName: string): Promise<void> {
    try {
      const result = await this.request("ui/initialize", { appInfo: { name: appName, version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" });
      applyHostContext(result);
      this.notify("ui/notifications/initialized", {});
    } catch {
      // Standalone mode is intentional for local widget development.
    }
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    if (window.openai?.callTool) return window.openai.callTool(name, args) as Promise<T>;
    return this.request("tools/call", { name, arguments: args }) as Promise<T>;
  }

  public async updateModelContext(text: string): Promise<void> {
    try { await this.request("ui/update-model-context", { content: [{ type: "text", text }] }); } catch { /* no-host mode */ }
  }

  public sendMessage(text: string): void {
    this.notify("ui/message", { role: "user", content: [{ type: "text", text }] });
  }

  public async requestFullscreen(): Promise<void> {
    if (window.openai?.requestDisplayMode) await window.openai.requestDisplayMode({ mode: "fullscreen" });
    else this.sendMessage("Открой decision canvas для текущего инцидента.");
  }

  public persistLocalState(state: unknown): void { window.openai?.setWidgetState?.(state); }

  private notify(method: string, params: unknown): void {
    window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
  }

  private request(method: string, params: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
  }
}

export function unwrapToolEnvelope<T>(raw: unknown): ToolEnvelopeLike<T> {
  const holder = raw as { structuredContent?: unknown } | undefined;
  return (holder?.structuredContent ?? raw) as ToolEnvelopeLike<T>;
}

export type ToolEnvelopeLike<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: Record<string, unknown> } };

function applyHostContext(raw: unknown): void {
  const value = raw as { hostContext?: { styles?: { variables?: Record<string, string> } }; styles?: { variables?: Record<string, string> } } | undefined;
  const variables = value?.hostContext?.styles?.variables ?? value?.styles?.variables;
  if (!variables) return;
  for (const [name, cssValue] of Object.entries(variables)) {
    if (name.startsWith("--") && typeof cssValue === "string") document.documentElement.style.setProperty(name, cssValue);
  }
}
