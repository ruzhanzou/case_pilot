import type { ConversationDto, WorkspaceCandidateDto } from './casepilot-api';

/** Resolve against the generation record, never against the latest planning version. */
export function candidateBrief(conversation: ConversationDto, candidate: WorkspaceCandidateDto) {
  if (!candidate.generation_job_id) return undefined;
  const message = conversation.messages.find(message => message.related_job_id === candidate.generation_job_id && typeof message.metadata.brief_version === 'number');
  return message ? conversation.test_briefs.find(brief => brief.version === message.metadata.brief_version) : undefined;
}

type CodexGeneration = {
  type: string;
  batch_id: string;
  mode?: string;
  candidate_ids?: string[];
  review_notes?: string[];
  phase_review?: { test_points?: Record<string, { objective: string }>; findings?: string[] };
};

/** Point IDs restart at TP-1 for each generation, including in the same conversation. */
export function codexGeneration(messages: ConversationDto['messages'], jobId: string) {
  for (const message of messages) {
    const work = message.metadata.codex_work as CodexGeneration | undefined;
    if (message.role === 'assistant' && work?.type === 'generation' && work.batch_id === jobId) return work;
  }
}

export function codexTestPoints(messages: ConversationDto['messages'], candidate: WorkspaceCandidateDto) {
  const { snapshot, generation_job_id: jobId } = candidate;
  const ids = snapshot.test_point_ids ?? [];
  const points = jobId && ids.length ? codexGeneration(messages, jobId)?.phase_review?.test_points : undefined;
  const labels = ids.map(id => {
    const objective = points?.[id]?.objective;
    return typeof objective === 'string' && objective.trim() ? `${id} · ${objective}` : id;
  });
  return [...new Set([snapshot.test_point, ...labels, snapshot.coverage_point]
    .filter((value): value is string => typeof value === 'string' && !!value.trim()))].join(' / ');
}
