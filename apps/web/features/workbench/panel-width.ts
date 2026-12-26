export type WorkbenchPanel = "chat" | "inspector";
export const defaultChatWidth = 360;
export const defaultInspectorWidth = 300;

export function clampPanelWidth(panel: WorkbenchPanel, value: number): number {
  if (!Number.isFinite(value)) return panel === "chat" ? defaultChatWidth : defaultInspectorWidth;
  const [minimum, maximum] = panel === "chat" ? [320, 720] : [280, 480];
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

export function panelWidthAfterMove(panel: WorkbenchPanel, current: number, delta: number) {
  return clampPanelWidth(panel, current + (panel === "chat" ? delta : -delta));
}
