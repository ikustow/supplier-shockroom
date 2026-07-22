import { pathToFileURL } from "node:url";
import { startServer } from "./app.js";

export * from "./app.js";
export * from "./assistant-instructions.js";
export * from "./incident-card.js";
export * from "./logger.js";
export * from "./mcp.js";
export * from "./service.js";
export { APPROVAL_CARD_URI, DECISION_CANVAS_URI } from "@supplier-shockroom/widget";

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  const running = await startServer();
  console.log(`Supplier Shockroom MCP listening at ${running.url}`);
  const stop = () => running.server.close(() => { running.dependencies.close(); process.exit(0); });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
