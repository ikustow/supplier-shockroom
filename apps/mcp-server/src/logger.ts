export interface ToolLogEvent {
  event: "tool.call.started" | "tool.call.completed" | "tool.call.failed";
  timestamp: string;
  toolName: string;
  correlationId: string;
  traceId: string;
  caseId: string | null;
  durationMs?: number;
  status?: "ok" | "error";
  errorCode?: string;
}

export interface ToolLogger { write(event: ToolLogEvent): void }

export class JsonConsoleLogger implements ToolLogger {
  public write(event: ToolLogEvent): void {
    console.log(JSON.stringify(event));
  }
}

export class MemoryLogger implements ToolLogger {
  public readonly events: ToolLogEvent[] = [];
  public write(event: ToolLogEvent): void { this.events.push(event); }
}
