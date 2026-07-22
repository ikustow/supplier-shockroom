import { createServer, type Server as HttpServer } from "node:http";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { StreamableHTTPServerTransportOptions } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { SqliteCaseStateRepository, SqliteWorkflowRepository } from "@supplier-shockroom/case-state";
import { APEX_INCIDENT_ID, openDatabase, seedDemoData, SqliteSupplyRepository } from "@supplier-shockroom/data";
import { JsonConsoleLogger, type ToolLogger } from "./logger.js";
import { createMcpServer } from "./mcp.js";
import { SupplierShockroomService } from "./service.js";

export const MCP_PATH = "/mcp";

export interface ApplicationDependencies {
  database: DatabaseSync;
  service: SupplierShockroomService;
  close(): void;
}

export function createApplicationDependencies(options: { databasePath?: string; logger?: ToolLogger; clock?: () => Date; approvalSecret?: string } = {}): ApplicationDependencies {
  const databasePath = options.databasePath ?? ":memory:";
  const database = openDatabase(databasePath);
  const supply = new SqliteSupplyRepository(database);
  if (!supply.getIncident(APEX_INCIDENT_ID)) seedDemoData(database);
  const cases = new SqliteCaseStateRepository(database);
  const workflow = new SqliteWorkflowRepository(database);
  const service = new SupplierShockroomService(supply, cases, workflow, options.logger ?? new JsonConsoleLogger(), options.clock ?? (() => new Date()), options.approvalSecret ?? process.env.APPROVAL_TOKEN_SECRET ?? "supplier-shockroom-local-demo-secret");
  return { database, service, close: () => database.close() };
}

export function createSupplierShockroomHttpServer(dependencies: ApplicationDependencies): HttpServer {
  return createServer(async (request, response) => {
    if (!request.url) {
      response.writeHead(400).end("Missing URL");
      return;
    }
    const url = new URL(request.url, `http://${request.headers.host ?? "localhost"}`);
    if (request.method === "GET" && url.pathname === "/") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name: "supplier-shockroom", status: "ok", mcp: MCP_PATH }));
      return;
    }
    if (request.method === "OPTIONS" && url.pathname === MCP_PATH) {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "content-type, mcp-session-id, mcp-protocol-version",
        "Access-Control-Expose-Headers": "Mcp-Session-Id",
      }).end();
      return;
    }
    if (url.pathname === MCP_PATH && request.method && ["POST", "GET", "DELETE"].includes(request.method)) {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
      const server = createMcpServer(dependencies.service);
      const transportOptions = { sessionIdGenerator: undefined, enableJsonResponse: true } as unknown as StreamableHTTPServerTransportOptions;
      const transport = new StreamableHTTPServerTransport(transportOptions);
      response.on("close", () => { void transport.close(); void server.close(); });
      try {
        await server.connect(transport as unknown as Transport);
        await transport.handleRequest(request, response);
      } catch (error) {
        console.error("MCP request failed", error);
        if (!response.headersSent) response.writeHead(500).end("Internal server error");
      }
      return;
    }
    response.writeHead(404).end("Not Found");
  });
}

export async function startServer(options: { port?: number; databasePath?: string; logger?: ToolLogger } = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 8787);
  const databasePath = options.databasePath ?? resolve(process.env.DATABASE_PATH ?? "data/supplier-shockroom.db");
  const dependencies = createApplicationDependencies({ databasePath, ...(options.logger ? { logger: options.logger } : {}) });
  const server = createSupplierShockroomHttpServer(dependencies);
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolveListen());
  });
  return { server, dependencies, url: `http://127.0.0.1:${port}${MCP_PATH}` };
}
