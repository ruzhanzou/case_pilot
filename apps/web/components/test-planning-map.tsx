"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize, RotateCcw, Search } from "lucide-react";
import { Controls, Position, ReactFlow, useReactFlow, useStore, type Node, type Edge, type NodeChange } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { canGeneratePoint, consumptionSummary, planningActionLabels, pointAction, type PlanningAction } from "@/lib/planning-consumption";
import type { TestPlanningDto, TestCaseDto, PlanningCaseLinkDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { planningFeature, planningFeaturePath } from "@/lib/case-module-tree";
import { layoutPlanningTree, planningNodeWidth } from "@/lib/planning-tree";
import { PlanningCoverageReview } from "./planning-coverage-review";
import { PlanningPointSamples } from "./planning-point-samples";

export function TestPlanningMap({ planning, title, busy, editable, selection, onSelectionChange, onGenerate, onSavePoint, generatedPointIds, onChooseReuse, onChooseMany, caseLinks = [], candidates = [], onOpenCandidate, existingCases = [], onLinkCase, onOpenCase, initialPointId, showCoverageReview = true }: {
  showCoverageReview?: boolean;
  candidates?: WorkspaceCandidateDto[];
  onOpenCandidate?: (id: string) => void;
  onChooseMany?: (ids: string[], choice: "suggested" | "new" | "exclude" | "copy") => Promise<void>;
  initialPointId?: string;
  caseLinks?: PlanningCaseLinkDto[];
  existingCases?: TestCaseDto[];
  onLinkCase?: (pointId: string, testCase: { id: string; current_revision_id: string }, remove?: boolean) => Promise<void>;
  onOpenCase?: (id: string) => void;
  planning: TestPlanningDto;
  generatedPointIds: string[];
  onChooseReuse?: (id: string, choice: "suggested" | "new" | "exclude" | "copy") => Promise<void>;
  title: string;
  busy: boolean;
  editable: boolean;
  selection?: string[];
  onSelectionChange: (ids: string[]) => void;
  onGenerate: () => void;
  onSavePoint: (id: string, title: string, scenario: string, confirmedObjective?: string) => Promise<void>;
}) {
  const surface = useRef<HTMLElement>(null);
  const [heights, setHeights] = useState(new Map<string, number>());
  const measureNodes = useCallback((changes: NodeChange[]) => {
    setHeights(previous => {
      let next = previous;
      for (const change of changes) {
        if (change.type !== "dimensions" || !change.dimensions?.height || previous.get(change.id) === change.dimensions.height) continue;
        if (next === previous) next = new Map(previous);
        next.set(change.id, change.dimensions.height);
      }
      return next;
    });
  }, []);
  const [actionFilter, setActionFilter] = useState<PlanningAction | "all">("all");
  const selected = useMemo(() => selection ?? [], [selection]);
  const [depth, setDepth] = useState(initialPointId ? 20 : 2);
  const [search, setSearch] = useState("");
  const [focused, setFocused] = useState<string | null>(null);
  const [linkCaseId, setLinkCaseId] = useState("");
  const [detailId, setDetailId] = useState<string | null>(initialPointId ?? null);
  const { nodes, edges, tree } = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const entries = new Map<string, { label: string; level: number; depth: number; ids: string[]; parent: string | null }>();
    entries.set("root", { label: title, level: 0, depth: 0, ids: [], parent: null });
    const formalPoints = new Set(caseLinks.filter(link => !link.stale).map(link => link.test_point_id));
    const decisionActions = new Map(planning.reuse?.decisions.map(item => [item.point_id, item.action]));
    const actionFor = (id: string) => planning.reuse?.user_choices?.[id] ?? decisionActions.get(id) ?? "new";
    for (const point of planning.test_points) {
      if (actionFilter !== "all" && actionFor(point.id) !== actionFilter) continue;
      const feature = planningFeature(planning.feature_points, point);
      const path = feature ? planningFeaturePath(feature) : [];
      const featureLabel = path.pop() || "未分组";
      const parts = [
        ...path.map(label => ({ key: "module:" + label, label, depth: 2 })),
        { key: "feature:" + (feature?.id ?? ""), label: featureLabel, depth: 2 },
        { key: "scenario:" + point.scenario, label: point.scenario || "业务场景", depth: 3 },
      ];
      let parent = "root";
      entries.get(parent)!.ids.push(point.id);
      parts.forEach(({ key, label, depth }, index) => {
        const id = `${parent}/${encodeURIComponent(key)}`;
        if (!entries.has(id)) entries.set(id, { label, level: index + 1, depth, ids: [], parent });
        entries.get(id)!.ids.push(point.id);
        parent = id;
      });
      entries.set(`point:${point.id}`, { label: point.title, level: parts.length + 1, depth: 5, ids: [point.id], parent });
    }
    const query = search.trim().toLocaleLowerCase();
    const matched = new Set<string>();
    if (query) {
      const matches = (value: string) => value.toLocaleLowerCase().includes(query);
      const byRequirement = new Set(planning.feature_points
        .filter(feature => feature.requirement_refs?.some(matches)).map(feature => feature.id));
      for (const point of planning.test_points) {
        if (point.feature_point_ids.some(id => byRequirement.has(id))) matched.add(point.id);
      }
      for (const entry of entries.values()) {
        if (matches(entry.label)) entry.ids.forEach(id => matched.add(id));
      }
    }
    const focusedIds = focused ? new Set(entries.get(focused)?.ids) : null;
    const inScope = (id: string) => (!query || matched.has(id)) && (!focusedIds || focusedIds.has(id));
    const visible = [...entries].filter(([id, entry]) =>
      (query || entry.depth <= depth) && (entry.ids.some(inScope) || (id === "root" && !query)));
    const tree = layoutPlanningTree(visible, heights);
    const selectedIds = new Set(selected);
    const blocked = new Set(planning.test_points.filter(point => point.executable === false).map(point => point.id));
    for (const [id, entry] of visible) {
      const selectableIds = entry.ids.filter(ref => inScope(ref) && !blocked.has(ref) && actionFor(ref) !== "exclude");
      const checked = selectableIds.length > 0 && selectableIds.every((ref) => selectedIds.has(ref));
      nodes.push({ id, position: tree.positions.get(id)!,
        className: id === "root" ? "planning-root" : id.startsWith("point:") ? "planning-leaf" : "planning-branch",
        measured: heights.has(id) ? { width: planningNodeWidth, height: heights.get(id) } : undefined,
        sourcePosition: Position.Right, targetPosition: Position.Left, style: { width: planningNodeWidth, padding: "8px 10px" }, data: { label: (
          <div className="planning-node">
            <button type="button" title={entry.label} aria-pressed={checked} disabled={busy || !selectableIds.length}
              onClick={() => {
                if (editable) onSelectionChange(checked
                  ? selected.filter(ref => !selectableIds.includes(ref))
                  : [...new Set([...selected, ...selectableIds])]);
                if (id.startsWith("point:")) setDetailId(entry.ids[0]);
              }}>
              {entry.label}
            </button>
            <small>{id.startsWith("point:") ? (blocked.has(entry.ids[0]) ? "测试点 · 暂不可生成" : formalPoints.has(entry.ids[0]) ? "测试点 · 已关联正式用例" : generatedPointIds.includes(entry.ids[0]) ? "测试点 · 已加入候选" : planning.reuse ? `测试点 · ${planningActionLabels[actionFor(entry.ids[0])]}` : "测试点 · 待生成") : `${selectableIds.length} 个测试点`}</small>
            {id.startsWith("point:") && <button type="button" aria-label={`查看复用依据：${entry.label}`} title="查看关联与复用依据" onClick={() => setDetailId(entry.ids[0])}>关联与依据</button>}
            {!id.startsWith("point:") && id !== "root" && <button type="button" onClick={() => { setFocused(id); setDepth(20); }}>聚焦分支</button>}
          </div>
        ) } });
      if (entry.parent) edges.push({ id: `${entry.parent}-${id}`, source: entry.parent, target: id, style: { stroke: checked ? "var(--cp-blue)" : "#aebfd4", strokeWidth: checked ? 2 : 1.5 } });
    }
    return { nodes, edges, tree };
  }, [heights, planning, title, selected, depth, focused, busy, editable, onSelectionChange, generatedPointIds, search, actionFilter, caseLinks]);
  const detail = planning.test_points.find((point) => point.id === detailId);
  const detailFeature = detail && planningFeature(planning.feature_points, detail);
  const summary = consumptionSummary(planning, selection);
  const detailLinks = caseLinks.filter(link => link.test_point_id === detailId);
  const activeCandidates = candidates.filter(candidate => ["candidate", "generating"].includes(candidate.status));
  const detailCandidates = activeCandidates.filter(candidate => candidate.snapshot.test_point_ids?.includes(detailId ?? ""));
  const generatedCount = new Set(generatedPointIds).size;
  const formalIds = new Set(caseLinks.filter(link => !link.stale).map(link => link.test_point_id));
  const pendingIds = new Set(activeCandidates.filter(candidate => candidate.included).flatMap(candidate => candidate.snapshot.test_point_ids ?? []));
  const uncovered = planning.test_points.filter(point => canGeneratePoint(planning, point) && !formalIds.has(point.id) && !pendingIds.has(point.id));
  const decision = planning.reuse?.decisions.find(item => item.point_id === detailId);
  const hasRetrievalData = planning.reuse && (planning.reuse.source_count > 0 || !!planning.reuse.import_report?.length);
  return <section ref={surface} className="test-planning" aria-label="测试规划脑图">
    {showCoverageReview && <PlanningCoverageReview planning={planning} />}
    <div className="test-planning-toolbar">
      <label className="planning-search">
        <Search size={15} aria-hidden="true" />
        <input aria-label="搜索测试规划" placeholder="搜索需求引用、功能、场景、测试点" title="搜索需求引用、功能、场景、测试点" value={search} onChange={(event) => setSearch(event.target.value)} />
      </label>
      {planning.reuse && <select aria-label="筛选处理方式" title="筛选处理方式" value={actionFilter} onChange={event => { setActionFilter(event.target.value as PlanningAction | "all"); setDepth(20); setFocused(null); }}>
        <option value="all">全部测试点</option>
        {Object.entries(planningActionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>}
      <select aria-label="规划展开层级" title="规划展开层级" value={depth} onChange={(event) => setDepth(Number(event.target.value))}>
        <option value={2}>功能概览</option><option value={3}>业务场景</option><option value={5}>测试点</option><option value={20}>全部层级</option>
      </select>
      <button type="button" aria-label="返回全局" title="返回全局" onClick={() => { setFocused(null); setDepth(2); setSearch(""); setActionFilter("all"); }}><RotateCcw size={16} /></button>
      <button type="button" aria-label="切换全屏" title="切换全屏" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void surface.current?.requestFullscreen(); }}><Maximize size={16} /></button>
      {editable && selected.length > 0 && <button type="button" onClick={() => onSelectionChange([])}>清除选择</button>}
      {editable && selection && !selected.length && <button type="button" onClick={() =>
        onSelectionChange(planning.test_points.filter(point => canGeneratePoint(planning, point)).map(point => point.id))}>恢复全选</button>}
      {editable && selected.length > 0 && <button type="button" className="planning-generate-selection" disabled={busy || !summary.included} onClick={onGenerate}>生成选中范围（{selected.length}）</button>}
    </div>
    {selected.length > 0 && (search.trim() || focused || actionFilter !== "all") && <p className="planning-filter-note">生成时也会纳入筛选或聚焦范围外的已选点。</p>}
    {editable && planning.reuse && onChooseMany && selected.length > 0 && <div className="test-planning-toolbar" aria-label="批量处理测试点">
      <span>批量调整</span>
      {([['new', '重新生成'], ['exclude', '不纳入本次'], ['suggested', '恢复建议']] as const).map(([choice, label]) =>
        <button key={choice} type="button" disabled={busy || !selected.length} onClick={() => void onChooseMany(selected, choice)}>{label}</button>)}
    </div>}
    <div className="planning-overview" aria-label="测试点覆盖概览">
      {uncovered.length !== planning.test_points.length && <strong>共 {planning.test_points.length} 个测试点</strong>}
      {formalIds.size > 0 && <span>已关联正式用例 {formalIds.size} 个测试点</span>}
      {pendingIds.size > 0 && <span>候选待审阅 {pendingIds.size} 个测试点</span>}
      {!generatedCount && !caseLinks.length && <span>尚未生成用例</span>}
      {generatedCount > 0 && !pendingIds.size && <span>已为 {generatedCount} 个测试点生成候选</span>}
      <details className="planning-point-coverage">
        <summary>{uncovered.length ? `待补齐 ${uncovered.length} 个测试点` : "关联详情"}</summary>
        <p>已关联正式用例和待审阅候选可以指向同一测试点。候选待审阅不代表已覆盖。</p>
        {generatedCount > pendingIds.size && pendingIds.size > 0 && <p>累计已为 {generatedCount} 个测试点生成候选。</p>}
        {uncovered.length > 0 && <div className="planning-missing-points">
          {uncovered.map(point => <button type="button" key={point.id} onClick={() => setDetailId(point.id)}>{point.title}</button>)}
        </div>}
      </details>
      {planning.reuse && <details className="planning-consumption-summary">
        <summary><span role="status">
          {selection ? "选中范围" : "生成范围"}
          {(selection || summary.exclude > 0) && ` · 纳入 ${summary.included} · 排除 ${summary.exclude}`}
        </span></summary>
        <p>纳入 {summary.included} 个测试点（直接复用 {summary.reuse} · 修改 {summary.modify} · 新增 {summary.new} · 复制 {summary.copy}），排除 {summary.exclude} 个。</p>
        {hasRetrievalData || summary.reuse > 0 || summary.modify > 0 || summary.copy > 0
          ? <p>当前集合中版本有效且正文未变的复用候选，采纳时关联原用例。其他候选新建用例，不覆盖原资产。</p>
          : <p>本次未载入历史用例。</p>}
      </details>}
      {planning.reuse && hasRetrievalData && <details className="planning-retrieval-report"><summary>复用检索与附件解析结果</summary>
        <p>已载入 {planning.reuse.source_count} 条完整历史用例。资产检索最多返回100条，每批最多比较30条，不代表已检查全部资产。</p>
        {planning.reuse.import_report?.length ? <><p>Excel：识别 {planning.reuse.import_report.filter(row => row.valid).length} 行，跳过 {planning.reuse.import_report.filter(row => !row.valid).length} 行；{planning.reuse.import_report.filter(row => row.default_fields.length).length} 行使用默认字段。</p>
        <ul>{planning.reuse.import_report.filter(row => !row.valid || row.default_fields.length).slice(0, 50).map(row => <li key={`${row.label}:${row.sheet}:${row.row}`}>{row.label} / {row.sheet} 第{row.row}行：{row.valid ? `默认字段：${row.default_fields.map(field => field === 'priority' ? '优先级P1' : '功能类型').join('、')}` : row.reason}</li>)}</ul></> : null}
      </details>}
    </div>
    {detail && <aside key={detail.id} className="test-planning-detail" aria-label="测试点详情">
      <button type="button" onClick={() => setDetailId(null)} aria-label="关闭测试点详情">关闭详情</button>
      <strong>{detail.title}</strong>
      {detail.scenario && <p>业务场景 · {detail.scenario}</p>}
      <p>{detail.objective}</p>
      {detail.executable === false && <p>暂不可生成 · {detail.executable_analysis || "待澄清"}</p>}
      <section className="planning-point-features" aria-label="功能与需求">
        {planning.feature_points.filter(feature => detail.feature_point_ids.includes(feature.id))
          .sort((a, b) => Number(b === detailFeature) - Number(a === detailFeature))
          .map(feature => <p key={feature.id}>
            <strong>{feature === detailFeature ? "主功能" : "关联功能"}</strong> · {planningFeaturePath(feature).join(" / ")}
            {!!feature.requirement_refs?.length && <span>需求依据 · {feature.requirement_refs.join("、")}</span>}
          </p>)}
      </section>
      <PlanningPointSamples point={detail} />
      <section className="planning-case-links" aria-label="关联候选用例">
        <strong>候选用例（{detailCandidates.length}）</strong>
        {!detailCandidates.length && <p>此规划版本暂无待审阅候选。</p>}
        <ul>{detailCandidates.map(candidate => <li key={candidate.id}><button type="button" onClick={() => onOpenCandidate?.(candidate.id)} disabled={!onOpenCandidate}>{candidate.ref} · {candidate.snapshot.title}</button><span>{candidate.status === "generating" ? "生成中" : candidate.included ? "待审阅 · 已勾选" : "待审阅 · 未勾选"}</span></li>)}</ul>
      </section>
      <section className="planning-case-links" aria-label="关联用例">
        <strong>关联用例（{detailLinks.length}）</strong>
        <p>关联用于追溯，不会修改用例正文，也不会自动排除生成。已有用例足够覆盖时，可选择“不纳入本次”。</p>
        {detailLinks.length === 0 && <p>尚未关联正式用例，候选采纳后会自动建立关联。</p>}
        <ul>{detailLinks.map(link => <li key={link.test_case_id}>
          <button type="button" onClick={() => onOpenCase?.(link.test_case_id)}>{link.case_key} · {link.title}</button>
          <span>{link.stale ? "版本已变化，需重新确认" : link.origin === "generated" ? "采纳时自动关联" : "手动关联"}</span>
          {editable && onLinkCase && <button type="button" disabled={busy} aria-label={`解除关联：${link.case_key}`} onClick={() => void onLinkCase(detail.id, { id: link.test_case_id, current_revision_id: link.revision_id }, true)}>解除关联</button>}
        </li>)}</ul>
        {editable && onLinkCase && <form onSubmit={event => { event.preventDefault(); const item = existingCases.find(c => c.id === linkCaseId); if (item) void onLinkCase(detail.id, item); }}>
          <label>本集合已有用例 <select aria-label="选择关联已有用例" value={linkCaseId} disabled={busy} onChange={event => setLinkCaseId(event.target.value)}>
            <option value="">请选择用例</option>{existingCases.map(item => <option key={item.id} value={item.id}>{item.case_key} · {item.title}</option>)}
          </select></label><button type="submit" disabled={busy || !linkCaseId}>关联已有用例</button>
        </form>}
      </section>
      {planning.reuse && <div className="planning-reuse-detail">
        <p><strong>建议：{decision ? planningActionLabels[decision.action] : "待判断"}</strong> · {decision?.reason ?? "尚未记录处理判断，不能据此认定没有可复用的历史用例。"}</p>
        {onChooseReuse && <label>本次处理方式 <select aria-label="本次处理方式" disabled={busy || !editable}
          value={planning.reuse.user_choices?.[detail.id] ?? "suggested"}
          onChange={event => void onChooseReuse(detail.id, event.target.value as "suggested" | "new" | "exclude" | "copy")}>
          <option value="suggested">{decision ? `使用建议：${planningActionLabels[decision.action]}` : "暂无建议（默认新增）"}</option>
          {decision?.action === "reuse" && decision.source?.kind === "formal" && <option value="copy">复制原文为新用例</option>}<option value="new">重新生成，不复用正文</option><option value="exclude">不纳入本次</option>
        </select></label>}
        <p>本批比较 {decision?.compared_source_count ?? 0} 条，另有 {decision?.omitted_source_count ?? 0} 条未进入本批比较。</p>
        <p>当前选择：{planningActionLabels[pointAction(planning, detail.id)]}{!decision && !planning.reuse.user_choices?.[detail.id] ? "（默认处理方式，尚无复用判断）" : ""}。修改选择会保存为新的规划版本。</p>
        {decision?.source && <details open><summary>历史用例原文 · {decision.source.label} / {decision.source.locator}</summary>
          <p><strong>{decision.source.snapshot?.title}</strong></p>
          <p>前置条件：{decision.source.snapshot?.preconditions.join("；")}</p>
          <ol>{decision.source.snapshot?.steps.map((step, index) => <li key={index}>
            <p>操作：{step.action || "—"}</p><p>预期：{step.expected || "—"}</p>
          </li>)}</ol>
        </details>}
      </div>}
      {detail.source_refs?.map((ref, index) => <p key={index}>{ref.label} {ref.locator}：{ref.excerpt}</p>)}
    </aside>}
    <div className="test-planning-canvas">
      <ReactFlow nodes={nodes} edges={edges} onNodesChange={measureNodes} minZoom={0.01} maxZoom={1.5}
        nodesDraggable={false} nodesConnectable={false} panOnScroll zoomOnScroll={false}>
        <PlanningViewport key={`${focused}:${depth}:${search}:${actionFilter}`} tree={tree} heights={heights} detailId={detailId} />
        <Controls showInteractive={false} fitViewOptions={{ maxZoom: 1, padding: 0.12 }} />
      </ReactFlow>
    </div>
    {detail && editable && <details className="planning-point-edit"><summary>编辑测试点</summary><PlanningPointEditor key={detail.id} point={detail} busy={busy} onSave={onSavePoint} /></details>}

  </section>;
}

