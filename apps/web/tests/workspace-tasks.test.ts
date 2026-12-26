import assert from "node:assert/strict";
import test from "node:test";
import { workspaceAdoptions } from "../lib/workspace-case-tags";
import type { ConversationDto, ConversationMessageDto, ConversationTurnDto } from "../lib/casepilot-api";
import { candidatesForTask, landingWorkspaceEntry, resultTab, workspaceDestination, workspaceGenerationTask, workspaceIsRunning, workspaceJobNeedsWatch, workspaceTasks } from "../lib/workspace-tasks";

const message = (id: string, overrides: Partial<ConversationMessageDto> = {}): ConversationMessageDto => ({
  id, role: "assistant", content: id, intent: "CASE_MODIFY", intent_confidence: 1,
  status: "completed", target_case_ids: [], related_job_id: null, citations: [], metadata: {}, created_at: "2026-10-07", ...overrides,
});
const conversation = (messages: ConversationMessageDto[]): ConversationDto => ({
  id: "conversation", space_id: "space", collection_id: "collection", title: "Tasks", status: "active", context: {},
  messages, test_briefs: [], candidates: [], workflow_runs: [], operation_plan: null, created_at: "", updated_at: "",
});

const replyTurn = (overrides: Partial<ConversationTurnDto> = {}): ConversationTurnDto => ({
  conversation_id: "conversation", user_message: message("request", { role: "user" }),
  assistant_message: message("answer", { intent: "KNOWLEDGE_QA" }), intent: "KNOWLEDGE_QA",
  intent_confidence: 1, action: { type: "workbench_agent" }, requires_intent_confirmation: false,
  operation_plan: { status: "completed", current_operation_id: "previous", source_message_id: null, operations: [] },
  ...overrides,
});

test("chat, clarification and unsuccessful turns leave the workspace alone", () => {
  const state = conversation([]);
  for (const tool of ["query_assets", "search_case_assets"]) {
    const turn = replyTurn({ assistant_message: message("answer", { intent: "KNOWLEDGE_QA",
      metadata: { workbench_agent: { receipts: [{ tool }] } } }) });
    assert.equal(landingWorkspaceEntry(state, turn), undefined);
    assert.equal(workspaceDestination(turn), undefined);
  }
  for (const action of [{ type: "clarification" }, { type: "generation", status: "failed" },
    { type: "case_query", status: "cancelled" }] as const) {
    assert.equal(workspaceDestination(replyTurn({ intent: "CASE_REVIEW", action })), undefined);
  }
  assert.equal(workspaceDestination(replyTurn({ action: { type: "knowledge_qa", job_id: "answer-job" } })), undefined);
});

test("only a bound landing conversation hands off a result and the current reply outranks old operations", () => {
  const state = conversation([]);
  const query = replyTurn({ intent: "CASE_QUERY", action: { type: "case_query" } });
  assert.equal(landingWorkspaceEntry({ ...state, collection_id: null }, query), undefined);
  assert.equal(landingWorkspaceEntry(state, { ...query, requires_intent_confirmation: true }), undefined);
  assert.deepEqual(landingWorkspaceEntry(state, query), { view: "plan", id: "answer" });
  assert.deepEqual(workspaceDestination(replyTurn({ action: { type: "coverage" } })), { view: "plan", id: "" });
  assert.deepEqual(workspaceDestination(replyTurn({ action: { type: "context_pack" } })), { view: "context" });
  assert.deepEqual(workspaceDestination(replyTurn({ action: { type: "generation" } })), { view: "plan", id: "answer" });
  assert.deepEqual(workspaceDestination(replyTurn({ action: { type: "change_set" } })), { view: "plan", id: "answer" });
});

