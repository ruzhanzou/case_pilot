import type { ConversationDto, WorkspaceCandidateDto, WorkspaceTestBriefDto } from './casepilot-api';
import { modulePath, planningFeature, planningFeaturePath } from './case-module-tree';

/** Resolve against the generation record, never against the latest planning version. */
export function candidateBrief(conversation: ConversationDto, candidate: WorkspaceCandidateDto) {
  if (!candidate.generation_job_id) return undefined;
  const message = conversation.messages.find(message => message.related_job_id === candidate.generation_job_id && typeof message.metadata.brief_version === 'number');
  return message ? conversation.test_briefs.find(brief => brief.version === message.metadata.brief_version) : undefined;
}

type CodexGeneration = {
  type: string;
  batch_id: string;
  design_version?: number;
  mode?: string;
  candidate_ids?: string[];
  review_notes?: string[];
  phase_review?: { design_version?: number; test_points?: Record<string, { objective: string }>; findings?: string[] };
};

function generationReceipt(messages: ConversationDto['messages'], jobId: string) {
  for (const message of messages) {
    const work = message.metadata.codex_work as CodexGeneration | undefined;
    if (message.role === 'assistant' && work?.type === 'generation' && work.batch_id === jobId) return { message, work };
  }
}

/** Point IDs restart at TP-1 for each generation, including in the same conversation. */
export function codexGeneration(messages: ConversationDto['messages'], jobId: string) {
  return generationReceipt(messages, jobId)?.work;
}

/** Older chat drafts kept their original scenarios only on the source preview. */
function previewPoint(messages: ConversationDto['messages'], candidate: WorkspaceCandidateDto) {
  const jobId = candidate.generation_job_id;
  if (!jobId || !candidate.snapshot.source_refs?.length) return '';
  const prefix = `codex-${jobId.replaceAll('-', '')}-`;
  if (!candidate.ref.startsWith(prefix)) return '';
  const receipt = generationReceipt(messages, jobId);
  const previewId = receipt?.message.metadata.preview_message_id;
  const ids = receipt?.work.candidate_ids;
  if (receipt?.message.status !== 'completed' || typeof previewId !== 'string' || !previewId || !Array.isArray(ids)) return '';
  if (!candidate.snapshot.source_refs.some(ref => ref.locator === `conversation_message:${previewId}`)) return '';

  // The batch-local ref survives revisions, even when the row ID or position changes.
  const index = ids.findIndex((_, i) => candidate.ref === prefix + (i + 1));
  const revisedId = candidate.version > 1 && !ids.includes(candidate.id);
  if (index < 0 || (!revisedId && ids[index] !== candidate.id)) return '';

  const source = messages.find(message => message.id === previewId && message.role === 'assistant' && message.status === 'completed');
  const preview = source?.metadata.chat_preview as { collection_id?: string; case_count?: number; points?: string[] } | undefined;
  if (!preview?.collection_id || preview.case_count !== ids.length ||
      !Array.isArray(preview.points) || preview.points.length !== ids.length) return '';
  const point = preview.points[index];
  return typeof point === 'string' ? point.trim() : '';
}

// A label is display content, not an identity. TP numbers restart in each
// generation, G numbers in each report, and planner IDs in each brief.
export type PlanPoint = {
  key: string;
  label: string;
  feature?: { key: string; name: string; readonly path?: string[]; requirements?: string[] };
};
type PointGroup = PlanPoint & { candidates: WorkspaceCandidateDto[] };

function phasePoint(batch: string, id: string, objective?: string): PlanPoint {
  const title = typeof objective === 'string' && objective.trim();
  return { key: `phase:${batch}:${id}`, label: title ? `${id} · ${title}` : id };
}

function phaseObjectives(work?: CodexGeneration) {
  // Before design confirmation existed, phase and snapshot IDs were identical.
  // Older design receipts instead carried the model's original, pre-renumbering IDs.
  if (work?.design_version !== undefined && work.phase_review?.design_version !== work.design_version) return;
  return work?.phase_review?.test_points;
}