function PlanningViewport({ tree, heights, detailId }: {
  tree: ReturnType<typeof layoutPlanningTree>;
  heights: ReadonlyMap<string, number>;
  detailId: string | null;
}) {
  const { viewportInitialized, setViewport } = useReactFlow();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const pointKey = `point:${detailId}`;
  const point = detailId ? tree.positions.get(pointKey) : undefined;
  const targetX = point?.x;
  const targetY = point && point.y + (heights.get(pointKey) ?? 0) / 2;
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!viewportInitialized || !width || !height || !tree.height) return;
    // Keep long plans readable. The fit control can still show the full tree on request.
    const minimum = width < 2 * planningNodeWidth ? 1 : 0.8;
    const zoom = Math.max(minimum, Math.min(1, (width - 32) / tree.width, (height - 32) / tree.height));
    const right = width - tree.width * zoom;
    const bottom = height - tree.height * zoom;
    if (targetX !== undefined && targetY !== undefined) lastPoint.current = { x: targetX, y: targetY };
    const target = lastPoint.current;
    const leafRight = ((target?.x ?? tree.firstLeafX) + planningNodeWidth) * zoom;
    const x = right >= 32 ? right / 2 : Math.min(16, Math.max(right - 16, width - 16 - leafRight));
    const y = bottom >= 32 ? bottom / 2 : Math.min(16, Math.max(bottom - 16, target ? height / 2 - target.y * zoom : 16));
    void setViewport({ x, y, zoom });
  }, [viewportInitialized, setViewport, width, height, tree.width, tree.height, tree.firstLeafX, targetX, targetY]);
  return null;
}