test("history routes briefs, confirmed drafts, queries, reports and changes to their own tabs", () => {
  const tab = (intent: ConversationMessageDto["intent"], metadata = {}) =>
    resultTab(workspaceTasks(conversation([message("result", { intent, metadata })]))[0]);
  assert.equal(tab("CASE_QUERY"), "query");
  assert.equal(tab("CASE_GENERATE", { brief_operation: "draft" }), "plan");
  assert.equal(tab("CASE_GENERATE", { artifact_type: "test_brief", brief_version: 1 }), "plan");
  assert.equal(tab("CASE_GENERATE", { brief_operation: "confirm", brief_version: 1 }), "review");
  assert.equal(tab("CASE_DELETE", { change_set_id: "changes" }), "review");
  assert.equal(tab("CASE_REVIEW", { change_set_id: "changes" }), "review");
  for (const intent of ["CASE_REVIEW", "CASE_DEDUP", "COVERAGE_ANALYZE"] as const) {
    assert.equal(tab(intent), "quality");
  }
});

test("preparing context never creates a case result or an outstanding generation task", () => {
  const state = conversation([
    message("gate", { intent: "CASE_GENERATE", metadata: { operation_id: "context" } }),
    message("pack", { intent: "KNOWLEDGE_QA", metadata: { operation_id: "context" } }),
    message("generate", { intent: "CASE_GENERATE" }),
  ]);
  state.operation_history = [{
    id: "context", sequence: 0, intent: "CASE_GENERATE", status: "completed", confidence: 1,
    target: {}, payload: { action: "build_context" }, result: {}, requires_confirmation: false,
    related_job_id: null, related_change_set_id: null, error_code: null, created_at: "",
  }];
  assert.deepEqual(workspaceTasks(state).map(task => task.id), ["generate"]);
});

test("confirmation updates the original task and keeps its originating request", () => {
  const result = workspaceTasks(conversation([
    message("request", { role: "user", content: "Rewrite login" }),
    message("draft", { metadata: { change_set_id: "change" }, status: "awaiting_confirmation" }),
    message("question", { role: "user", content: "What is password policy?" }),
    message("answer", { intent: "KNOWLEDGE_QA" }),
    message("applied", { metadata: { change_set_id: "change", action: "applied" } }),
  ]));
  assert.equal(result.length, 2);
  assert.equal(result[1].request?.id, "request");
  assert.equal(result[1].message.id, "applied");
  assert.deepEqual(result[1].messageIds, ["draft", "applied"]);
  assert.equal(result[1].status, "completed");
});

test("completed workers awaiting confirmation release messaging", () => {
  const state = conversation([message("draft", { status: "awaiting_confirmation" })]);
  state.workflow_runs = [{ job_id: "job", message_id: "draft", operation: "CASE_MODIFY", status: "completed", current_stage: "completed", progress: 100, error_code: null, stages: [], created_at: "", updated_at: "" }];
  assert.equal(workspaceTasks(state)[0].status, "awaiting_confirmation");
  assert.equal(workspaceIsRunning(state), false);
  state.workflow_runs[0].status = "running";
  assert.equal(workspaceIsRunning(state), true);
  state.workflow_runs[0].status = "failed";
  assert.equal(workspaceIsRunning(state), false);
});

test("stale operations remain in history without keeping the active workspace busy", () => {
  const state = conversation([message("old-job-message", { related_job_id: "job", status: "running" })]);
  state.operation_history = [{
    id: "old-operation", sequence: 0, intent: "CASE_MODIFY", status: "running",
    confidence: 1, target: {}, payload: {}, result: { scope_stale: true },
    requires_confirmation: true, related_job_id: "job", related_change_set_id: null,
    error_code: null, created_at: "2026-10-07",
  }];
  state.workflow_runs = [{ job_id: "job", message_id: "old-job-message", operation: "CASE_MODIFY",
    status: "running", current_stage: "running", progress: 10, error_code: null, stages: [], created_at: "", updated_at: "" }];
  assert.equal(workspaceTasks(state)[0].status, "superseded");
  assert.equal(workspaceJobNeedsWatch(state, "job"), false);
  assert.equal(workspaceIsRunning(state), false);
});

