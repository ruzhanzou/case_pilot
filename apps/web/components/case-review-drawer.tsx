"use client";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Streamdown } from "streamdown";
import { CaseAutomationDetails, CaseAutomationIcon } from "@/components/case-automation";
import { caseAutomationStatus } from "@/lib/case-automation";
import type { AgentTestCaseDraft, TestCaseDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { caseArrowDirection, type useTaskCaseNavigation } from "@/lib/use-case-navigation";
import styles from "./case-review-drawer.module.css";

type Review = ReturnType<typeof useTaskCaseNavigation>;
type Controls = Pick<Review, "index" | "count" | "move" | "close">;
type ReviewSplit = { area: HTMLElement; available: number };
const reviewWidthKey = "casepilot.review-width.v1";
const minDetailWidth = 360;
const minListWidth = 350;

function ReviewDivider({ area, available }: ReviewSplit) {
  const { pick } = useI18n();
  const drag = useRef<{ x: number; width: number; latest: number } | null>(null);
  const [preferred, setPreferred] = useState(() => {
    try {
      const value = Number(localStorage.getItem(reviewWidthKey));
      return Number.isFinite(value) && value >= minDetailWidth ? value : null;
    } catch { return null; }
  });
  const max = Math.min(720, available - minListWidth);
  const clamp = (width: number) => Math.max(minDetailWidth, Math.min(max, Math.round(width)));
  const width = clamp(preferred ?? Math.min(480, available * 0.42));
  const save = (value: number | null) => {
    setPreferred(value);
    try {
      if (value === null) localStorage.removeItem(reviewWidthKey);
      else localStorage.setItem(reviewWidthKey, String(value));
    } catch { /* The divider still works when browser storage is unavailable. */ }
  };
  useLayoutEffect(() => {
    area.style.setProperty("--review-width", `${width}px`);
    return () => { area.style.removeProperty("--review-width"); };
  }, [area, width]);

  return <div className="case-review-divider" role="separator" tabIndex={0}
    aria-label={pick("Resize case details", "调整用例详情宽度")} aria-orientation="vertical"
    aria-valuemin={minDetailWidth} aria-valuemax={max} aria-valuenow={width}
    title={pick("Drag to resize, double-click to reset", "拖动调整宽度，双击恢复默认")}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, width, latest: width };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
        start.latest = clamp(start.width + start.x - event.clientX);
        setPreferred(start.latest);
      }
    }}
    onLostPointerCapture={() => {
      if (drag.current && drag.current.width !== drag.current.latest) save(drag.current.latest);
      drag.current = null;
    }}
    onDoubleClick={() => save(null)}
    onKeyDown={event => {
      const sizes: Record<string, number | null> = {
        ArrowLeft: clamp(width + 16), ArrowRight: clamp(width - 16), Home: minDetailWidth, End: max, Enter: null,
      };
      if (!Object.hasOwn(sizes, event.key)) return;
      event.preventDefault();
      save(sizes[event.key]);
    }} />;
}

export function CaseDrawerControls({ index, count, move, close }: Controls) {
  const { pick } = useI18n();
  const prev = pick("Previous case", "上一条用例");
  const next = pick("Next case", "下一条用例");
  const exit = pick("Close case details", "关闭用例详情");
  return <div className="case-drawer-controls">
    <span aria-live="polite">{index >= 0 ? index + 1 : "–"} / {count}</span>
    <button type="button" aria-label={prev} title={prev + " (↑)"} aria-keyshortcuts="ArrowUp"
      disabled={index <= 0} onClick={() => move(-1)}><ChevronUp size={17} /></button>
    <button type="button" aria-label={next} title={next + " (↓)"} aria-keyshortcuts="ArrowDown"
      disabled={!count || index >= count - 1} onClick={() => move(1)}><ChevronDown size={17} /></button>
    <button type="button" aria-label={exit} title={exit + " (Esc)"} aria-keyshortcuts="Escape"
      onClick={close}><X size={18} /></button>
  </div>;
}

