# Supplier Shockroom

ChatGPT-native workspace for investigating a seeded supplier disruption, comparing deterministic recovery scenarios, and committing only explicitly approved actions.

The project is currently at **M4 feature-complete MVP**: natural-language scenario drafting, deterministic simulation, sensitivity, comparison, versioned persistence, one-action previews, approval-bound mock commits, audit, and decision-brief/customer-memo export are exposed through MCP. The React decision canvas compares current scenarios and synchronizes the active choice with conversation context; a separate approval card shows the exact diff, cost, risks, expiry, and approve/edit/reject controls. Local protocol, contract, interaction, and end-to-end tests pass; final live ChatGPT Developer Mode verification requires a public HTTPS tunnel.

## Commands

```bash
npm install
npm run check
npm run demo:reset
npm run dev:mcp
npm run build:widget
```

The MCP endpoint is `http://127.0.0.1:8787/mcp`. Run `npm run inspect:mcp` in a second terminal, or expose port 8787 through an HTTPS tunnel and register the `/mcp` URL as a developer-mode ChatGPT app.

## Repository map

- `apps/mcp-server` — MCP endpoint, state synchronization, scenario/approval workflows, and widget resources (Phases 2–4)
- `apps/widget` — self-contained React inline, fullscreen, and approval bundles (Phases 3–4)
- `packages/contracts` — shared schemas and types
- `packages/domain` — deterministic graph and simulation logic (Phase 1)
- `packages/data` — SQLite repositories, migrations, and seeds (Phase 1)
- `packages/case-state` — versioned case workspace (Phase 2)
- `packages/recovery-scout` — optional post-MVP agent (Phase 5)
- `packages/evals` — conversation, tool, and security evals
- `docs` — M0 product and architecture contract

Start with [the canonical demo](docs/demo-script.md) and [the architecture](docs/architecture.md).

Node.js 24+ is required because the local showcase uses the built-in `node:sqlite` module.
