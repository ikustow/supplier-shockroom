# Supplier Shockroom

ChatGPT-native workspace for investigating a seeded supplier disruption, comparing deterministic recovery scenarios, and committing only explicitly approved actions.

The project is currently at **M2 implementation complete**: the Phase 1 deterministic core is exposed through a local MCP Streamable HTTP server with bounded read tools, versioned CaseState, typed errors, correlated logs, assistant instructions, and an MCP Apps inline incident resource. Protocol-level host validation passes; final ChatGPT Developer Mode verification requires a public HTTPS tunnel.

## Commands

```bash
npm install
npm run check
npm run demo:reset
npm run dev:mcp
```

The MCP endpoint is `http://127.0.0.1:8787/mcp`. Run `npm run inspect:mcp` in a second terminal, or expose port 8787 through an HTTPS tunnel and register the `/mcp` URL as a developer-mode ChatGPT app.

## Repository map

- `apps/mcp-server` — MCP endpoint and widget resources (Phase 2)
- `apps/widget` — React inline/fullscreen UI (Phase 3)
- `packages/contracts` — shared schemas and types
- `packages/domain` — deterministic graph and simulation logic (Phase 1)
- `packages/data` — SQLite repositories, migrations, and seeds (Phase 1)
- `packages/case-state` — versioned case workspace (Phase 2)
- `packages/recovery-scout` — optional post-MVP agent (Phase 5)
- `packages/evals` — conversation, tool, and security evals
- `docs` — M0 product and architecture contract

Start with [the canonical demo](docs/demo-script.md) and [the architecture](docs/architecture.md).

Node.js 24+ is required because the local showcase uses the built-in `node:sqlite` module.
