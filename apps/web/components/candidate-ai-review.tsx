"use client";

import { ChevronDown, ChevronRight, ListChecks } from "lucide-react";
import { useEffect, useId, useState } from "react";
import {
  cancelGeneration,
  latestCandidateReview,
  startCandidateReview,
  type CandidateAIReviewDto,
  type WorkspaceCandidateDto,
} from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export type CandidateAIReviewProps = {
  conversationId: string;
  candidates: WorkspaceCandidateDto[];
  scope: "all" | "batch";
  unsaved: boolean;
};

/** An independent, read-only job. Its progress never enters the conversation's busy state. */
export function CandidateAIReview({ conversationId, candidates, scope, unsaved }: CandidateAIReviewProps) {
  const { pick } = useI18n();
  const [job, setJob] = useState<CandidateAIReviewDto | null>();
  const [readFailed, setReadFailed] = useState(false);
  const [pending, setPending] = useState<"start" | "cancel" | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const reportId = useId();
  const running = job?.status === "running" || job?.status === "queued";

  useEffect(() => {
    if (pending || readFailed || (job !== undefined && !running)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const latest = await latestCandidateReview(conversationId, controller.signal);
        if (!controller.signal.aborted) {
          setJob(latest);
          setElapsed(latest ? Math.max(0, Math.floor((Date.now() - Date.parse(latest.created_at)) / 1000)) : 0);
        }
      } catch {
        if (!controller.signal.aborted) setReadFailed(true);
      }
    }, running ? 3000 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [conversationId, job, pending, readFailed, running]);

  async function submit(action: "start" | "cancel") {
    setPending(action);
    setError("");
    try {
      if (action === "start") {
        setElapsed(0);
        setJob(await startCandidateReview(conversationId, candidates));
        setExpanded(false);
      } else if (job) {
        await cancelGeneration(job.id);
        setJob(undefined);
      }
    } catch (caught) {
      // The server may already have received the request. Recover before allowing a retry.
      setError(pick("Could not update the AI review. Check its status and retry.", caught instanceof Error ? caught.message : "审阅请求未完成，请重试。"));
      setJob(undefined);
    } finally {
      setPending(null);
    }
  }

  const current = new Map(candidates.map(item => [item.id, item]));
  const matches = ({ id, version }: { id: string; version: number }) => current.get(id)?.version === version;
  const reviewed = new Map([...(job?.prior_results ?? []), ...(job?.results ?? [])]
    .filter(matches).map(result => [result.id, result]));
  const results = candidates.flatMap(item => reviewed.get(item.id) ?? []);
  const concerns = results.filter(item => item.issues.length || item.grounding_status === "unverified");
  const grounded = results.filter(item => item.grounding_status === "model_reviewed").length;
  const stale = job?.candidates.some(item => current.has(item.id) && !matches(item));
  const sameTargets = job?.total_count === candidates.length && job.candidates.every(item => current.has(item.id));
  const retry = sameTargets && !stale && (job.status === "cancelled" || job.status === "failed");
  const tooMany = candidates.length > 500;
  const scopeLabel = scope === "all" ? pick("all", "全部") : pick("batch", "本批");
  const help = pick(
    "Review saved drafts in this scope regardless of filters or selection. Check semantics, then verify flagged expectations against requirements. Suggestions only.",
    "审阅范围包含未勾选和筛选外的已保存候选。先校验语义，发现风险再核对需求依据。仅给出建议，不修改用例。"
  );
  function status() {
    if (readFailed) return pick("Unable to read AI review status", "读取审阅状态失败");
    if (pending === "start") return pick("Starting AI review…", "正在提交审阅…");
    if (pending === "cancel") return pick("Cancelling AI review…", "正在取消审阅…");
    if (job === undefined) return pick("Reading review status…", "读取审阅状态中…");
    if (running) {
      const label = job.status === "queued" ? pick("AI review queued", "AI 审阅排队中")
        : stale ? pick("Reviewing earlier versions", "审阅中，含旧版候选")
        : sameTargets ? pick("AI reviewing", "AI 审阅中") : pick("Review in progress in this chat", "本对话有审阅进行中");
      return `${label} · ${job.reviewed_count}/${job.total_count}`;
    }
    if (retry && job.status === "cancelled") return pick("AI review cancelled", "AI 审阅已取消");
    if (retry) {
      if (job.error_code === "provider_temporarily_unavailable") return pick("AI review failed · Model temporarily unavailable", "AI 审阅失败 · 模型暂不可用");
      if (job.error_code === "provider_response_invalid") return pick("AI review failed · Invalid model response", "AI 审阅失败 · 模型返回内容无法解析");
      return pick("AI review failed · Drafts are unchanged", "AI 审阅失败 · 候选已保留");
    }
    if (stale) return pick("Changed drafts need a new review", "已修改候选需重新审阅");
    if (!results.length) return pick("Not reviewed · Check semantics and flagged expectations", "未审阅 · 语义校验，按需核对需求依据");
  }

  return <>
    <div className="candidate-ai-review" data-testid="candidate-ai-review">
      <span role="status">{status()}</span>
      {running && !pending && !readFailed && elapsed >= 3 && <span>
        {pick(`${elapsed}s elapsed`, `已用 ${elapsed} 秒`)}
      </span>}
      {!!results.length && <button type="button" aria-expanded={expanded} aria-controls={reportId} onClick={() => setExpanded(!expanded)}>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {pick(`AI results ${results.length}/${candidates.length} · ${concerns.length} to check`, `审阅结果 ${results.length}/${candidates.length} · ${concerns.length} 条待核对`)}
      </button>}
      {readFailed ? <button type="button" onClick={() => { setJob(undefined); setReadFailed(false); }}>
        {pick("Retry status check", "重试读取状态")}
      </button> : running ? <button type="button" disabled={!!pending} onClick={() => void submit("cancel")}>
        {sameTargets ? pick("Cancel review", "取消审阅") : pick(`Cancel review of ${job.total_count} drafts`, `取消本次 ${job.total_count} 条审阅`)}
      </button> : <button type="button" title={help} disabled={job === undefined || !!pending || unsaved || tooMany} onClick={() => void submit("start")}>
        <ListChecks size={15} aria-hidden="true" />
        {retry ? pick("Retry AI review", "重试 AI 审阅") : results.length || stale ? pick("Review again", "重新审阅") : pick("AI review", "AI 审阅")}
        {pick(` · ${scopeLabel} (${candidates.length})`, `${scopeLabel}（${candidates.length}）`)}
      </button>}
    </div>
    {error && <span role="alert">{error}</span>}
    {!running && (tooMany || unsaved) && <span>{tooMany
      ? pick("Review up to 500 at once. Open individual batches in the case workspace.", "每次最多审阅 500 条，请到用例工作区按批次审阅。")
      : pick("Save draft edits before review.", "请先保存候选修改再审阅。")}</span>}
    {expanded && !!results.length && <div className="candidate-ai-report" id={reportId}>
      <p>{pick(`Current versions only · ${grounded} checked against requirements · Review manually before adoption.`, `仅展示当前版本 · 已核对需求依据 ${grounded} 条 · AI 建议不会改写候选，采纳前仍需人工复核。`)}</p>
      {concerns.length === 0 && <p>{pick("No issues reported for the reviewed drafts.", "已审阅候选暂未发现问题。")}</p>}
      {concerns.map(item => <article key={item.id}>
        <strong>{item.ref} · V{item.version} · {current.get(item.id)?.snapshot.title}</strong>
        <p>{item.grounding_status === "model_reviewed" ? pick("AI checked the requirement sources", "AI 已核对需求依据")
          : item.grounding_status === "not_needed" ? pick("Semantic check only", "仅语义校验")
          : pick("Requirement sources unverified", "需求依据未核实")}</p>
        <ul>{item.issues.map((issue, index) => <li key={index}>
          {issue.code === "semantic_mismatch" && <strong>{pick("Semantic mismatch", "语义不符")} · </strong>}
          {issue.code === "unsupported_assertion" && <strong>{pick("Unsupported expectation", "预期依据不足")} · </strong>}
          {issue.message.replace(/\b(?:grounding_sources|original_requirement_sources)\b/g, pick("original requirements", "原始需求"))}
        </li>)}</ul>
      </article>)}
    </div>}
  </>;
}