test("operations, including queued siblings, are the stable task identity", () => {
  const state = conversation([
    message("request", { role: "user" }),
    message("draft", { metadata: { operation_id: "generate" } }),
    message("confirmed", { role: "user", content: "Confirm scope" }),
    message("candidates", { related_job_id: "job" }),
  ]);
  const base = { confidence: 1, target: {}, payload: {}, result: {}, requires_confirmation: true, related_job_id: null, related_change_set_id: null, error_code: null, created_at: "2026-10-07", source_message_id: "request" };
  state.operation_history = [
    { ...base, id: "generate", sequence: 0, intent: "CASE_GENERATE", status: "awaiting_confirmation", related_job_id: "job" },
    { ...base, id: "review", sequence: 1, intent: "CASE_REVIEW", status: "queued" },
  ];
  const tasks = workspaceTasks(state);
  assert.equal(tasks.length, 2);
  const generation = tasks.find((item) => item.id === "generate")!;
  assert.deepEqual(generation.messageIds, ["draft", "candidates"]);
  assert.equal(generation.request?.id, "request");
  assert.equal(generation.status, "awaiting_confirmation");
  assert.equal(tasks.find((item) => item.id === "review")?.waitingOn, "generate");
});

test("cancelled changes are displayed as not applied, with their source link", () => {
  const state = conversation([message("cancelled", { metadata: { change_set_id: "change", action: "rejected" } })]);
  state.operation_history = [{ id: "modify", sequence: 0, intent: "CASE_MODIFY", confidence: 1, status: "cancelled", target: {}, payload: { source_operation_id: "review" }, result: {}, requires_confirmation: true, related_job_id: null, related_change_set_id: "change", error_code: null, created_at: "2026-10-07" }];
  const [task] = workspaceTasks(state);
  assert.equal(task.status, "not_applied");
  assert.equal(task.sourceTaskId, "review");
});


test("three rewrite rounds form one stable task with inspectable history", () => {
  const state = conversation([]);
  const base = { sequence: 0, confidence: 1, target: {}, result: {}, requires_confirmation: true, related_job_id: null, error_code: null, created_at: "2026-10-08" };
  state.operation_history = [
    { ...base, id: "v3", intent: "CASE_MODIFY", status: "awaiting_confirmation", payload: { source_operation_id: "v2", task_id: "v1" }, related_change_set_id: "c3" },
    { ...base, id: "query", intent: "CASE_QUERY", status: "completed", payload: {}, related_change_set_id: null },
    { ...base, id: "v1", intent: "CASE_MODIFY", status: "cancelled", payload: {}, related_change_set_id: "c1" },
    { ...base, id: "v2", intent: "CASE_MODIFY", status: "cancelled", payload: { source_operation_id: "v1" }, related_change_set_id: "c2" },
    { ...base, id: "separate", intent: "CASE_MODIFY", status: "awaiting_confirmation", payload: {}, related_change_set_id: "other" },
  ];
  const tasks = workspaceTasks(state);
  assert.equal(tasks.length, 3);
  const task = tasks.find(t => t.id === "v1")!;
  assert.equal(task.operation?.id, "v3");
  assert.equal(task.message.metadata.change_set_id, "c3");
  assert.deepEqual(task.versions?.map(t => t.id), ["v1", "v2", "v3"]);
  assert.equal(task.status, "awaiting_confirmation");
});

test("generation reviews stay open and explicit new roots do not rejoin closed tasks", () => {
  const state = conversation([]);
  const base = { sequence: 0, confidence: 1, target: {}, result: {}, requires_confirmation: true, related_job_id: null, error_code: null, created_at: "2026-10-08", related_change_set_id: null };
  state.context = { active_mutation_task_id: "generate" };
  state.operation_history = [
    { ...base, id: "generate", intent: "CASE_GENERATE", status: "awaiting_confirmation", payload: { task_id: "generate" } },
    { ...base, id: "query", intent: "CASE_QUERY", status: "completed", payload: {} },
    { ...base, id: "rewrite", intent: "CASE_MODIFY", status: "completed", payload: { task_id: "generate", source_operation_id: "generate" } },
    { ...base, id: "new", intent: "CASE_MODIFY", status: "awaiting_confirmation", payload: { task_id: "new", source_operation_id: "rewrite" } },
  ];
  const tasks = workspaceTasks(state);
  assert.equal(tasks.length, 3);
  assert.equal(tasks.find(t => t.id === "generate")?.status, "awaiting_confirmation");
  assert.deepEqual(tasks.find(t => t.id === "generate")?.versions?.map(t => t.id), ["generate", "rewrite"]);
  assert.equal(tasks.find(t => t.id === "new")?.operation?.id, "new");
});


