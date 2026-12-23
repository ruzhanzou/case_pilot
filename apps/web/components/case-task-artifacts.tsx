"use client";

import { CaseFilterBar } from "@/components/case-filter-bar";
import { CandidateEditorFields, canSaveCandidate } from "@/components/candidate-editor-fields";
import { ChevronRight, MessageSquare, MessageSquarePlus, Pencil, Check } from "lucide-react";
import { CaseTagBar, CaseTags } from "@/components/workspace-case-tags";
import { candidateReviewInfo, reviewSources, filterCaseTags, type CaseTagFilter, type workspaceAdoptions } from "@/lib/workspace-case-tags";
import { draftNumberInQuery } from "@/lib/workbench-case-list";
import { caseFieldValue, caseFilterFields, emptyCaseFilters, matchesCaseFilters, matchesFilters, type CaseFilters } from "@/lib/case-filters";
import { useTaskCaseNavigation } from "@/lib/use-case-navigation";


import { CandidateSource, CaseSource } from "@/components/workspace-case-sources";
import { CandidatePointLinks, DraftPoint } from "@/components/candidate-point-links";
import { splitCaseTitle } from "@/lib/case-display";
import type { PointScope } from "@/lib/use-point-scope";
import { WorkspacePlanTree } from "@/components/workspace-plan-tree";
import { previewSections, type PlanCase, type TreePoint } from "@/lib/workspace-plan-tree";
import { useRef, useState } from "react";
import { briefPointKey, casePointText, codexTestPoints, pointCaseGroups } from "@/lib/candidate-planning";
import { CaseReviewDrawer, ReviewCaseContent, ReviewDisclosure } from "@/components/case-review-drawer";
import { CaseIdentifier } from "@/components/case-automation";
import type { GenerationStage, ConversationDto, ConversationTarget, TestCaseDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { candidatesForTask, draftRevisionIds, resultTab, type WorkspaceTask } from "@/lib/workspace-tasks";
import { useI18n } from "@/lib/i18n";

const reviewFilterFields = [...caseFilterFields, ["source", "Source", "来源"]] as const;
type ReviewFilters = CaseFilters<typeof reviewFilterFields[number][0]>;

type Props = {
  readOnly?: boolean;
  onQuality: () => void;
  hasErrors: boolean;
  generationProgress?: GenerationStage | null;
  task: WorkspaceTask;
  conversation: ConversationDto;
  busy: boolean;
  cases: TestCaseDto[];
  selectedIds: ReadonlySet<string>;
  adoptions: ReturnType<typeof workspaceAdoptions>["byCandidate"];
  candidateDraft: WorkspaceCandidateDto | null;
  candidateHasUnsavedChanges: boolean;
  draftNumbers?: ReadonlyMap<string, number>;
  onDraftChange: (draft: WorkspaceCandidateDto | null) => void;
  onSaveCandidate: (draft: WorkspaceCandidateDto) => Promise<void>;
  onSelectTarget: (target: ConversationTarget, label: string) => void;
  onClearTargets: () => void;
  onModify: (candidate: WorkspaceCandidateDto) => void;
  onLocate: (id: string) => void;
  onInclude: (target: WorkspaceCandidateDto | WorkspaceCandidateDto[], included: boolean) => void;
  onCommit: (candidateIds: string[]) => void;
  onBrief: (version: number) => void;
  onPoint: (version: number, pointId: string) => void;
  pointScope: PointScope;
  onGenerate: (version: number) => void;
  pendingCandidateRefs?: string[];
  onReviewChanges?: () => void;
};

export function editableDrafts(task: WorkspaceTask, conversation: ConversationDto, candidates: WorkspaceCandidateDto[], readOnly: boolean) {
  if (readOnly || ["cancelled", "not_applied", "superseded"].includes(task.status)) return [];
  const current = new Map(conversation.candidates.map(item => [item.id, item.version]));
  return candidates.filter(item => item.status === "candidate" && current.get(item.id) === item.version);
}

function taskBrief(task: WorkspaceTask, conversation: ConversationDto) {
  const generation = task.message.intent === "CASE_GENERATE" ? task : task.versions?.findLast(round => round.operation?.intent === "CASE_GENERATE");
  const latest = conversation.test_briefs.at(-1);
  // Manual saves keep the operation, while the original message stays pinned to its receipt.
  if (latest?.status === "draft" && conversation.context.phase === "brief_review" &&
      latest.source_operation_id && latest.source_operation_id === generation?.operation?.id &&
      generation.operation.status === "awaiting_confirmation") return latest;
  return conversation.test_briefs.findLast(item => item.version === generation?.message.metadata.brief_version)
    ?? (generation?.operation && conversation.test_briefs.findLast(item => item.source_operation_id === generation.operation?.id));
}

function adoptedCase(candidate: WorkspaceCandidateDto, adoptions: Props["adoptions"]) {
  const receipt = adoptions.get(candidate.id);
  return candidate.status === "incorporated" && receipt?.version === candidate.version ? receipt.current : undefined;
}

export function WorkspaceTestPlan({ task, conversation, onBrief, adoptions, onLocate, cases, onGenerate, onPoint, busy, pointScope: scope }:
  Pick<Props, "conversation" | "onBrief" | "adoptions" | "onLocate" | "cases"> &
  { task?: WorkspaceTask; pointScope?: Props["pointScope"]; onGenerate?: Props["onGenerate"]; onPoint?: Props["onPoint"]; busy?: boolean }) {
  const { pick } = useI18n();
  const rows = candidatesForTask(task, conversation);
  const latest = conversation.test_briefs.at(-1);
  const brief = task ? taskBrief(task, conversation) : !latest?.source_operation_id ? latest : undefined;
  const points = pointCaseGroups(conversation, rows, brief);
  const planId = [conversation.id, conversation.collection_id, task?.id, brief?.id, brief?.version].join(":");
  const planning = brief?.content.planning;
  const pointIds = new Map((planning?.test_points ?? []).map(p => [briefPointKey(brief!.version, p.id), p.id]));
  const hasScope = !!onGenerate && pointIds.size > 0 && !!scope;
  const blocked = new Map((planning?.test_points ?? []).filter(point => point.executable === false)
    .map(point => [briefPointKey(brief!.version, point.id), point.executable_analysis]));
  const live = new Map(conversation.candidates.map(row => [row.id, row.version]));
  const previewId = task?.message.metadata.preview_message_id;
  const source = conversation.messages.find(message => message.id === previewId && message.role === "assistant" && message.status === "completed");
  const preview = source?.metadata.chat_preview;
  const restored = preview && typeof preview === "object" && "points" in preview && Array.isArray(preview.points);
  const topic = preview && typeof preview === "object" && "topic" in preview && typeof preview.topic === "string"
    ? preview.topic : undefined;
  const linkedDrafts = new Set(points.flatMap(point => point.candidates.map(row => row.id)));
  const unlinked = brief ? [] : rows.filter(row => row.ref.startsWith("codex-") && !linkedDrafts.has(row.id));
  if (!brief && !points.length && !unlinked.length) return <p className="principle-empty">{pick("No test plan for this result.", "当前结果暂无测试计划。")}</p>;

  const assets = new Map(cases.map(item => [item.id, item]));
  const links = new Map<string, PlanCase[]>();
  for (const link of conversation.planning_case_links ?? []) {
    if (!brief || link.brief_version !== brief.version) continue;
    const asset = assets.get(link.test_case_id);
    const current = !link.stale && asset?.current_revision_id === link.revision_id;
    const key = briefPointKey(brief.version, link.test_point_id);
    const group = links.get(key) ?? [];
    group.push({ key: link.test_case_id, label: `${link.case_key} · ${link.title}`,
      state: current ? "formal" : "stale", target: current ? link.test_case_id : undefined });
    links.set(key, group);
  }

  // Old chat previews had one module and a platform per scenario. Only group
  // by the platform when the original scenario confirms that exact prefix.
  const byPlatform = !!restored && points.length > 0 && points.every(point => {
    const platform = point.candidates[0]?.snapshot.tags?.[0];
    return !point.candidates[0]?.snapshot.test_feature && platform && point.label.startsWith(platform + " · ");
  });
  const treePoints: TreePoint[] = points.map(point => {
    const linked = new Map<string, PlanCase>();
    for (const row of point.candidates) {
      const formal = adoptedCase(row, adoptions);
      const current = row.status === "candidate" && live.get(row.id) === row.version;
      const target = formal?.id ?? (current ? row.id : undefined);
      const key = target ?? row.id;
      linked.set(key, {
        key, label: [formal?.case_key, row.snapshot.title].filter(Boolean).join(" · "),
        state: formal ? "formal" : current ? "draft" : "historical", target,
        preview: formal ? assets.get(formal.id) : current ? row.snapshot : undefined,
      });
    }
    for (const link of links.get(point.key) ?? []) linked.set(link.key, link);
    const platform = point.candidates[0]?.snapshot.tags?.[0];
    const feature = byPlatform ? { key: platform, name: platform } : point.feature;
    const label = blocked.has(point.key)
      ? [point.label, blocked.get(point.key) || pick("Needs clarification", "待澄清")].join(" · ")
      : byPlatform ? point.label.slice((platform + " · ").length) : point.label;
    return { key: point.key, label, feature, platform: byPlatform ? platform : undefined, cases: [...linked.values()] };
  });
  if (byPlatform && source) {
    const scenes = previewSections(source.content, treePoints.map(point => point.label));
    if (scenes) for (const point of treePoints) point.scene = scenes.get(point.label);
  }
  const title = brief?.content.test_object || topic || conversation.title || pick("Test plan", "测试计划");
  return <section className="workspace-test-plan" aria-label={pick("Test points", "测试点")}>
    {(brief || !points.length || onGenerate) && <header>
      <h3>{brief ? pick("Test scope", "测试范围") + " · V" + brief.version
        : pick("Test points", "测试点") + " · " + points.length}</h3>
      {brief && <button type="button" onClick={() => onBrief(brief.version)}>{pick("View full brief", "查看完整说明")}</button>}
      {onGenerate && brief && <button className="plan-confirm" type="button" disabled={busy || (hasScope && !scope.selected.size)}
        onClick={() => onGenerate(brief.version)}>
        {pick("Confirm scope and generate", "确认范围并生成用例")}{hasScope && scope.selected.size !== pointIds.size && ` · ${scope.selected.size}`}</button>}
    </header>}
    {unlinked.length > 0 && <details>
      <summary>{pick(`${unlinked.length} drafts without a test point`, `${unlinked.length} 条候选未关联测试点`)}</summary>
      <ul>{unlinked.map(row => <li key={row.id}>{row.snapshot.title}</li>)}</ul>
    </details>}
    {!brief && !previewId && task?.request?.content && <details>
      <summary>{pick("Generation request", "生成需求")}</summary><p>{task.request.content}</p>
    </details>}
    {brief && <>
      {!points.length && <strong>{title}</strong>}
      {!!brief.content.scope?.length && <p>{brief.content.scope.join(" · ")}</p>}
      {brief.content.open_questions?.map((item, index) => <p key={item.id ?? index}>{item.question}</p>)}
    </>}
    {points.length > 0 && <WorkspacePlanTree key={planId} planId={planId} title={title} points={treePoints}
      scope={hasScope ? scope : undefined}
      onInspect={brief && onPoint ? key => onPoint(brief.version, pointIds.get(key)!) : undefined}
      showCount={!brief && !onGenerate}
      help={restored ? pick("Original chat scenarios. Expand a point to find its existing cases.",
        "测试点来自原对话草案，展开可查看关联用例，无需重新生成。") : undefined}
      grouping={byPlatform ? "platform" : "feature"} onLocate={onLocate} />}
  </section>;
}

export function CaseTaskArtifacts({
  readOnly = false, onQuality, hasErrors, task, conversation, busy, cases, selectedIds, adoptions, onSelectTarget,
  candidateDraft, candidateHasUnsavedChanges, draftNumbers, onDraftChange, onSaveCandidate,
  onClearTargets, onModify, onLocate, onInclude, onCommit, onBrief, onPoint, onGenerate, pointScope, onReviewChanges,
  generationProgress, pendingCandidateRefs = [],
}: Props) {
  const { pick } = useI18n();
  const [candidateSearch, setCandidateSearch] = useState("");
  const [filters, setFilters] = useState<ReviewFilters>(emptyCaseFilters);
  const [tag, setTag] = useState<CaseTagFilter>("all");
  const [editingId, setEditingId] = useState("");
  const [savingRow, setSavingRow] = useState<WorkspaceCandidateDto | null>(null);
  const [saveError, setSaveError] = useState("");
  const editor = useRef<HTMLFieldSetElement>(null);
  const drawerInclude = useRef<HTMLInputElement>(null);
  const candidates = candidatesForTask(task, conversation);
  const targetId = (item: WorkspaceCandidateDto) => adoptedCase(item, adoptions)?.id ?? item.id;
  const displayId = (item: WorkspaceCandidateDto) => adoptedCase(item, adoptions)?.case_key ??
    (item.ref.startsWith("codex-") ? pick("Draft ", "候选 ") + (draftNumbers?.get(item.id) ?? item.position + 1) : item.ref);
  const query = candidateSearch.trim().toLocaleLowerCase();
  const requestedNumber = draftNumberInQuery(query);
  const info = new Map(candidates.map(item => [item.id, candidateReviewInfo(item, conversation)]));
  const searched = candidates.filter(item => {
    // Keep the original match until the save and refresh finish. A changed
    // title can otherwise remove the drawer before we advance to the next row.
    const snapshot = item.id === savingRow?.id ? savingRow.snapshot : item.snapshot;
    const key = displayId(item);
    const matches = requestedNumber !== null && item.ref.startsWith("codex-") && !adoptedCase(item, adoptions)
      ? draftNumberInQuery(key) === requestedNumber
      : !query || [key, item.ref, snapshot.title, snapshot.module, casePointText(conversation, item)].join(" ").toLocaleLowerCase().includes(query);
    return matches && matchesFilters(filters, field => field === "source" ? info.get(item.id)?.source
      : field === "case_key" ? key : caseFieldValue(snapshot, field));
  });
  const { matches: visibleCandidates, counts } = filterCaseTags(searched, tag, item => info.get(item.id)?.stage);
  // Use the whole batch so the row layout stays stable while filtering.
  const showModule = candidates.some(item => item.snapshot.module !== candidates[0].snapshot.module);
  const review = useTaskCaseNavigation(visibleCandidates.map(item => item.id));
  if (editingId && review.active !== editingId) setEditingId("");
  // Only a new reply can move an open drawer. Loading history or browsing
  // another row must not keep snapping back to an earlier edit.
  const reply = conversation.messages.at(-1);
  const [lastReplyId, setLastReplyId] = useState(reply?.id);
  if (reply?.id !== lastReplyId) {
    setLastReplyId(reply?.id);
    if (review.active && reply?.role === "assistant" && !readOnly && !candidateHasUnsavedChanges) {
      const updated = draftRevisionIds(reply.metadata.codex_work);
      const next = updated.find(id => visibleCandidates.some(candidate => candidate.id === id));
      if (next && !updated.includes(review.active)) review.open(next);
    }
  }
  if (task.message.intent === "CASE_QUERY") {
    const snapshots = task.operation?.result.query_cases;
    if (!Array.isArray(snapshots)) return null;
    return <QueryResults key={task.id} snapshots={snapshots as TestCaseDto[]} cases={cases} onLocate={onLocate} />;
  }
  const generation = task.message.intent === "CASE_GENERATE" ? task : task.versions?.findLast(round => round.operation?.intent === "CASE_GENERATE");
  if (!generation) return null;
  const brief = taskBrief(task, conversation);
  const currentBrief = conversation.test_briefs.at(-1);
  const canConfirmBrief = !readOnly && brief && brief.id === currentBrief?.id && brief.status === "draft" &&
    conversation.context.phase === "brief_review" && !brief.content.open_questions.some(item => item.blocking) &&
    brief.content.asset_selection?.status !== "awaiting_confirmation" && brief.content.generation_strategy !== "select";
  if (resultTab(task) === "plan" && brief) return <WorkspaceTestPlan task={task} conversation={conversation}
    onBrief={onBrief} onPoint={onPoint} adoptions={adoptions} onLocate={onLocate} cases={cases} busy={busy}
    pointScope={pointScope} onGenerate={canConfirmBrief ? onGenerate : undefined} />;
  const drafts = editableDrafts(task, conversation, candidates, readOnly);
  const draftIds = new Set(drafts.map(item => item.id));
  const interactive = !readOnly && !["cancelled", "not_applied", "superseded"].includes(task.status);
  const canEdit = interactive && drafts.length > 0;
  const unsaved = candidateHasUnsavedChanges ? candidateDraft : null;
  const activeRow = visibleCandidates[review.index];
  const editing = activeRow && draftIds.has(activeRow.id) && activeRow.id === (unsaved?.id ?? savingRow?.id ?? editingId)
    ? unsaved ?? activeRow : null;
  const nextDraft = editing ? visibleCandidates.slice(review.index + 1).find(item => draftIds.has(item.id)) : undefined;
  const canSave = editing && canSaveCandidate(editing);
  const edit = (candidate: WorkspaceCandidateDto) => {
    if (unsaved && unsaved.id !== candidate.id && !window.confirm(pick(
      `Discard unsaved changes to ${displayId(unsaved)}?`,
      `放弃 ${displayId(unsaved)} 未保存的修改？`,
    ))) return;
    if (unsaved?.id !== candidate.id) onDraftChange(candidate);
    setSaveError("");
    setEditingId(candidate.id);
    review.open(candidate.id);
  };
  const finishEditing = () => {
    setEditingId("");
    setSaveError("");
    // Removing the focused input would otherwise send arrow keys to the list.
    const body = editor.current?.closest<HTMLElement>(".case-drawer-body");
    body?.focus({ preventScroll: true });
    body?.scrollTo({ top: 0 });
  };
  const save = async (next?: WorkspaceCandidateDto) => {
    if (!editing || busy || !canSave) return;
    const current = editor.current;
    setSaveError("");
    try {
      if (unsaved) {
        setSavingRow(activeRow);
        await onSaveCandidate(editing);
      }
      // Never reopen a drawer the reviewer closed or moved away from during a save.
      if (!current?.isConnected) return;
      if (next) {
        onDraftChange(next);
        setEditingId(next.id);
        review.open(next.id);
      } else finishEditing();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : pick("Failed to save candidate", "候选保存失败"));
    } finally {
      setSavingRow(null);
    }
  };
  const visibleIds = new Set(visibleCandidates.map(item => item.id));
  const included = drafts.filter(item => item.included);
  const visibleDrafts = drafts.filter(item => visibleIds.has(item.id));
  const visibleIncluded = visibleDrafts.filter(item => item.included);
  const filtered = !!query || tag !== "all" || filters.conditions.some(condition => condition.value.trim());
  const hiddenIncluded = included.length - visibleIncluded.length;
  const pendingReview = (item: WorkspaceCandidateDto) => pendingCandidateRefs.includes(item.ref);
  const needsReview = included.some(pendingReview);
  const commitBlocked = busy || candidateHasUnsavedChanges || !!savingRow;
  const visibleTargets = new Set(visibleCandidates.map(targetId).filter(id => selectedIds.has(id)));
  const hiddenTargets = selectedIds.size - visibleTargets.size;
  const statusLabels: Record<string, string> = {
    generating: pick("Preview", "生成预览"),
    discarded: pick("Deleted candidate", "已删除候选"),
    excluded: pick("Not included", "未纳入"),
    archived: pick("Historical candidate", "历史候选"),
  };
  return <div className="task-generation-results">
    {brief && (!candidates.length || canConfirmBrief) && <details key={`${brief.id}-${Boolean(canConfirmBrief)}`} className="task-brief-result" open={Boolean(canConfirmBrief) || brief.content.open_questions.length > 0}>
      <summary><strong>{pick("Test scope", "测试范围")} · V{brief.version}</strong><span>{brief.content.test_object}</span></summary>
      <div className="task-brief-body"><p>{brief.content.test_object}</p><p>{brief.content.scope.join(" · ")}</p>
        {brief.content.open_questions.length > 0 && <ul>{brief.content.open_questions.map((item, index) => <li key={item.id ?? index}>{item.question}</li>)}</ul>}
        <div className="task-brief-actions"><button type="button" onClick={() => onBrief(brief.version)}>{pick("View full brief", "查看完整说明")}</button>
          {canConfirmBrief && <button type="button" disabled={busy || (!!brief.content.planning?.test_points && !pointScope.selected.size)}
            onClick={() => onGenerate(brief.version)}>{pick("Confirm scope and generate", "确认范围并生成用例")}
            {brief.content.planning?.test_points && ` · ${pointScope.selected.size}`}</button>}</div>
      </div>
    </details>}
    {generationProgress?.total_count && <section className="generation-progress-card" aria-label={pick("Generation progress", "生成进度")}>
      <strong>{pick(`${generationProgress.generated_count ?? 0} / ${generationProgress.total_count} cases ready for review`, `待审阅 ${generationProgress.generated_count ?? 0} / ${generationProgress.total_count} 条`)}</strong>
      <progress max={generationProgress.total_count} value={generationProgress.generated_count ?? 0} aria-label={pick("Cases ready for review", "待审阅用例数量")} />
      {generationProgress.active_batches?.length ? generationProgress.active_batches.map((batch) => <p key={batch.start}>{pick(`Cases ${batch.start}–${batch.start + batch.count - 1}`, `第 ${batch.start}–${batch.start + batch.count - 1} 条`)} · {batch.stage === "test_case.grounded" ? pick("Checking requirements", "核对需求中") : pick("Generating", "生成中")}{batch.retry_attempt > 0 ? pick(" · Retrying", " · 重试中") : ""}</p>) : (
<p>{generationProgress.name === "test_case.grounded" ? pick("Checking this batch against the original requirements", "正在根据原始需求核对本批用例") : pick("Generating the next batch", "正在生成下一批用例")}{generationProgress.batch_start_index && generationProgress.batch_count ? pick(` · Cases ${generationProgress.batch_start_index}–${generationProgress.batch_start_index + generationProgress.batch_count - 1}`, ` · 第 ${generationProgress.batch_start_index}–${generationProgress.batch_start_index + generationProgress.batch_count - 1} 条`) : ""}</p>
      )}
      {!!generationProgress.retry_attempt && <p role="status">{pick("Repairing incomplete cases; completed cases are preserved.", "正在修复未完成用例，已完成结果已保留。")}</p>}
      <small>{pick("Completed cases appear below after basic checks. Review them before accepting; unresolved items will be listed.", "通过基础校验的用例会展示在下方；生成结束后请人工审核再采纳，未完成项会单独列出。")}</small>
    </section>}
    {candidates.length > 0 && <section id={review.listId} className="task-result-cases" data-testid="workspace-case-sources" aria-label={pick("Candidate results", "候选结果")}
      onKeyDown={event => {
        if (event.key !== "Enter" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
            event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        const target = event.target as HTMLElement;
        const dialog = target.closest("dialog");
        const rowCheckbox = target instanceof HTMLInputElement && target.matches('.task-row-actions input[type="checkbox"]');
        const checkbox = rowCheckbox ? target : drawerInclude.current;
        if (!checkbox || (target !== checkbox && target !== dialog && !target.matches(".case-drawer-body"))) return;
        event.preventDefault();
        if (event.repeat || checkbox.disabled) return;
        // Saving temporarily disables the checkbox. Keep keyboard navigation in the drawer.
        if (dialog && target === checkbox) dialog.querySelector<HTMLElement>(".case-drawer-body")?.focus({ preventScroll: true });
        checkbox.click();
      }}
      onKeyDownCapture={event => {
        if (!editing || !(event.target as HTMLElement).closest("dialog")) return;
        const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
        if (composing && event.key === "Escape") event.stopPropagation();
        if ((!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "s") return;
        event.preventDefault();
        event.stopPropagation();
        if (!composing && !event.repeat) void save();
      }}>
      {hasErrors && <button type="button" className="task-review-alert" onClick={onQuality}>
        {pick("Review errors recorded during generation", "查看生成时记录的错误")}
      </button>}
      <header>
        <CaseTagBar value={tag} counts={counts} onChange={setTag} />
        {canEdit && <div className="task-bulk-inclusion" role="group" aria-label={pick("Drafts for adoption", "勾选待采纳候选")}>
          <button type="button" disabled={commitBlocked || visibleIncluded.length === visibleDrafts.length}
            onClick={() => onInclude(visibleDrafts, true)}>
            {filtered ? pick("Select matches", "全选筛选结果") : pick("Select all", "全选")}
          </button>
          <button type="button" disabled={commitBlocked || !visibleIncluded.length}
            onClick={() => onInclude(visibleDrafts, false)}>
            {filtered ? pick("Exclude matches", "排除筛选结果") : pick("Exclude all", "全部排除")}
          </button>
        </div>}
        <CaseFilterBar value={filters} onChange={setFilters} fields={reviewFilterFields} choices={{ source: reviewSources }}
          onClearExtra={candidateSearch || tag !== "all" ? () => { setCandidateSearch(""); setTag("all"); } : undefined}
          summary={visibleCandidates.length < candidates.length ? `${visibleCandidates.length} / ${candidates.length}` : undefined}>
          <input type="search" aria-label={pick("Search candidate results", "搜索候选结果")}
            placeholder={pick("Search title, ID, module or test point", "搜索标题、编号、模块或测试点")}
            value={candidateSearch} onChange={event => setCandidateSearch(event.target.value)} />
        </CaseFilterBar>
        {canEdit && <div className="task-candidate-actions">
          <span className="task-included-count" aria-live="polite">
            {pick(`Drafts · ${included.length} / ${drafts.length} checked`, `待采纳候选 · 已勾选 ${included.length} / ${drafts.length}`)}
          </span>
          {hiddenIncluded > 0 && <button type="button" className="is-primary"
            disabled={commitBlocked || !visibleIncluded.length || visibleIncluded.some(pendingReview)}
            onClick={() => onCommit(visibleIncluded.map(item => item.id))}>
            {pick(`Add checked matches only (${visibleIncluded.length})`, `仅纳入筛选内勾选项（${visibleIncluded.length}）`)}
          </button>}
          <button type="button" className={hiddenIncluded ? undefined : "is-primary"}
            disabled={commitBlocked || needsReview || !included.length} onClick={() => onCommit(included.map(item => item.id))}>
            {hiddenIncluded
              ? pick(`Add all checked to collection (${included.length})`, `纳入全部勾选（${included.length}）`)
              : pick(`Add to collection (${included.length})`, `纳入正式集合（${included.length}）`)}
          </button>
        </div>}
      </header>
      {candidates.some(item => item.status === "generating") && <p role="status" data-testid="generation-batch-preview">{pick("Batch preview — results appear as they finish. Adoption is available after generation and validation complete.", "分批预览：已生成内容会逐批更新，整轮生成和校验完成后可采纳。")}</p>}
      {needsReview && <div><p role="status">{pick("Review the AI changes for selected candidates before adding them to the official collection.", "所选候选存在待审阅的 AI 修改，请先采纳或丢弃建议，再纳入正式集合。")}</p>{!readOnly && onReviewChanges && <button type="button" disabled={busy} onClick={onReviewChanges}>{pick("Review AI changes", "审阅 AI 修改")}</button>}</div>}
      {unsaved && draftIds.has(unsaved.id) && !editing && <div role="status" className="task-hidden-targets">
        <span>{pick(`${displayId(unsaved)} has unsaved changes.`, `${displayId(unsaved)} 有未保存的修改。`)}</span>
        {visibleIds.has(unsaved.id)
          ? <button type="button" disabled={busy} onClick={() => edit(unsaved)}>{pick("Continue editing", "继续编辑")}</button>
          : <button type="button" onClick={() => { setCandidateSearch(""); setTag("all"); setFilters(emptyCaseFilters); }}>
            {pick("Clear filters to show draft", "清空筛选查看草稿")}
          </button>}
      </div>}
      {hiddenTargets > 0 && <div role="status" className="task-hidden-targets">
        <span>{pick(
          `${selectedIds.size} in chat · ${hiddenTargets} outside these results`,
          `对话引用 ${selectedIds.size} 条，含当前结果外 ${hiddenTargets} 条`,
        )}</span>
        <button type="button" disabled={busy} onClick={onClearTargets}>{pick("Clear references", "清空引用")}</button>
      </div>}
      {hiddenIncluded > 0 && canEdit && <p className="task-filter-note">{pick(
        `${visibleIncluded.length} checked here and ${hiddenIncluded} cases outside these results.`,
        `已勾选纳入 ${included.length} 条，其中筛选内 ${visibleIncluded.length} 条，筛选外 ${hiddenIncluded} 条。`,
      )}</p>}
      {!visibleCandidates.length && <p role="status">{pick("No matching candidates. Clear the filter to view all.", "没有匹配的候选用例，可清除筛选查看全部。")}</p>}
      {visibleCandidates.map(candidate => {
        const editable = canEdit && draftIds.has(candidate.id);
        const formal = adoptedCase(candidate, adoptions);
        const isSelected = selectedIds.has(targetId(candidate));
        const { stage, origin, source } = info.get(candidate.id)!;
        const codex = candidate.ref.startsWith("codex-");
        const identifier = displayId(candidate);
        const title = splitCaseTitle(candidate.snapshot.title);
        const rowId = codex && !formal ? null : identifier;
        const rowModule = showModule ? candidate.snapshot.module : null;
        const pointCount = candidate.snapshot.test_point_ids?.length ?? 0;
        const priority = candidate.snapshot.priority;
        const status = statusLabels[candidate.status];
        return <ReviewDisclosure key={candidate.id} review={review} id={candidate.id} summary={<>
          <span className="task-candidate-summary" data-compact={!!rowId && !showModule}>
            {(rowId || rowModule) && <span className="task-row-info">
              <span className="case-row-meta">
                {rowId && <span title={candidate.ref}>{rowId}</span>}
                {rowModule && <span title={rowModule}>{rowModule}</span>}
              </span>
            </span>}
            <span className="task-title-source">
              <strong className="task-candidate-title" title={candidate.snapshot.title}>{title.code && <span className="case-title-code">{title.code} </span>}{title.text}</strong>
              <CaseTags stage={stage} origin={origin} source={source} />
            </span>
            <span className="task-candidate-context">
              {status && <span className="task-candidate-state">{status}</span>}
              <CandidateSource candidate={candidate} conversation={conversation} />
              {!codex && pointCount > 0 && <span>{pick(`${pointCount} linked test points`, `关联测试点 ${pointCount} 个`)}</span>}
            </span>
          </span>
          {priority && <span className={`priority-badge priority-badge--${priority.toLowerCase()}`}>{priority}</span>}
          {interactive && (editable || formal) && <span className="task-row-actions">
            <button type="button" aria-pressed={isSelected} disabled={busy}
              className="chat-reference-toggle"
              title={isSelected ? pick("Remove from chat", "从对话中移除") : pick("Add to chat", "加入对话")}
              aria-label={pick(`Add to chat · ${identifier}`, `加入对话 · ${identifier}`)}
              onClick={() => formal ? onSelectTarget({ kind: "case", case_ids: [formal.id] }, formal.title)
                : onSelectTarget({ kind: "case", candidate_refs: [candidate.ref] }, candidate.snapshot.title)}>
              {isSelected ? <Check size={15} aria-hidden="true" /> : <MessageSquarePlus size={15} aria-hidden="true" />}
              <span>{isSelected ? pick("In chat", "已引用") : pick("Add to chat", "加入对话")}</span>
            </button>
            {editable && <>
              <button type="button" disabled={busy} aria-label={pick(`Edit ${identifier}`, `编辑 ${identifier}`)} title={pick("Edit", "编辑")}
                onClick={() => edit(candidate)}><Pencil size={16} /></button>
              <button type="button" disabled={busy} aria-label={pick(`Edit in chat ${candidate.ref}`, `对话修改 ${candidate.ref}`)}
                title={pick("Edit in chat", "对话修改")} onClick={() => onModify(candidate)}><MessageSquare size={16} /></button>
              <label title={pick("Include this case", "纳入此用例")}><input type="checkbox" aria-keyshortcuts="Enter" aria-label={pick(`Include ${candidate.ref}`, `纳入 ${candidate.ref}`)}
                checked={candidate.included} disabled={busy}
                onChange={() => onInclude(candidate, !candidate.included)} /><span className="sr-only">{pick("Include", "纳入集合")}</span></label>
            </>}
          </span>}
          <ChevronRight size={15} aria-hidden="true" />
        </>}>
          <CaseReviewDrawer dockOnWideScreen navigation={review} label={`${identifier} · V${formal?.revision_number ?? candidate.version}`}
            title={editing ? pick("Edit candidate", "编辑候选用例") : candidate.snapshot.title}
            actions={editing ? <>
              {saveError && <small role="alert">{saveError}</small>}
              {!canSave && <small role="status">{pick("Add a title, an action and a checkpoint.", "请填写标题、操作步骤和用例校验点。")}</small>}
              <button type="button" disabled={busy || !canSave} aria-keyshortcuts="Control+s Meta+s"
                title={pick("Save (Ctrl/⌘ + S)", "保存 (Ctrl/⌘ + S)")} onClick={() => void save()}>{pick("Save", "保存")}</button>
              <button type="button" disabled={busy || !canSave || !nextDraft}
                onClick={() => void save(nextDraft)}>{pick("Save and edit next", "保存并下一条")}</button>
              <button type="button" disabled={busy} onClick={() => {
                onDraftChange(candidate);
                finishEditing();
              }}>{pick("Cancel", "取消编辑")}</button>
            </> : editable && <>
              <label title={pick("Press Enter to toggle inclusion", "按 Enter 切换是否纳入")}>
                <input ref={drawerInclude} type="checkbox" aria-keyshortcuts="Enter" checked={candidate.included} disabled={busy}
                onChange={() => onInclude(candidate, !candidate.included)} />{pick("Include this case", "纳入此用例")}</label>
              <button type="button" disabled={busy} onClick={() => edit(candidate)}>{pick("Edit", "编辑")}</button>
              <button type="button" disabled={busy} onClick={event => {
                if (event.currentTarget.closest("dialog:modal")) review.dismiss();
                onModify(candidate);
              }}>
                {pick("Edit in chat", "对话修改")}
              </button>
            </>}>
            {editing ? <fieldset className="principle-candidate-editor" disabled={busy} ref={editor}>
              <CandidateEditorFields focusTitle candidate={editing} onChange={draft => { setSaveError(""); onDraftChange(draft); }} />
            </fieldset> : <>
              {codex && <DraftPoint candidate={candidate} point={codexTestPoints(conversation.messages, candidate)} />}
              <ReviewCaseContent item={candidate.snapshot} badge={<CaseTags stage={stage} origin={origin} />} />
            </>}
            <CaseSource compact candidate={candidate} />
            {!codex && pointCount > 0 && <CandidatePointLinks candidate={candidate} conversation={conversation}
              onOpen={(version, point) => { review.dismiss(); onPoint(version, point); }} />}
          </CaseReviewDrawer>
        </ReviewDisclosure>;
      })}
    </section>}
  </div>;
}


export function QueryResults({ snapshots, cases, onLocate, current = false }: Pick<Props, "cases" | "onLocate"> & { snapshots: TestCaseDto[]; current?: boolean }) {
  const { pick } = useI18n();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(emptyCaseFilters);
  const [module, setModule] = useState("");
  const [page, setPage] = useState(0);
  const available = new Set(cases.map((item) => item.id));
  const modules = [...new Set(snapshots.map((item) => item.module))];
  const requestedNumber = current ? draftNumberInQuery(search) : null;
  const filtered = snapshots.filter(item => {
    if (!matchesCaseFilters(item, filters) || (module && (item.module || "__unassigned__") !== module)) return false;
    const number = requestedNumber !== null ? draftNumberInQuery(item.case_key) : null;
    if (number !== null) return number === requestedNumber;
    return [item.case_key, item.title, item.module, item.priority].join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  });
  const pageCount = Math.max(1, Math.ceil(filtered.length / 20));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(currentPage * 20, (currentPage + 1) * 20);
  const review = useTaskCaseNavigation(filtered.map(item => item.id), index => setPage(Math.floor(index / 20)));
  return <section className="task-query-results" aria-label={pick("Query results", "查询结果")}>
    <div className="task-query-toolbar">
      <strong>{pick(`${snapshots.length} matching cases`, `匹配 ${snapshots.length} 条用例`)}</strong>
      <span>{current ? pick("Current collection", "当前集合") : pick("Read-only result", "只读查询结果")}</span>
    </div>
    <CaseFilterBar value={filters} onChange={next => { setFilters(next); setPage(0); }}
      onClearExtra={search || module ? () => { setSearch(""); setModule(""); } : undefined}>
      <input type="search" aria-label={pick("Search query results", "搜索查询结果")} placeholder={pick("Search ID or title", "搜索编号或标题")} value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
      <select aria-label={pick("Filter by module", "按模块筛选")} value={module} onChange={(event) => { setModule(event.target.value); setPage(0); }}>
        <option value="">{pick("All modules", "全部模块")}</option>
        {modules.map((name) => <option key={name} value={name || "__unassigned__"}>{name || pick("Unassigned", "未分配模块")}</option>)}
      </select>
    </CaseFilterBar>
    <div id={review.listId} className="task-query-table-scroll">
      <table className="task-query-table">
        {!current && <caption>{pick("Cases at the time of this query. Open a case to see its current version.", "以下为查询时的用例快照，定位用例可查看当前版本。")}</caption>}
        <thead><tr>{[pick("Case ID", "用例编号"), pick("Title / details", "用例标题 / 详情"), pick("Module", "所属模块"), pick("Priority", "优先级"), pick("Action", "操作")].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{visible.map((item) => <tr key={item.id}>
          <td><CaseIdentifier item={item} /></td>
          <td>
            <ReviewDisclosure review={review} id={item.id} summary={item.title}>
              <CaseReviewDrawer navigation={review} title={item.title}
                label={`${item.case_key} · ${current ? pick("Current version", "当前版本") : pick("Query snapshot", "查询时快照")}`}
                actions={<button type="button" disabled={!available.has(item.id)}
                  onClick={() => { review.dismiss(); onLocate(item.id); }}>
                  {available.has(item.id) ? pick("Locate case", "定位用例") : pick("Unavailable", "已不可用")}
                </button>}>
                <ReviewCaseContent item={item} />
              </CaseReviewDrawer>
            </ReviewDisclosure>
          </td>
          <td>{item.module}</td><td><span className="task-query-priority" data-priority={item.priority}>{item.priority}</span></td>
          <td><button type="button" disabled={!available.has(item.id)} onClick={() => onLocate(item.id)}>{available.has(item.id) ? pick("Locate case", "定位用例") : pick("Unavailable", "已不可用")}</button></td>
        </tr>)}</tbody>
      </table>
      {!filtered.length && <p className="task-query-empty">{snapshots.length ? pick("No cases match these filters.", "没有符合筛选条件的用例。") : pick("No matching cases found.", "未找到匹配的用例。")}</p>}
    </div>
    <footer className="task-query-pagination"><span role="status">{pick(`${filtered.length} cases · Page ${currentPage + 1} / ${pageCount}`, `${filtered.length} 条用例 · 第 ${currentPage + 1} / ${pageCount} 页`)}</span><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{pick("Previous", "上一页")}</button><button type="button" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>{pick("Next", "下一页")}</button></footer>
  </section>;
}
