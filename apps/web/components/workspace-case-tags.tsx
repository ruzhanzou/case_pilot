"use client";

import { CheckCheck, FileInput, FilePenLine, Repeat2, Sparkles, CircleHelp } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { reviewSources, type CaseOrigin, type CaseStage, type CaseTagFilter, type ReviewSource } from "@/lib/workspace-case-tags";

const tags = {
  all: ["All", "全部", null],
  generate: ["Generate", "已生成", Sparkles],
  adopted: ["Adopted", "已采纳", CheckCheck],
  reuse: ["Reuse", "复用", Repeat2],
} as const;

const origins = {
  generate: tags.generate,
  reuse: tags.reuse,
  adapted: ["Adapted", "参考改写", FilePenLine],
  import: ["Imported", "导入", FileInput],
  unknown: ["Unknown", "来源不明", CircleHelp],
} as const;

function TagLabel({ tag }: { tag: CaseTagFilter }) {
  const { pick } = useI18n();
  const [en, zh, Icon] = tags[tag];
  return <>{Icon && <Icon size={13} aria-hidden="true" />}{pick(en, zh)}</>;
}

export function CaseTagBar({ counts, value, onChange }: {
  counts: Record<CaseTagFilter, number>;
  value: CaseTagFilter;
  onChange: (value: CaseTagFilter) => void;
}) {
  const { pick } = useI18n();
  return <div role="group" className="case-tag-bar" aria-label={pick("Filter by case tag", "按用例标签筛选")}>
    {(Object.keys(tags) as CaseTagFilter[]).map(tag => <button type="button" key={tag}
      data-case-tag={tag} aria-pressed={value === tag} onClick={() => onChange(tag)}>
      <TagLabel tag={tag} /><span>{counts[tag]}</span>
    </button>)}
  </div>;
}

export function CaseTags({ stage, origin, source }: { stage?: CaseStage; origin?: CaseOrigin; source?: ReviewSource }) {
  const { pick } = useI18n();
  if (!stage && !source) return null;
  const showStage = stage && (!source || stage === "adopted");
  const [en, zh, Icon] = tags[stage ?? "all"];
  const [originEn, originZh, OriginIcon] = origins[origin ?? "unknown"];
  return <span className="case-tags">
    {showStage && Icon && <span data-case-tag={stage} title={pick(en, zh)}>
      <Icon size={13} aria-hidden="true" /><span className="case-stage-name">{pick(en, zh)}</span>
    </span>}
    {source ? <span className="task-source-badge" data-source={source} data-case-origin={origin}
      data-case-tag={stage === "adopted" ? undefined : stage}>
      {pick(reviewSources[source][0], reviewSources[source][1])}
    </span> : stage === "adopted" && <span data-case-origin={origin ?? "unknown"}
      title={pick("Source · " + originEn, "来源 · " + originZh)}>
      <OriginIcon size={13} aria-hidden="true" />
      <span><span className="sr-only">{pick("Source · ", "来源 · ")}</span>{pick(originEn, originZh)}</span>
    </span>}
  </span>;
}