test("new field values cannot become implicit target references", async () => {
  const { scopeReferenceText } = await import("../lib/workspace-tasks");
  for (const value of ["库存不足禁止下单", "CP-OTHER-123", "订单/退款"]) {
    assert.equal(scopeReferenceText(`把刚才查到的用例标题改为「${value}」`), "把刚才查到的用例");
    assert.equal(scopeReferenceText(`把用例 CP-001 标题改为「${value}」，其他字段不变`), "把用例 CP-001 ，其他字段不变");
  }
  assert.equal(scopeReferenceText('查询标题包含「订单」的用例'), '查询的用例');
  assert.equal(scopeReferenceText('查询登录模块标题包含订单的用例'), '查询登录模块的用例');
});


test("deletion caused by this task is expected; unrelated revision changes still warn", async () => {
  const { taskScopeChanged } = await import("../lib/workspace-tasks");
  const state = conversation([]);
  state.operation_history = [{ id: "delete", sequence: 0, intent: "CASE_DELETE", confidence: 1, status: "completed", target: {}, payload: {}, result: { scope_versions: { deleted: "v1", retained: "v2" }, updated_refs: ["deleted"] }, requires_confirmation: true, related_job_id: null, related_change_set_id: "change", error_code: null, created_at: "2026-10-09" }];
  const [task] = workspaceTasks(state);
  const cases = [{ id: "retained", current_revision_id: "v2" }] as import("../lib/casepilot-api").TestCaseDto[];
  assert.equal(taskScopeChanged(task, cases), false);
  assert.equal(taskScopeChanged(task, [{ ...cases[0], current_revision_id: "v3" }]), true);
  assert.equal(taskScopeChanged(task, []), true);
  task.operation!.result.updated_refs = [];
  assert.equal(taskScopeChanged(task, cases), true);
  task.operation!.result.updated_refs = ["deleted"];
  task.operation!.intent = "CASE_QUERY";
  assert.equal(taskScopeChanged(task, cases), true);
});

test("batch previews bind to the generating message when a saved brief has no operation", async () => {
  const { candidatesForTask } = await import("../lib/workspace-tasks");
  const state = conversation([message("generation", { intent: "CASE_GENERATE", status: "running", related_job_id: "current-job" })]);
  const preview = { id: "preview", generation_job_id: "current-job", ref: "TC-1", version: 1, position: 0, snapshot: { id: "TC-1", title: "登录", module: "登录", case_type: "功能", priority: "P1" as const, tags: [], status: "pending", preconditions: [], steps: [], source_refs: [] }, included: false, status: "generating", updated_at: "" };
  state.candidate_history = [preview, { ...preview, id: "unrelated", generation_job_id: "previous-job" }];
  assert.deepEqual(candidatesForTask(workspaceTasks(state)[0], state).map(item => item.id), ["preview"]);
});


test("parallel previews follow planned positions instead of completion order", async () => {
  const { candidatesForTask } = await import("../lib/workspace-tasks");
  const state = conversation([message("generation", { intent: "CASE_GENERATE", status: "running", related_job_id: "current-job" })]);
  const base = { generation_job_id: "current-job", ref: "TC", version: 1, snapshot: { id: "TC", title: "Login", module: "Login", case_type: "Functional", priority: "P1" as const, tags: [], status: "pending", preconditions: [], steps: [], source_refs: [] }, included: false, status: "generating", updated_at: "" };
  state.candidate_history = [{ ...base, id: "fast-second", position: 5 }, { ...base, id: "slow-first", position: 0 }];
  assert.deepEqual(candidatesForTask(workspaceTasks(state)[0], state).map(item => item.id), ["slow-first", "fast-second"]);
  assert.equal(state.candidate_history[0].id, "fast-second");
});


