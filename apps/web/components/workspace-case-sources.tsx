"use client";

import { FileText } from "lucide-react";
import { memo } from "react";
import type { AgentTestCaseDraft, SourceRefDto, TestCaseDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export type AssetProvenance = Record<string, { case_key: string; revision: string; collections: { id: string; name: string }[] }>;
type SourceCase = Pick<TestCaseDto, "case_key" | "source_refs"> & { source?: string };

/** Source information lives with its case, not in a second collection-wide table. */
export const CaseSource = memo(function CaseSource({ item, provenance, draft, compact }: {
  compact?: boolean;
  item: SourceCase; draft?: AgentTestCaseDraft; provenance?: AssetProvenance[string];
}) {
  const { pick } = useI18n();
  // An uploaded excerpt can itself be JSON. Only the planning flow issues reuse decisions.
  const codex = item.case_key.startsWith("codex-");
  const reference = codex ? undefined : (item.source_refs ?? []).map(ref => {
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
  const refs = [...new Set((item.source_refs ?? []).map(ref => [sourceLabel(ref), ref.locator?.startsWith("conversation_message:") ? "" : ref.locator].filter(Boolean).join(" / ")).filter(Boolean))];
  const sourceName = origin
    ? (Array.isArray(origin.collections) ? origin.collections : []).map((c: { name: string }) => c.name).join("、") || (excel ? reference.source_label || pick("Excel attachment", "Excel 附件") : pick("Case management", "用例管理"))
    : refs.join("；") || item.source || pick("Not recorded", "未记录来源");
  const manual = item.source?.includes("人工") || item.source?.toLowerCase() === "manual" || refs.some(ref => ref.includes("人工创建"));
  const kind = origin ? reference?.action === "modify" ? "modify" : "reuse" : manual ? "manual" : refs.length ? "new" : "unknown";
  const examples = draft?.reference_cases ?? [];
  const label = draft?.reference_excel ? pick("Excel reference", "Excel 参考生成") :
    examples.length ? pick("From examples", "参考已有用例") : { modify: pick("Adapted", "参考改写"), reuse: pick("Reused", "直接复用"), manual: pick("Manual", "人工创建"), new: pick("Generated", "全新生成"), unknown: pick("Not recorded", "未记录来源") }[kind];
  const summary = codex ? [
    examples.length ? pick(`${examples.length} examples`, `${examples.length} 条参考用例`) : "",
    ...new Set(item.source_refs.map(sourceLabel)),
  ].filter(Boolean).join(" · ") || sourceName : sourceName;
  return <details className="case-source-inline" data-testid="case-source-details">
    <summary title={compact ? pick("Source", "来源") + " · " + summary : undefined}>
      {compact ? <FileText size={15} aria-hidden="true" /> : <span className="task-source-badge" data-action={kind}>{label}</span>}
      <span className="case-source-inline__name" title={summary}>{summary}</span>
    </summary>
    {codex && (item.source_refs.length > 0 || examples.length > 0) ? <dl className="draft-source-excerpts">
      {examples.length > 0 && <div>
        <dt>{pick("Reference cases", "参考用例")}</dt>
        {examples.map(example => <dd key={example.ref}>{example.label}</dd>)}
      </div>}
      {item.source_refs.map((ref, index) => {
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
      {item.source_refs?.filter(ref => ref.locator?.startsWith("conversation_message:") && ref.excerpt)
        .map((ref, i) => <div key={i}><dt>{sourceLabel(ref)}</dt><dd>{ref.excerpt}</dd></div>)}
      {origin && <><dt>{pick("Original case / version", "原用例 / 版本")}</dt><dd>{origin.case_key || (excel ? reference.source_locator || pick("Not recorded", "未记录编号") : item.case_key)} / {origin.revision ?? pick("Version not recorded", "未记录版本")}</dd></>}
      {reference?.reason && <><dt>{pick("Reason / changes", "理由 / 变化说明")}</dt><dd>{reference.reason}</dd></>}
      {origin && refs.length > 0 && <><dt>{pick("References", "参考资料")}</dt><dd>{refs.join("；")}</dd></>}
    </dl>}
  </details>;
});
