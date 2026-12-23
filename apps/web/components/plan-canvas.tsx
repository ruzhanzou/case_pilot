"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MindMapControls } from "@/components/mind-map-controls";
import styles from "./workspace-plan-tree.module.css";

type Zoom = number | "fit" | "global";
type Anchor = { x: number; y: number; left: number; top: number };
const clampZoom = (value: number) => Math.max(0.001, Math.min(1.8, value));

// A DOM tree retains its native focus order. Scale its drawing and scroll extent
// together, without reflowing the text or scaling the workspace controls.
export function PlanCanvas({ children, modulesOnly, onToggleModules, onExpandAll, onCollapseAll, empty }: {
  children: ReactNode;
  modulesOnly: boolean;
  onToggleModules?: () => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  empty: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, content: 0 });
  const [mode, setMode] = useState<Zoom>(1);
  const [overviewMode, setOverviewMode] = useState<Zoom>("global");
  const anchor = useRef<Anchor | null>(null);
  const pan = useRef<Anchor | null>(null);
  const pinch = useRef<number | null>(null);
  const savedScroll = useRef({ left: 0, top: 0, restore: false });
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
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomAt(scale * Math.exp(-event.deltaY * 0.008), event.clientX, event.clientY);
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
    viewport.current?.scrollTo(0, 0);
  };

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
        const box = event.currentTarget;
        if (event.pointerType !== "mouse" || event.button !== 0 ||
          (event.target as Element).closest("[data-card]") ||
          (box.scrollWidth <= box.clientWidth && box.scrollHeight <= box.clientHeight)) return;
        pan.current = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
        box.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={event => {
        if (!pan.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const { x, y, left, top } = pan.current;
        event.currentTarget.scrollTo(left + x - event.clientX, top + y - event.clientY);
      }}
      onLostPointerCapture={() => { pan.current = null; }}>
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
          savedScroll.current = { left: box.scrollLeft, top: box.scrollTop, restore: false };
          setOverviewMode("global");
        }
        box.scrollTo(0, 0);
        onToggleModules();
      })}
      onExpandAll={!empty ? onExpandAll : undefined} onCollapseAll={!empty ? onCollapseAll : undefined} />
  </>;
}