test("partial regeneration keeps successful candidates from earlier jobs of the same task", () => {
  const first = message("first", { intent: "CASE_GENERATE", related_job_id: "old-job" });
  const retry = message("retry", { intent: "CASE_GENERATE", related_job_id: "retry-job" });
  const unrelated = message("unrelated", { intent: "CASE_GENERATE", related_job_id: "other-job" });
  const state = conversation([first, retry, unrelated]);
  const makeCandidate = (job: string) => ({id: job, generation_job_id: job, ref: job, version: 1,
    position: 0, snapshot: {} as ConversationDto["candidates"][number]["snapshot"], included: true,
    status: "candidate", updated_at: ""});
  state.candidates = [makeCandidate("old-job"), makeCandidate("retry-job"), makeCandidate("other-job")];
  const task = {id:"task", messageIds:["first", "retry"], message:retry, status:"completed"};
  assert.deepEqual(candidatesForTask(task, state).map(item => item.id), ["old-job", "retry-job"]);
});

const codexMessage = (batch: string, mode = "generate") => message(batch + "-" + mode, {
  intent: "KNOWLEDGE_QA", metadata: { codex_work: { type: "generation", batch_id: batch, mode } },
});
const codexCandidate = (id: string, batch: string, status = "candidate") => ({
  id, generation_job_id: batch, ref: "codex-" + id, status, version: 1, position: 0,
  snapshot: {} as ConversationDto["candidates"][number]["snapshot"], included: true, updated_at: "",
});

test("Test plan and Case review remember a selected generation across queries and quality reports", () => {
  const state = conversation([
    codexMessage("selected"), codexMessage("latest"), codexMessage("foreign"),
    message("changes", { metadata: { change_set_id: "change" } }),
    message("report", { intent: "CASE_REVIEW" }), message("query", { intent: "CASE_QUERY" }),
  ]);
  state.candidates = [codexCandidate("a", "selected"), codexCandidate("b", "latest")];
  state.candidate_history = [...state.candidates, codexCandidate("c", "foreign", "incorporated")];
  const tasks = workspaceTasks(state);
  for (const tab of ["plan", "review"] as const) {
    const source = workspaceGenerationTask(tasks, state, "selected-generate", tab);
    assert.deepEqual(candidatesForTask(source, state).map(row => row.id), ["a"]);
  }
  for (const id of [undefined, "query", "report", "changes", "foreign-generate"]) {
    assert.equal(workspaceGenerationTask(tasks, state, id)?.id, "latest-generate");
    assert.equal(workspaceGenerationTask(tasks, state, id, "review"), undefined);
  }
  state.candidates = [];
  assert.equal(workspaceGenerationTask(workspaceTasks(state), state, "selected-generate"), undefined);
});

test("an active native brief can open Test plan without candidates, but cannot stand in for a review", () => {
  const state = conversation([message("draft", { intent: "CASE_GENERATE",
    metadata: { artifact_type: "test_brief", brief_version: 1 } })]);
  state.test_briefs = [{ version: 1 } as ConversationDto["test_briefs"][number]];
  const tasks = workspaceTasks(state);
  assert.equal(workspaceGenerationTask(tasks, state)?.id, "draft");
  assert.equal(workspaceGenerationTask(tasks, state, "draft", "review"), undefined);
});

test("grouped revisions keep their original batch and exclude stale or other-collection operations", () => {
  const state = conversation([]);
  const base = { sequence: 0, confidence: 1, target: {}, result: {}, requires_confirmation: true, status: "completed",
    related_job_id: null, related_change_set_id: null, error_code: null, created_at: "2026-10-08" };
  state.operation_history = [
    { ...base, id: "generate", intent: "CASE_GENERATE", related_job_id: "one", payload: { destination_collection_id: "collection" } },
    { ...base, id: "rewrite", intent: "CASE_MODIFY", payload: { task_id: "generate", source_operation_id: "generate" } },
    { ...base, id: "stale", intent: "CASE_GENERATE", related_job_id: "two", result: { scope_stale: true }, payload: {} },
    { ...base, id: "foreign", intent: "CASE_GENERATE", related_job_id: "three", payload: { destination_collection_id: "other" } },
  ];
  state.candidate_history = ["one", "two", "three"].map(job => ({ ...codexCandidate(job, job, "incorporated"), ref: job }));
  const tasks = workspaceTasks(state);
  for (const id of ["foreign", "stale", "generate"]) {
    const source = workspaceGenerationTask(tasks, state, id);
    assert.equal(source?.operation?.id, "rewrite");
    assert.deepEqual(candidatesForTask(source, state).map(row => row.id), ["one"]);
  }
  state.collection_id = "unrelated";
  assert.equal(workspaceGenerationTask(tasks, state, "generate"), undefined);
});

