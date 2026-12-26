import type { ConversationDto, ConversationMessageDto, ConversationOperationDto, ConversationTurnDto, ConversationWorkflowRunDto, TestCaseDto, WorkspaceCandidateDto } from "./casepilot-api";

export type WorkspaceTask = {
  id: string;
  messageIds: string[];
  message: ConversationMessageDto;
  request?: ConversationMessageDto;
  workflow?: ConversationWorkflowRunDto;
  operation?: ConversationOperationDto;
  status: string;
  sourceTaskId?: string;
  groupId?: string;
  waitingOn?: string;
  versions?: WorkspaceTask[];
};

const analysisIntents = ["CASE_REVIEW", "CASE_DEDUP", "COVERAGE_ANALYZE"];

// A task can start as a brief and later contain generated cases or a change set.
export function resultTab(task?: WorkspaceTask) {
  const message = task?.message;
  if (message?.metadata.change_set_id) return "review";
  if (message?.intent === "CASE_QUERY") return "query";
  if (message?.metadata.analysis_report || analysisIntents.includes(message?.intent ?? "")) return "quality";
  const candidateIds = task?.operation?.result.candidate_ids;
  if (message?.intent === "CASE_GENERATE" && task?.workflow?.operation !== "generate" &&
      message.metadata.brief_operation !== "confirm" && !(Array.isArray(candidateIds) && candidateIds.length) &&
      (task?.workflow?.operation === "draft_brief" || message.metadata.artifact_type === "test_brief" ||
        ["draft", "update"].includes(String(message.metadata.brief_operation)))) return "plan";
  return "review";
}

// Route only the result of this turn. An operation plan can also describe earlier
// work, and a search used as background for a chat answer has no query result.
export function workspaceDestination(turn: Pick<ConversationTurnDto,
  "action" | "assistant_message" | "intent" | "operation_plan" | "requires_intent_confirmation">) {
  const { action, assistant_message: reply, intent, operation_plan: plan } = turn;
  if (turn.requires_intent_confirmation || action.type === "clarification" ||
      [action.status, reply?.status].some(status => status === "failed" || status === "cancelled")) return;
  if (action.type === "module_created") return { view: "map" } as const;
  if (action.type === "context_pack") return { view: "context" } as const;
  // Coverage belongs to the collection, not to a previous task.
  if (action.type === "coverage") return { view: "plan", id: "" } as const;
  const work = reply?.metadata.codex_work as { type?: string; batch_id?: string } | undefined;
  const batch = work?.type === "generation" && work.batch_id;
  if (batch || action.type === "generation" || action.type === "test_brief" || action.type === "case_query" ||
      action.type === "change_set" || action.change_set_id || reply?.metadata.analysis_report || analysisIntents.includes(intent)) {
    return { view: "plan", id: reply?.id ?? plan?.current_operation_id ?? plan?.operations[0]?.id ?? "" } as const;
  }
}

export type WorkspaceEntry = NonNullable<ReturnType<typeof workspaceDestination>>
  | { view: "restore" } | { view: "plan"; id: ""; tab: "plan" };

export function landingWorkspaceEntry(conversation: ConversationDto, turn: ConversationTurnDto): WorkspaceEntry | undefined {
  if (!conversation.collection_id || turn.requires_intent_confirmation) return;
  const destination = workspaceDestination(turn);
  if (destination) return destination;
  const agent = turn.assistant_message?.metadata.workbench_agent as { receipts?: { tool?: string }[] } | undefined;
  if (turn.action.type === "execution_proposal" || agent?.receipts?.some(receipt =>
    receipt.tool === "select_collection" || receipt.tool === "select_assets")) return { view: "restore" };
}

