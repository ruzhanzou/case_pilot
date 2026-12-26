"use client";

import { CaseReviewDrawer, ReviewDisclosure } from "@/components/case-review-drawer";
import { CaseFilterBar } from "@/components/case-filter-bar";
import { emptyCaseFilters, matchesCaseFilters } from "@/lib/case-filters";
import { useTaskCaseNavigation } from "@/lib/use-case-navigation";
import { needsReviewDecision, selectedReviewFields } from "@/lib/workbench-review";
import { CircleAlert } from "lucide-react";
import { useState } from "react";
import { sourceRefText } from "@/lib/source-ref-text";
import { ReferenceSnapshot } from "@/components/reference-snapshot";
import type { CaseChangeItemDto, CaseChangeSetDto, TestCaseDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

const isDeletion = (item: CaseChangeItemDto) => item.operation === "delete" || item.field_diff.some(diff => diff.field === "delete");

type Props = {
  cases: TestCaseDto[];
  changeSet: CaseChangeSetDto;
  acceptedFields: Record<string, string[]>;
  busy: boolean;
  onToggleField: (ref: string, field: string) => void;
  onSelectFields?: (selection: Record<string, string[]>) => void;
  onApply: (refs: string[]) => Promise<void>;
  onAcceptUnchanged: () => Promise<void>;
  onDiscardItem: (ref: string) => Promise<void>;
  onReject: () => Promise<void>;
  onRefine?: () => void;
  onRetryIncomplete?: (refs: string[]) => void;
  onCandidates?: () => void;
};

export function CaseCollectionChanges({ cases, changeSet, acceptedFields, busy, onToggleField, onSelectFields, onApply, onAcceptUnchanged, onDiscardItem, onReject, onRefine, onRetryIncomplete, onCandidates }: Props) {
  const { pick } = useI18n();
  const [comparePrevious, setComparePrevious] = useState(false);
  const [query, setQuery] = useState("");
  const [reviewFilter, setReviewFilter] = useState("all");
  const [filters, setFilters] = useState(emptyCaseFilters);
  const filteredItems = changeSet.items.filter((item) => {
    const reviewed = ["applied", "rejected"].includes(item.status ?? "");
    const caseKey = item.base_snapshot.case_key ?? cases.find(row => row.id === item.ref)?.case_key ?? item.ref;
    if (!matchesCaseFilters({ ...item.base_snapshot, case_key: caseKey }, filters)) return false;
    return (reviewFilter === "all" || (reviewFilter === "pending" && needsReviewDecision(item)) || (reviewFilter === "unchanged" && !item.field_diff.length && item.quality?.passed !== false) || (reviewFilter === "reviewed" && reviewed)) && [caseKey, item.ref,
    item.base_snapshot.title, item.proposed_snapshot.title, item.base_snapshot.module,
    item.proposed_snapshot.module].some((value) => String(value ?? "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  });
  const review = useTaskCaseNavigation(filteredItems.map(item => item.ref));
  const version = Math.max(1, ...changeSet.items.map((item) => item.proposal_version ?? 1));
  const hasPrevious = changeSet.items.some((item) => item.previous_snapshot);
  const readOnly = changeSet.status !== "ready";
  const isDeleteChange = changeSet.items.some(isDeletion);
  const pendingItems = changeSet.items.filter(needsReviewDecision);
  const incompleteItems = pendingItems.filter(item => item.quality?.passed === false);
  const actionableItems = pendingItems.filter(item => item.quality?.passed !== false);
  const needsCompletionCount = incompleteItems.length;
  const acceptedCount = changeSet.items.filter(item => item.status === "applied").length;
  const discardedCount = changeSet.items.filter(item => item.status === "rejected").length;
  const reviewedCount = acceptedCount + discardedCount;
  const statusLabel = {
    generating: pick("Generating preview", "改写预览生成中"),
    superseded: pick("Superseded", "已有新版本"),
    no_changes: needsCompletionCount ? pick("Needs attention", "待完善") : pick("No changes needed", "无需修改"),
    applied: pick("Applied", "已应用"),
    rejected: pick("Discarded", "已丢弃"),
    conflict: pick("Version conflict", "版本冲突"),
    failed: pick("Failed", "失败"),
    ready: pick("Pending confirmation", "待确认"),
  }[changeSet.status];
  const checked = selectedReviewFields(changeSet, acceptedFields);
  const selectedRefs = Object.keys(checked).filter(ref => checked[ref].length);
  const selectedCount = selectedRefs.reduce((count, ref) => count + checked[ref].length, 0);
  const visibleChanges = filteredItems.filter(item => Object.hasOwn(checked, item.ref));
  const visibleRefs = visibleChanges.filter(item => checked[item.ref].length).map(item => item.ref);
  const hiddenSelection = selectedRefs.length - visibleRefs.length;
  const filtered = filteredItems.length < changeSet.items.length;
  const allChecked = !isDeleteChange && !filtered && actionableItems.length > 0 &&
    actionableItems.every(item => item.field_diff.every(diff => checked[item.ref]?.includes(diff.field)));

  return (
    <section data-status={changeSet.status} className="collection-changes collection-changes--inline" aria-label={pick("Review pending case changes", "审阅待确认用例变更")}>
      <ReferenceSnapshot binding={changeSet.reference_binding} />
      {changeSet && (
        <div className="collection-changes__review">
          <div className="collection-changes__summary">
            <strong className="sr-only">{isDeleteChange ? (readOnly ? pick("Deletion result", "删除结果") : pick("Confirm deletion", "删除确认")) : pick("Edit review", "修改审阅")}</strong>
            {readOnly && <span className="collection-changes__badge">{statusLabel}</span>}
            <span>{pick(`${changeSet.items.length} affected cases`, `涉及 ${changeSet.items.length} 条用例`)}</span>
            {reviewedCount > 0 && <span>{isDeleteChange
              ? pick(`Processed ${reviewedCount} · Pending ${pendingItems.length}`, `已处理 ${reviewedCount} 条 · 待确认 ${pendingItems.length} 条`)
              : pick(`Accepted ${acceptedCount} · Discarded ${discardedCount} · Pending ${pendingItems.length}`, `已采纳 ${acceptedCount} 条 · 已丢弃 ${discardedCount} 条 · 待审阅 ${pendingItems.length} 条`)
            }</span>}
          </div>
          {!!needsCompletionCount && <div className="collection-changes__incomplete">
            <p role="status">
              <CircleAlert size={16} aria-hidden="true" />
              {pick(
                `${needsCompletionCount} ${needsCompletionCount === 1 ? "case" : "cases"} did not complete this edit. Previous content is preserved and cannot be accepted as this result.`,
                `${needsCompletionCount} 条用例未完成本轮修改，已保留上一版内容，不能作为本轮结果采纳。`,
              )}
            </p>
            {(onRetryIncomplete || changeSet.status === "no_changes") && <div className="collection-changes__actions">
              {onRetryIncomplete && <button type="button" disabled={busy} onClick={() => onRetryIncomplete(incompleteItems.map(item => item.ref))}>
                {pick("Prepare retry instruction", "填写重试指令")}
              </button>}
              {changeSet.status === "no_changes" && <button type="button" disabled={busy} onClick={() => void onReject()}>
                {pick("Discard incomplete result", "丢弃未完成结果")}
              </button>}
            </div>}
          </div>}
          {changeSet.status === "generating" && <p role="status" data-testid="rewrite-batch-preview">{pick("Completed batches appear here. Review and accept after all batches finish.", "已完成的批次会逐批展示；全部改写完成后，即可审阅并采纳。")}</p>}
          {changeSet.status === "conflict" && <p role="alert">{pick("Cases changed after this proposal was created. Start a new rewrite using current versions.", "用例在方案生成后发生了变化，请基于最新版本重新发起改写。")}</p>}
          {!readOnly && <div className="collection-changes__actions collection-changes__toolbar">
            {!isDeleteChange && !comparePrevious && hiddenSelection > 0 &&
              <button type="button" disabled={busy} onClick={() => void onApply(selectedRefs)}>
                {pick(`Apply all checked (${selectedRefs.length})`, `应用全部勾选（${selectedRefs.length} 条）`)}
              </button>}
            <button type="button" disabled={busy} onClick={() => void onReject()}>
              {filtered ? pick("Cancel all pending changes", "取消全部待审变更") : pick("Cancel changes", "取消变更")}
            </button>
            {comparePrevious ?
              <button type="button" onClick={() => setComparePrevious(false)}>{pick("Review all changes before applying", "返回累计变化并确认")}</button> :
              allChecked ?
              <button type="button" disabled={busy} className="is-primary" onClick={() => void onApply(visibleRefs)}>
                {needsCompletionCount
                  ? pick(`Accept all completed (${actionableItems.length})`, `一键采纳已完成用例（${actionableItems.length} 条）`)
                  : pick(`Accept all remaining (${actionableItems.length})`, `一键采纳全部待审阅用例（${actionableItems.length} 条）`)}
              </button> :
              <button type="button" className={isDeleteChange ? "is-danger" : "is-primary"} disabled={busy || !visibleRefs.length}
                onClick={() => void onApply(visibleRefs)}>
                {isDeleteChange
                  ? hiddenSelection > 0 ? pick(`Confirm deletion of checked matches (${visibleRefs.length})`, `确认删除筛选内已选用例（${visibleRefs.length} 条）`) : pick("Apply selected deletions", "确认删除已选用例")
                  : hiddenSelection > 0 ? pick(`Apply checked matches only (${visibleRefs.length})`, `仅应用筛选内勾选项（${visibleRefs.length} 条）`) : pick("Apply selected changes", "应用已选修改")}
              </button>}
          </div>}
          {hasPrevious && <div className="collection-changes__actions"><button type="button" aria-pressed={!comparePrevious} onClick={() => setComparePrevious(false)}>{pick("All pending changes", "累计待应用变化")}</button><button type="button" aria-pressed={comparePrevious} onClick={() => setComparePrevious(true)}>{pick("Changes since previous proposal", "相对上一版变化")}</button></div>}
          {changeSet.items.length > 1 && <CaseFilterBar value={filters} onChange={setFilters}
            onClearExtra={query || reviewFilter !== "all" ? () => { setQuery(""); setReviewFilter("all"); } : undefined}
            summary={filteredItems.length < changeSet.items.length ? pick(`${filteredItems.length} results`, `${filteredItems.length} 条匹配`) : undefined}>
            <select aria-label={pick("Filter review status", "筛选审阅状态")} value={reviewFilter} onChange={event => setReviewFilter(event.target.value)}><option value="all">{pick("All cases", "全部用例")}</option><option value="pending">{pick("Pending changes", "待审阅修改")}</option><option value="unchanged">{pick("Unchanged", "无需修改")}</option><option value="reviewed">{pick("Reviewed", "已处理")}</option></select>
            <input aria-label={pick("Find changes by case or module", "按编号、标题或模块查找变更")} placeholder={pick("Case number, title or module", "编号、标题或模块")} value={query} onChange={(event) => setQuery(event.target.value)} />
          </CaseFilterBar>}
          {!readOnly && <div className="collection-changes__actions collection-changes__selection">
            <p role="status">{pick(`Selected ${selectedRefs.length} of ${changeSet.items.length} cases · ${selectedCount} changes`, `已选 ${selectedRefs.length}/${changeSet.items.length} 条用例 · ${selectedCount} 项变更`)}</p>
            {changeSet.items.length > 1 && !comparePrevious && onSelectFields && <>
              <button type="button" disabled={busy || !visibleChanges.length}
                onClick={() => onSelectFields(Object.fromEntries(visibleChanges.map(item => [item.ref, item.field_diff.map(diff => diff.field)])))}>
                {pick("Select matching changes", "选中匹配项的全部变更")}
              </button>
              <button type="button" disabled={busy || !visibleRefs.length}
                onClick={() => onSelectFields(Object.fromEntries(visibleRefs.map(ref => [ref, []])))}>
                {pick("Clear matching changes", "取消匹配项的全部变更")}
              </button>
            </>}
          </div>}
          {!readOnly && hiddenSelection > 0 && <p>{pick(
            `Selection includes ${hiddenSelection} cases outside these results.`,
            `已选范围包含筛选外的 ${hiddenSelection} 条用例。`,
          )}</p>}
          {!filteredItems.length && (changeSet.status !== "generating" || filtered) &&
            <p>{pick("No matching changes. Adjust or clear the filters.", "没有匹配的变更，请调整或清空筛选条件。")}</p>}
          <div id={review.listId} className="collection-changes__items">{filteredItems.map((item) => {
            const itemIsDelete = isDeletion(item);
            const itemIncomplete = item.quality?.passed === false;
            const checkedCount = checked[item.ref]?.length ?? 0;
            const itemReadOnly = readOnly || itemIncomplete || ["applied", "rejected"].includes(item.status ?? "");
            const diffs = comparePrevious && item.previous_snapshot
              ? ["title", "module", "priority", "case_type", "tags", "preconditions", "steps", "source_refs"].filter((field) => JSON.stringify(item.previous_snapshot?.[field]) !== JSON.stringify(item.proposed_snapshot[field])).map((field) => ({ field, before: item.previous_snapshot?.[field], after: item.proposed_snapshot[field] }))
              : item.field_diff;
            const title = String(item.base_snapshot.title ?? item.ref);
            const caseKey = String(item.base_snapshot.case_key ?? cases.find(row => row.id === item.ref)?.case_key ?? item.ref);
            return (
              <ReviewDisclosure key={item.ref} review={review} id={item.ref}
                summary={<><span>{title}<small className="change-item-reference">{caseKey}</small></span><small className="change-item-count">{item.status === "applied" ? (itemIsDelete ? (item.target_type === "candidate" ? pick("Discarded", "已丢弃") : pick("Deleted", "已删除")) : pick("Accepted", "已采纳")) : item.status === "rejected" ? (itemIsDelete ? pick("Kept", "已保留") : pick("Discarded", "已丢弃")) : itemIncomplete ? pick("Needs retry", "需要重试") : diffs.length ? pick(`${diffs.length} changes`, `${diffs.length} 项变更`) : pick("Unchanged", "无需修改")}</small></>}>
                <CaseReviewDrawer navigation={review} title={title}
                  label={`${caseKey} · ${pick("Base version", "基准版本")} V${String(item.base_snapshot.revision_number ?? item.base_version ?? 1)}`}
                  actions={!readOnly && needsReviewDecision(item) && !isDeleteChange && !comparePrevious && <>
                    {!itemIncomplete && <button type="button" disabled={busy || !checkedCount} onClick={() => void onApply([item.ref])}>
                      {pick(`Apply checked changes to this case (${checkedCount})`, `应用本条已选修改（${checkedCount}）`)}
                    </button>}
                    <button type="button" disabled={busy} onClick={() => void onDiscardItem(item.ref)}>{pick("Discard this suggestion", "丢弃此建议")}</button>
                  </>}>
                  {!!item.base_snapshot.module && <p>{pick("Module", "所属模块")} · {String(item.base_snapshot.module)}</p>}
                  {itemReadOnly && <p>{item.status === "applied" ? (itemIsDelete ? (item.target_type === "candidate" ? pick("Candidate discarded", "候选已丢弃") : pick("Case deleted", "用例已删除")) : pick("Accepted — saved", "已采纳，已保存")) : item.status === "rejected" || changeSet.status === "rejected" ? pick("Discarded — original kept", "已丢弃建议，原用例未改变") : itemIncomplete ? pick("This edit is incomplete. Retry it or discard the suggestion; the preserved content cannot be accepted as this result.", "本轮修改未完成。请重试完善或丢弃建议；保留的旧内容不能作为本轮结果采纳。") : !itemIsDelete && !item.field_diff.length && changeSet.status === "applied" ? pick("Accepted — no case changes needed", "已采纳，无需修改用例") : !itemIsDelete && !item.field_diff.length && changeSet.status === "no_changes" ? pick("Requirements already met — case unchanged", "已符合要求，用例未改变") : changeSet.status === "generating" ? pick("Batch preview — not applied", "本批改写预览，尚未应用") : pick("Historical proposal — not applied", "历史方案，尚未应用")}</p>}
                  {item.reason && <p>{item.reason}</p>}
                  {!diffs.length && <p>{item.quality?.passed === false ? pick("Needs attention; original content preserved.", "待完善，已保留原内容。") : pick("No changes needed for this case.", "此用例无需修改。")}</p>}
                  {diffs.map((diff) => (
                    <div className="collection-changes__field" key={diff.field}>
                      <label><input type="checkbox" disabled={busy || itemReadOnly || comparePrevious} checked={itemReadOnly ? item.status === "applied" && (!item.accepted_fields || item.accepted_fields.includes(diff.field)) : acceptedFields[item.ref]?.includes(diff.field) ?? false} onChange={() => onToggleField(item.ref, diff.field)} />{diff.field === "delete" ? (item.target_type === "candidate" ? pick("Discard this candidate", "丢弃此候选") : pick("Delete this official case", "删除这条正式用例")) : fieldLabel(diff.field, pick)}</label>
                      {diff.field !== "delete" && <div className="collection-changes__comparison"><div className="collection-changes__before"><small>{comparePrevious ? pick("Previous proposal", "上一版方案") : pick("Before", "原内容")}</small><ReviewValue field={diff.field} value={diff.before} label={`${comparePrevious ? pick("Previous proposal", "上一版方案") : pick("Before", "原内容")} · ${fieldLabel(diff.field, pick)}`} /></div><div className="collection-changes__after"><small>{itemReadOnly ? item.status === "applied" && (!item.accepted_fields || item.accepted_fields.includes(diff.field)) ? pick("Applied result", "已应用结果") : pick("Unapplied suggestion", "未应用的建议") : pick("Proposed change", "建议修改后")}</small><ReviewValue field={diff.field} value={diff.after} label={`${pick("Proposed content", "建议内容")} · ${fieldLabel(diff.field, pick)}`} /></div></div>}
                    </div>
                  ))}
                  {["preconditions", "steps"].map(field => {
                    const value = item.base_snapshot[field];
                    if (!Array.isArray(value) || !value.length || diffs.some(diff => diff.field === field)) return null;
                    const label = `${pick("Base case", "原用例")} · ${fieldLabel(field, pick)}`;
                    return <section className="case-drawer-baseline" key={field}>
                      <h3>{label}</h3>
                      <ReviewValue field={field} value={value} label={label} />
                    </section>;
                  })}
                </CaseReviewDrawer>
              </ReviewDisclosure>
          ); })}</div>
          {!isDeleteChange && onCandidates && changeSet.status === "applied" && changeSet.items.some((item) => item.target_type === "candidate") && <button type="button" onClick={onCandidates}>{pick("View updated candidates", "查看更新后的候选")}</button>}
          {!isDeleteChange && onRefine && !needsCompletionCount && ["ready", "applied", "no_changes"].includes(changeSet.status) && <button type="button" disabled={busy} onClick={onRefine}>{pick("Refine this result", "继续调整这版结果")}</button>}
          <details className="collection-changes__help"><summary>{pick("Review help", "审阅说明")}</summary>
          {!isDeleteChange && <p>{pick(`Proposal V${version}`, `修改方案 V${version}`)} · {changeSet.status === "rejected" ? pick("Discarded. Original cases are unchanged.", "本次修改已丢弃，原用例保持不变。") : pick("Changes remain drafts until applied.", "确认应用前，原用例保持不变。")}</p>}
          {!isDeleteChange && changeSet.items.some((item) => item.target_type === "candidate") && <p>{pick("Candidate changes stay in review. Add the reviewed candidates separately to save official cases.", "候选修改后仍待审阅；只有另行确认纳入，才会创建正式用例。")}</p>}
          <p>{changeSet.status === "no_changes" && !needsCompletionCount ? pick("The cases already meet the requirements. Accepting this result finishes the review without changing cases or creating revisions.", "用例已符合要求。采纳当前结果会结束本轮审阅，不会修改用例或新增版本。") : readOnly ? changeSet.status === "rejected" ? pick("This proposal was discarded, so acceptance is unavailable. Describe your changes in the conversation to create a new proposal.", "这版建议已丢弃，无法再次采纳。如需修改，请在对话区重新描述需求，生成新的待审阅方案。") : pick("Saved proposal and processing record. Historical results cannot be applied again.", "以下为保存的变更方案与处理记录，历史结果不可重复应用。") : pick("Save only checked fields. Cases with no fields selected stay pending.", "只保存勾选字段。整条未勾选的用例保留待审，可稍后处理。")}</p>
          {!readOnly && !isDeleteChange && <p>{pick("Apply checked changes in the details to update just that case. Discarding a suggestion keeps the original.", "在详情中应用修改只保存本条勾选的字段。丢弃建议会保留原用例。")}</p>}
          {!readOnly && reviewedCount > 0 && <p>{pick("Accepted changes are saved. Further edits use the saved cases and remaining suggestions.", "已采纳的变更已保存；继续修改会基于已保存用例及剩余建议。")}</p>}
          </details>
          {changeSet.status === "no_changes" && !needsCompletionCount && <button type="button" disabled={busy} onClick={() => void onAcceptUnchanged()}>{pick("Accept current result", "采纳当前结果")}</button>}
        </div>
      )}
    </section>
  );
}

function ReviewValue({ value, label, field }: { value: unknown; label: string; field: string }) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const text = field === "source_refs" ? sourceRefText(value) : formatValue(value);
  const empty = value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
  const long = text.length > 400 || text.split("\n").length > 6;
  return <>
    <pre role="region" aria-label={label} tabIndex={long ? 0 : undefined} style={expanded ? { maxHeight: "none" } : undefined}>{empty ? pick("(Empty)", "（无内容）") : text}</pre>
    {long && <button type="button" aria-expanded={expanded} aria-label={`${expanded ? pick("Collapse content", "收起内容") : pick("Expand full content", "展开完整内容")} · ${label}`} onClick={() => setExpanded(!expanded)}>{expanded ? pick("Collapse content", "收起内容") : pick("Expand full content", "展开完整内容")}</button>}
  </>;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item, index) =>
    typeof item === "string"
      ? `${index + 1}. ${item}`
      : typeof item === "object" && item !== null && "action" in item
        ? `${index + 1}. ${String(item.action)}\n   → ${String("expected" in item ? item.expected : "")}`
        : `${index + 1}. ${JSON.stringify(item)}`,
  ).join("\n");
  return JSON.stringify(value, null, 2);
}

function fieldLabel(field: string, pick: (en: string, zh: string) => string): string {
  const labels: Record<string, [string, string]> = {
    title: ["Title", "标题"], module: ["Module", "所属模块"], priority: ["Priority", "优先级"],
    case_type: ["Case type", "用例类型"], tags: ["Tags", "标签"], preconditions: ["Preconditions", "前置条件"],
    steps: ["Steps and expected results", "操作步骤与预期结果"], source_refs: ["Sources", "需求依据"],
  };
  return labels[field] ? pick(...labels[field]) : field;
}
