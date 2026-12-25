"use client";

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronRight, FileCheck2, Focus, GitFork, Info, Search } from "lucide-react";
import type { PointScope } from "@/lib/use-point-scope";
import { useI18n } from "@/lib/i18n";
import { buildPlanTree, type PlanNode, type TreePoint } from "@/lib/workspace-plan-tree";
import { splitCaseTitle } from "@/lib/case-display";
import { FullscreenControl } from "@/components/mind-map-controls";
import { PlanCanvas } from "@/components/plan-canvas";
import styles from "./workspace-plan-tree.module.css";

type Depth = "branches" | "points" | "cases";

type PlanView = { planId: string; search: string; depth: Depth; toggled: Set<string>; modulesOnly?: boolean; branchId?: string };
const PlanViewContext = createContext<[PlanView | null, (view: PlanView) => void] | null>(null);

// Keep the last inspected tree while its workspace displays another section.
// An unrelated report, generation or planning revision always starts fresh.
export function PlanViewProvider({ children }: { children: ReactNode }) {
  const view = useState<PlanView | null>(null);
  return <PlanViewContext.Provider value={view}>{children}</PlanViewContext.Provider>;
}

// Measure the actual card centres, including wrapped text and expanded children.
// Paths are purely decorative. The nested DOM remains a single keyboard tree.
function BranchLines() {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const svg = ref.current;
    const tree = svg?.parentElement;
    if (!tree || !svg) return;
    const paint = () => {
      if (!svg.clientWidth) return;
      const origin = svg.getBoundingClientRect();
      // Rects are measured in screen pixels, including the current zoom.
      svg.setAttribute("viewBox", `0 0 ${origin.width} ${origin.height}`);
      const lines = ["", ""];
      for (const branch of tree.querySelectorAll<HTMLElement>('[data-horizontal="true"]')) {
        const from = branch.firstElementChild!.getBoundingClientRect();
        const x = from.right - origin.left;
        const y = from.top + from.height / 2 - origin.top;
        for (const child of branch.querySelectorAll<HTMLElement>(":scope > [role=group] > [role=treeitem]")) {
          const to = child.firstElementChild!.getBoundingClientRect();
          const end = to.left - origin.left;
          const bottom = to.top + to.height / 2 - origin.top;
          const mid = (x + end) / 2;
          const hot = child.matches('[aria-selected=true]') || child.querySelector('[aria-selected=true]');
          lines[hot ? 1 : 0] += `M${x},${y} C${mid},${y} ${mid},${bottom} ${end},${bottom} `;
        }
      }
      lines.forEach((path, i) => svg.children[i].setAttribute("d", path));
    };
    const observer = new ResizeObserver(paint);
    observer.observe(tree);
    paint();
    return () => observer.disconnect();
  });
  return <svg className={styles.lines} preserveAspectRatio="none" ref={ref} aria-hidden="true"><path /><path /></svg>;
}

