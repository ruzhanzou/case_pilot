"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MindMapControls } from "@/components/mind-map-controls";
import styles from "./workspace-plan-tree.module.css";

type Zoom = number | "fit" | "global";
type Anchor = { x: number; y: number; left: number; top: number };
type Drag = Anchor & { pointer: number };
const clampZoom = (value: number) => Math.max(0.001, Math.min(1.8, value));

// Give the tree room on every side, even when it already fits. Compensate
// for the new margins before moving it so the first drag never jumps.
function allowPan(box: HTMLDivElement) {
  if (box.hasAttribute("data-free-pan")) return;
  const stage = box.firstElementChild!;
  const before = stage.getBoundingClientRect();
  box.setAttribute("data-free-pan", "");
  const after = stage.getBoundingClientRect();
  box.scrollBy(after.left - before.left, after.top - before.top);
}

function recenter(box: HTMLDivElement) {
  box.removeAttribute("data-free-pan");
  box.scrollTo(0, 0);
}

// A DOM tree retains its native focus order. Scale its drawing and scroll extent
// together, without reflowing the text or scaling the workspace controls.
export function PlanCanvas({ children, modulesOnly, onToggleModules, onExpandAll, onCollapseAll, empty, viewKey }: {
  children: ReactNode;
  modulesOnly: boolean;
  onToggleModules?: () => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  empty: boolean;
  viewKey: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, content: 0 });
  const [mode, setMode] = useState<Zoom>(1);
  const [overviewMode, setOverviewMode] = useState<Zoom>("global");
  const anchor = useRef<Anchor | null>(null);
  const pan = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const pinch = useRef<number | null>(null);
  const savedScroll = useRef({ left: 0, top: 0, free: false, restore: false });
  const currentMode = modulesOnly ? overviewMode : mode;
  const setZoom = modulesOnly ? setOverviewMode : setMode;
  const width = Math.min(modulesOnly ? 690 : Infinity, Math.max(1, size.width - (size.width > 520 ? 24 : 4)));
  const fit = Math.min((size.width - 4) / width, (size.height - 16) / Math.max(1, size.content));
  const scale = !size.content ? 1 : typeof currentMode === "number" ? currentMode
    : Math.max(currentMode === "fit" ? 0.35 : 0.001, Math.min(1, fit));

  useLayoutEffect(() => {
    const box = viewport.current!;
    const tree = sheet.current!;
    const controls = box.nextElementSibling;
    const section = box.closest("section")!;
    const area = box.closest(".principle-case-area") ?? section;
    const measure = () => {
      if (!box.clientWidth) return;
      const frame = document.fullscreenElement === section ? section : area;
      const bottom = Math.min(window.innerHeight, frame.getBoundingClientRect().bottom);
      const y = box.getBoundingClientRect().top + frame.scrollTop;
      const available = Math.max(200, Math.floor(bottom - y - (controls?.clientHeight ?? 0) - 14));
      const next = { width: box.clientWidth, height: available, content: tree.offsetHeight };
      setSize(old => old.width === next.width && old.height === next.height && old.content === next.content ? old : next);
    };
    const observer = new ResizeObserver(measure);
    for (const element of [section, area, box, tree, controls]) if (element) observer.observe(element);
    window.addEventListener("resize", measure);
    document.addEventListener("fullscreenchange", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      document.removeEventListener("fullscreenchange", measure);
    };
  }, []);

  useLayoutEffect(() => {
    recenter(viewport.current!);
  }, [modulesOnly, viewKey]);

  const zoomAt = (value: number, clientX?: number, clientY?: number) => {
    const next = clampZoom(value);
    if (next === scale) return;
    const box = viewport.current!;
    const frame = box.getBoundingClientRect();
    const content = sheet.current!.getBoundingClientRect();
    const x = clientX ?? frame.left + box.clientWidth / 2;
    const y = clientY ?? frame.top + box.clientHeight / 2;
    anchor.current = { x: (x - content.left) / scale, y: (y - content.top) / scale,
      left: x - frame.left, top: y - frame.top };
    setZoom(next);
  };
  useLayoutEffect(() => {
    const box = viewport.current!;
    // Wait for the full tree's scroll extent. Opening a specific module starts
    // at the top, while toggling back returns to the previous reading position.
    const scroll = savedScroll.current;
    if (!modulesOnly && scroll.restore && size.content === sheet.current!.offsetHeight) {
      if (scroll.free) box.setAttribute("data-free-pan", "");
      box.scrollTo(scroll.left, scroll.top);
      scroll.restore = false;
    }
    const target = anchor.current;
    anchor.current = null;
    if (!target) return;
    const content = sheet.current!.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    box.scrollBy(content.left - frame.left + target.x * scale - target.left,
      content.top - frame.top + target.y * scale - target.top);
  }, [modulesOnly, scale, size.content]);

  // Trackpad pinch is delivered as a Ctrl-wheel gesture in Chromium. Ordinary
  // wheel input still scrolls the canvas and never changes browser zoom.
  useLayoutEffect(() => {
    const box = viewport.current!;
    const wheel = (event: WheelEvent) => {
      if (empty) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? box.clientHeight : 1;
      if (event.ctrlKey || event.metaKey) {
        zoomAt(scale * Math.exp(-event.deltaY * unit * 0.008), event.clientX, event.clientY);
        return;
      }
      // The native wheel target was chosen before the margins existed.
      // Apply both axes to this canvas from the very first trackpad event.
      allowPan(box);
      if (event.shiftKey && !event.deltaX) box.scrollBy(event.deltaY * unit, 0);
      else box.scrollBy(event.deltaX * unit, event.deltaY * unit);
    };
    const touch = (event: TouchEvent) => {
      if (event.touches.length !== 2) {
        pinch.current = null;
        return;
      }
      const [a, b] = event.touches;
      const distance = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
      if (pinch.current && distance) {
        if (event.cancelable) event.preventDefault();
        zoomAt(scale * distance / pinch.current, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      }
      pinch.current = distance;
    };
    box.addEventListener("wheel", wheel, { passive: false });
    box.addEventListener("touchstart", touch, { passive: true });
    box.addEventListener("touchmove", touch, { passive: false });
    box.addEventListener("touchend", touch);
    box.addEventListener("touchcancel", touch);
    return () => {
      box.removeEventListener("wheel", wheel);
      box.removeEventListener("touchstart", touch);
      box.removeEventListener("touchmove", touch);
      box.removeEventListener("touchend", touch);
      box.removeEventListener("touchcancel", touch);
    };
  });

  const reset = (next: Zoom) => {
    anchor.current = null;
    setZoom(next);
    recenter(viewport.current!);
  };

  function endPan(event: React.PointerEvent<HTMLDivElement>) {
    if (pan.current?.pointer !== event.pointerId) return;
    pan.current = null;
    delete event.currentTarget.dataset.dragging;
  }

  return <>
    <div ref={viewport} className={styles.surface} style={{ height: size.height || 300 }}
      data-modules-only={modulesOnly} data-scale={scale}
      onKeyDown={event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        if (event.key === "0") reset(1);
        else if (event.key === "+" || event.key === "=") zoomAt(scale * 1.2);
        else if (event.key === "-") zoomAt(scale / 1.2);
        else return;
        event.preventDefault();
      }}
      onPointerDown={event => {
        pan.current = null;
        delete event.currentTarget.dataset.dragging;
        // A second finger hands control to pinch zoom.
        dragged.current = !event.isPrimary;
        if (empty || !event.isPrimary || event.button !== 0 ||
          (event.target as Element).closest("label, input, [data-focus]")) return;
        pan.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, left: 0, top: 0 };
      }}
      onPointerMove={event => {
        const drag = pan.current;
        if (!drag || drag.pointer !== event.pointerId || !(event.buttons & 1)) return;
        const box = event.currentTarget;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!dragged.current) {
          // Keep small hand movements as clicks on branches and cases.
          if (Math.hypot(dx, dy) < 5) return;
          allowPan(box);
          box.setPointerCapture(event.pointerId);
          box.dataset.dragging = "";
          drag.left = box.scrollLeft;
          drag.top = box.scrollTop;
          dragged.current = true;
        }
        box.scrollTo(drag.left - dx, drag.top - dy);
      }}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) endPan(event); }}
      onClickCapture={event => {
        if (!dragged.current || event.detail === 0) return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <div className={styles.stage} style={{ width: size.width ? Math.ceil(width * scale) : "100%", height: Math.ceil(size.content * scale) }}>
        <div ref={sheet} className={styles.sheet} style={{ width: size.width ? width : "100%", transform: `scale(${scale})` }}>
          {children}
        </div>
      </div>
    </div>
    <MindMapControls percent={scale < .01 ? "<1" : Math.round(scale * 100)}
      onZoomIn={() => zoomAt(scale * 1.2)} onZoomOut={() => zoomAt(scale / 1.2)}
      onFit={() => reset("fit")} onReset={() => reset(1)} onGlobalView={() => reset("global")}
      modulesOnly={modulesOnly} onToggleModules={onToggleModules && (() => {
        const box = viewport.current!;
        if (modulesOnly) savedScroll.current.restore = true;
        else {
          savedScroll.current = { left: box.scrollLeft, top: box.scrollTop,
            free: box.hasAttribute("data-free-pan"), restore: false };
          setOverviewMode("global");
        }
        onToggleModules();
      })}
      onExpandAll={!empty ? onExpandAll : undefined} onCollapseAll={!empty ? onCollapseAll : undefined} />
  </>;
}
