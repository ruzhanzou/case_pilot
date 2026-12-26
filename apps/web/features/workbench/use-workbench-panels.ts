"use client";

import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { updateWorkspaceState, type ConversationDto } from "@/lib/casepilot-api";
import { clampPanelWidth, defaultChatWidth, defaultInspectorWidth, panelWidthAfterMove } from "./panel-width";

export function useWorkbenchPanels(workspace: ConversationDto | null) {
  const [chatWidth, setChatWidth] = useState(defaultChatWidth);
  const [inspectorWidth, setInspectorWidth] = useState(defaultInspectorWidth);
  const cancelDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancelDrag.current?.(), [workspace?.id, workspace?.collection_id]);

  const restorePanelWidths = useCallback((result: ConversationDto) => {
    const savedChatWidth = Number(result.context.chat_width ?? defaultChatWidth);
    setChatWidth(savedChatWidth < 320 || savedChatWidth === 520 ? 400 : clampPanelWidth("chat", savedChatWidth));
    setInspectorWidth(
      clampPanelWidth("inspector", Number(result.context.inspector_width ?? defaultInspectorWidth)),
    );
  }, []);

  const persistPanelWidth = (
    panel: "chat" | "inspector",
    value: number,
  ) => {
    if (!workspace) return;
    void updateWorkspaceState(
      workspace.id,
      panel === "chat"
        ? { chat_width: value, expected_collection_id: workspace.collection_id }
        : { inspector_width: value, expected_collection_id: workspace.collection_id },
    ).catch(() => undefined);
  };

  const startPanelResize = (
    panel: "chat" | "inspector",
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    cancelDrag.current?.();
    const separator = event.currentTarget;
    const pointerId = event.pointerId;
    separator.setPointerCapture(pointerId);
    const startX = event.clientX;
    const startWidth = panel === "chat" ? chatWidth : inspectorWidth;
    let latestWidth = startWidth;
    let frameId: number | null = null;
    const renderPreview = () => {
      frameId = null;
      if (panel === "chat") setChatWidth(latestWidth);
      else setInspectorWidth(latestWidth);
    };
    const move = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return;
      latestWidth = panelWidthAfterMove(panel, startWidth, pointerEvent.clientX - startX);
      if (frameId === null) {
        frameId = window.requestAnimationFrame(renderPreview);
      }
    };
    const finish = (save: boolean) => {
      cancelDrag.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      if (separator.hasPointerCapture(pointerId)) {
        separator.releasePointerCapture(pointerId);
      }
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
        frameId = null;
      }
      separator.style.transform = "";
      document.documentElement.classList.remove("is-resizing-workbench");
      if (!save) return;
      if (panel === "chat") setChatWidth(latestWidth);
      else setInspectorWidth(latestWidth);
      persistPanelWidth(panel, latestWidth);
    };
    const stop = () => finish(true);
    cancelDrag.current = () => finish(false);
    document.documentElement.classList.add("is-resizing-workbench");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
    window.addEventListener("pointercancel", stop, { once: true });
    window.addEventListener("blur", stop, { once: true });
  };

  const resizeWithKeyboard = (
    panel: "chat" | "inspector",
    key: string,
  ) => {
    if (!["ArrowLeft", "ArrowRight"].includes(key)) return;
    const direction = key === "ArrowRight" ? 1 : -1;
    const current = panel === "chat" ? chatWidth : inspectorWidth;
    const next = panelWidthAfterMove(panel, current, direction * 16);
    if (panel === "chat") setChatWidth(next);
    else setInspectorWidth(next);
    persistPanelWidth(panel, next);
  };

  const resetPanelWidth = (panel: "chat" | "inspector") => {
    const defaultWidth = panel === "chat" ? defaultChatWidth : defaultInspectorWidth;
    if (panel === "chat") setChatWidth(defaultWidth);
    else setInspectorWidth(defaultWidth);
    persistPanelWidth(panel, defaultWidth);
  };

  return { chatWidth, inspectorWidth, restorePanelWidths, startPanelResize, resizeWithKeyboard, resetPanelWidth };
}