test("Codex generation results use their own batches, without rewriting chat or duplicating revisions", () => {
  const state = conversation([
    message("request", { role: "user" }), codexMessage("first"), codexMessage("second", "reference"),
    codexMessage("first", "rewrite"), codexMessage("second", "regenerate"), codexMessage("other"),
  ]);
  state.candidates = [codexCandidate("a", "first"), codexCandidate("b", "second")];
  state.candidate_history = [
    ...state.candidates, codexCandidate("adopted", "first", "incorporated"), codexCandidate("foreign", "other"),
  ];
  const original = structuredClone(state);
  const tasks = workspaceTasks(state).filter(task => task.message.intent === "CASE_GENERATE");
  assert.deepEqual(tasks.map(task => task.message.related_job_id), ["second", "first"]);
  assert.equal(tasks[1].request?.id, "request");
  assert.equal(tasks[1].status, "awaiting_confirmation");
  assert.deepEqual(candidatesForTask(tasks[1], state).map(item => item.id), ["a", "adopted"]);
  assert.deepEqual(state, original);
  state.candidate_history = [];
  assert.deepEqual(candidatesForTask(tasks[1], state).map(item => item.id), ["a"]);
});

test("Codex adoption receipts restore only proven batches and never create empty generation tasks", () => {
  const state = conversation([
    codexMessage("latest"), codexMessage("old"), codexMessage("previous"), codexMessage("empty"),
    message("receipt", { intent: "CASE_GENERATE", target_case_ids: ["formal"],
      metadata: { action: "candidates_committed", adopted: [{ candidate_id: "a", case_id: "formal" }] } }),
  ]);
  state.candidate_history = [
    codexCandidate("a", "old", "incorporated"), codexCandidate("b", "latest", "incorporated"),
    codexCandidate("c", "previous", "incorporated"),
  ];
  state.context.codex_flows = { collection: { batch_id: "latest", adopted: [{ candidate_id: "c" }] } };
  const batches = (ids: string[]) => workspaceTasks(state, workspaceAdoptions(state, [
    { id: "formal", collection_ids: ids } as import("../lib/casepilot-api").TestCaseDto,
  ]).byCandidate.keys()).filter(task => task.message.intent === "CASE_GENERATE").map(task => {
    assert.equal(task.status, "completed");
    return candidatesForTask(task, state).map(item => item.id);
  });
  assert.deepEqual(batches(["collection"]), [["c"], ["a"], ["b"]]);
  assert.deepEqual(batches(["collection", "other"]), [["c"], ["b"]]);
  state.collection_id = "other";
  assert.deepEqual(batches(["collection"]), []);
  state.messages.at(-1)!.target_case_ids = ["unrelated"];
  assert.deepEqual(batches(["other"]), []);
});


test("reload observes a terminal job until its running operation snapshot catches up", () => {
  const state = conversation([message("draft", { related_job_id: "job" })]);
  state.workflow_runs = [{ job_id: "job", message_id: "draft", operation: "CASE_MODIFY", status: "completed", current_stage: "completed", progress: 100, error_code: null, stages: [], created_at: "", updated_at: "" }];
  state.operation_history = [{ id: "modify", sequence: 0, intent: "CASE_MODIFY", confidence: 1, status: "running", target: {}, payload: {}, result: {}, requires_confirmation: true, related_job_id: "job", related_change_set_id: "change", error_code: null, created_at: "" }];
  assert.equal(workspaceJobNeedsWatch(state, "job"), true);
  assert.equal(workspaceIsRunning(state), true);
  state.operation_history[0].status = "awaiting_confirmation";
  assert.equal(workspaceJobNeedsWatch(state, "job"), false);
  assert.equal(workspaceIsRunning(state), false);
  state.operation_history[0].status = "running";
  state.operation_history[0].related_job_id = "other-job";
  assert.equal(workspaceJobNeedsWatch(state, "job"), false);
  assert.equal(workspaceJobNeedsWatch(state, ""), false);
});

