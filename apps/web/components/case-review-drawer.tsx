"use client";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Streamdown } from "streamdown";
import { CaseAutomationDetails, CaseAutomationIcon } from "@/components/case-automation";
import { caseAutomationStatus } from "@/lib/case-automation";
import type { AgentTestCaseDraft, TestCaseDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { caseArrowDirection, type useTaskCaseNavigation } from "@/lib/use-case-navigation";

type Review = ReturnType<typeof useTaskCaseNavigation>;
type Controls = Pick<Review, "index" | "count" | "move" | "close">;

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
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const task = dockOnWideScreen && dialog.closest(".case-task-workspace");
    const canvas = task && task.closest<HTMLElement>(".principle-canvas");
    if (!task || !canvas) {
      dialog.showModal();
      return () => dialog.close();
    }
    // The user can resize the conversation independently of the viewport.
    const sync = () => {
      if (!task.getClientRects().length) {
        dialog.close();
        return;
      }
      const modal = canvas.clientWidth < 1000;
      if (modal) dialog.style.removeProperty("top");
      else dialog.style.top = `${canvas.getBoundingClientRect().top + 10}px`;
      if (dialog.open && dialog.matches(":modal") === modal) return;
      dialog.close();
      if (modal) dialog.showModal();
      else dialog.show();
      content.current?.focus({ preventScroll: true });
    };
    sync();
    // Docking changes the observed task width. Update after resize delivery.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    });
    observer.observe(canvas);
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

export function ReviewCaseContent({ item }: { item: TestCaseDto | AgentTestCaseDraft }) {
  const { pick } = useI18n();
  const savedCase = "case_key" in item ? item : null;
  const bindingCount = savedCase?.automation_cases?.length ?? 0;
  return <div className="case-drawer-readout">
    <div className="case-drawer-meta">
      {item.priority && <span className={`priority-badge priority-badge--${item.priority.toLowerCase()}`}>{item.priority}</span>}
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
    <section className="case-drawer-steps">
      <h3>{pick("Steps and expected results", "操作步骤与预期结果")}</h3>
      {item.steps?.length ? <ol>{item.steps.map((step, i) => <li key={i}>
        <span aria-hidden="true">{i + 1}</span>
        <div>
          <Streamdown>{step.action || "—"}</Streamdown>
          <div className="case-step-expected">
            <strong>{pick("Expected", "预期")}</strong>
            <Streamdown>{step.expected || "—"}</Streamdown>
          </div>
        </div>
      </li>)}</ol> : <p>{pick("No steps recorded.", "暂无操作步骤。")}</p>}
    </section>
    {!!item.tags?.length && <div className="case-drawer-tags">{pick("Tags", "标签")}　{item.tags.join(" · ")}</div>}
    {savedCase && <CaseAutomationDetails item={savedCase} />}
  </div>;
}
