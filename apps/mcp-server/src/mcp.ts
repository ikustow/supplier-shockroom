import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import {
  decisionCanvasDataSchema,
  disruptionEventDataSchema,
  evidenceDataSchema,
  getDisruptionEventInputSchema,
  getEvidenceInputSchema,
  getSupplyContextInputSchema,
  impactDataSchema,
  renderIncidentCardInputSchema,
  renderDecisionCanvasInputSchema,
  saveCaseStateDataSchema,
  saveCaseStateInputSchema,
  supplyContextDataSchema,
  toolEnvelopeOutputShape,
  traceImpactInputSchema,
  draftScenarioInputSchema, draftScenarioDataSchema,
  simulateMitigationInputSchema, simulateMitigationDataSchema,
  compareScenariosInputSchema, compareScenariosDataSchema,
  previewActionInputSchema, previewActionDataSchema,
  commitApprovedActionInputSchema, commitApprovedActionDataSchema,
  rejectActionInputSchema, rejectActionDataSchema,
  renderApprovalCardInputSchema,
  exportDecisionBriefInputSchema, exportDecisionBriefDataSchema,
} from "@supplier-shockroom/contracts";
import { APPROVAL_CARD_URI, DECISION_CANVAS_URI, readWidgetHtml } from "@supplier-shockroom/widget";
import type { ToolEnvelope } from "@supplier-shockroom/contracts";
import { assistantInstructions } from "./assistant-instructions.js";
import { INCIDENT_CARD_URI, incidentCardHtml } from "./incident-card.js";
import { SupplierShockroomService } from "./service.js";

const readAnnotations = { readOnlyHint: true, openWorldHint: false, destructiveHint: false, idempotentHint: true } as const;
const stateAnnotations = { readOnlyHint: false, openWorldHint: false, destructiveHint: false, idempotentHint: true } as const;
const commitAnnotations = { readOnlyHint: false, openWorldHint: true, destructiveHint: true, idempotentHint: true } as const;

