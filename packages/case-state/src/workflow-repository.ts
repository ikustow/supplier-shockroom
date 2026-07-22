import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AuditEvent, CommitApprovedActionData, ErrorCode, ExportDecisionBriefData, PreviewActionData, ScenarioVersionData } from "@supplier-shockroom/contracts";
import { auditEventSchema, commitApprovedActionDataSchema, exportDecisionBriefDataSchema, previewActionDataSchema, scenarioVersionDataSchema } from "@supplier-shockroom/contracts";

export class WorkflowRepositoryError extends Error {
  public constructor(public readonly code: Extract<ErrorCode, "NOT_FOUND" | "CONFLICT" | "APPROVAL_EXPIRED" | "APPROVAL_REQUIRED">, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "WorkflowRepositoryError";
  }
}

interface StoredPreview { preview: PreviewActionData; tokenHash: string; status: "previewed" | "approved" | "committed" | "rejected" | "expired" | "failed"; previewKey: string; receiptId?: string }

export class SqliteWorkflowRepository {
  public constructor(private readonly database: DatabaseSync) {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS scenario_versions (
        case_id TEXT NOT NULL REFERENCES case_states(case_id), scenario_id TEXT NOT NULL, scenario_version INTEGER NOT NULL,
        state_version INTEGER NOT NULL, origin_turn_id TEXT NOT NULL, constraints_hash TEXT NOT NULL,
        record_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (case_id, scenario_id, scenario_version)
      );
      CREATE TABLE IF NOT EXISTS action_previews (
        action_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_states(case_id), preview_key TEXT NOT NULL,
        token_hash TEXT NOT NULL, status TEXT NOT NULL, preview_json TEXT NOT NULL, receipt_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (case_id, preview_key)
      );
      CREATE TABLE IF NOT EXISTS action_commits (
        idempotency_key TEXT PRIMARY KEY, action_id TEXT NOT NULL REFERENCES action_previews(action_id), result_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workflow_audit (
        audit_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_states(case_id), action_id TEXT,
        event TEXT NOT NULL, actor TEXT NOT NULL, correlation_id TEXT NOT NULL, timestamp TEXT NOT NULL, payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS decision_artifacts (
        artifact_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES case_states(case_id), idempotency_key TEXT NOT NULL,
        artifact_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (case_id, idempotency_key)
      );
    `);
  }

  public saveScenario(caseId: string, record: Omit<ScenarioVersionData, "scenarioVersion">, stateVersion: number): ScenarioVersionData {
    const row = this.database.prepare("SELECT COALESCE(MAX(scenario_version), 0) AS version FROM scenario_versions WHERE case_id = ? AND scenario_id = ?").get(caseId, record.scenarioId) as { version: number } | undefined;
    const scenarioVersion = Number(row?.version ?? 0) + 1;
    const parsed = scenarioVersionDataSchema.parse({ ...record, scenarioVersion });
    this.database.prepare("INSERT INTO scenario_versions VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(caseId, parsed.scenarioId, parsed.scenarioVersion, stateVersion, parsed.originTurnId, parsed.constraintsHash, JSON.stringify(parsed), parsed.createdAt);
    return parsed;
  }

  public latestScenario(caseId: string, scenarioId: string): ScenarioVersionData | undefined {
    const row = this.database.prepare("SELECT record_json FROM scenario_versions WHERE case_id = ? AND scenario_id = ? ORDER BY scenario_version DESC LIMIT 1").get(caseId, scenarioId) as { record_json: string } | undefined;
    return row ? scenarioVersionDataSchema.parse(JSON.parse(row.record_json)) : undefined;
  }

  public scenarioFromTurn(caseId: string, scenarioId: string, originTurnId: string): { scenario: ScenarioVersionData; sourceStateVersion: number } | undefined {
    const row = this.database.prepare("SELECT record_json, state_version FROM scenario_versions WHERE case_id = ? AND scenario_id = ? AND origin_turn_id = ? ORDER BY scenario_version DESC LIMIT 1").get(caseId, scenarioId, originTurnId) as { record_json: string; state_version: number } | undefined;
    return row ? { scenario: scenarioVersionDataSchema.parse(JSON.parse(row.record_json)), sourceStateVersion: row.state_version } : undefined;
  }

  public listLatestScenarios(caseId: string): ScenarioVersionData[] {
    const rows = this.database.prepare(`SELECT sv.record_json FROM scenario_versions sv JOIN (SELECT scenario_id, MAX(scenario_version) version FROM scenario_versions WHERE case_id = ? GROUP BY scenario_id) latest ON latest.scenario_id = sv.scenario_id AND latest.version = sv.scenario_version WHERE sv.case_id = ? ORDER BY sv.scenario_id`).all(caseId, caseId) as Array<{ record_json: string }>;
    return rows.map(({ record_json }) => scenarioVersionDataSchema.parse(JSON.parse(record_json)));
  }

  public storePreview(preview: PreviewActionData, previewKey: string, tokenHash: string, createdAt: string): PreviewActionData {
    const existing = this.database.prepare("SELECT preview_json FROM action_previews WHERE case_id = ? AND preview_key = ?").get(preview.caseId, previewKey) as { preview_json: string } | undefined;
    if (existing) return previewActionDataSchema.parse(JSON.parse(existing.preview_json));
    this.database.prepare("INSERT INTO action_previews VALUES (?, ?, ?, ?, 'previewed', ?, NULL, ?, ?)").run(preview.actionId, preview.caseId, previewKey, tokenHash, JSON.stringify(preview), createdAt, createdAt);
    return preview;
  }

  public getPreview(actionId: string): StoredPreview | undefined {
    const row = this.database.prepare("SELECT preview_json, token_hash, status, preview_key, receipt_id FROM action_previews WHERE action_id = ?").get(actionId) as { preview_json: string; token_hash: string; status: StoredPreview["status"]; preview_key: string; receipt_id?: string } | undefined;
    return row ? { preview: previewActionDataSchema.parse(JSON.parse(row.preview_json)), tokenHash: row.token_hash, status: row.status, previewKey: row.preview_key, ...(row.receipt_id ? { receiptId: row.receipt_id } : {}) } : undefined;
  }

  public findCommit(idempotencyKey: string): CommitApprovedActionData | undefined {
    const row = this.database.prepare("SELECT result_json FROM action_commits WHERE idempotency_key = ?").get(idempotencyKey) as { result_json: string } | undefined;
    return row ? commitApprovedActionDataSchema.parse(JSON.parse(row.result_json)) : undefined;
  }

  public markApproved(actionId: string, at: string): void { this.database.prepare("UPDATE action_previews SET status = 'approved', updated_at = ? WHERE action_id = ? AND status = 'previewed'").run(at, actionId); }

  public markCommitted(actionId: string, idempotencyKey: string, result: CommitApprovedActionData): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const write = this.database.prepare("UPDATE action_previews SET status = 'committed', receipt_id = ?, updated_at = ? WHERE action_id = ? AND status IN ('previewed', 'approved')").run(result.receiptId, result.committedAt, actionId);
      if (write.changes !== 1) throw new WorkflowRepositoryError("CONFLICT", `Action ${actionId} is not committable.`);
      this.database.prepare("INSERT INTO action_commits VALUES (?, ?, ?, ?)").run(idempotencyKey, actionId, JSON.stringify(result), result.committedAt);
      this.database.exec("COMMIT");
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  public markRejected(actionId: string, at: string): void {
    const write = this.database.prepare("UPDATE action_previews SET status = 'rejected', updated_at = ? WHERE action_id = ? AND status = 'previewed'").run(at, actionId);
    if (write.changes !== 1) throw new WorkflowRepositoryError("CONFLICT", `Action ${actionId} is not rejectable.`);
  }

  public markExpired(actionId: string, at: string): void { this.database.prepare("UPDATE action_previews SET status = 'expired', updated_at = ? WHERE action_id = ? AND status IN ('previewed', 'approved')").run(at, actionId); }
  public markFailed(actionId: string, at: string): void { this.database.prepare("UPDATE action_previews SET status = 'failed', updated_at = ? WHERE action_id = ? AND status IN ('previewed', 'approved')").run(at, actionId); }

  public appendAudit(event: Omit<AuditEvent, "auditId">): AuditEvent {
    const parsed = auditEventSchema.parse({ ...event, auditId: randomUUID() });
    this.database.prepare("INSERT INTO workflow_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(parsed.auditId, parsed.caseId, parsed.actionId, parsed.event, parsed.actor, parsed.correlationId, parsed.timestamp, JSON.stringify(parsed.payload));
    return parsed;
  }

  public listAudit(caseId: string): AuditEvent[] {
    const rows = this.database.prepare("SELECT audit_id, case_id, action_id, event, actor, correlation_id, timestamp, payload_json FROM workflow_audit WHERE case_id = ? ORDER BY timestamp, rowid").all(caseId) as Array<Record<string, unknown>>;
    return rows.map((row) => auditEventSchema.parse({ auditId: row.audit_id, caseId: row.case_id, actionId: row.action_id, event: row.event, actor: row.actor, correlationId: row.correlation_id, timestamp: row.timestamp, payload: JSON.parse(String(row.payload_json)) }));
  }

  public saveArtifact(artifact: ExportDecisionBriefData, idempotencyKey: string): ExportDecisionBriefData {
    const existing = this.database.prepare("SELECT artifact_json FROM decision_artifacts WHERE case_id = ? AND idempotency_key = ?").get(artifact.caseId, idempotencyKey) as { artifact_json: string } | undefined;
    if (existing) return exportDecisionBriefDataSchema.parse({ ...JSON.parse(existing.artifact_json), replayed: true });
    this.database.prepare("INSERT INTO decision_artifacts VALUES (?, ?, ?, ?, ?)").run(artifact.artifactId, artifact.caseId, idempotencyKey, JSON.stringify(artifact), artifact.createdAt);
    return artifact;
  }
}
