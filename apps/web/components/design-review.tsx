"use client";

import { useId, useRef, useState } from "react";
import { ChevronDown, GitFork, List, ListFilter, X } from "lucide-react";
import { WorkspacePlanTree } from "@/components/workspace-plan-tree";
import { testTypeBranch } from "@/lib/case-map-branches";
import { usePointScope } from "@/lib/use-point-scope";
import { modulePath } from "@/lib/case-module-tree";
import type { TreePoint, PlanCase } from "@/lib/workspace-plan-tree";
import { useI18n } from "@/lib/i18n";
import styles from "./design-review.module.css";

type Point = {
  id: string; module: string; objective: string; trigger: string; expected: string;
  platform: string; risk: string; kind: string; question: string; executable: boolean;
  rule_ids?: string[];
};
type Item = Point & {
  source: string; version_source?: number; context_source?: number;
  status: "missing" | "pending" | "covered" | "review" | "invalid";
  candidates: { id: string; version: number; title: string; status: string; history?: {version: number; title: string; priority: string}[] }[];
  formal: { test_case_id: string; title: string; stale: boolean }[];
};
export type Design = {
  version: number; origin: string; status: string; context_version?: number;
  local_scope?: string[]; points: Item[]; selected: string[]; covered: number; total: number;
};
export type DesignChange = { action: "revise"; points: Point[] } | { action: "confirm"; selected: string[] };

function editable({ id, module, objective, trigger, expected, platform, risk, kind, question, executable, rule_ids }: Point): Point {
  return { id, module, objective, trigger, expected, platform, risk, kind, question, executable, rule_ids };
}

// Keep the plan and its IDs intact. A single module can use its actual test types
// for branches, so an imported module with many points still has a useful map.
function mapPoint(point: Item, mode: number, branch: string | undefined, status: string): TreePoint {
  const cases: PlanCase[] = [];
  if (mode !== 2) for (const c of point.candidates) {
    if (c.status === "incorporated" && mode === 0) continue;
    cases.push({ key: "draft:" + c.id, label: c.title + " · V" + c.version,
      state: c.status === "incorporated" ? "adopted" : "draft", target: c.status === "candidate" ? c.id : undefined });
  }
  if (mode !== 1) for (const c of point.formal) {
    cases.push({ key: "formal:" + c.test_case_id, label: c.title, state: c.stale ? "stale" : "formal", target: c.test_case_id });
  }
  const name = branch || point.module;
  return {
    key: point.id, label: point.id + " " + point.objective, platform: point.platform, scene: point.kind,
    feature: { key: name, name, path: branch ? [name] : modulePath(name).split("/").filter(Boolean) },
    badge: { label: status, tone: point.status }, cases,
  };
}

