"use client";

import { CheckCheck, Repeat2, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { CaseStage, CaseTagFilter } from "@/lib/workspace-case-tags";

const tags = {
  all: ["All", "全部", null],
  generate: ["Generate", "已生成", Sparkles],
  adopted: ["Adopted", "已采纳", CheckCheck],
  reuse: ["Reuse", "复用", Repeat2],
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

export function CaseTags({ stage }: { stage?: CaseStage }) {
  const { pick } = useI18n();
  if (!stage) return null;
  const [en, zh, Icon] = tags[stage];
  return <span className="case-tags">
    <span data-case-tag={stage} title={pick(en, zh)}>
      <Icon size={13} aria-hidden="true" /><span className="case-stage-name">{pick(en, zh)}</span>
    </span>
  </span>;
}
