"use client";

import { useState } from "react";
import type { TestCaseDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { CaseReviewDrawer, ReviewCaseContent, ReviewDisclosure } from "@/components/case-review-drawer";
import { useTaskCaseNavigation } from "@/lib/use-case-navigation";
import { useI18n } from "@/lib/i18n";
import type { WorkbenchSelection } from "@/lib/workbench-selection";

type Match = { ref: string; version: string; title: string; module?: string; case_key?: string; priority?: string };
type Result = { collection_id?: string | null; matches: Match[]; partial?: boolean };

export function queryReceipt(value: unknown, collectionId?: string | null): Result | undefined {
  if (!value || typeof value !== "object") return;
  const result = value as Result;
  if (result.collection_id !== collectionId || !Array.isArray(result.matches)) return;
  const matches = result.matches.filter(row => row && typeof row.title === "string" &&
    typeof row.ref === "string" && /^(candidate|asset):.+/.test(row.ref) &&
    typeof row.version === "string" && row.version.length > 0);
  return { matches, partial: result.partial || matches.length !== result.matches.length };
}

/** Pin the versions observed by the query tool, even when a newer revision is on screen. */
export function WorkspaceQueryMatches({ result, cases, candidates, selection, disabled, onSelect }: {
  cases: TestCaseDto[];
  candidates: WorkspaceCandidateDto[];
  result: Result;
  selection: WorkbenchSelection | null;
  disabled: boolean;
  onSelect: (matches: Match[]) => void;
}) {
  const { pick } = useI18n();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLocaleLowerCase();
  const matches = result.matches.filter(row => [row.case_key, row.module, row.title, row.priority]
    .join(" ").toLocaleLowerCase().includes(query));
  const review = useTaskCaseNavigation(matches.map(row => row.ref));
  const current = matches.find(row => row.ref === review.active);
  // Resolve details only for the revision actually returned by the tool.
  const details = current && (current.ref.startsWith("asset:")
    ? cases.find(item => "asset:" + item.id === current.ref && item.current_revision_id === current.version)
    : candidates.find(item => "candidate:" + item.ref === current.ref && String(item.version) === current.version)?.snapshot);
  return <section id={review.listId} className="workspace-matches" aria-label={pick("Query results", "查询结果")}>
    <header>
      <input type="search" aria-label={pick("Search results", "筛选查询结果")} value={filter}
        placeholder={pick("Search title, ID or module", "搜索标题、编号或模块")}
        onChange={event => setFilter(event.target.value)} />
      <span role="status">{matches.length} / {result.matches.length}</span>
      {matches.length > 1 && <button type="button" disabled={disabled} onClick={() => onSelect(matches)}>
        {pick("Reference these results", "引用当前结果")}
      </button>}
    </header>
    {result.partial && <p>{pick("Only part of this query is shown.", "当前仅显示部分查询结果。")}</p>}
    {!matches.length && <p>{pick("No matching cases", "暂无匹配用例")}</p>}
    {matches.map(row => {
      const selected = !!selection?.items.some(item => item.ref === row.ref && item.version === row.version);
      return <div key={row.ref}>
        <ReviewDisclosure review={review} id={row.ref} summary={<>
          <small>{[row.ref.startsWith("candidate:") ? pick("Candidate snapshot", "候选快照") : pick("Official case snapshot", "正式用例快照"),
            row.case_key, row.module, row.priority].filter(Boolean).join(" · ")}</small>
          <strong>{row.title}</strong>
        </>}>
          <CaseReviewDrawer navigation={review} label={row.case_key ?? pick("Query result", "查询结果")} title={row.title}>
            {details ? <ReviewCaseContent item={details} /> : <p>{pick(
              "This version is no longer available here. Run the query again for the latest details.",
              "当前工作区已无法查看这一版本，请重新查询以核对最新详情。",
            )}</p>}
          </CaseReviewDrawer>
        </ReviewDisclosure>
        <button type="button" aria-pressed={selected} disabled={disabled} onClick={() => onSelect([row])}>
          {pick("Reference only this case", "仅引用此条")}
        </button>
      </div>;
    })}
  </section>;
}