/** Resolve display-only IDs from this operation's own confirmation snapshot. */
export function workspaceScopeLabel(payload?: Record<string, unknown>): string {
  const plan = payload?.plan as { target_text?: string } | undefined;
  const text = typeof plan?.target_text === "string" ? plan.target_text : "";
  const confirmation = (payload?.modification_confirmation ?? payload?.last_confirmed_modification) as
    { cases?: { ref?: string; snapshot?: { case_key?: string; title?: string } }[] } | undefined;
  const labels = new Map<string, string>();
  for (const item of Array.isArray(confirmation?.cases) ? confirmation.cases : []) {
    const key = item.snapshot?.case_key?.trim();
    const title = item.snapshot?.title?.trim();
    if (item.ref && (key || title)) labels.set(item.ref.toLowerCase(), [key, title].filter(Boolean).join(" · "));
  }
  return text.replace(/(?<![\w-])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\w-])/gi,
    id => labels.get(id.toLowerCase()) ?? id);
}

/** Use this displayed version's current requirements, never the initial routing constraints. */
export function workspaceModificationRequirements(payload?: Record<string, unknown>): string {
  const draft = payload?.rewrite_draft as { requirements?: unknown } | undefined;
  const preview = payload?.modification_confirmation as { instruction?: unknown } | undefined;
  const confirmed = payload?.last_confirmed_modification as { instruction?: unknown } | undefined;
  for (const value of [draft?.requirements, preview?.instruction, confirmed?.instruction]) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/** Assignment values must not be inferred as existing case selections. */
export function scopeReferenceText(instruction: string): string {
  return instruction
    .replace(/(?:标题|名称|描述|所属模块|模块|用例类型|类型|前置条件|步骤|预期结果|校验点)\s*(?:统一|全部)?\s*(?:改为|改成|修改为|调整为|设置为|设为|替换为|更新为|补充为)\s*(?:「[^」]*」|“[^”]*”|"[^"]*")/g, "")
    .replace(/(?:标题|名称|描述|标签|前置条件|步骤|预期结果|预期)(?:中|里|内)?(?:不包含|不含|包含|含有|含)\s*(?:「[^」]+」|“[^”]+”|"[^"]+"|[^，,。；;\n「」“”"]+?(?=的?(?:正式|候选|测试)?用例))/g, "");
}

// Codex batches belong to a collection, but messages and candidate history span the conversation.
function codexBatchStatuses(conversation: ConversationDto, adoptedIds: Iterable<string>) {
  const statuses = new Map<string, "completed" | "awaiting_confirmation">();
  const collection = conversation.collection_id;
  if (!collection || !conversation.messages.some(message => message.metadata.codex_work)) return statuses;

  const flows = conversation.context.codex_flows as Record<string, {
    batch_id?: string; adopted?: { candidate_id: string }[];
  }> | undefined;
  const flow = flows?.[collection];
  const adopted = new Set(adoptedIds);
  for (const row of flow?.adopted ?? []) adopted.add(row.candidate_id);
  for (const item of conversation.candidate_history ?? []) {
    const batch = item.generation_job_id;
    if (batch && item.status === "incorporated" && (batch === flow?.batch_id || adopted.has(item.id))) {
      statuses.set(batch, "completed");
    }
  }
  for (const item of conversation.candidates) {
    if (item.generation_job_id && item.status === "candidate") statuses.set(item.generation_job_id, "awaiting_confirmation");
  }
  return statuses;
}

// A destination prompt for context preparation does not produce a case result.
export function contextPreparationIds(conversation: ConversationDto | null) {
  const operations = conversation?.operation_history ?? conversation?.operation_plan?.operations ?? [];
  return new Set(operations.filter(op => op.payload?.action === "build_context").map(op => op.id));
}

