import { candidateBrief, codexGeneration } from "./candidate-planning";
import type { ConversationDto, ConversationMessageDto, TestCaseDto, WorkspaceCandidateDto } from "./casepilot-api";
import { pointAction } from "./planning-consumption";

export type CaseStage = "generate" | "adopted" | "reuse";
export type CaseOrigin = "generate" | "reuse" | "adapted" | "import";
export type CaseTagFilter = "all" | CaseStage;
type AdoptionSource = {
  collection_id: string | null;
  candidate_history?: WorkspaceCandidateDto[];
  messages: Pick<ConversationMessageDto, "role" | "status" | "metadata" | "target_case_ids">[];
};

// The planner stores a structured origin alongside ordinary excerpts. Uploaded
// text (even JSON) and requirement citations alone do not identify a reused case.
function referenceOrigin(item: Pick<TestCaseDto, "source_refs">): CaseOrigin | undefined {
  let origin: CaseOrigin | undefined;
  for (const ref of item.source_refs ?? []) {
    if (!ref.excerpt?.startsWith("{")) continue;
    try {
      const { source_key, action } = JSON.parse(ref.excerpt);
      if (typeof source_key !== "string" || !/^(asset|excel):.+/.test(source_key)) continue;
      if (action === "modify" && ref.label?.startsWith("修改参考 · ")) return "adapted";
      if ((action === "reuse" && ref.label?.startsWith("复用 · ")) ||
          (action === "reference" && /^(asset|candidate|upload):/.test(ref.locator ?? ""))) origin = "reuse";
    } catch {
      continue;
    }
  }
  return origin;
}

export function baseCaseAction(snapshot: WorkspaceCandidateDto["snapshot"]) {
  if (snapshot.reference_excel && snapshot.excel_action !== "new") return snapshot.excel_action;
  const refs = snapshot.reference_cases;
  if (!snapshot.reference_excel && refs?.length === 1 && refs[0].ref.startsWith("asset:")) return refs[0].action;
}

export function candidateOrigin(candidate: WorkspaceCandidateDto, conversation?: ConversationDto | null): CaseOrigin | undefined {
  if (candidate.status !== "candidate" && candidate.status !== "incorporated") return;
  if (candidate.ref.startsWith("upload-")) return "import";
  const { snapshot } = candidate;
  if (snapshot.excel_action === "new") return "generate";
  if (baseCaseAction(snapshot) === "modify") return "adapted";
  if (snapshot.reference_excel || snapshot.reference_cases?.length) return "reuse";
  // Codex records references in the snapshot. Its source excerpts can contain
  // arbitrary user content, and point IDs restart independently in each batch.
  if (candidate.ref.startsWith("codex-")) {
    // Older incorporated snapshots can lack the structured reference fields.
    if (candidate.status === "incorporated" && conversation && candidate.generation_job_id) {
      const batch = codexGeneration(conversation.messages, candidate.generation_job_id);
      if (batch?.mode === "reference" || batch?.mode === "reference_excel") {
        const members = batch.candidate_ids;
        if (members === undefined || (Array.isArray(members) && members.includes(candidate.id))) return "reuse";
      }
    }
    return "generate";
  }
  const planning = conversation && candidateBrief(conversation, candidate)?.content.planning;
  const ids = snapshot.test_point_ids ?? [];
  if (planning?.reuse && ids.length) {
    const actions = ids.filter(id => planning.test_points.some(point => point.id === id))
      .map(id => pointAction(planning, id));
    if (actions.includes("modify")) return "adapted";
    if (actions.includes("reuse") || actions.includes("copy")) return "reuse";
    if (ids.every(id => planning.reuse?.user_choices?.[id] === "new")) return "generate";
  }
  return referenceOrigin(snapshot) ?? "generate";
}

export const reviewSources = {
  generate: ["Generated", "全新生成"],
  reuse: ["Reused", "直接复用"],
  adapted: ["Adapted", "参考改写"],
  examples: ["From examples", "参考已有用例"],
  excel: ["Excel reference", "Excel 参考生成"],
  import: ["Imported", "导入"],
} as const;
export type ReviewSource = keyof typeof reviewSources;