export function WorkspacePlanTree({ planId, title, points, onLocate, onInspect, activePointKey, grouping = "feature", showCount, help, scope, selectionAction }: {
  onInspect?: (pointKey: string) => void;
  activePointKey?: string;
  scope?: PointScope;
  selectionAction?: (visibleKeys: ReadonlySet<string>) => ReactNode;
  showCount?: boolean;
  help?: string;
  planId: string;
  title: string;
  points: TreePoint[];
  onLocate?: (id: string) => void;
  grouping?: "feature" | "status" | "platform";
}) {
  const { pick } = useI18n();
  const [saved, setView] = useContext(PlanViewContext)!;
  const designView = activePointKey !== undefined;
  const searchLabel = designView ? pick("Search points or cases", "搜索测试点或用例") : pick("Search test plan", "搜索测试计划");
  const view: PlanView = saved?.planId === planId ? saved
    : { planId, search: "", depth: "points", toggled: new Set<string>() };
  const { search, depth, toggled, modulesOnly = false, branchId } = view;
  const [focusId, setFocusId] = useState("root");
  const container = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const changed = () => setFullscreen(!!document.fullscreenElement && document.fullscreenElement.contains(container.current));
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  const treeId = useId();
  const sceneView = grouping === "platform" && points.length > 0 && points.every(p => p.scene);
  const displayPoints = grouping !== "platform" ? points : points.map(point => {
    if (sceneView && point.scene) return { ...point, feature: { key: point.scene, name: point.scene } };
    if (!point.platform || !point.feature) return point;
    // Differentiate parallel checks from cross-device interaction, keeping raw tags searchable.
    const name = point.platform === "Android / iOS" ? pick("Both platforms", "双端通用")
      : point.platform === "Android + iOS" ? pick("Cross-platform", "跨端联动") : point.platform;
    return { ...point, feature: { ...point.feature, name } };
  });
  const hasGroups = displayPoints.some(point => point.feature);
  const treePoints = hasGroups ? displayPoints.map(point => point.feature ? point
    : { ...point, feature: { key: "ungrouped", name: pick("Unassigned", "未分组") } }) : displayPoints;
  const root = buildPlanTree(title, treePoints, search, branchId);
  const visibleKeys = new Set(root.pointKeys.filter(key => !scope || scope.eligible.has(key)));
  const hiddenSelected = scope ? [...scope.selected].filter(key => !visibleKeys.has(key)).length : 0;
  const hasCases = points.some(point => point.cases?.length);
  const levels = [
    ...(hasGroups ? [{ id: "branches", label: grouping === "status" ? pick("Status", "状态")
      : sceneView ? pick("Scenes", "场景") : grouping === "platform" ? pick("Platform", "平台") : pick("Features", "功能") }] as const : []),
    { id: "points", label: pick("Test points", "测试点") },
    ...(hasCases ? [{ id: "cases", label: pick("Cases", "用例") }] as const : []),
  ] as const;
  const caseLabels = {
    adopted: pick("Adopted", "已采纳"), draft: pick("Draft", "候选"), formal: pick("Official", "正式"), historical: pick("Historical", "历史版本"),
    stale: pick("Revision changed", "版本已变化"), source: pick("Compared", "比对用例"),
  };

  function toggle(id: string) {
    const next = new Set(toggled);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setView({ ...view, toggled: next });
  }

  function setDepth(next: Depth) {
    setView({ ...view, modulesOnly: false, depth: next, toggled: new Set() });
    setFocusId("root");
  }

  function focusBranch(id?: string) {
    setView({ ...view, modulesOnly: false, branchId: id, depth: depth === "branches" ? "points" : depth, toggled: new Set() });
    setFocusId("root");
    container.current?.querySelector<HTMLElement>('[role=treeitem]')?.focus();
  }

  // Roving focus stays within the visible branch. Tab leaves the diagram in one step.
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const current = event.target as HTMLElement;
    if (current.getAttribute("role") !== "treeitem") return;
    const visible = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const index = visible.indexOf(current);
    const expanded = current.getAttribute("aria-expanded");
    const activate = () => current.querySelector<HTMLElement>(":scope > [data-card] [data-action]")?.click();
    let next: HTMLElement | null | undefined;
    switch (event.key) {
      case "ArrowDown": next = visible[index + 1]; break;
      case "ArrowUp": next = visible[index - 1]; break;
      case "Home": next = visible[0]; break;
      case "End": next = visible.at(-1); break;
      case "ArrowLeft":
        if (expanded === "true") activate();
        else next = current.parentElement?.closest<HTMLElement>('[role="treeitem"]');
        break;
      case "ArrowRight":
        if (expanded === "false") activate();
        else if (expanded === "true") next = visible[index + 1];
        break;
      case " ":
        if (scope && current.dataset.kind !== "case") current.querySelector<HTMLInputElement>(":scope > [data-card] input")?.click();
        else activate();
        break;
      case "Enter": activate(); break;
      case "f": case "F":
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        current.querySelector<HTMLButtonElement>(":scope > [data-card] [data-focus]")?.click();
        break;
      case "Escape": if (branchId) focusBranch(); else return; break;
      default: return;
    }
    event.preventDefault();
    next?.focus();
  }

  function draw(node: PlanNode, level: number, parent?: PlanNode): React.ReactNode {
    const { id, label, kind, count, link } = node;
    const children = modulesOnly ? node.children.filter(child => child.kind === "feature") : node.children;
    const branch = children.length > 0;
    const keys = scope ? node.pointKeys.filter(key => scope.eligible.has(key)) : [];
    const selectable = scope && keys.length > 0;
    const checkedCount = selectable ? keys.filter(key => scope.selected.has(key)).length : 0;
    const checked = checkedCount === keys.length;
    const mixed = checkedCount > 0 && !checked;
    const select = () => {
      if (!scope) return;
      const next = new Set(scope.selected);
      for (const key of keys) {
        if (checked) next.delete(key);
        else next.add(key);
      }
      scope.update(next);
    };
    const initial = kind === "root" || (kind === "point"
      ? depth === "cases" : depth !== "branches" || children.some(child => child.kind === "feature"));
    const open = modulesOnly || initial !== toggled.has(id);
    const repeated = link && parent?.count === 1 && parent.label === label;
    const preview = repeated && link?.state === "draft" ? link.preview : undefined;
    const { code, text } = splitCaseTitle(label);
    const inspect = kind === "point" && onInspect && !branch;
    const action = modulesOnly ? kind === "feature" : branch || (!!link?.target && !!onLocate) || selectable || inspect;
    const countLabel = kind === "point" ? pick(`${count} linked`, `关联 ${count} 条`)
      : pick(`${count} test ${count === 1 ? "point" : "points"}`, `${count} 个测试点`);
    const contents = <>
      {kind === "root" && !scope && <GitFork aria-hidden="true" size={16} />}
      {kind === "case" && <FileCheck2 aria-hidden="true" size={15} />}
      <span className={styles.text}>
        {repeated ? <span>{link?.target ? pick("Open case", "查看用例") : caseLabels[link.state]}</span>
          : <span className={kind === "point" ? "plan-point-name" : undefined}>
            {kind === "point" && code ? <><span className={styles.code}>{code}</span>{" "}{text}</> : label}
          </span>}
        {preview && <span className={styles.preview}>
          {!!preview.preconditions?.length && <span><b>{pick("Setup", "前置条件")}</b>{preview.preconditions.join(" · ")}</span>}
          {preview.steps?.map((step, i) => <span key={i}>
            <b>{pick("Step", "操作步骤")} {i + 1}</b>{step.action}
            <b>{pick("Expected", "预期结果")}</b>{step.expected}
          </span>)}
        </span>}
        {!modulesOnly && node.detail && <small>{node.detail}</small>}
      </span>
      {node.badge && <span className={styles.badge} data-tone={node.badge.tone}>{node.badge.label}</span>}
      {node.priority && <span className={styles.priority} data-priority={node.priority}>{node.priority}</span>}
      {kind === "point" && scope && !selectable && <small className={styles.state}>{pick("Excluded", "已排除")}</small>}
      {(branch || modulesOnly) && (kind !== "point" || count > 1) && <span className={styles.count} title={countLabel}>{count}</span>}
      {modulesOnly && kind === "feature" && <span className={styles.share}>{Math.round(count * 100 / root.count)}%</span>}
      {link && (!repeated || link.target) && <small className={styles.state} data-state={link.state}>{caseLabels[link.state]}</small>}
      {branch && !modulesOnly && (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
      {(link?.target || inspect || (modulesOnly && kind === "feature")) && <ArrowUpRight size={14} aria-hidden="true" />}
    </>;
    return <div key={id} role="treeitem" className={styles.item} data-kind={kind} data-status={node.status}
      data-horizontal={branch && open && (kind === "root" || (kind === "feature" && level === 2 && !modulesOnly))}
      aria-current={kind === "point" && activePointKey === node.pointKeys[0] ? "true" : undefined}
      aria-level={level} aria-expanded={branch ? open : undefined} aria-selected={focusId === id}
      aria-checked={selectable ? mixed ? "mixed" : checked : undefined}
      aria-label={[label, node.detail, node.badge?.label, node.priority, (branch || modulesOnly) && countLabel, link && caseLabels[link.state]].filter(Boolean).join(" · ")}
      tabIndex={focusId === id ? 0 : -1}
      onFocus={event => { if (event.target === event.currentTarget) setFocusId(id); }}>
      <div data-card className={styles.card}>
        {selectable && <label className={styles.check}>
          <input type="checkbox" aria-label={pick(`Include ${label}`, `纳入${label}`)}
            disabled={scope.disabled} checked={checked} ref={input => { if (input) input.indeterminate = mixed; }}
            tabIndex={-1} onChange={event => {
              event.currentTarget.closest<HTMLElement>('[role=treeitem]')?.focus({ preventScroll: true });
              select();
            }} />
        </label>}
        {action ? <button type="button" data-action className={styles.body} tabIndex={-1}
          title={inspect ? pick("View planning details", "查看规划详情") : undefined}
          onClick={event => {
            event.currentTarget.closest<HTMLElement>('[role=treeitem]')?.focus({ preventScroll: true });
            if (fullscreen && (link?.target || (inspect && !designView))) void document.exitFullscreen();
            if (modulesOnly) focusBranch(id);
            else if (branch) {
              toggle(id);
              if (kind === "point" && designView) onInspect?.(node.pointKeys[0]);
            }
            else if (link?.target) onLocate?.(link.target);
            else if (inspect) onInspect(node.pointKeys[0]);
            else select();
          }}>{contents}</button> : <div className={styles.body}>{contents}</div>}
        {!modulesOnly && kind === "feature" && id !== branchId && <button type="button" data-focus className={styles.focus}
          title={pick("Focus branch (F)", "聚焦分支 (F)")} aria-label={pick(`Focus branch: ${label}`, `聚焦分支：${label}`)}
          tabIndex={-1} onClick={() => focusBranch(id)}><Focus size={15} /></button>}
      </div>
      {branch && open && <div role="group" className={styles.children}>{children.map(child => draw(child, level + 1, node))}</div>}
    </div>;
  }

  return <div className={styles.plan} data-design={designView || undefined} ref={container}>
    <div className={styles.tools}>
      {showCount && <h3>{pick("Test points", "测试点")} · {points.length}</h3>}
      {help && <details className={styles.hint}>
        <summary aria-label={pick("About this plan", "关于测试计划")}><Info size={16} /></summary>
        <span>{help}</span>
      </details>}
      <label className={styles.search}><Search size={14} />
        <input type="search" value={search} aria-label={searchLabel}
          placeholder={searchLabel} aria-controls={treeId}
          onChange={event => {
            const value = event.target.value;
            setView({ ...view, search: value, depth: value.trim() && hasCases ? "cases" : "points", toggled: new Set() });
            setFocusId("root");
          }} />
        {search.trim() && <small role="status">{root.count}/{points.length}</small>}
      </label>
      {levels.length > 1 && <div className={styles.levels} role="group" aria-label={pick("Expand to level", "展开至层级")}>
        <span>{pick("Expand to", "展开至")}</span>
        {levels.map(item => <button type="button" key={item.id} aria-pressed={!modulesOnly && depth === item.id && !toggled.size}
          onClick={() => setDepth(item.id)}>{item.label}</button>)}
      </div>}
      {typeof document !== "undefined" && document.fullscreenEnabled && <FullscreenControl isFullscreen={fullscreen}
        label={fullscreen ? pick("Exit full screen", "退出全屏") : pick("Full screen test plan", "全屏查看测试计划")}
        onToggleFullscreen={() => {
          const panel = container.current?.closest("section");
          if (fullscreen) void document.exitFullscreen();
          else void panel?.requestFullscreen().catch(() => setFullscreen(false));
        }} />}
    </div>
    {(scope || branchId) && <div className={styles.scope}>
      {branchId && <button type="button" onClick={() => focusBranch()}><ArrowLeft size={14} />{pick("All branches", "全部分支")}</button>}
      {scope && <>
        <span role="status">{pick(`${scope.selected.size} of ${scope.eligible.size} selected`, `已选 ${scope.selected.size} / ${scope.eligible.size}`)}
          {hiddenSelected > 0 && pick(` · ${hiddenSelected} outside view`, ` · 其中 ${hiddenSelected} 个在当前视图外`)}</span>
        {visibleKeys.size > 0 && visibleKeys.size < scope.eligible.size &&
          <button type="button" disabled={scope.disabled} onClick={() => scope.update(visibleKeys)}>{pick("Select only these", "仅选当前结果")}</button>}
        {designView ? <button type="button" disabled={scope.disabled || !visibleKeys.size} onClick={() => {
          const clear = [...visibleKeys].every(key => scope.selected.has(key));
          const next = new Set(scope.selected);
          for (const key of visibleKeys) {
            if (clear) next.delete(key);
            else next.add(key);
          }
          scope.update(next);
        }}>{visibleKeys.size && [...visibleKeys].every(key => scope.selected.has(key))
          ? pick("Clear visible", "取消当前勾选") : pick("Select visible", "全选当前结果")}</button> :
        <button type="button" disabled={scope.disabled || !scope.eligible.size} onClick={() => scope.update(scope.selected.size === scope.eligible.size
          ? new Set() : scope.eligible)}>{scope.selected.size === scope.eligible.size
          ? pick("Clear all", "全部取消") : pick("Select all", "全部选中")}</button>}
        {selectionAction?.(visibleKeys)}
      </>}
    </div>}
    <PlanCanvas modulesOnly={modulesOnly} empty={!root.count} viewKey={JSON.stringify([branchId, search, depth])}
      onToggleModules={hasGroups || hasCases ? () => {
        setView({ ...view, modulesOnly: !modulesOnly });
        setFocusId("root");
      } : undefined}
      onExpandAll={hasCases ? () => setDepth("cases") : undefined}
      onCollapseAll={hasCases ? () => setDepth("points") : undefined}>
      {root.count ? <div role="tree" aria-label={pick("Test plan tree", "测试计划树")} id={treeId} onKeyDown={navigate}>
        <BranchLines />
        {draw(root, 1)}
      </div> : <p role="status">{pick("No matching test points.", "没有匹配的测试点。")}</p>}
    </PlanCanvas>
  </div>;
}