function asStructuredContent(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

function toolResult<T>(envelope: ToolEnvelope<T>, successMessage: string): CallToolResult {
  if (envelope.ok) return { structuredContent: asStructuredContent(envelope), content: [{ type: "text", text: successMessage }] };
  return { isError: true, structuredContent: asStructuredContent(envelope), content: [{ type: "text", text: `${envelope.error.code}: ${envelope.error.message} Correlation ID: ${envelope.error.correlationId}` }] };
}

export function createMcpServer(service: SupplierShockroomService): McpServer {
  const server = new McpServer(
    { name: "supplier-shockroom", version: "0.4.0" },
    { instructions: assistantInstructions },
  );

  server.registerTool(
    "get_disruption_event",
    {
      title: "Get disruption event",
      description: "Use this when a user mentions a supplier disruption, incident ID, delayed part, PO, or pasted supplier email and you need the authoritative event, conflicts, and first impact summary.",
      inputSchema: getDisruptionEventInputSchema,
      outputSchema: toolEnvelopeOutputShape(disruptionEventDataSchema),
      annotations: readAnnotations,
      _meta: { "openai/toolInvocation/invoking": "Resolving disruption…", "openai/toolInvocation/invoked": "Disruption resolved" },
    },
    async (input) => toolResult(service.getDisruptionEvent(input), "Resolved the disruption with source conflicts and bounded impact metrics."),
  );

  server.registerTool(
    "get_supply_context",
    {
      title: "Get bounded supply context",
      description: "Use this when an existing case needs a minimal scoped set of BOM, inventory, reservation, purchase-order, or customer-order facts.",
      inputSchema: getSupplyContextInputSchema,
      outputSchema: toolEnvelopeOutputShape(supplyContextDataSchema),
      annotations: readAnnotations,
      _meta: { "openai/toolInvocation/invoking": "Loading supply context…", "openai/toolInvocation/invoked": "Supply context ready" },
    },
    async (input) => toolResult(service.getSupplyContext(input), "Returned only the requested supply-context sections."),
  );

  server.registerTool(
    "trace_impact",
    {
      title: "Trace disruption impact",
      description: "Use this when you need a deterministic dependency path and bounded supplier-to-order graph for the active case.",
      inputSchema: traceImpactInputSchema,
      outputSchema: toolEnvelopeOutputShape(impactDataSchema),
      annotations: readAnnotations,
      _meta: { "openai/toolInvocation/invoking": "Tracing impact…", "openai/toolInvocation/invoked": "Impact traced" },
    },
    async (input) => toolResult(service.traceImpact(input), "Calculated a bounded dependency slice and summary."),
  );

  server.registerTool(
    "get_evidence",
    {
      title: "Get evidence",
      description: "Use this when a user asks why, requests a source, or needs timestamps, confidence, and conflicts for selected claims or source IDs.",
      inputSchema: getEvidenceInputSchema,
      outputSchema: toolEnvelopeOutputShape(evidenceDataSchema),
      annotations: readAnnotations,
      _meta: { "openai/toolInvocation/invoking": "Loading evidence…", "openai/toolInvocation/invoked": "Evidence ready" },
    },
    async (input) => toolResult(service.getEvidence(input), "Returned evidence with timestamps, confidence, and conflicts."),
  );

  server.registerTool(
    "save_case_state",
    {
      title: "Save case state",
      description: "Use this when the user explicitly changes the case goal, constraints, graph selection, scenarios, evidence selection, or approval state and you have the current state version.",
      inputSchema: saveCaseStateInputSchema,
      outputSchema: toolEnvelopeOutputShape(saveCaseStateDataSchema),
      annotations: stateAnnotations,
      _meta: { "openai/toolInvocation/invoking": "Saving case state…", "openai/toolInvocation/invoked": "Case state saved" },
    },
    async (input) => toolResult(service.saveCaseState(input), "Saved the explicit partial state update without replacing unrelated fields."),
  );

  server.registerTool("draft_scenario", { title: "Draft mitigation scenario", description: "Translate one explicit natural-language recovery idea into a validated ScenarioSpec under the current conversation constraints. Ask for clarification when the mechanism is ambiguous.", inputSchema: draftScenarioInputSchema, outputSchema: toolEnvelopeOutputShape(draftScenarioDataSchema), annotations: readAnnotations }, async (input) => toolResult(service.draftScenario(input), "Drafted a scenario against the current constraints."));
  server.registerTool("simulate_mitigation", { title: "Simulate mitigation", description: "Compute and persist one explicit mitigation scenario, including constraint checks, provenance, and optional lead-time sensitivity. This does not execute a business action.", inputSchema: simulateMitigationInputSchema, outputSchema: toolEnvelopeOutputShape(simulateMitigationDataSchema), annotations: stateAnnotations }, async (input) => toolResult(service.simulateMitigation(input), "Simulated and versioned the mitigation scenario."));
  server.registerTool("compare_scenarios", { title: "Compare mitigation scenarios", description: "Compare two to five current scenario versions on the same spend, risk, margin, feasibility, assumptions, and sensitivity basis.", inputSchema: compareScenariosInputSchema, outputSchema: toolEnvelopeOutputShape(compareScenariosDataSchema), annotations: readAnnotations }, async (input) => toolResult(service.compareScenarios(input), "Compared the requested scenarios using current conversation constraints."));
  server.registerTool("preview_action", { title: "Preview one business action", description: "Create a non-executing, exact proposed diff for one action. Always preview before requesting approval; a preview does not mutate business data.", inputSchema: previewActionInputSchema, outputSchema: toolEnvelopeOutputShape(previewActionDataSchema), annotations: readAnnotations }, async (input) => toolResult(service.previewAction(input), "Prepared one exact action preview; no business change was applied."));
  registerAppTool(server, "commit_approved_action", { title: "Commit approved action", description: "Commit exactly one previously previewed action only after the user confirms the current diff. Never call from inferred intent or combine multiple side effects.", inputSchema: commitApprovedActionInputSchema, outputSchema: toolEnvelopeOutputShape(commitApprovedActionDataSchema), annotations: commitAnnotations, _meta: { ui: { visibility: ["model", "app"] }, "openai/toolInvocation/invoking": "Applying approved action…", "openai/toolInvocation/invoked": "Approved action applied" } }, async (input) => toolResult(service.commitApprovedAction(input), "Committed the exact approved action and recorded its receipt."));
  registerAppTool(server, "reject_action", { title: "Reject action preview", description: "Reject one current action preview without applying its proposed business change.", inputSchema: rejectActionInputSchema, outputSchema: toolEnvelopeOutputShape(rejectActionDataSchema), annotations: stateAnnotations, _meta: { ui: { visibility: ["model", "app"] } } }, async (input) => toolResult(service.rejectAction(input), "Rejected the action preview without applying its diff."));
  server.registerTool("export_decision_brief", { title: "Export decision brief", description: "Create a versioned operations brief, executive brief, or customer-risk memo from the agreed CaseState, chosen scenario, evidence, committed actions, and open risks.", inputSchema: exportDecisionBriefInputSchema, outputSchema: toolEnvelopeOutputShape(exportDecisionBriefDataSchema), annotations: stateAnnotations }, async (input) => toolResult(service.exportDecisionBrief(input), "Created the decision artifact from the agreed case state."));

  registerAppResource(
    server,
    "Supplier Shockroom incident card",
    INCIDENT_CARD_URI,
    {
      description: "Compact grounded summary for the active supplier disruption.",
      _meta: {
        ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
        "openai/widgetDescription": "Shows the resolved disruption, ETA conflict, four key impact metrics, one uncertainty, and two conversation follow-ups.",
      },
    },
    async () => ({
      contents: [{
        uri: INCIDENT_CARD_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: incidentCardHtml,
        _meta: {
          ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
          "openai/widgetDescription": "Shows the resolved disruption, ETA conflict, four key impact metrics, one uncertainty, and two conversation follow-ups.",
        },
      }],
    }),
  );

  registerAppResource(server, "Supplier Shockroom approval card", APPROVAL_CARD_URI, { description: "Exact diff and controls for approving, editing, or rejecting one side effect.", _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } }, "openai/widgetDescription": "Shows one approval-bound action, its exact before/after diff, cost, risks, expiry, and approve/edit/reject controls." } }, async () => ({ contents: [{ uri: APPROVAL_CARD_URI, mimeType: RESOURCE_MIME_TYPE, text: readWidgetHtml("approval-card"), _meta: { ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } }, "openai/widgetDescription": "Shows one approval-bound action, its exact before/after diff, cost, risks, expiry, and approve/edit/reject controls." } }] }));

  registerAppResource(
    server,
    "Supplier Shockroom decision canvas",
    DECISION_CANVAS_URI,
    {
      description: "Responsive dependency and evidence canvas for the active case.",
      _meta: {
        ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } },
        "openai/widgetDescription": "Shows the current decision brief, bounded dependency slice, risk labels, selected path, and evidence. Selection is synchronized with CaseState and the conversation.",
      },
    },
    async () => ({ contents: [{ uri: DECISION_CANVAS_URI, mimeType: RESOURCE_MIME_TYPE, text: readWidgetHtml("decision-canvas"), _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } }, "openai/widgetDescription": "Shows the current decision brief, bounded dependency slice, risk labels, selected path, and evidence. Selection is synchronized with CaseState and the conversation." } }] }),
  );

  registerAppTool(
    server,
    "render_incident_card",
    {
      title: "Show incident card",
      description: "Use this after get_disruption_event when a compact inline visual summary will help the user choose between inspecting the dependency chain and setting priorities.",
      inputSchema: renderIncidentCardInputSchema,
      outputSchema: toolEnvelopeOutputShape(disruptionEventDataSchema),
      annotations: readAnnotations,
      _meta: {
        ui: { resourceUri: INCIDENT_CARD_URI, visibility: ["model"] },
        "openai/outputTemplate": INCIDENT_CARD_URI,
        "openai/toolInvocation/invoking": "Preparing incident card…",
        "openai/toolInvocation/invoked": "Incident card ready",
      },
    },
    async (input) => toolResult(service.renderIncidentCard(input), "Rendered the current incident summary."),
  );

  registerAppTool(server, "render_approval_card", { title: "Show action approval", description: "Use immediately after preview_action to show the exact one-action diff and let the user approve, request an edit, or reject it.", inputSchema: renderApprovalCardInputSchema, outputSchema: toolEnvelopeOutputShape(previewActionDataSchema), annotations: readAnnotations, _meta: { ui: { resourceUri: APPROVAL_CARD_URI, visibility: ["model"] }, "openai/outputTemplate": APPROVAL_CARD_URI, "openai/toolInvocation/invoking": "Preparing approval preview…", "openai/toolInvocation/invoked": "Approval preview ready" } }, async (input) => toolResult(service.renderApprovalCard(input), "Rendered the exact action preview for a separate approval decision."));

  registerAppTool(
    server,
    "render_decision_canvas",
    {
      title: "Show decision canvas",
      description: "Use this after trace_impact when the user wants to inspect the active dependency path, select a node, or verify evidence in an interactive fullscreen-capable canvas.",
      inputSchema: renderDecisionCanvasInputSchema,
      outputSchema: toolEnvelopeOutputShape(decisionCanvasDataSchema),
      annotations: readAnnotations,
      _meta: {
        ui: { resourceUri: DECISION_CANVAS_URI, visibility: ["model", "app"] },
        "openai/outputTemplate": DECISION_CANVAS_URI,
        "openai/toolInvocation/invoking": "Preparing decision canvas…",
        "openai/toolInvocation/invoked": "Decision canvas ready",
      },
    },
    async (input) => toolResult(service.renderDecisionCanvas(input), "Rendered the current decision brief, active dependency slice, and grounded evidence."),
  );

  return server;
}
