"use client";

import type { ConversationDto, WorkspaceCandidateDto } from '@/lib/casepilot-api';
import { candidateBrief } from '@/lib/candidate-planning';
import { planningActionLabels, pointAction } from '@/lib/planning-consumption';
import { useI18n } from '@/lib/i18n';

export function DraftPoint({ candidate, point, compact = false }: {
  candidate: WorkspaceCandidateDto; point: string; compact?: boolean;
}) {
  const { pick } = useI18n();
  if (!point) return null;
  // Keep the complete point in details, and avoid repeating an identical title in the list.
  const tag = candidate.snapshot.tags?.[0];
  if (compact && tag && point === tag + " · " + candidate.snapshot.title) {
    return <span className="draft-point" title={point}>{tag}</span>;
  }
  const label = candidate.version > 1 ? pick('Original test point', '生成时测试点') : pick('Test point', '测试点');
  return <span className="draft-point" title={compact ? point : undefined}>
    <span>{label}</span> {point}
  </span>;
}

export function CandidatePointLinks({ candidate, conversation, onOpen }: {
  candidate: WorkspaceCandidateDto;
  conversation: ConversationDto;
  onOpen: (version: number, pointId: string) => void;
}) {
  const { pick } = useI18n();
  const actions = {
    copy: 'Copy as new', new: 'Create', reuse: 'Reuse', modify: 'Adapt existing case', exclude: 'Exclude',
  };
  const brief = candidateBrief(conversation, candidate);
  const planning = brief?.content.planning;
  const ids = [...new Set(candidate.snapshot.test_point_ids ?? [])];
  return <section className="candidate-point-links" aria-label={pick("Candidate test points", "候选关联测试点")}>
    <span className="point-links-label">{pick("Test points", "测试点")}</span>
    {!ids.length && <span>{pick("No linked test points", "未提供测试点关联")}</span>}
    {ids.map(id => {
      const point = planning?.test_points.find(point => point.id === id);
      const source = planning?.reuse?.decisions.find(item => item.point_id === id)?.source;
      const action = planning && pointAction(planning, id);
      const label = action && pick(actions[action], planningActionLabels[action]);
      return <div className="candidate-point-link" key={id}>
        <button type="button" title={point?.title ?? id} disabled={!point || !brief} onClick={() => brief && onOpen(brief.version, id)}>
          {brief ? `V${brief.version} · ` : ''}{point?.title ?? id}
        </button>
        {point && action && <details className="point-link-source">
          <summary>{label}</summary>
          <small>{pick("Generation strategy", "生成策略")} · {label}
            {source && action !== 'new' && <> · {pick("Source", "来源")} · {source.label} / {source.locator}</>}
          </small>
        </details>}
        {!point && <small>{pick("Original plan unavailable", "原规划不可用，无法定位")}</small>}
      </div>;
    })}
  </section>;
}
