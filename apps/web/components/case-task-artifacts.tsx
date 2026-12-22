"use client";

import { CaseFilterBar } from "@/components/case-filter-bar";
import { CandidateEditorFields, canSaveCandidate } from "@/components/candidate-editor-fields";
import { ChevronRight, MessageSquare, Pencil, Sparkles, SquareCheck } from "lucide-react";
import { CaseTagBar, CaseTags } from "@/components/workspace-case-tags";
import { candidateStage, filterCaseTags, type CaseTagFilter, type workspaceAdoptions } from "@/lib/workspace-case-tags";
import { draftNumberInQuery } from "@/lib/workbench-case-list";
import { emptyCaseFilters, matchesCaseFilters } from "@/lib/case-filters";
import { useTaskCaseNavigation } from "@/lib/use-case-navigation";


import { CaseSource } from "@/components/workspace-case-sources";
import { CandidatePointLinks, DraftPoint } from "@/components/candidate-point-links";
import { useRef, useState } from "react";
import { candidateBrief, codexTestPoints } from "@/lib/candidate-planning";
import { pointAction } from "@/lib/planning-consumption";
import { CaseReviewDrawer, ReviewCaseContent, ReviewDisclosure } from "@/components/case-review-drawer";
import { CaseIdentifier } from "@/components/case-automation";
import type { GenerationStage, ConversationDto, ConversationTarget, TestCaseDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { candidatesForTask, draftRevisionIds, type WorkspaceTask } from "@/lib/workspace-tasks";
import { useI18n } from "@/lib/i18n";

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
  onToggleCandidate: (candidate: WorkspaceCandidateDto) => void;
  onCommit: (candidateIds: string[]) => void;
  onBrief: (version: number) => void;
  onPoint: (version: number, pointId: string) => void;
  onGenerate: () => void;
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
  return conversation.test_briefs.findLast(item => item.version === generation?.message.metadata.brief_version)
    ?? (generation?.operation && conversation.test_briefs.findLast(item => item.source_operation_id === generation.operation?.id));
}

export function WorkspaceTestPlan({ task, conversation, onBrief }: Pick<Props, "conversation" | "onBrief"> & { task?: WorkspaceTask }) {
  const { pick } = useI18n();
  const rows = candidatesForTask(task, conversation);
  const brief = (task && taskBrief(task, conversation)) ?? (!rows.length ? conversation.test_briefs.at(-1) : undefined);
  const points = brief?.content.planning?.test_points?.map(point => point.title)
    ?? [...new Set(rows.map(row => codexTestPoints(conversation.messages, row)).filter(Boolean))];
  if (!brief && !points.length) return <p className="principle-empty">{pick("No test plan for this result.", "当前结果暂无测试计划。")}</p>;
  return <section className="workspace-test-plan">
    {brief && <>
      <header><h3>{pick("Test scope", "测试范围")} · V{brief.version}</h3>
        <button type="button" onClick={() => onBrief(brief.version)}>{pick("View full brief", "查看完整说明")}</button>
      </header>
      <strong>{brief.content.test_object}</strong>
      {brief.content.scope.length > 0 && <p>{brief.content.scope.join(" · ")}</p>}
      {brief.content.open_questions.map((item, index) => <p key={item.id ?? index}>{item.question}</p>)}
    </>}
    {points.length > 0 && <><h3>{pick("Test points", "测试点")} · {points.length}</h3>
      <ol>{points.map((point, index) => <li key={index}>{point}</li>)}</ol>
    </>}
  </section>;
}

