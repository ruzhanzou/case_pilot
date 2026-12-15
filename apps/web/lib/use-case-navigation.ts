"use client";

import { useEffect, useEffectEvent, useId, useState } from "react";

type Direction = -1 | 1;

export function adjacentIndex(length: number, current: number, direction: Direction, start = 0) {
  return current < 0 ? start : Math.max(0, Math.min(length - 1, current + direction));
}

/** Keep native arrow behavior for editing, scrolling long diffs, and other keyboard widgets. */
export function caseArrowDirection(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey ||
    event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
  const target = event.target instanceof HTMLElement ? event.target : document.body;
  if (target.isContentEditable || target.closest(
    'input:not(.case-review-drawer input[type="checkbox"]), textarea, select, pre[tabindex], [role="combobox"], [role="listbox"], [role="menu"], [role="slider"], [role="separator"]',
  )) return;
  return event.key === "ArrowDown" ? 1 : -1;
}

export function useCaseNavigation(enabled: boolean, move: (direction: Direction, target: HTMLElement) => boolean) {
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const direction = caseArrowDirection(event);
    if (!direction || document.querySelector('[aria-modal="true"], dialog[open], [role="menu"]')) return;
    if (move(direction, event.target instanceof HTMLElement ? event.target : document.body)) event.preventDefault();
  });
  useEffect(() => {
    if (!enabled) return;
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [enabled]);
}

/** The active detail is independent of batch selection. Keep the originating page in sync. */
export function useTaskCaseNavigation(ids: string[], onNavigate?: (index: number) => void) {
  const listId = useId();
  const [active, setActive] = useState<string | null>(null);
  const index = active === null ? -1 : ids.indexOf(active);
  if (active !== null && index === -1) setActive(null);

  const open = (id: string) => {
    const next = ids.indexOf(id);
    if (next < 0) return;
    onNavigate?.(next);
    setActive(id);
  };
  const move = (direction: Direction) => {
    const next = adjacentIndex(ids.length, index, direction);
    if (next !== index && ids[next]) open(ids[next]);
  };
  const close = () => {
    setActive(null);
    requestAnimationFrame(() => {
      const rows = document.getElementById(listId)?.querySelectorAll<HTMLElement>("[data-review-item]");
      const row = Array.from(rows ?? []).find(item => item.dataset.reviewItem === active);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  };
  useCaseNavigation(ids.length > 0, (direction, target) => {
    const root = document.getElementById(listId);
    if (!root?.getClientRects().length || (target !== document.body && !root.contains(target)
      && target !== root.closest(".case-task-detail"))) return false;
    const first = root.querySelector<HTMLElement>("[data-review-item]")?.dataset.reviewItem;
    if (!first) return false;
    const current = target.closest<HTMLElement>("[data-review-item]")?.dataset.reviewItem;
    open(current ? ids[adjacentIndex(ids.length, ids.indexOf(current), direction)] : first);
    return true;
  });

  return { listId, active, open, dismiss: () => setActive(null), index, count: ids.length, move, close };
}
