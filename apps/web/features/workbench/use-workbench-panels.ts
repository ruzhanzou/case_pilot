"use client";

import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { updateWorkspaceState, type ConversationDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { clampPanelWidth, defaultChatWidth, defaultInspectorWidth, panelWidthAfterMove, panelWidthLimits } from "./panel-width";
import type { WorkspaceWriter } from "./workspace-types";

export function useWorkbenchPanels({
  workspace, refreshNavigation, setError,
}: Pick<WorkspaceWriter, "workspace" | "refreshNavigation" | "setError">) {
  const { pick } = useI18n();
  const saveRevision = useRef({ chat: 0, inspector: 0 });
  const [chatWidth, setChatWidth] = useState(defaultChatWidth);
  const [inspectorWidth, setInspectorWidth] = useState(defaultInspectorWidth);
  const cancelDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancelDrag.current?.(), [workspace?.id, workspace?.collection_id]);

  const restorePanelWidths = useCallback((result: ConversationDto) => {
    const savedChatWidth = Number(result.context.chat_width ?? defaultChatWidth);
    setChatWidth(savedChatWidth < panelWidthLimits.chat.min ? 400 : clampPanelWidth("chat", savedChatWidth));
    setInspectorWidth(
      clampPanelWidth("inspector", Number(result.context.inspector_width ?? defaultInspectorWidth)),
    );
  }, []);

  const persistPanelWidth = (
    panel: "chat" | "inspector",
    value: number,
  ) => {
    if (!workspace) return;
    const navigation = refreshNavigation.current;
    const revision = ++saveRevision.current[panel];
    void updateWorkspaceState(
      workspace.id,
      panel === "chat"
        ? { chat_width: value, expected_collection_id: workspace.collection_id }
        : { inspector_width: value, expected_collection_id: workspace.collection_id },
    ).catch(() => {
      if (navigation.active && navigation === refreshNavigation.current && saveRevision.current[panel] === revision) {
        setError(pick("Panel width could not be saved. Resize to retry.", "面板宽度未能保存，请重新调整。"));
      }
    });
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
