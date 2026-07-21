import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CaseState, CaseStatePatch, ErrorCode } from "@supplier-shockroom/contracts";
import { caseStatePatchSchema, caseStateSchema } from "@supplier-shockroom/contracts";

export class CaseStateRepositoryError extends Error {
  public constructor(public readonly code: Extract<ErrorCode, "NOT_FOUND" | "CONFLICT" | "STALE_STATE" | "INVALID_INPUT">, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "CaseStateRepositoryError";
  }
}

export interface CreateCaseInput {
  caseId: string;
  incident: CaseState["incident"];
  updatedAt?: string;
}

export interface SaveCaseInput {
  caseId: string;
  expectedVersion: number;
  updateId: string;
  patch: CaseStatePatch;
  updatedAt?: string;
}

export interface SaveCaseResult {
  state: CaseState;
  previousVersion: number;
  changedFields: string[];
  replayed: boolean;
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function now(): string {
  return new Date().toISOString();
}

function changedFields(patch: CaseStatePatch): string[] {
  const fields: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const nested of Object.keys(value)) fields.push(`${key}.${nested}`);
    } else fields.push(key);
  }
  return fields.sort();
}

export class SqliteCaseStateRepository {
  public constructor(private readonly database: DatabaseSync) {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS case_states (
        case_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL CHECK (version > 0),
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS case_state_updates (
        case_id TEXT NOT NULL REFERENCES case_states(case_id),
        update_id TEXT NOT NULL,
        patch_hash TEXT NOT NULL,
        result_version INTEGER NOT NULL,
        changed_fields_json TEXT NOT NULL,
        PRIMARY KEY (case_id, update_id)
      );
    `);
  }

  public create(input: CreateCaseInput): CaseState {
    const existing = this.get(input.caseId);
    if (existing) return existing;
    const state = caseStateSchema.parse({
      caseId: input.caseId,
      version: 1,
      incident: input.incident,
      goal: null,
      constraints: { horizonDays: 30, protectedAccountIds: [], mustKeepRunningSkuIds: [] },
      graphSelection: { rootNodeId: input.incident.supplierId, selectedNodeIds: [], highlightedPathIds: [], horizonDays: 30, maxNodes: 40 },
      scenarios: [],
      activeScenarioId: null,
      evidenceSelection: { claimIds: [], sourceIds: [] },
      approvals: [],
      updatedAt: input.updatedAt ?? now(),
    });
    this.database.prepare("INSERT INTO case_states (case_id, version, state_json, updated_at) VALUES (?, ?, ?, ?)").run(state.caseId, state.version, JSON.stringify(state), state.updatedAt);
    return state;
  }

  public get(caseId: string): CaseState | undefined {
    const row = this.database.prepare("SELECT state_json FROM case_states WHERE case_id = ?").get(caseId) as { state_json: string } | undefined;
    return row ? caseStateSchema.parse(JSON.parse(row.state_json)) : undefined;
  }

  public save(input: SaveCaseInput): SaveCaseResult {
    const patch = caseStatePatchSchema.parse(input.patch);
    const patchHash = hash(patch);
    const priorUpdate = this.database.prepare("SELECT patch_hash, result_version, changed_fields_json FROM case_state_updates WHERE case_id = ? AND update_id = ?").get(input.caseId, input.updateId) as { patch_hash: string; result_version: number; changed_fields_json: string } | undefined;
    if (priorUpdate) {
      if (priorUpdate.patch_hash !== patchHash) throw new CaseStateRepositoryError("CONFLICT", `Update ID ${input.updateId} was already used with a different patch.`, { updateId: input.updateId });
      const state = this.get(input.caseId);
      if (!state) throw new CaseStateRepositoryError("NOT_FOUND", `Case ${input.caseId} was not found.`);
      return { state, previousVersion: priorUpdate.result_version - 1, changedFields: JSON.parse(priorUpdate.changed_fields_json) as string[], replayed: true };
    }

    const current = this.get(input.caseId);
    if (!current) throw new CaseStateRepositoryError("NOT_FOUND", `Case ${input.caseId} was not found.`);
    if (current.version !== input.expectedVersion) throw new CaseStateRepositoryError("STALE_STATE", `Expected CaseState version ${input.expectedVersion}, current version is ${current.version}.`, { expectedVersion: input.expectedVersion, currentVersion: current.version });

    const next = caseStateSchema.parse({
      ...current,
      ...patch,
      constraints: patch.constraints ? { ...current.constraints, ...patch.constraints } : current.constraints,
      graphSelection: patch.graphSelection ? { ...current.graphSelection, ...patch.graphSelection } : current.graphSelection,
      evidenceSelection: patch.evidenceSelection ? { ...current.evidenceSelection, ...patch.evidenceSelection } : current.evidenceSelection,
      version: current.version + 1,
      updatedAt: input.updatedAt ?? now(),
    });
    const fields = changedFields(patch);

    this.database.exec("BEGIN IMMEDIATE");
    try {
      const write = this.database.prepare("UPDATE case_states SET version = ?, state_json = ?, updated_at = ? WHERE case_id = ? AND version = ?").run(next.version, JSON.stringify(next), next.updatedAt, next.caseId, current.version);
      if (write.changes !== 1) throw new CaseStateRepositoryError("STALE_STATE", `Case ${input.caseId} changed during update.`);
      this.database.prepare("INSERT INTO case_state_updates (case_id, update_id, patch_hash, result_version, changed_fields_json) VALUES (?, ?, ?, ?, ?)").run(next.caseId, input.updateId, patchHash, next.version, JSON.stringify(fields));
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    return { state: next, previousVersion: current.version, changedFields: fields, replayed: false };
  }
}
