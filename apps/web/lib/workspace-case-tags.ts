import { candidateBrief } from "./candidate-planning";
import type { ConversationDto, ConversationMessageDto, TestCaseDto, WorkspaceCandidateDto } from "./casepilot-api";
import { pointAction } from "./planning-consumption";

export type CaseStage = "generate" | "adopted" | "reuse";
export type CaseTagFilter = "all" | CaseStage;
type AdoptionSource = {
  collection_id: string | null;
  messages: Pick<ConversationMessageDto, "role" | "status" | "metadata" | "target_case_ids">[];
};

// The planner stores a structured origin alongside ordinary excerpts. Uploaded
// text (even JSON) and requirement citations alone do not identify a reused case.
function hasReuseReference(item: Pick<TestCaseDto, "source_refs">) {
  return item.source_refs?.some(ref => {
    if (!ref.excerpt?.startsWith("{")) return false;
    try {
      const { source_key, action } = JSON.parse(ref.excerpt);
      if (typeof source_key !== "string" || !/^(asset|excel):.+/.test(source_key)) return false;
      return (action === "reuse" && ref.label?.startsWith("复用 · ")) ||
        (action === "modify" && ref.label?.startsWith("修改参考 · ")) ||
        (action === "reference" && /^(asset|candidate|upload):/.test(ref.locator ?? ""));
    } catch {
      return false;
    }
  });
}

export function candidateStage(candidate: WorkspaceCandidateDto, conversation?: ConversationDto | null): CaseStage | undefined {
  if (candidate.status === "incorporated") return "adopted";
  if (candidate.status !== "candidate" || candidate.ref.startsWith("upload-")) return;
  const { snapshot } = candidate;
  if (snapshot.reference_excel || snapshot.reference_cases?.length) return "reuse";
  // Codex records references in the snapshot. Its source excerpts can contain
  // arbitrary user content, and point IDs restart independently in each batch.
  if (candidate.ref.startsWith("codex-")) return "generate";
  const planning = conversation && candidateBrief(conversation, candidate)?.content.planning;
  const ids = snapshot.test_point_ids ?? [];
  if (planning?.reuse && ids.length) {
    const reused = ids.some(id => planning.test_points.some(point => point.id === id) &&
      ["reuse", "modify", "copy"].includes(pointAction(planning, id)));
    if (reused) return "reuse";
    if (ids.every(id => planning.reuse?.user_choices?.[id] === "new")) return "generate";
  }
  return hasReuseReference(snapshot) ? "reuse" : "generate";
}

export function formalCaseStage(item: TestCaseDto, adopted: boolean, provenance?: { revision: string }): CaseStage | undefined {
  if (adopted) return "adopted";
  if (provenance?.revision || hasReuseReference(item)) return "reuse";
}

// A commit can reuse an existing case. Neither the title nor the source proves
// adoption. Older receipts lack a destination, so exclude ambiguous shared cases.
export function workspaceAdoptions(workspace: AdoptionSource | null, cases: TestCaseDto[]) {
  const caseIds = new Set<string>();
  const byCandidate = new Map<string, { version: number; current?: TestCaseDto }>();
  const collection = workspace?.collection_id;
  if (!collection) return { caseIds, byCandidate };
  const local = new Map(cases.filter(item => item.collection_ids?.includes(collection)).map(item => [item.id, item]));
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
      byCandidate.set(receipt.candidate_id, {
        version: receipt.version,
        current: receipt.revision_id && item?.current_revision_id === receipt.revision_id ? item : undefined,
      });
    }
  }
  return { caseIds, byCandidate };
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