test("scope labels use each round's confirmation without changing scope or exclusions", async () => {
  const { workspaceScopeLabel } = await import('../lib/workspace-tasks');
  const id = '2c6209a4-302a-4205-baed-59d0226843f1';
  const unknown = '04af71d4-1ee9-4d31-b976-ea0b68c2fc57';
  const payload = {
    plan: { target_text: `${id}，排除 ${unknown}` },
    last_confirmed_modification: { cases: [{ ref: id, snapshot: { case_key: 'TC-1', title: '原始标题' } }] },
  };
  const before = structuredClone(payload);
  assert.equal(workspaceScopeLabel(payload), `TC-1 · 原始标题，排除 ${unknown}`);
  assert.deepEqual(payload, before);
  assert.equal(workspaceScopeLabel({ ...payload, modification_confirmation: {
    cases: [{ ref: id, snapshot: { case_key: 'TC-1', title: '本轮标题' } }],
  } }), `TC-1 · 本轮标题，排除 ${unknown}`);
  assert.equal(workspaceScopeLabel(payload), `TC-1 · 原始标题，排除 ${unknown}`);
});

test("scope labels preserve natural language and never replace partial identifiers", async () => {
  const { workspaceScopeLabel } = await import('../lib/workspace-tasks');
  const id = '2c6209a4-302a-4205-baed-59d0226843f1';
  const payload = { plan: { target_text: `登录模块前两条，排除P0；case-${id}` },
    last_confirmed_modification: { cases: [{ ref: id, snapshot: { title: '登录' } }] } };
  assert.equal(workspaceScopeLabel(payload), payload.plan.target_text);
  assert.equal(workspaceScopeLabel({ plan: { target_text: id } }), id);
  assert.equal(workspaceScopeLabel(), '');
});

test('modification requirements follow the displayed draft instead of stale initial constraints', async () => {
  const { workspaceModificationRequirements } = await import('../lib/workspace-tasks');
  const original = { plan: { constraints: ['只修改标题'] },
    rewrite_draft: { requirements: '标题改为验收，其他不变' } };
  const revised = { ...original, rewrite_draft: { requirements: '标题改为验收，优先级P2，其余不变' },
    last_confirmed_modification: { instruction: '标题改为验收，其他不变' } };
  assert.equal(workspaceModificationRequirements(revised), '标题改为验收，优先级P2，其余不变');
  assert.equal(workspaceModificationRequirements(original), '标题改为验收，其他不变');
  assert.equal(workspaceModificationRequirements({ modification_confirmation: { instruction: '当前预览' },
    last_confirmed_modification: { instruction: '旧预览' } }), '当前预览');
  assert.equal(workspaceModificationRequirements({ last_confirmed_modification: { instruction: '旧版确认内容' } }), '旧版确认内容');
  assert.equal(workspaceModificationRequirements({ plan: { constraints: ['其他不变'] } }), '');
  assert.equal(workspaceModificationRequirements(), '');
});

test("a generation waiting for user input must not restart its progress stream", () => {
  const state = conversation([message("question", { status: "awaiting_clarification", related_job_id: "job" })]);
  state.workflow_runs = [{
    job_id: "job", message_id: "question", operation: "generate", status: "awaiting_input",
    current_stage: "generation.awaiting_input", progress: 25, error_code: null, stages: [], created_at: "", updated_at: "",
  }];
  assert.equal(workspaceIsRunning(state), false);
  assert.equal(workspaceJobNeedsWatch(state, "job"), false);
  state.workflow_runs[0].status = "queued";
  assert.equal(workspaceJobNeedsWatch(state, "job"), true);
});