export function workspaceTasks(conversation: ConversationDto | null, adoptedCandidateIds: Iterable<string> = []): WorkspaceTask[] {
  if (!conversation) return [];
  const batches = codexBatchStatuses(conversation, adoptedCandidateIds);
  const operations = conversation.operation_history ?? conversation.operation_plan?.operations ?? [];
  const contextIds = contextPreparationIds(conversation);
  const tasks: WorkspaceTask[] = operations.filter((op) => op.intent !== "SMALL_TALK" && !contextIds.has(op.id)).map((operation) => {
    const groupId = operation.source_message_id ?? conversation.operation_plan?.source_message_id ?? undefined;
    const request = conversation.messages.find((item) => item.id === groupId);
    const workflow = conversation.workflow_runs.find((run) => run.job_id === operation.related_job_id);
    return {
      id: operation.id, messageIds: [], operation, workflow, request, groupId,
      sourceTaskId: String(operation.payload.source_operation_id ?? "") || undefined,
      status: operation.status,
      message: {
        id: operation.id, role: "assistant", intent: operation.intent, intent_confidence: operation.confidence,
        status: "completed", content: "", citations: [], target_case_ids: [],
        related_job_id: operation.related_job_id, metadata: {}, created_at: operation.created_at,
      },
    };
  });
  let request: ConversationMessageDto | undefined;
  for (let message of conversation.messages) {
    if (message.role === "user") { request = message; continue; }
    if (!message.intent || message.intent === "SMALL_TALK") continue;
    if (contextIds.has(String(message.metadata.operation_id))) continue;
    // A Codex adoption is a receipt for one or more batches, not a new generation task.
    if (message.metadata.action === "candidates_committed" && Array.isArray(message.metadata.adopted) &&
        !message.metadata.operation_id && !message.related_job_id) continue;
    const work = message.metadata.codex_work as { type?: string; batch_id?: string; mode?: string } | undefined;
    const batch = message.intent === "KNOWLEDGE_QA" && message.status === "completed" &&
      work?.type === "generation" && work.mode !== "rewrite" && work.mode !== "regenerate" ? work.batch_id : undefined;
    const batchStatus = batch && batches.get(batch);
    if (batch && batchStatus) message = { ...message, intent: "CASE_GENERATE", related_job_id: batch };
    const workflow = conversation.workflow_runs.find((run) => run.message_id === message.id);
    const brief = conversation.test_briefs.find((item) => item.version === Number(message.metadata.brief_version));
    const operationId = message.metadata.operation_id ?? brief?.source_operation_id;
    const existing = tasks.find((task) =>
      (operationId && task.operation?.id === operationId) ||
      (message.metadata.change_set_id && (task.operation?.related_change_set_id === message.metadata.change_set_id || task.message.metadata.change_set_id === message.metadata.change_set_id)) ||
      (message.related_job_id && (task.operation?.related_job_id === message.related_job_id || task.message.related_job_id === message.related_job_id)) ||
      (operationId && task.message.metadata.operation_id === operationId));
    const status = batchStatus || (message.status.startsWith("awaiting_") ? message.status : workflow?.status ?? message.status);
    if (existing) {
      existing.messageIds.push(message.id);
      existing.message = { ...message, metadata: { ...existing.message.metadata, ...message.metadata } };
      existing.request ??= request;
      existing.workflow = workflow ?? existing.workflow;
      if (!existing.operation) existing.status = status;
    } else {
      tasks.push({ id: message.id, messageIds: [message.id], message, request, workflow, status });
    }
  }
  for (const task of tasks) {
    if (task.operation) {
      const op = task.operation;
      if (op.result.change_set_status === "conflict") task.status = "conflict";
      task.message.metadata = {
        ...task.message.metadata,
        ...(op.result.analysis_report ? { analysis_report: op.result.analysis_report } : {}),
        ...(op.related_change_set_id ? { change_set_id: op.related_change_set_id } : {}),
      };
      const predecessor = tasks.find((item) => item.groupId && item.groupId === task.groupId && item.operation?.sequence === op.sequence - 1);
      if (op.status === "queued" && predecessor && !["completed", "skipped"].includes(predecessor.status)) task.waitingOn = predecessor.id;
      if (op.result.scope_stale === true || op.result.superseded_by) task.status = "superseded";
      else if (task.message.metadata.action === "rejected" || (op.status === "cancelled" && (op.related_change_set_id || op.result.discarded))) task.status = "not_applied";
    }
  }
  // A rewrite operation records one round; its source chain is one user task.
  const byId = new Map(tasks.map(task => [task.id, task]));
  const rootId = (task: WorkspaceTask): string => {
    if (task.operation?.payload.task_id) return String(task.operation.payload.task_id);
    const visited = new Set<string>();
    let current = task;
    while (current.message.intent === "CASE_MODIFY" && current.sourceTaskId && !visited.has(current.id)) {
      visited.add(current.id);
      const source = byId.get(current.sourceTaskId);
      if (!source || source.message.intent !== "CASE_MODIFY") break;
      current = source;
    }
    return String(current.operation?.payload.task_id ?? current.id);
  };
  const groups = new Map<string, WorkspaceTask[]>();
  for (const task of tasks) {
    const id = ["CASE_MODIFY", "CASE_GENERATE"].includes(task.message.intent ?? "") ? rootId(task) : task.id;
    groups.set(id, [...(groups.get(id) ?? []), task]);
  }
  const merged = [...groups.entries()].map(([id, rounds]) => {
    if (rounds.length === 1) return { ...rounds[0], id };
    // Source links, rather than timestamps alone, order rounds saved within one millisecond.
    const depth = (task: WorkspaceTask) => {
      let n = 0; const seen = new Set<string>(); let source = task.sourceTaskId;
      while (source && byId.has(source) && !seen.has(source)) {
        seen.add(source); n++; source = byId.get(source)?.sourceTaskId;
      }
      return n;
    };
    rounds.sort((a, b) => depth(a) - depth(b) || (a.operation?.created_at ?? "").localeCompare(b.operation?.created_at ?? ""));
    const latest = rounds[rounds.length - 1];
    return { ...latest, id, versions: rounds, sourceTaskId: rounds[0].sourceTaskId,
      messageIds: rounds.flatMap(round => round.messageIds) };
  });
  const activeId = String(conversation.context.active_mutation_task_id ?? "");
  for (const task of merged) {
    if (task.operation?.result.scope_stale === true) continue;
    if (task.id === activeId && task.status === "completed") task.status = "awaiting_confirmation";
    if (task.operation?.result.task_closed && task.versions?.some(round => (round.operation?.result.test_case_ids as string[] | undefined)?.length)) task.status = "completed";
  }
  return merged.reverse().sort((a, b) => (b.operation?.created_at ?? b.message.created_at ?? "").localeCompare(a.operation?.created_at ?? a.message.created_at ?? "") || (b.operation?.sequence ?? 0) - (a.operation?.sequence ?? 0));
}

