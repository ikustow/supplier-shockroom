import { readFileSync } from "node:fs";

export type WidgetSurface = "inline-incident" | "decision-canvas" | "approval-card";

export const INCIDENT_CARD_URI = "ui://supplier-shockroom/incident-card-v2.html";
export const DECISION_CANVAS_URI = "ui://supplier-shockroom/decision-canvas-v1.html";

export function readWidgetHtml(surface: Extract<WidgetSurface, "inline-incident" | "decision-canvas">): string {
  const file = surface === "inline-incident" ? "incident-card.html" : "decision-canvas.html";
  return readFileSync(new URL(file, import.meta.url), "utf8");
}