export function DesignReview({ designs, busy, onChange, onLocate, onRedesign, initial, workspaceId }: {
  workspaceId: string;
  initial?: { version: number; point?: string };
  designs: Design[]; busy: boolean; onChange: (value: DesignChange) => void;
  onLocate: (id: string) => void; onRedesign: (point: Point) => void;
}) {
  const { pick } = useI18n();
  const latest = designs[designs.length - 1];
  const [version, setVersion] = useState(initial?.version ?? latest.version);
  const [mode, setMode] = useState(0);
  const [map, setMap] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [focus, setFocus] = useState(initial?.point ?? "");
  const filtersId = useId();
  const filterToggle = useRef<HTMLButtonElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filter, setFilter] = useState<Record<string,string>>({});
  const [edit, setEdit] = useState<Point | null>(null);
  const [remove, setRemove] = useState<string[]>([]);
  const eligible = (p: Point) => p.executable && !p.question &&
    (!latest.local_scope || latest.local_scope.includes(p.id));
  const scope = usePointScope("design:" + workspaceId + ":" + latest.version,
    latest.points.filter(eligible).map(p => p.id), busy || !!edit,
    latest.points.filter(p => !p.candidates.length && p.status !== "covered").map(p => p.id));
  const [merge, setMerge] = useState<string[]>([]);
  const design = designs.find(row => row.version === version);
  if (!design) return <p role="status">{pick("This design version is unavailable.", "此设计版本已不可用。")}</p>;
  const chosen = latest.status === "draft" ? [...scope.selected] : merge;
  const writable = design === latest && design.origin !== "legacy";
  const draft = writable && design.status === "draft";
  const points = design.points;
  const save = (next: Point[]) => onChange({ action: "revise", points: next.map(editable) });
  const names = {
    missing: pick("Not generated", "未生成"), pending: pick("Pending", "待采纳"),
    covered: pick("Covered", "已覆盖"), review: pick("Review", "待复核"), invalid: pick("Invalid", "已失效"),
  };
  const origin = design.origin === "legacy" ? pick("Inferred from historical scenarios", "历史场景推断")
    : design.context_version ? pick("Context V", "需求 V") + design.context_version
    : design.origin.startsWith("reference") ? pick("Reference", "参考资料")
    : design.origin === "fill_gaps" ? pick("Coverage gaps", "覆盖补充") : pick("Request", "本轮需求");
  const historyLabel = (row: Design) => row.origin === "legacy" ? pick("Historical scenarios", "历史场景推断")
    : row.context_version ? pick("Context V", "需求 V") + row.context_version : row.version === version ? origin : row.origin;
  const fields = {
    module: pick("Module", "功能模块"), objective: pick("Objective", "验证目标"),
    trigger: pick("Trigger", "触发条件"), expected: pick("Expected behavior", "预期行为"),
    platform: pick("Platform", "平台"), kind: pick("Type", "测试类型"),
    risk: pick("Risk", "风险"), question: pick("Open question", "待澄清问题"),
  };
  const filters = { module: fields.module, platform: fields.platform, risk: fields.risk, source: pick("Source","来源"), status: pick("Coverage", "覆盖状态") };
  const filterCount = Object.values(filter).filter(Boolean).length;
  const visible = points.filter(p => Object.entries(filter).every(([key, value]) => !value || p[key as keyof Item] === value));
  const visibleEligible = visible.filter(eligible).map(p => p.id);
  const selected = visible.filter(p => chosen.includes(p.id));
  const hiddenSelected = chosen.length - selected.length;
  const current = visible.find(p => p.id === focus) ?? visible[0];
  const modules = [...new Set(visible.map(p => p.module))];
  const singleModule = new Set(points.map(p => p.module)).size === 1;
  const treeId = JSON.stringify(["design", workspaceId, version, mode, filter]);
  const choose = (keys: string[], checked: boolean) => {
    const next = new Set(chosen);
    for (const key of keys) {
      if (checked) next.add(key);
      else next.delete(key);
    }
    if (draft) scope.update(next);
    else setMerge([...next]);
  };
  const add = (base?: Item) => {
    setRemove([]);
    setEdit({ id: "TP-" + crypto.randomUUID().slice(0,8), module: current?.module ?? "",
      objective: "", trigger: base?.trigger ?? "", expected: base?.expected ?? "", rule_ids: base?.rule_ids,
      risk: base?.risk ?? "P1", platform: current?.platform ?? pick("All", "通用"),
      kind: current?.kind ?? pick("Functional", "功能"), question: "", executable: true });
  };
  // A filter never changes generation scope. A merge is a local edit and must
  // only involve the checked results in the current list or map branch.
  const mergeButton = (rows: Item[]) => <button type="button" disabled={rows.length < 2 || busy || !!edit} onClick={() => {
    setFocus(rows[0].id);
    if (map) setDetailsOpen(true);
    setRemove(rows.slice(1).map(p => p.id));
    const rules = [...new Set(rows.flatMap(p => p.rule_ids ?? []))];
    setEdit({...editable(rows[0]), objective:rows.map(p => p.objective).join("、"),
      rule_ids: rules.length ? rules : undefined,
      trigger:rows.map(p => p.trigger).join("；"), expected:rows.map(p => p.expected).join("；")});
  }}>{rows.length < chosen.length ? pick("Merge visible selection", "合并当前所选") : pick("Merge selected", "合并所选")} ({rows.length})</button>;
  const rate = design.total ? Math.round(1000 * design.covered / design.total) / 10 + "%" : "—";
  return <section className={styles.root} aria-label={pick("Design version", "设计版本")}>
    <div className={styles.toolbar}>
      <header>
        <label className={styles.history}>
          <strong>{pick("Test design", "测试设计")} V{design.version}</strong>
          <span>{historyLabel(design)}</span>
          <ChevronDown size={15} aria-hidden="true" />
          <select aria-label={pick("Design history", "设计历史版本")} value={version} disabled={!!edit}
            onChange={e => { setVersion(Number(e.target.value)); setFilter({}); setFocus(""); setDetailsOpen(false); }}>
            {designs.toReversed().map(row => <option key={row.version} value={row.version}>
              V{row.version} · {historyLabel(row)}
            </option>)}
          </select>
        </label>
        <div className={styles.switch} role="group" aria-label={pick("Design view", "设计视图")}>
          <button type="button" aria-pressed={!map} onClick={() => setMap(false)}>
            <List size={15} aria-hidden="true" />{pick("List", "列表")}
          </button>
          <button type="button" aria-pressed={map} onClick={() => { if (!map) setDetailsOpen(!!focus || !!edit); setMap(true); }}>
            <GitFork size={15} aria-hidden="true" />{pick("Mind map", "脑图")}
          </button>
        </div>
        <div className={styles.meter}>
          {pick("Formal coverage", "正式覆盖")}
          <span>{design.covered} / {design.total}</span>
          {design.total > 0 && <progress aria-hidden="true" value={design.covered} max={design.total} />}
          <b>{rate}</b>
        </div>
      </header>
      <div className={styles.overview}>
        <div className={styles.modes} role="group" aria-label={pick("Design content", "设计内容")}>
          {[pick("Design points", "设计测试点"), pick("Candidate coverage", "候选覆盖"), pick("Formal coverage", "正式覆盖")].map((text, i) =>
            <button key={text} type="button" aria-pressed={mode === i} onClick={() => setMode(i)}>{text}</button>)}
        </div>
        <div className={styles.counts}>
          <span>{pick("All", "全部")} <b>{points.length}</b></span>
          {Object.entries(names).map(([key, label]) => {
            const count = points.filter(p => p.status === key).length;
            return count > 0 && <span key={key} data-status={key}>{label} <b>{count}</b></span>;
          })}
        </div>
        <div className={styles.filterActions}>
          {filterCount > 0 && <>
            <span role="status">{pick(`${visible.length} ${visible.length === 1 ? "match" : "matches"}`, `匹配 ${visible.length} 项`)}</span>
            <button type="button" className={styles.clear} disabled={!!edit}
              onClick={() => { setFilter({}); filterToggle.current?.focus(); }}
              aria-label={pick("Clear filters", "清空筛选")} title={pick("Clear filters", "清空筛选")}>
              <X size={14} aria-hidden="true" />
            </button>
          </>}
          <button ref={filterToggle} type="button" aria-expanded={filtersOpen} aria-controls={filtersId}
            data-active={filterCount > 0} onClick={() => setFiltersOpen(!filtersOpen)}>
            <ListFilter size={15} aria-hidden="true" />
            {pick("Filters", "筛选")}{filterCount > 0 && ` (${filterCount})`}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div id={filtersId} className={styles.filters} hidden={!filtersOpen}>
        {Object.entries(filters).map(([key, name]) => <select key={key} aria-label={name} disabled={!!edit}
          data-active={!!filter[key]} value={filter[key] ?? ""} onChange={e => setFilter({...filter, [key]: e.target.value})}>
          <option value="">{name}</option>
          {[...new Set(points.map(p => String(p[key as keyof typeof filters])))].map(value =>
            <option key={value} value={value}>{key === "status" ? names[value as keyof typeof names] : key === "source" && value === design.origin ? origin : value}</option>)}
        </select>)}
      </div>
      {draft && <div className={styles.actions}>
        {!map && <>
          <button type="button" disabled={scope.disabled || visibleEligible.length === selected.length} onClick={() => choose(visibleEligible, true)}>
            {hiddenSelected > 0 ? pick("Add visible results", "追加当前结果")
              : filterCount ? pick("Select visible", "全选当前结果") : pick("Select all", "全选")}</button>
          {hiddenSelected > 0 && visibleEligible.length > 0 &&
            <button type="button" disabled={scope.disabled} onClick={() => scope.update(new Set(visibleEligible))}>
              {pick("Select only these", "仅选当前结果")}</button>}
          <button type="button" disabled={scope.disabled || !chosen.length} onClick={() => scope.update(new Set())}>{pick("Clear all", "取消全选")}</button>
          {hiddenSelected > 0 && <span className={styles.outside} aria-live="polite">
            {pick(`${hiddenSelected} selected outside the filter`, `筛选外已选 ${hiddenSelected} 项`)}</span>}
        </>}
        <button type="button" className={styles.primary} disabled={busy || !!edit || !chosen.length}
          onClick={() => onChange({action:"confirm", selected:chosen})}>
          {hiddenSelected > 0 ? pick("Generate all checked", "按全部勾选生成") : pick("Confirm and generate", "生成候选用例")} ({chosen.length})
        </button>
      </div>}
    </div>
    <div className={styles.columns} data-map={map || undefined} data-details={(detailsOpen && !!current) || undefined}>
      {map ? <div className={styles.map}>
        <WorkspacePlanTree key={treeId} planId={treeId}
          title={singleModule ? points[0].module : pick("Test design", "测试设计") + " V" + version}
          points={visible.map(p => mapPoint(p, mode, singleModule ? testTypeBranch(p.kind, pick) : undefined, names[p.status]))}
          onLocate={edit ? undefined : onLocate} activePointKey={current?.id ?? ""}
          onInspect={id => { if (!edit) { setFocus(id); setDetailsOpen(true); } }}
          selectionAction={draft && mode === 0 ? keys => mergeButton(selected.filter(p => keys.has(p.id))) : undefined}
          scope={draft ? scope : undefined} />
      </div> : <div className={styles.list}>
        {modules.map(module => <details key={module} open>
          <summary>{module} · {visible.filter(p => p.module === module).length}</summary>
          {visible.filter(p => p.module === module).map(p => <div key={p.id} data-current={current === p}>
            {(draft || (writable && mode === 0)) && <input type="checkbox" aria-label={draft ? p.id : pick("Merge ", "合并 ") + p.id}
              checked={chosen.includes(p.id)} disabled={!!edit || (draft && !eligible(p))}
              onChange={e => choose([p.id], e.target.checked)} />}
            <button type="button" disabled={!!edit} onClick={() => setFocus(p.id)}>
              <small>{p.id}</small><span>{p.objective}</span>
              <small data-status={p.status}>{mode === 1 ? p.candidates.length + pick(" drafts", " 条候选") :
                mode === 2 ? names[p.status] : p.risk}</small>
            </button>
          </div>)}
        </details>)}
        {!current && <p>{pick("No matching points", "无匹配测试点")}</p>}
      </div>}
      {(!map || (detailsOpen && current) || edit) && <aside className={styles.detail}>
        {map && !edit && <button type="button" className={styles.close} aria-label={pick("Close point details", "关闭测试点详情")}
          onClick={() => setDetailsOpen(false)}><X size={16} /></button>}
        {edit ? <form onSubmit={event => {
          event.preventDefault();
          const next = points.filter(p => !remove.includes(p.id)).map(p => p.id === edit.id ? edit : p);
          if (!next.some(p => p.id === edit.id)) next.push(edit);
          save(next);
        }}>
          {remove.length > 0 && <p>{pick("Merging test points", "将合并测试点")} · {[edit.id, ...remove].join(", ")}</p>}
          {Object.entries(fields).map(([key,label]) => <label key={key}>{label}
            {key === "risk" ? <select value={edit.risk} onChange={e => setEdit({...edit, risk:e.target.value})}>
              {["P0","P1","P2","P3"].map(r => <option key={r}>{r}</option>)}</select>
              : <textarea value={edit[key as keyof typeof fields]} required={key !== "question"}
                rows={["trigger","expected","objective"].includes(key) ? 2 : 1}
                onChange={e => setEdit({...edit, [key]:e.target.value})} />}
          </label>)}
          <label><input type="checkbox" checked={edit.executable} onChange={e => setEdit({...edit, executable:e.target.checked})} /> {pick("Executable","可执行")}</label>
          <div className={styles.row}><button type="submit" disabled={busy} className={styles.primary}>{pick("Save version","保存新版本")}</button>
            <button type="button" onClick={() => setEdit(null)}>{pick("Cancel","取消")}</button></div>
        </form> : current && <>
          <div className={styles.row}><b>{current.id}</b><span data-status={current.status}>{names[current.status]}</span></div>
          <h3>{current.objective}</h3>
          {mode === 0 && <><small>{current.platform} · {current.kind} · {current.risk} · V{current.version_source}
              {current.context_source ? pick(" / Context V", " / 需求 V") + current.context_source : ""}</small>
            {!!current.rule_ids?.length && <p>{pick("Context rules", "关联规则")} · {current.rule_ids.join(", ")}</p>}
            <h4>{fields.trigger}</h4><p>{current.trigger}</p><h4>{fields.expected}</h4><p>{current.expected}</p>
            {current.question && <p>{fields.question} · {current.question}</p>}</>}
          {mode !== 2 && <><h4>{pick("Candidates","候选用例")} · {current.candidates.length}</h4>
            {current.candidates.map(c => <div key={c.id}><button type="button" disabled={c.status !== "candidate"} onClick={() => onLocate(c.id)}>
              {c.title} · V{c.version} · {c.status === "incorporated" ? pick("Adopted","已采纳") : pick("Pending","待采纳")}</button>
              {!!c.history?.length && <details><summary>{pick("Previous versions","修改历史")}</summary>
                {c.history.map(h => <p key={h.version}>V{h.version} · {h.priority} · {h.title}</p>)}</details>}
            </div>)}</>}
          {mode !== 1 && <><h4>{pick("Formal cases","正式用例")} · {current.formal.length}</h4>
            {current.formal.map(c => <button key={c.test_case_id} type="button" onClick={() => onLocate(c.test_case_id)}>
              {c.title} · {c.stale ? names.review : names.covered}</button>)}</>}
          {writable && mode === 0 && <div className={styles.row}>
            <button type="button" onClick={() => { setRemove([]); setEdit(editable(current)); }}>{pick("Edit point","编辑测试点")}</button>
            <button type="button" onClick={() => add()}>{pick("Add","新增")}</button>
            <button type="button" onClick={() => add(current)}>{pick("Split","拆分")}</button>
            {!map && mergeButton(selected)}
            <button type="button" disabled={busy || points.length < 2} onClick={() => save(points.filter(p => p !== current))}>{pick("Delete","删除")}</button>
            <button type="button" disabled={busy} onClick={() => onRedesign(current)}>{pick("Redesign point","重新设计此点")}</button>
          </div>}
        </>}
      </aside>}
    </div>
  </section>;
}