// Reads can straddle a worker commit: the job is already terminal while the
// operation snapshot still says running. Keep observing until both agree.
export function workspaceJobNeedsWatch(conversation: ConversationDto | null, jobId: string) {
  if (!conversation || !jobId) return false;
  const run = conversation.workflow_runs.find(item => item.job_id === jobId);
  const related = (conversation.operation_history ?? conversation.operation_plan?.operations ?? [])
    .filter(item => item.related_job_id === jobId);
  if (related.length && related.every(item => item.result.scope_stale === true)) return false;
  const operationRunning = related.some(item => item.status === "running" && item.result.scope_stale !== true);
  // The stream ends while the user supplies missing input. A queued retry starts a new watch.
  return operationRunning || !run || !["completed", "failed", "cancelled", "awaiting_input"].includes(run.status);
}

export function workspaceIsRunning(conversation: ConversationDto | null) {
  if (!conversation) return false;
  const operations = conversation.operation_history ?? conversation.operation_plan?.operations ?? [];
  const staleJobs = new Set(operations.filter(op => op.result.scope_stale === true).map(op => op.related_job_id));
  return conversation.workflow_runs.some(run => !staleJobs.has(run.job_id) && ["queued", "running"].includes(run.status)) ||
    operations.some(op => op.status === "running" && op.result.scope_stale !== true);
}

