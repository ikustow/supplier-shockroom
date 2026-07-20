# Supplier Shockroom

ChatGPT-native workspace for investigating a seeded supplier disruption, comparing deterministic recovery scenarios, and committing only explicitly approved actions.

The project is currently at **M1 (Phase 1 complete)**: the seeded Apex incident, SQLite repositories, provenance, impact graph, stockout forecast, deterministic mitigation scenarios, comparison, sensitivity, reset, and golden/invariant tests are implemented without an LLM.

## Commands

```bash
npm install
npm run check
npm run demo:reset
```

The future MCP endpoint will be `http://localhost:8787/mcp`. During ChatGPT testing it will be exposed through an HTTPS tunnel and registered as a developer-mode app.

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