// Adoption changes the stage, but the source still describes how the draft was made.
export function candidateReviewInfo(candidate: WorkspaceCandidateDto, conversation?: ConversationDto | null): {
  stage?: CaseStage; origin?: CaseOrigin; source?: ReviewSource;
} {
  const origin = candidateOrigin(candidate, conversation);
  const source = origin === "reuse" && candidate.snapshot.reference_excel && !baseCaseAction(candidate.snapshot) ? "excel"
    : origin === "reuse" && candidate.snapshot.reference_cases?.length && baseCaseAction(candidate.snapshot) !== "reuse"
      ? "examples" : origin;
  const stage = candidate.status === "incorporated" ? "adopted"
    : origin === "import" ? undefined : origin === "adapted" ? "reuse" : origin;
  return { origin, stage, source };
}

export function candidateStage(candidate: WorkspaceCandidateDto, conversation?: ConversationDto | null): CaseStage | undefined {
  return candidateReviewInfo(candidate, conversation).stage;
}

export function formalCaseOrigin(item: TestCaseDto, provenance?: { revision: string }): CaseOrigin | undefined {
  return referenceOrigin(item) ??
    (provenance?.revision && provenance.revision === item.current_revision_id ? "reuse" : undefined);
}

export function formalCaseStage(item: TestCaseDto, adopted: boolean, provenance?: { revision: string }): CaseStage | undefined {
  if (adopted) return "adopted";
  if (provenance?.revision || referenceOrigin(item)) return "reuse";
}

// A commit can reuse an existing case. Neither the title nor the source proves
// adoption. Older receipts lack a destination, so exclude ambiguous shared cases.
export function workspaceAdoptions(workspace: AdoptionSource | null, cases: TestCaseDto[]) {
  const caseIds = new Set<string>();
  const byCandidate = new Map<string, { version: number; current?: TestCaseDto }>();
  const adoptedDrafts = new Map<string, WorkspaceCandidateDto>();
  const collection = workspace?.collection_id;
  if (!collection) return { caseIds, byCandidate, adoptedDrafts };
  const local = new Map(cases.filter(item => item.collection_ids?.includes(collection)).map(item => [item.id, item]));
  const history = new Map(workspace.candidate_history?.map(row => [row.id, row]));
  for (const message of workspace.messages) {
    const { action, collection_id, adopted } = message.metadata;
    if (message.role !== "assistant" || message.status !== "completed" || action !== "candidates_committed" ||
        (collection_id && collection_id !== collection)) continue;
    for (const [index, id] of (message.target_case_ids ?? []).entries()) {
      const item = local.get(id);
      if (!collection_id && item?.collection_ids.length !== 1) continue;
      if (item) caseIds.add(id);
      const receipt = Array.isArray(adopted) && adopted[index];
      if (!receipt?.candidate_id || receipt.case_id !== id) continue;
      // Keep the historical snapshot readable, but only let it select the exact
      // revision approved by the user.
      const current = receipt.revision_id && item?.current_revision_id === receipt.revision_id ? item : undefined;
      byCandidate.set(receipt.candidate_id, { version: receipt.version, current });
      const draft = history.get(receipt.candidate_id);
      if (current && collection_id === collection && draft?.status === "incorporated" &&
          Number.isInteger(receipt.version) && draft.version === receipt.version) {
        adoptedDrafts.set(id, draft);
      }
    }
  }
  return { caseIds, byCandidate, adoptedDrafts };
}

// Count after text/field filters. Selection and adoption scope are independent.
export function filterCaseTags<T>(
  rows: T[], filter: CaseTagFilter, stageOf: (row: T) => CaseStage | undefined,
) {
  const counts = { all: rows.length, generate: 0, adopted: 0, reuse: 0 };
  const matches = rows.filter(row => {
    const stage = stageOf(row);
    if (stage) counts[stage]++;
    return filter === "all" || filter === stage;
  });
  return { counts, matches };
}
