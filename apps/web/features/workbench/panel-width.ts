export type WorkbenchPanel = "chat" | "inspector";
export const defaultChatWidth = 360;
export const defaultInspectorWidth = 300;
export const panelWidthLimits = {
  chat: { min: 320, max: 720 },
  inspector: { min: 280, max: 480 },
} as const;

export function clampPanelWidth(panel: WorkbenchPanel, value: number): number {
  if (!Number.isFinite(value)) return panel === "chat" ? defaultChatWidth : defaultInspectorWidth;
  const { min, max } = panelWidthLimits[panel];
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function panelWidthAfterMove(panel: WorkbenchPanel, current: number, delta: number) {
  return clampPanelWidth(panel, current + (panel === "chat" ? delta : -delta));
}
