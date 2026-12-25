"use client";

import { FileText } from "lucide-react";
import { memo } from "react";
import { candidateBrief } from "@/lib/candidate-planning";
import { baseCaseAction } from "@/lib/workspace-case-tags";
import { pointAction } from "@/lib/planning-consumption";
import type { ConversationDto, SourceRefDto, TestCaseDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export type AssetProvenance = Record<string, { case_key: string; revision: string; collections: { id: string; name: string }[] }>;
type SourceCase = Pick<TestCaseDto, "case_key" | "source_refs"> & { source?: string };

export function CandidateSource({ candidate, conversation }: { candidate: WorkspaceCandidateDto; conversation: ConversationDto }) {
  const { pick } = useI18n();
  const planning = candidate.ref.startsWith("codex-") ? undefined : candidateBrief(conversation, candidate)?.content.planning;
  const sources = (candidate.snapshot.test_point_ids ?? []).flatMap(id => {
    if (!planning?.test_points.some(point => point.id === id) || ["new", "exclude"].includes(pointAction(planning, id))) return [];
    const source = planning.reuse?.decisions.find(item => item.point_id === id)?.source;
    return source ? [source] : [];
  });
  const refs = sources.length ? sources : candidate.snapshot.source_refs ?? [];
  // The drawer retains the original request. Keep the row for document and case references.
  const examples = candidate.snapshot.reference_cases ?? [];
  const labels = [...new Set([
    ...examples.map(example => example.label),
    ...refs.filter(ref => !ref.locator?.startsWith("conversation_message:"))
      .map(ref => [ref.label, ref.locator].filter(Boolean).join(" / ")),
  ].filter(Boolean))];
  const adopted = candidate.status === "incorporated";
  if (adopted && !labels.length && refs.some(ref => ref.locator?.startsWith("conversation_message:"))) {
    labels.push(pick("Conversation", "对话需求"));
  }
  if (!labels.length) return null;
  return <span className="task-source-document" title={labels.join("；")}>
    {adopted && pick("Source · ", "来源 · ")}
    {examples.length > 1
      ? pick(`${examples.length} reference cases`, `共参考 ${examples.length} 条用例`)
      : labels[0] + (labels.length > 1 ? ` +${labels.length - 1}` : "")}
  </span>;
}

/** Source information lives with its case, not in a second collection-wide table. */
export const CaseSource = memo(function CaseSource({ item, provenance, candidate, compact }: {
  compact?: boolean;
  item?: SourceCase; candidate?: WorkspaceCandidateDto; provenance?: AssetProvenance[string];
}) {
  const { pick } = useI18n();
  const draft = candidate?.snapshot;
  const sourceRefs = draft?.source_refs?.length ? draft.source_refs : item?.source_refs ?? [];
  const examples = draft?.reference_cases ?? [];
  if (!sourceRefs.length && !examples.length && !provenance) return null;
  const key = candidate?.ref ?? item?.case_key ?? "";
  // An uploaded excerpt can itself be JSON. Only the planning flow issues reuse decisions.
  const codex = key.startsWith("codex-");
  const reference = codex ? undefined : sourceRefs.map(ref => {
    try {
      const value = JSON.parse(ref.excerpt ?? "{}");
      return value && typeof value === "object" && !Array.isArray(value)
        ? { source_label: ref.label?.replace(/^(修改参考|复用) · /, ""), source_locator: ref.locator, ...value } : {};
    } catch { return {}; }
  }).find(ref => ref.source_key && ["reuse", "modify"].includes(ref.action));
  const origin = reference ?? provenance;
  const excel = reference?.source_key?.startsWith("excel:");
  const sourceLabel = (ref: SourceRefDto) =>
    ref.locator?.startsWith("conversation_message:") && ref.label === "用户本轮需求"
      ? pick("Current request", "用户本轮需求") : ref.label;
  const refs = [...new Set(sourceRefs.map(ref => [sourceLabel(ref), ref.locator?.startsWith("conversation_message:") ? "" : ref.locator].filter(Boolean).join(" / ")).filter(Boolean))];
  const sourceName = origin
    ? (Array.isArray(origin.collections) ? origin.collections : []).map((c: { name: string }) => c.name).join("、") || (excel ? reference.source_label || pick("Excel attachment", "Excel 附件") : pick("Case management", "用例管理"))
    : refs.join("；") || item?.source || pick("Not recorded", "未记录来源");
  const manual = item?.source?.includes("人工") || item?.source?.toLowerCase() === "manual" || refs.some(ref => ref.includes("人工创建"));
  const baseAction = draft && baseCaseAction(draft);
  const kind = baseAction ?? (origin ? reference?.action === "modify" ? "modify" : "reuse" : manual ? "manual" : refs.length ? "new" : "unknown");
  const label = key.startsWith("upload-") ? pick("Imported", "导入") :
    baseAction === "modify" ? pick("Adapted", "参考改写") :
    baseAction === "reuse" ? pick("Reused", "直接复用") :
    draft?.reference_excel ? pick("Excel reference", "Excel 参考生成") :
    examples.length ? pick("From examples", "参考已有用例") :
    candidate?.status === "incorporated" ? pick("Source", "来源") :
    { modify: pick("Adapted", "参考改写"), reuse: pick("Reused", "直接复用"), manual: pick("Manual", "人工创建"), new: pick("Generated", "全新生成"), unknown: pick("Not recorded", "未记录来源") }[kind];
  const summary = codex ? [
    examples.length ? pick(examples.length === 1 ? "1 example" : `${examples.length} examples`, `${examples.length} 条参考用例`) : "",
    ...new Set(sourceRefs.map(sourceLabel)),
  ].filter(Boolean).join(" · ") || sourceName : sourceName;
  return <details className="case-source-inline" data-testid="case-source-details">
    <summary title={compact ? pick("Source", "来源") + " · " + summary : undefined}>
      {compact ? <FileText size={15} aria-hidden="true" /> : <span className="task-source-badge" data-action={kind}>{label}</span>}
      <span className="case-source-inline__name" title={summary}>{summary}</span>
    </summary>
    {codex && (sourceRefs.length > 0 || examples.length > 0) ? <dl className="draft-source-excerpts">
      {examples.length > 0 && <div>
        <dt>{pick("Reference cases", "参考用例")}</dt>
        {examples.map(example => <dd key={example.ref}>{example.label}</dd>)}
      </div>}
      {sourceRefs.map((ref, index) => {
        const screenshot = ref.locator === "screenshot_model_observation";
        const location = screenshot ? pick("Screenshot observation (visible UI only)", "截图识别（仅限可见内容）") :
          ref.locator?.startsWith("conversation_message:") ? "" : ref.locator;
        return <div key={index}>
          <dt>{[sourceLabel(ref), location].filter(Boolean).join(" · ")}</dt>
          {ref.excerpt && <dd>{screenshot ? ref.excerpt.replace(/^Model-observed visible UI only: /, "") : ref.excerpt}</dd>}
        </div>;
      })}
    </dl> : <dl>
      <dt>{pick("Source", "来源")}</dt><dd>{sourceName}</dd>
      {sourceRefs.filter(ref => ref.locator?.startsWith("conversation_message:") && ref.excerpt)
        .map((ref, i) => <div key={i}><dt>{sourceLabel(ref)}</dt><dd>{ref.excerpt}</dd></div>)}
      {origin && <><dt>{pick("Original case / version", "原用例 / 版本")}</dt><dd>{origin.case_key || (excel ? reference.source_locator || pick("Not recorded", "未记录编号") : key)} / {origin.revision ?? pick("Version not recorded", "未记录版本")}</dd></>}
      {reference?.reason && <><dt>{pick("Reason / changes", "理由 / 变化说明")}</dt><dd>{reference.reason}</dd></>}
      {origin && refs.length > 0 && <><dt>{pick("References", "参考资料")}</dt><dd>{refs.join("；")}</dd></>}
    </dl>}
  </details>;
});