export function CaseTaskArtifacts({
  readOnly = false, onQuality, hasErrors, task, conversation, busy, cases, selectedIds, adoptions, onSelectTarget,
  candidateDraft, candidateHasUnsavedChanges, draftNumbers, onDraftChange, onSaveCandidate,
  onClearTargets, onModify, onLocate, onToggleCandidate, onCommit, onBrief, onPoint, onGenerate, onReviewChanges,
  generationProgress, pendingCandidateRefs = [],
}: Props) {
  const { pick } = useI18n();
  const [candidateSearch, setCandidateSearch] = useState("");
  const [filters, setFilters] = useState(emptyCaseFilters);
  const [tag, setTag] = useState<CaseTagFilter>("all");
  const [editingId, setEditingId] = useState("");
  const [savingRow, setSavingRow] = useState<WorkspaceCandidateDto | null>(null);
  const [saveError, setSaveError] = useState("");
  const editor = useRef<HTMLFieldSetElement>(null);
  const drawerInclude = useRef<HTMLInputElement>(null);
  const candidates = candidatesForTask(task, conversation);
  const adoptedCase = (candidate: WorkspaceCandidateDto) => {
    const receipt = adoptions.get(candidate.id);
    return candidate.status === "incorporated" && receipt?.version === candidate.version ? receipt.current : undefined;
  };
  const targetId = (item: WorkspaceCandidateDto) => adoptedCase(item)?.id ?? item.id;
  const displayId = (item: WorkspaceCandidateDto) => adoptedCase(item)?.case_key ??
    (item.ref.startsWith("codex-") ? pick("Draft ", "候选 ") + (draftNumbers?.get(item.id) ?? item.position + 1) : item.ref);
  const query = candidateSearch.trim().toLocaleLowerCase();
  const requestedNumber = draftNumberInQuery(query);
  const searched = candidates.filter(item => {
    // Keep the original match until the save and refresh finish. A changed
    // title can otherwise remove the drawer before we advance to the next row.
    const snapshot = item.id === savingRow?.id ? savingRow.snapshot : item.snapshot;
    const key = displayId(item);
    const matches = requestedNumber !== null && item.ref.startsWith("codex-") && !adoptedCase(item)
      ? draftNumberInQuery(key) === requestedNumber
      : !query || [key, item.ref, snapshot.title, snapshot.module].join(" ").toLocaleLowerCase().includes(query);
    return matches && matchesCaseFilters({ ...snapshot, case_key: key }, filters);
  });
  const stages = new Map(candidates.map(item => [item.id, candidateStage(item, conversation)]));
  const { matches: visibleCandidates, counts } = filterCaseTags(searched, tag, item => stages.get(item.id));
  // Use the whole batch so the row layout stays stable while filtering.
  const showModule = candidates.some(item => item.snapshot.module !== candidates[0].snapshot.module);
  const showStage = candidates.some(item => stages.get(item.id) !== "generate");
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
  const canConfirmBrief = !readOnly && brief && brief.id === currentBrief?.id && conversation.context.phase === "brief_review" && !brief.content.open_questions.some((item) => item.blocking);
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
  const visibleIncluded = included.filter(item => visibleIds.has(item.id));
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
          {canConfirmBrief && <button type="button" disabled={busy} onClick={onGenerate}>{pick("Confirm scope and generate", "确认范围并生成用例")}</button>}</div>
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
        <CaseFilterBar value={filters} onChange={setFilters}
          onClearExtra={candidateSearch || tag !== "all" ? () => { setCandidateSearch(""); setTag("all"); } : undefined}
          summary={visibleCandidates.length < candidates.length ? `${visibleCandidates.length} / ${candidates.length}` : undefined}>
          <input type="search" aria-label={pick("Search candidate results", "搜索候选结果")}
            placeholder={pick("Search title, ID or module", "搜索标题、编号或模块")}
            value={candidateSearch} onChange={event => setCandidateSearch(event.target.value)} />
        </CaseFilterBar>
        {canEdit && <div className="task-candidate-actions">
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
          `${selectedIds.size} selected for revision or reference · ${hiddenTargets} outside these results`,
          `改写或参考共选中 ${selectedIds.size} 条，含当前结果外 ${hiddenTargets} 条`,
        )}</span>
        <button type="button" disabled={busy} onClick={onClearTargets}>{pick("Clear selection", "清空选择")}</button>
      </div>}
      {hiddenIncluded > 0 && canEdit && <p className="task-filter-note">{pick(
        `${visibleIncluded.length} checked here and ${hiddenIncluded} cases outside these results.`,
        `已勾选纳入 ${included.length} 条，其中筛选内 ${visibleIncluded.length} 条，筛选外 ${hiddenIncluded} 条。`,
      )}</p>}
      {!visibleCandidates.length && <p role="status">{pick("No matching candidates. Clear the filter to view all.", "没有匹配的候选用例，可清除筛选查看全部。")}</p>}
      {visibleCandidates.map(candidate => {
        const editable = canEdit && draftIds.has(candidate.id);
        const formal = adoptedCase(candidate);
        const isSelected = selectedIds.has(targetId(candidate));
        const stage = stages.get(candidate.id);
        const codex = candidate.ref.startsWith("codex-");
        const identifier = displayId(candidate);
        const rowId = codex && !formal ? null : identifier;
        const rowModule = showModule ? candidate.snapshot.module : null;
        const rowStage = showStage ? stage : undefined;
        const pointCount = candidate.snapshot.test_point_ids?.length ?? 0;
        const priority = candidate.snapshot.priority;
        const status = statusLabels[candidate.status];
        return <ReviewDisclosure key={candidate.id} review={review} id={candidate.id} summary={<>
          <span className="task-candidate-summary" data-compact={!!rowId && !showModule && !showStage}>
            {(rowId || rowModule || rowStage) && <span className="task-row-info">
              {(rowId || rowModule) && <span className="case-row-meta">
                {rowId && <span title={candidate.ref}>{rowId}</span>}
                {rowModule && <span title={rowModule}>{rowModule}</span>}
              </span>}
              <CaseTags stage={rowStage} />
            </span>}
            <strong className="task-candidate-title" title={candidate.snapshot.title}>{candidate.snapshot.title}</strong>
            <span className="task-candidate-context">
              {status && <span className="task-candidate-state">{status}</span>}
              <CandidateSource candidate={candidate} conversation={conversation} />
              {!codex && pointCount > 0 && <span>{pick(`${pointCount} linked test points`, `关联测试点 ${pointCount} 个`)}</span>}
            </span>
          </span>
          {priority && <span className={`priority-badge priority-badge--${priority.toLowerCase()}`}>{priority}</span>}
          {interactive && (editable || formal) && <span className="task-row-actions">
            <button type="button" aria-pressed={isSelected} disabled={busy}
              title={formal ? pick(`Select case ${formal.case_key}`, `选择正式用例 ${formal.case_key}`) : pick("Select for AI edits or reference", "选中用于 AI 改写或参考")}
              aria-label={pick(`Select ${candidate.ref} for AI edits or reference`, `选择 ${candidate.ref} 用于 AI 改写或参考`)}
              onClick={() => formal ? onSelectTarget({ kind: "case", case_ids: [formal.id] }, formal.title)
                : onSelectTarget({ kind: "case", candidate_refs: [candidate.ref] }, candidate.snapshot.title)}>
              {isSelected ? <SquareCheck size={16} /> : <Sparkles size={16} />}
            </button>
            {editable && <>
              <button type="button" disabled={busy} aria-label={pick(`Edit ${identifier}`, `编辑 ${identifier}`)} title={pick("Edit", "编辑")}
                onClick={() => edit(candidate)}><Pencil size={16} /></button>
              <button type="button" disabled={busy} aria-label={pick(`Edit in chat ${candidate.ref}`, `对话修改 ${candidate.ref}`)}
                title={pick("Edit in chat", "对话修改")} onClick={() => onModify(candidate)}><MessageSquare size={16} /></button>
              <label title={pick("Include this case", "纳入此用例")}><input type="checkbox" aria-keyshortcuts="Enter" aria-label={pick(`Include ${candidate.ref}`, `纳入 ${candidate.ref}`)}
                checked={candidate.included} disabled={busy}
                onChange={() => onToggleCandidate(candidate)} /><span>{pick("Include", "纳入集合")}</span></label>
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
                onChange={() => onToggleCandidate(candidate)} />{pick("Include this case", "纳入此用例")}</label>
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
              <ReviewCaseContent item={candidate.snapshot} badge={<CaseTags stage={stage} />} />
            </>}
            {!!(candidate.snapshot.source_refs?.length || candidate.snapshot.reference_cases?.length) &&
              <CaseSource draft={candidate.snapshot} item={{ case_key: candidate.ref, source_refs: candidate.snapshot.source_refs }} />}
            {!codex && pointCount > 0 && <CandidatePointLinks candidate={candidate} conversation={conversation}
              onOpen={(version, point) => { review.dismiss(); onPoint(version, point); }} />}
          </CaseReviewDrawer>
        </ReviewDisclosure>;
      })}
    </section>}
  </div>;
}


function CandidateSource({ candidate, conversation }: Pick<Props, "conversation"> & { candidate: WorkspaceCandidateDto }) {
  const planning = candidateBrief(conversation, candidate)?.content.planning;
  const sources = (candidate.snapshot.test_point_ids ?? []).flatMap(id => {
    if (!planning?.test_points.some(point => point.id === id) || ["new", "exclude"].includes(pointAction(planning, id))) return [];
    const source = planning.reuse?.decisions.find(item => item.point_id === id)?.source;
    return source ? [source] : [];
  });
  const refs = sources.length ? sources : candidate.snapshot.source_refs ?? [];
  // The drawer retains the original request. Keep the row for document and case references.
  const labels = [...new Set(refs.filter(ref => !ref.locator?.startsWith("conversation_message:"))
    .map(ref => [ref.label, ref.locator].filter(Boolean).join(" / ")).filter(Boolean))];
  if (!labels.length) return null;
  return <span className="task-source-document" title={labels.join("；")}>
    {labels[0]}{labels.length > 1 ? ` +${labels.length - 1}` : ""}
  </span>;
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