function PlanningPointEditor({ point, busy, onSave }: {
  point: TestPlanningDto["test_points"][number]; busy: boolean;
  onSave: (id: string, title: string, scenario: string, confirmedObjective?: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(point.title);
  const [scenario, setScenario] = useState(point.scenario || "");
  const [objective, setObjective] = useState(point.objective || "");
  const [confirmed, setConfirmed] = useState(false);
  const needsReview = point.executable === false;
  const valid = !!title.trim() && (!needsReview || (confirmed ? !!objective.trim() : objective === (point.objective || "")));
  return <form className="test-planning-toolbar" onSubmit={event => {
    event.preventDefault();
    if (valid) void onSave(point.id, title.trim(), scenario.trim(), confirmed ? objective.trim() : undefined);
  }}>
    <label>测试点 <input aria-label="测试点名称" value={title} maxLength={300} onChange={(event) => setTitle(event.target.value)} /></label>
    <label>业务场景 <input aria-label="业务场景名称" value={scenario} maxLength={300} onChange={(event) => setScenario(event.target.value)} /></label>
    {needsReview && <>
      <label>核对后的测试目标 <input value={objective} onChange={event => setObjective(event.target.value)} /></label>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        已复核测试目标和预期依据，确认该点可执行</label>
    </>}
    <button disabled={busy || !valid} type="submit">保存规划新版本</button>
  </form>;
}