function codexPoints(messages: ConversationDto['messages'], candidate: WorkspaceCandidateDto): PlanPoint[] {
  const { snapshot, generation_job_id: jobId } = candidate;
  const points: PlanPoint[] = [];
  const scenario = `scenario:${jobId ?? candidate.id}:${candidate.ref}`;
  const direct = typeof snapshot.test_point === 'string' && snapshot.test_point.trim();
  const gap = typeof snapshot.coverage_point === 'string' && snapshot.coverage_point.trim();
  if (gap) {
    if (direct) points.push({ key: scenario, label: direct });
    const key = snapshot.coverage_report_id && snapshot.coverage_gap
      ? `gap:${snapshot.coverage_report_id}:${snapshot.coverage_gap}` : `gap:${scenario}`;
    points.push({ key, label: gap });
  } else if (snapshot.test_point_ids?.length) {
    const phase = jobId ? phaseObjectives(codexGeneration(messages, jobId)) : undefined;
    const ids = [...new Set(snapshot.test_point_ids)];
    // A multi-point snapshot has one combined label. Never guess how to split it.
    if (direct && ids.length > 1 && !phase) points.push({ key: scenario, label: direct });
    for (const id of ids) {
      const objective = ids.length === 1 && direct ? direct : phase?.[id]?.objective;
      points.push(phasePoint(jobId ?? candidate.id, id, objective));
    }
  } else if (direct) points.push({ key: scenario, label: direct });
  if (!points.length) {
    const label = previewPoint(messages, candidate);
    if (label) points.push({ key: scenario, label });
  }
  return points;
}

export function codexTestPoints(messages: ConversationDto['messages'], candidate: WorkspaceCandidateDto) {
  return codexPoints(messages, candidate).map(point => point.label).join(' / ');
}

export function briefPointKey(version: number, pointId: string) {
  return `brief:${version}:${pointId}`;
}

function briefPoints(brief: WorkspaceTestBriefDto) {
  const plan = brief.content.planning;
  const points = new Map<string, PointGroup>();
  for (const point of plan?.test_points ?? []) {
    // Older briefs can contain points without a feature catalogue or module.
    const owner = planningFeature(plan?.feature_points ?? [], {
      primary_feature_id: point.primary_feature_id, feature_point_ids: point.feature_point_ids ?? [],
    });
    const path = owner && planningFeaturePath({ module: owner.module ?? '', name: owner.name ?? '' });
    points.set(point.id, {
      key: briefPointKey(brief.version, point.id), label: point.title, candidates: [],
      feature: owner && path?.length ? {
        key: owner.id, name: path.join(' / '), path,
        requirements: Array.isArray(owner.requirement_refs) ? owner.requirement_refs : [],
      } : undefined,
    });
  }
  return points;
}

function codexFeature(snapshot: WorkspaceCandidateDto['snapshot']): PlanPoint['feature'] {
  const feature = snapshot.test_feature?.trim();
  // A named feature such as "A/B" is a single label. Only module paths use slash delimiters.
  const path = snapshot.test_module_path ??
    (feature ? [feature] : modulePath(snapshot.module ?? '').split('/').filter(Boolean));
  if (path.length) return { key: JSON.stringify(path), name: path.join(' / '), path };
}

/** Keep ungenerated points and many-to-many links within the displayed result. */
export function pointCaseGroups(conversation: ConversationDto, rows: WorkspaceCandidateDto[], brief?: WorkspaceTestBriefDto) {
  if (brief) {
    const points = briefPoints(brief);
    for (const row of rows) {
      if (row.ref.startsWith('codex-') || candidateBrief(conversation, row)?.version !== brief.version) continue;
      for (const id of new Set(row.snapshot.test_point_ids)) points.get(id)?.candidates.push(row);
    }
    return [...points.values()];
  }

  const groups = new Map<string, PointGroup>();
  const seenBatches = new Set<string>();
  for (const row of rows) {
    if (!row.ref.startsWith('codex-')) continue;
    const batch = row.generation_job_id;
    if (batch && !seenBatches.has(batch) && !row.snapshot.coverage_point) {
      seenBatches.add(batch);
      const phase = phaseObjectives(codexGeneration(conversation.messages, batch));
      for (const [id, detail] of Object.entries(phase ?? {})) {
        const point = phasePoint(batch, id, detail?.objective);
        groups.set(point.key, { ...point, candidates: [] });
      }
    }
    for (const point of codexPoints(conversation.messages, row)) {
      const group: PointGroup = groups.get(point.key) ?? { ...point, candidates: [] };
      group.feature ??= codexFeature(row.snapshot);
      group.candidates.push(row);
      groups.set(point.key, group);
    }
  }
  return [...groups.values()];
}

export function casePointText(conversation: ConversationDto, row: WorkspaceCandidateDto) {
  if (row.ref.startsWith('codex-')) return codexTestPoints(conversation.messages, row);
  const brief = candidateBrief(conversation, row);
  const ids = new Set(row.snapshot.test_point_ids);
  return brief?.content.planning?.test_points?.filter(point => ids.has(point.id))
    .map(point => point.title).join(' / ') ?? '';
}