export function CaseReviewDrawer({ navigation, label, title, children, actions, dockOnWideScreen }: {
  navigation: Controls;
  label: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  dockOnWideScreen?: boolean;
}) {
  const { pick } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState<ReviewSplit | null>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const task = dockOnWideScreen && dialog.closest(".case-task-workspace");
    const area = task && task.closest<HTMLElement>(".principle-case-area");
    const canvas = area && area.closest<HTMLElement>(".principle-canvas");
    if (!task || !area || !canvas) {
      dialog.showModal();
      return () => dialog.close();
    }
    // Use the unsplit width. Measuring the narrowed list would keep toggling modes.
    const sync = () => {
      if (!task.getClientRects().length) {
        dialog.close();
        return;
      }
      const modal = canvas.clientWidth < 740;
      const opening = !dialog.open || dialog.matches(":modal") !== modal;
      if (opening) {
        dialog.close();
        if (modal) dialog.showModal();
        else dialog.show();
      }
      if (modal) setSplit(null);
      else {
        const available = canvas.clientWidth;
        setSplit(current => current?.available === available ? current : { area, available });
        // Both panes share one width. The toolbar determines their vertical bounds.
        const bounds = area.getBoundingClientRect();
        dialog.style.setProperty("--review-top", `${bounds.top}px`);
        dialog.style.setProperty("--review-height", `${bounds.height}px`);
        if (opening) dialog.closest("details")?.querySelector("summary")?.scrollIntoView({ block: "nearest" });
      }
      if (opening) content.current?.focus({ preventScroll: true });
    };
    sync();
    // Docking changes the observed task width. Update after resize delivery.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    });
    observer.observe(canvas);
    observer.observe(area);
    observer.observe(task);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); dialog.close(); };
  }, [dockOnWideScreen]);
  useLayoutEffect(() => {
    content.current?.scrollTo({ top: 0 });
    content.current?.focus({ preventScroll: true });
  }, [navigation.index]);

  return <dialog ref={ref} className="case-review-drawer" aria-label={pick("Case details", "用例详情")}
    onCancel={event => { event.preventDefault(); navigation.close(); }}
    onClick={event => { if (event.target === event.currentTarget) navigation.close(); }}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.currentTarget.matches(":modal")) {
        event.preventDefault();
        navigation.close();
        return;
      }
      const direction = caseArrowDirection(event.nativeEvent);
      if (!direction) return;
      event.preventDefault();
      navigation.move(direction);
    }}>
    {split && <ReviewDivider {...split} />}
    <div className="case-drawer-panel">
      <header className="case-drawer-bar">
        <strong title={label}>{label}</strong>
        <CaseDrawerControls {...navigation} />
      </header>
      <div ref={content} className="case-drawer-body" tabIndex={-1} aria-label={title}>
        <h2 className="case-drawer-heading">{title}</h2>
        {children}
      </div>
      {actions && <footer className="case-drawer-actions">{actions}</footer>}
    </div>
  </dialog>;
}

export function ReviewDisclosure({ review, id, summary, children }: {
  review: Review;
  id: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  const opened = review.active === id;
  return <details open={opened} onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open && !opened) review.open(id);
    if (event.target === event.currentTarget && !event.currentTarget.open && opened) review.dismiss();
  }}>
    <summary data-review-item={id} aria-haspopup="dialog">{summary}</summary>
    {opened && children}
  </details>;
}

function CaseStepList({ field, steps }: {
  field: "action" | "expected";
  steps: AgentTestCaseDraft["steps"];
}) {
  const { pick } = useI18n();
  const validation = field === "expected";
  const title = validation ? pick("Validation", "预期结果") : pick("Procedure", "操作步骤");
  // Storage pads the shorter list. A checkpoint can cover several actions.
  const entries = steps?.map(step => step[field]).filter(value => value?.trim()) ?? [];
  return <section className={styles.steps} data-field={field} aria-label={title}>
    <h3>{title}</h3>
    {entries.length ? <ol>{entries.map((value, i) => <li key={i}>
      <span aria-hidden="true">{i + 1}</span>
      <Streamdown>{value}</Streamdown>
    </li>)}</ol> : <p className={styles.empty}>{validation
      ? pick("No validation recorded.", "暂无预期结果。")
      : pick("No steps recorded.", "暂无操作步骤。")}</p>}
  </section>;
}

export function ReviewCaseContent({ item, badge }: { item: TestCaseDto | AgentTestCaseDraft; badge?: ReactNode }) {
  const { pick } = useI18n();
  const savedCase = "case_key" in item ? item : null;
  const bindingCount = savedCase?.automation_cases?.length ?? 0;
  return <div className="case-drawer-readout">
    <div className="case-drawer-meta">
      {item.priority && <span className={`priority-badge priority-badge--${item.priority.toLowerCase()}`}>{item.priority}</span>}
      {badge}
      {savedCase && caseAutomationStatus(savedCase) && <span className="automation-badge">
        <CaseAutomationIcon />
        {bindingCount
          ? pick(`${bindingCount} linked ${bindingCount === 1 ? "script" : "scripts"}`, `已绑定 ${bindingCount} 个脚本`)
          : pick("Automated", "自动化用例")}
      </span>}
      {[item.module, item.case_type].filter(Boolean).join(" · ")}
    </div>
    {"description" in item && item.description && <section>
      <h3>{pick("Case description", "用例描述")}</h3>
      <p className="case-detail__description">{item.description}</p>
    </section>}
    {!!item.preconditions?.length && <section className="case-drawer-preconditions">
      <h3>{pick("Preconditions", "前置条件")}</h3>
      {item.preconditions.length === 1 ? item.preconditions[0] :
        <ul>{item.preconditions.map((value, i) => <li key={i}>{value}</li>)}</ul>}
    </section>}
    <CaseStepList field="action" steps={item.steps} />
    <CaseStepList field="expected" steps={item.steps} />
    {!!item.tags?.length && <div className="case-drawer-tags">{pick("Tags", "标签")}　{item.tags.join(" · ")}</div>}
    {savedCase && <CaseAutomationDetails item={savedCase} />}
  </div>;
}
