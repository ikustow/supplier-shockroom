# Supplier Shockroom

ChatGPT-native workspace for investigating a seeded supplier disruption, comparing deterministic recovery scenarios, and committing only explicitly approved actions.

The project is currently at **M0 (Phase 0 complete)**: scope, UX contract, schemas, architecture, wireframes, threat model, eval matrix, and an installable TypeScript workspace are in place. Runtime behavior starts in Phase 1.

## Commands

```bash
npm install
npm run check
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