export function taskScopeChanged(task: WorkspaceTask | undefined, cases: TestCaseDto[]) {
  const versions = task?.operation?.result.scope_versions as Record<string, string> | undefined;
  if (!versions) return false;
  const current = new Map(cases.map((item) => [item.id, item.current_revision_id]));
  const deletedByTask = new Set(task?.operation?.intent === "CASE_DELETE"
    ? task.operation.result.updated_refs as string[] | undefined : []);
  return Object.entries(versions).some(([id, version]) =>
    !(deletedByTask.has(id) && !current.has(id)) && current.get(id) !== version);
}

export function draftRevisionIds(work: unknown): string[] {
  if (!work || typeof work !== "object") return [];
  const { type, mode, candidate_ids } = work as Record<string, unknown>;
  return type === "generation" && (mode === "rewrite" || mode === "regenerate") && Array.isArray(candidate_ids)
    ? candidate_ids.filter((id): id is string => typeof id === "string") : [];
}

function generationRound(task?: WorkspaceTask) {
  return task?.message.intent === "CASE_GENERATE" ? task : task?.versions?.findLast(round => round.operation?.intent === "CASE_GENERATE");
}

export function candidatesForTask(task: WorkspaceTask | undefined, conversation: ConversationDto | null): WorkspaceCandidateDto[] {
  const generation = generationRound(task);
  if (!generation || !conversation) return [];
  const candidates = generation.message.metadata.codex_work
    ? [...conversation.candidates, ...(conversation.candidate_history ?? []).filter(item => item.status === "incorporated")]
    : conversation.candidate_history ?? conversation.candidates;
  const ids = new Set(generation.operation?.result.candidate_ids as string[] ?? []);
  const messageIds = new Set(generation.messageIds);
  const jobIds = new Set([
    generation.operation?.related_job_id ?? generation.message.related_job_id,
    ...conversation.messages.filter(message => messageIds.has(message.id) && message.intent === "CASE_GENERATE")
      .map(message => message.related_job_id),
  ].filter(Boolean));
  return candidates.filter(candidate => ids.has(candidate.id) || (candidate.generation_job_id && jobIds.has(candidate.generation_job_id)))
    .sort((left, right) => left.position - right.position || left.version - right.version);
}

// A query or a report can be selected without replacing the batch behind Test plan.
// Resolve the saved ID against the current collection, including grouped rewrites.
export function workspaceGenerationTask(tasks: WorkspaceTask[], conversation: ConversationDto | null,
  preferredId?: string, tab: "plan" | "review" = "plan") {
  if (!conversation?.collection_id) return;
  const current = new Set(conversation.candidates.map(row => row.id));
  const usable = (task: WorkspaceTask) => {
    const generation = generationRound(task);
    if (!generation || task.status === "superseded" || generation.operation?.result.scope_stale) return false;
    if (tab === "review" && resultTab(task) !== "review") return false;
    const destination = generation.operation?.payload.destination_collection_id;
    if (destination && destination !== conversation.collection_id) return false;
    if (tab === "plan" && conversation.test_briefs.some(brief =>
      brief.version === generation.message.metadata.brief_version ||
      (generation.operation && brief.source_operation_id === generation.operation.id))) return true;
    // workspaceTasks already verifies Codex adoptions. Unscoped candidate_history
    // alone does not prove a native batch belongs to this collection.
    return candidatesForTask(task, conversation).some(row =>
      current.has(row.id) || generation.message.metadata.codex_work || destination === conversation.collection_id);
  };
  const preferred = preferredId && tasks.find(task => task.id === preferredId);
  if (preferred && usable(preferred)) return preferred;
  // Only Test plan needs to discover a batch. Review has its own change-set history.
  return tab === "plan" ? tasks.find(usable) : undefined;
}

export function nextWorkspaceOperation(conversation: ConversationDto | null) {
  const operations = conversation?.operation_plan?.operations ?? [];
  return operations.find((operation) => operation.status === "queued" && operations
    .filter((item) => item.sequence < operation.sequence)
    .every((item) => ["completed", "skipped"].includes(item.status)));
}
