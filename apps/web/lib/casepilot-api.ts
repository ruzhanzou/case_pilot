import type { ExcelRecognition } from "./test-case-excel";
import type { CaseSearchCriteria } from "./case-search";
import { isImageAttachment, isVideoAttachment } from "./image-attachments";
import type { CollectionConfirmationReceipt } from "./workbench-collection-proposal";
import { createSubmissionSender } from "./submission-retry";

const configuredApiBaseUrl =
  process.env.NEXT_PUBLIC_CASEPILOT_API_URL ?? "http://localhost:8000";

function resolveApiBaseUrl(): string {
  if (typeof window === "undefined") return configuredApiBaseUrl;
  try {
    const url = new URL(configuredApiBaseUrl);
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    if (
      loopbackHosts.has(url.hostname) &&
      loopbackHosts.has(window.location.hostname)
    ) {
      url.hostname = window.location.hostname;
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return configuredApiBaseUrl.replace(/\/$/, "");
  }
}

const apiBaseUrl = resolveApiBaseUrl();

// Publish provider chunks as they arrive; replaying them character by character
// creates a growing display backlog even after the server has finished.
function createStreamTypewriter(onDelta?: (content: string) => void) {
  let targetContent = "";
  return {
    push(content: string) {
      if (content.length <= targetContent.length) return;
      targetContent = content;
      onDelta?.(content);
    },
    finish() {
      return Promise.resolve();
    },
  };
}

export type Account = {
  id: string;
  email: string;
  display_name: string;
  spaces: {
    id: string;
    name: string;
    description: string;
    role: string;
  }[];
};

export function accountLabel(email: string): string {
  return email.replace(/@casepilot\.local$/i, "");
}

export type ExecutionStatusApi =
  | "not_run"
  | "passed"
  | "failed"
  | "skipped"
  | "blocked";

export type CaseStepDto = {
  id: string;
  action: string;
  expected: string;
};

export type MindMapNote = {
  kind?: "text" | "module";
  id: string;
  parent_id: string;
  text: string;
  module: string;
};

export type CaseCollectionDto = {
  mind_map_notes?: MindMapNote[];
  custom_fields?: Record<string, string>;
  id: string;
  space_id: string;
  name: string;
  description: string;
  case_count: number;
  lifecycle_status:
    | "empty"
    | "brief_drafting"
    | "brief_review"
    | "generating"
    | "candidate_review"
    | "maintenance";
  creator?: {
    id: string;
    display_name: string;
    email: string;
  } | null;
  test_target?: {
    source_system: string;
    target_type: string;
    target_id: number;
    target_key: string;
    title: string;
    linked_fr_ids: Array<number | string>;
    linked_qpm_ids: Array<number | string>;
  } | null;
  created_at: string;
};

export type CaseCollectionInput = Pick<CaseCollectionDto, "name" | "description" | "custom_fields">;

export type CaseProjectNavigationDto = {
  case_project_id: string;
  space_id: string;
  collection_id: string;
  title: string;
  test_target: {
    target_type: string;
    target_id: number;
    target_key: string;
    title: string;
    linked_fr_ids: Array<number | string>;
    linked_qpm_ids: Array<number | string>;
  };
};

export type TestCaseDto = {
  import_fields?: Record<string, string>;
  description?: string;
  id: string;
  case_key: string;
  collection_ids: string[];
  current_revision_id: string;
  revision_number: number;
  title: string;
  module: string;
  priority: "P0" | "P1" | "P2";
  case_type: string;
  tags: string[];
  preconditions: string[];
  steps: CaseStepDto[];
  automation_type?: "manual" | "automated";
  automation_cases?: Array<{
    creator: string;
    git: string;
    branch: string;
    commit: string;
    case_name: string;
    update_time: string;
    create_time: string;
  }>;
  source: string;
  source_refs: SourceRefDto[];
  creator?: {
    id: string;
    display_name: string;
    email: string;
  } | null;
  test_targets?: Array<{
    source_system: string;
    target_type: string;
    target_id: number;
    target_key: string;
    title: string;
    linked_fr_ids: Array<number | string>;
    linked_qpm_ids: Array<number | string>;
  }>;
  created_at: string;
};

export type PlaylistCaseDto = {
  case_id: string;
  position: number;
  available: boolean;
  test_case: TestCaseDto | null;
};

export type PlaylistDto = {
  id: string;
  space_id: string;
  name: string;
  source_collection_ids: string[];
  source_collection_names: string[];
  cases: PlaylistCaseDto[];
  case_count: number;
  unavailable_case_ids: string[];
  created_at: string;
  updated_at: string;
};

export type PlaylistInput = {
  name: string;
  case_ids: string[];
  source_collection_ids: string[];
};

export type PlaylistCreationSessionDto = {
  playlist_creation_id: string;
  space_id: string;
  creation_status: string;
  creator: {
    id: string;
    username: string;
    email: string;
    display_name: string;
  };
  test_target: Record<string, unknown>;
  case_collections: {
    collection_id: string;
    name: string;
    case_project_id: string | null;
    case_generation_id: string | null;
  }[];
  playlist: {
    name?: string;
    description?: string;
    execution_notes?: string;
    case_ids?: string[];
  };
  callback_url: string;
  callback_events: string[];
  callback_correlation_id: string | null;
  callback_context: Record<string, unknown>;
  expires_at: string;
};

export type PlaylistCreationCompleteDto = {
  playlist: {
    playlist_id: string;
    name: string;
    case_count: number;
  };
  creation_status: "created";
  created_at: string;
  case_platform_url: string;
};

export type TestCaseInput = {
  import_fields?: Record<string, string>;
  description?: string;
  case_key?: string;
  title: string;
  module: string;
  priority: "P0" | "P1" | "P2";
  case_type: string;
  tags: string[];
  preconditions: string[];
  steps: {
    id?: string;
    action: string;
    expected: string;
  }[];
  source: string;
  source_refs?: SourceRefDto[];
};

export type AgentModelId = string;

export type GenerationModelDto = {
  supports_images?: boolean;
  id: AgentModelId;
  label: string;
  provider: string;
};

export type ConversationTool = {
  name: string;
  label?: string;
  description: string;
  scope: "space" | "collection" | "selection";
};

export type InternalProject = { id: string; name: string; aliases: string[] };

export type GenerationModelsDto = {
  default_model_id: AgentModelId;
  models: GenerationModelDto[];
  knowledge_search_available?: boolean;
  dictation_available?: boolean;
  dictation_format?: "wav16" | "native";
  workbench_agent_enabled?: boolean;
  direct_generation_available?: boolean;
  available_tools?: ConversationTool[];
  internal_projects?: InternalProject[];
};

export type SourceRefDto = {
  source_id?: string | null;
  document_id?: string | null;
  chunk_id?: string | null;
  label: string;
  locator?: string;
  excerpt: string;
};

export type AgentTestCaseDraft = {
  test_feature?: string;
  test_module_path?: string[];
  test_point?: string;
  coverage_point?: string;
  coverage_gap?: string;
  coverage_report_id?: string;
  context_pack_version?: number;
  reference_excel?: boolean;
  excel_action?: "new" | "reuse" | "modify";
  reference_cases?: {ref: string; version: string; label: string; action?: "modify" | "reuse"}[];
  test_point_ids?: string[];
  id: string;
  title: string;
  module: string;
  case_type: string;
  priority: "P0" | "P1" | "P2";
  tags: string[];
  status: string;
  preconditions: string[];
  steps: {
    action: string;
    expected: string;
  }[];
  source_refs: SourceRefDto[];
};

export type GenerationCompleted = {
  case_ids: string[];
  requirement: {
    summary: string;
    open_questions: {
      id: string;
      question: string;
      impact: string;
    }[];
  };
  feature_points: { id: string; name: string }[];
  test_points: { id: string; title: string }[];
  test_cases: AgentTestCaseDraft[];
  quality: {
    structural_passed?: boolean | null;
    grounding_status?: "unverified" | "model_reviewed";
    /** A stage check, never independent business or coverage certification. */
    passed: boolean;
    score: number;
    issues: { message: string }[];
  };
  model_metadata: {
    provider?: string;
    model?: string;
  };
  coverage_matrix: Record<string, unknown>[];
  source_refs: SourceRefDto[];
};

export type GenerationQuestion = {
  id: string;
  question: string;
  impact: string;
  blocking: boolean;
};

export type GenerationJobDetail = GenerationCompleted & {
  analysis_progress?: { completed_batches: number; total_batches: number; progress: number } | null;
  planning_preview?: TestBriefContentDto | null;
  planning_progress?: PlanningProgress | null;

  retry_attempt?: number;
  batch_start_index?: number;
  batch_count?: number;
  active_batches?: { start: number; count: number; stage: string; retry_attempt: number }[];
  started_at?: string;
  generated_count?: number;
  total_count?: number;
  id: string;
  status:
    | "queued"
    | "running"
    | "awaiting_input"
    | "completed"
    | "failed"
    | "cancelled";
  stage: string;
  space_id: string;
  progress: number;
  error_code: string | null;
  questions: GenerationQuestion[];
  stages: {
    stage: string;
    attempt: number;
    status: string;
    model: string;
    latency_ms: number;
  }[];
};

export type KnowledgeDocumentDto = {
  id: string;
  source_id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  version: number;
  status: string;
  error_code: string | null;
  expires_at: string | null;
  created_at: string;
};

export type KnowledgeSourceDto = {
  id: string;
  space_id: string;
  name: string;
  kind: string;
  persistence: "space" | "temporary";
  status: string;
  error_code: string | null;
  document_count: number;
  documents: KnowledgeDocumentDto[];
  created_at: string;
};

export type KnowledgeUploadDto = {
  source: KnowledgeSourceDto;
  document_ids: string[];
};

export type PlanningProgress = {
  phase?: "requirements" | "features" | "test_points";
  progress: number;
  completed_batches?: number;
  total_batches?: number;
  completed_features?: number;
  total_features?: number;
  test_point_count?: number;
  target_count?: number | null;
  active_batches?: { batch: number; features: string[] }[];
};

export type GenerationStage = {
  analysis_progress?: { completed_batches: number; total_batches: number; progress: number } | null;
  planning_preview?: TestBriefContentDto | null;
  planning_progress?: PlanningProgress | null;

  retry_attempt?: number;
  batch_start_index?: number;
  batch_count?: number;
  active_batches?: { start: number; count: number; stage: string; retry_attempt: number }[];
  started_at?: string;
  generated_count?: number;
  total_count?: number;
  name: string;
  progress: number;
  count?: number;
};

export type ConversationIntent =
  | "CASE_GENERATE"
  | "CASE_MODIFY"
  | "CASE_DELETE"
  | "CASE_QUERY"
  | "CASE_REVIEW"
  | "CASE_DEDUP"
  | "COVERAGE_ANALYZE"
  | "KNOWLEDGE_QA"
  | "SMALL_TALK"
  | "UNRESOLVED";

export type ConversationTarget = {
  kind: "case" | "module" | "condition" | "previous_result";
  collection_id?: string;
  case_ids?: string[];
  candidate_refs?: string[];
  module?: string;
  condition?: string;
  source_operation_id?: string;
};

export type ConversationOperationDto = {
  source_message_id?: string | null;
  completed_at?: string | null;
  id: string;
  sequence: number;
  intent: ConversationIntent;
  confidence: number;
  status: string;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  result: Record<string, unknown>;
  requires_confirmation: boolean;
  related_job_id: string | null;
  related_change_set_id: string | null;
  error_code: string | null;
  created_at: string;
};

export type ConversationOperationPlanDto = {
  status: string;
  source_message_id: string | null;
  current_operation_id: string | null;
  operations: ConversationOperationDto[];
};

export type ConversationMessageDto = {
  id: string;
  role: "user" | "assistant";
  content: string;
  intent: ConversationIntent | null;
  intent_confidence: number | null;
  status:
    | "completed"
    | "running"
    | "failed"
    | "cancelled"
    | "awaiting_intent"
    | "awaiting_collection"
    | "awaiting_clarification"
    | "awaiting_confirmation";
  target_case_ids: string[];
  related_job_id: string | null;
  citations: SourceRefDto[];
  metadata: Record<string, unknown>;
  created_at: string;
};

export type CatalogKind = "cases" | "collections" | "playlists" | "tasks";
type CatalogItem = { id: string; title: string };
export type CatalogPage = {
  search: string;
  limit: number;
  offset: number;
  total: number;
  has_more: boolean;
} & (
  | { kind: "cases"; items: (CatalogItem & {
    collection_id: string; collection_name: string; case_key: string;
    module: string; revision_number: number; priority: string;
  })[] }
  | { kind: "collections" | "playlists"; items: (CatalogItem & { case_count: number })[] }
  | { kind: "tasks"; items: (CatalogItem & {
    status: string; source_name: string; case_count: number; counts: Record<string, number>;
  })[] }
);

export function getCatalogPage(
  conversationId: string,
  kind: CatalogKind,
  search: string,
  offset: number,
  limit: number,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ kind, search, offset: String(offset), limit: String(limit) });
  return apiRequest<CatalogPage>(`/api/v1/conversations/${conversationId}/catalog?${params}`,
    { signal, cache: "no-store" });
}

export type PlanningCaseLinkDto = {
  brief_version: number; test_point_id: string; test_case_id: string; revision_id: string;
  case_key: string; title: string; origin: "manual" | "generated"; stale: boolean;
};

export type CandidateGenerationReviewDto = {
  authority: "server_generation_job";
  generation_job_id: string;
  ai_review_available?: boolean;
  status: "pending_manual" | "not_assessed";
  independent_quality_verified: false;
  structural_passed: boolean | null;
  grounding_status: "unverified" | "model_reviewed" | "unknown";
  issues: { code: string; message: string; object_id: string | null; severity: string }[];
};

type CandidateReviewTarget = Pick<WorkspaceCandidateDto, "id" | "version" | "ref">;

type CandidateReviewResult = CandidateReviewTarget & {
  grounding_status: "model_reviewed" | "unverified" | "not_needed";
  issues: { code: string; message: string; severity: string }[];
};

export type CandidateAIReviewDto = {
  id: string;
  created_at: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  total_count: number;
  reviewed_count: number;
  error_code: string | null;
  candidates: CandidateReviewTarget[];
  results: CandidateReviewResult[];
  prior_results?: CandidateReviewResult[];
};

export type ConversationDto = {
  generation_reviews?: Record<string, CandidateGenerationReviewDto>;
  planning_case_links?: PlanningCaseLinkDto[];
  id: string;
  space_id: string;
  collection_id: string | null;
  title: string;
  status: string;
  context: Record<string, unknown>;
  messages: ConversationMessageDto[];
  test_briefs: WorkspaceTestBriefDto[];
  candidates: WorkspaceCandidateDto[];
  workflow_runs: ConversationWorkflowRunDto[];
  operation_plan: ConversationOperationPlanDto | null;
  operation_history?: ConversationOperationDto[];
  candidate_history?: WorkspaceCandidateDto[];
  created_at: string;
  updated_at: string;
};

export type ConversationWorkflowStageDto = {
  stage: string;
  attempt: number;
  status: string;
  progress: number;
  model: string;
  latency_ms: number;
  created_at: string;
};

export type ConversationWorkflowRunDto = {
  job_id: string;
  message_id: string;
  operation: string;
  status: GenerationJobDetail["status"];
  current_stage: string;
  progress: number;
  error_code: string | null;
  stages: ConversationWorkflowStageDto[];
  created_at: string;
  updated_at: string;
};

export type ConversationSummaryDto = {
  id: string;
  collection_id: string | null;
  title: string;
  collection_name: string | null;
  phase: string;
  last_message_preview: string;
  created_at: string;
  updated_at: string;
};

export type ConversationHistoryPageDto = {
  items: ConversationSummaryDto[];
  next_cursor: string | null;
};

export type PlanningBoundaryContractDto = {
  status: "model_proposed";
  source_ref: SourceRefDto;
  source_literal: string;
  threshold: number;
  unit: string;
  comparator: "lt" | "lte" | "gt" | "gte" | "eq";
  /** Server-bound numeric source identity, not semantic approval. Absent in legacy data. */
  quantity_axis_id?: string;
  /** Model-proposed display labels requiring human review. */
  axis: string;
  time_origin: string;
  sampling_step: number | null;
  sampling_literal: string;
};

export type PlanningBoundarySampleDto = {
  obligation_id: string;
  position: "before" | "at" | "after";
  value: number;
  unit: string;
  /** Server-bound numeric source identity, not semantic approval. Absent in legacy data. */
  quantity_axis_id?: string;
  /** Model-proposed display labels requiring human review. */
  axis: string;
  time_origin: string;
  initial_state: string;
  assertion: string;
  assertion_role: "primary" | "secondary";
  assertion_feature_id: string;
  assertion_source_ref: SourceRefDto;
};

export type PlanningCoverageReviewDto = {
  status: "pending_independent_review";
  source: "model_proposed";
  batches: {
    batch_index: number;
    obligations: { id: string; feature_point_ids: string[]; dimension: "normal" | "boundary" | "exception" | "state";
      basis: string; point_ids: string[]; clarification: string; boundary_contract?: PlanningBoundaryContractDto }[];
    uncovered_ids: string[];
    clarifications: string[];
    duplicate_suggestions: { point_ids: string[]; reason: string }[];
    completion_attempted: boolean;
    warnings?: string[];
  }[];
  limits: { max_points: number; max_batches: number; max_completion_rounds: number };
  warnings: string[];
};

export type TestPlanningDto = {
  coverage_review?: PlanningCoverageReviewDto;
  reuse?: {
    strategy: "fresh" | "regression" | "change";
    source_count: number;
    asset_confirmation?: "reuse" | "fresh";
    summary: Partial<Record<"new" | "reuse" | "modify", number>>;
    import_report?: { row: number; valid: boolean; default_fields: string[]; reason: string; label: string; sheet: string }[];
    note: string;
    user_choices?: Record<string, "new" | "exclude" | "copy">;
    decisions: { point_id: string; action: "new" | "reuse" | "modify"; reason: string;
      compared_source_count?: number; omitted_source_count?: number;
      source?: { collections?: { id: string; name: string }[]; kind?: string; case_id?: string; label: string; locator: string; snapshot: { title: string; preconditions: string[]; steps: { action: string; expected: string }[] } } }[];
  };
  feature_points: { id: string; name: string; module: string; description: string; requirement_refs: string[] }[];
  test_points: { id: string; title: string; executable?: boolean; executable_analysis?: string; scenario?: string; objective: string; feature_point_ids: string[]; primary_feature_id?: string; source_refs?: { label: string; locator: string; excerpt: string }[]; boundary_samples?: PlanningBoundarySampleDto[] }[];
  processed_batches?: number;
};

export type GenerationStrategy = "select" | "generate" | "select_and_generate";
export type GenerationAssetSelection = {
  import_report?: { row: number; row_end?: number; valid: boolean; ignored?: boolean; method?: string; reason: string; label: string; sheet: string }[];
  search?: { scope_collection_count?: number; returned_collection_count?: number; matched_case_count?: number; returned_case_count?: number; truncated?: boolean };
  followup_intent?: "CASE_MODIFY" | null;
  target_points?: { id: string; title: string }[];
  status: "awaiting_confirmation";
  strategy: "select" | "select_and_generate";
  test_object: string;
  sources: { key: string; case_id: string; label: string; locator?: string; kind?: string; match_reason: string;
    collections: { id: string; name: string }[];
    snapshot: { title: string; module: string; preconditions: string[]; steps: { action: string; expected: string }[] } }[];
};

export type TestBriefContentDto = {
  asset_search_empty?: boolean;
  generation_strategy?: GenerationStrategy | null;
  asset_selection?: GenerationAssetSelection | Record<string, never>;
  planning?: TestPlanningDto;
  test_object: string;
  test_objective: string;
  scope: string[];
  roles: string[];
  core_flows: string[];
  business_rules: string[];
  constraints: string[];
  risks: string[];
  coverage_dimensions: string[];
  assumptions: string[];
  open_questions: {
    id?: string;
    question: string;
    impact?: string;
    blocking?: boolean;
  }[];
};

export type WorkspaceTestBriefDto = {
  id: string;
  source_operation_id: string | null;
  version: number;
  content: TestBriefContentDto;
  markdown_content: string;
  status: "draft" | "confirmed" | "superseded";
  confirmed_at: string | null;
  created_at: string;
};

export type WorkspaceCandidateDto = {
  id: string;
  generation_job_id: string | null;
  ref: string;
  version: number;
  position: number;
  snapshot: AgentTestCaseDraft;
  included: boolean;
  status: string;
  updated_at: string;
};

export type ConversationTargetSnapshot = {
  ref: string;
  version: number;
  snapshot: Record<string, unknown>;
};

export type ConversationTurnDto = {
  conversation_id: string;
  user_message: ConversationMessageDto;
  assistant_message: ConversationMessageDto | null;
  intent: ConversationIntent;
  intent_confidence: number;
  requires_intent_confirmation: boolean;
  action: {
    type?:
      | "module_created"
      | "test_design"
      | "context_pack"
      | "context_pack_exists"
      | "generation"
      | "coverage"
      | "execution_proposal"
      | "workbench_agent"
      | "test_brief"
      | "knowledge_qa"
      | "change_set"
      | "case_query"
      | "space_catalog"
      | "small_talk"
      | "clarification";
    status?: string;
    job_id?: string;
    change_set_id?: string;
  };
  operation_plan: ConversationOperationPlanDto | null;
};

export type CaseChangeItemDto = {
  quality?: { passed?: boolean; issues?: { code: string; message: string }[] };
  operation?: "delete" | "modify";
  ref: string;
  target_type: "candidate" | "formal";
  test_case_id?: string;
  base_revision_id?: string;
  candidate_revision_id?: string;
  base_version?: number;
  base_snapshot: Record<string, unknown>;
  proposed_snapshot: Record<string, unknown>;
  previous_snapshot?: Record<string, unknown> | null;
  proposal_version?: number;
  previous_change_set_id?: string | null;
  applied_snapshot?: Record<string, unknown>;
  accepted_fields?: string[];
  field_diff: {
    field: string;
    before: unknown;
    after: unknown;
  }[];
  reason: string;
  status: string;
};

export type CaseChangeSetDto = {
  reference_binding?: { collection_version: number; sources: CollectionReferenceSourceDto[] };
  id: string;
  conversation_id: string;
  generation_job_id: string | null;
  instruction: string;
  scope: string;
  status: "generating" | "ready" | "applied" | "rejected" | "conflict" | "failed" | "no_changes" | "superseded";
  items: CaseChangeItemDto[];
  created_at: string;
  applied_at: string | null;
};

export type CaseChangeSetApplyDto = {
  change_set: CaseChangeSetDto;
  test_cases: TestCaseDto[];
  candidate_snapshots: ConversationTargetSnapshot[];
};

export type ExecutionRecordDto = {
  id: string;
  test_case: TestCaseDto;
  status: ExecutionStatusApi;
  completed_step_ids: string[];
  actual_result: string;
  defect_ref: string;
  assignee_id: string | null;
  assignee_name: string | null;
  can_edit: boolean;
  updated_by_name: string | null;
  updated_at: string;
};

export type ExecutionRunDto = {
  space_id?: string;
  id: string;
  collection_id: string | null;
  collection_name: string | null;
  playlist_id: string | null;
  source_type: "collection" | "playlist";
  source_name: string;
  source_collection_count: number;
  description: string;
  status: string;
  creator_name: string;
  creator_id: string;
  assignee_ids: string[];
  assignee_names: string[];
  can_manage: boolean;
  contributor_names: string[];
  created_at: string;
  last_activity_at: string;
  completed_at: string | null;
  records: ExecutionRecordDto[];
};

export type SpaceMemberDto = {
  account_id: string;
  email: string;
  display_name: string;
  role: "owner" | "member";
  created_at: string;
};

export type ExecutionRunSummaryDto = Omit<
  ExecutionRunDto,
  "records" | "creator_id"
> & {
  total_count: number;
  not_run_count: number;
  passed_count: number;
  failed_count: number;
  skipped_count: number;
  blocked_count: number;
};

const codexThreadErrors = {
  codex_thread_busy: "共享 Thread 正在处理请求，请稍后重试。",
  codex_thread_version_conflict: "共享 Thread 已更新，请核对后重试。",
  codex_thread_missing: "当前共享 Thread 不可用，请新建 Thread。",
  codex_thread_incompatible: "共享 Thread 与当前工作台不兼容，请新建 Thread。",
  codex_thread_compaction_failed: "共享 Thread 压缩失败，请稍后重试。",
};

const publicErrors: Record<string, string> = {
  ...codexThreadErrors,
  candidate_evidence_conflict: "候选引用的资料已变化或无法访问。整批未入库，请核对下列候选的来源，或取消勾选后先采纳其他候选。",
  candidate_source_job_changed: "候选的生成依据、项目或目标集合已变化，请核对最新工作区。",
  candidate_source_operation_changed: "候选生成任务已变化，请核对最新工作区。",
  planning_selection_invalid: "请在当前设计中勾选可执行且无需澄清的测试点。",
  reference_context_changed: "所选候选的引用资料已变更或不可访问。本批未入库，请刷新并核对来源，或先采纳其他候选。",
  design_joint_scope: "同一验证场景涉及多个测试点，请一起确认，或拆分后再生成。",
  test_brief_version_changed: "测试设计已更新，请刷新后核对最新版本。",

  internal_error: "服务请求失败，请稍后重试。",
  selection_save_unavailable: "用例选择未能保存，请核对勾选范围后重试。",
  workbench_selection_version_conflict: "用例选择已更新，请核对当前勾选范围后重试。",
  workbench_selection_target_conflict: "本次操作的目标与当前选择不一致，请重新选择用例。",
  workbench_selection_changed: "用例选择已变化，请核对当前勾选范围后重试。",
  workbench_source_changed: "所选用例已更新或移除，请重新选择。",
  workbench_run_source_changed: "本轮引用的用例已更新或移除。请刷新核对版本，可先提交未变更的用例，再重新生成有冲突的建议。",
  base_revision_not_found: "改写依据的用例版本已更新或移除，请刷新后重新选择用例。",
  internal_project_unavailable: "项目已不可用，请重新选择项目或取消绑定。",
  coverage_scope_changed: "覆盖报告已失效，请重新分析覆盖缺口。",
  context_pack_changed: "集合上下文或参考资料已变化，请刷新后重新构建。",
  context_pack_not_ready: "请先完成当前生成方式的上下文构建。",
  context_pack_not_waiting: "此轮上下文构建已结束，请刷新后查看。",
  context_select_assets: "请选择 1 至 20 条完整且版本有效的参考用例。",
  context_excel_required: "请先上传并解析 Excel 参考用例。",
  knowledge_source_not_found: "文件不存在或已被删除。",
  knowledge_document_not_found: "文件不存在或已被删除。",
  knowledge_document_expired: "文件已过期，请重新上传。",
  conversation_attachment_type_not_supported: "支持 PDF、TXT、Markdown、DOCX、CSV、Excel、PNG、JPEG 和 MP4、MOV、WebM。",
  attachment_not_ready_or_expired: "所选附件尚未解析完成、解析失败或已失效，请等待解析完成或移除后重新上传。",
  provider_temporarily_unavailable: "模型服务暂时不可用，请稍后重试。",
  provider_response_invalid: "模型返回内容暂时无法解析，请重试或更换模型。",
  generation_quality_blocked: "生成内容未通过质量检查，请补充需求后重试。",
  generation_failed: "处理暂时未完成，请稍后重试。",
  BadZipFile: "文件损坏或格式不符，请重新导出后上传。",
  XLRDError: "表格文件损坏或格式不符，请重新导出后上传。",
  FileDataError: "PDF 文件损坏或格式不符，请重新导出后上传。",
  EmptyFileError: "文件没有内容，请检查后重新上传。",
  UnicodeDecodeError: "无法读取文字编码，请保存为 UTF-8 格式后重新上传。",
  attachment_batch_partial_failure: "部分附件解析失败；已就绪的文件已保留，请移除失败文件后继续，或重新上传失败文件。",
  attachment_batch_failed: "这些附件未能解析，请查看各文件的提示后重新上传。",
  DocumentTextUnavailable: "无法提取文字，请上传清晰的扫描件或可复制文字的文档。",
  DocumentOcrUnavailable: "扫描件文字识别服务暂不可用，请联系管理员，或上传可复制文字的文档。",
  DocumentOcrFailed: "扫描件文字识别未完成，请重试或上传清晰、可复制文字的文档。",
  TesseractNotFoundError: "扫描件文字识别服务暂不可用，请联系管理员，或上传可复制文字的文档。",
  WorkerInterrupted: "执行进程意外中断，已保留任务与已有结果，请重试当前任务。",
  ProviderResponseError: "模型返回内容暂时无法解析，请重试或更换模型。",
  TimeoutError: "模型响应超时，请稍后重试。",
  APIConnectionError: "模型连接暂时中断，请重试。",
  ConnectionError: "网络连接中断，请检查网络后重试。",
  test_brief_has_blocking_questions: "仍有阻塞待确认项，请先补充说明。",
  case_link_revision_changed: "用例版本已更新，请刷新后重新确认关联。",
  reuse_choices_invalid: "复用选择已失效，请刷新测试规划后重新选择。",
  planning_has_no_test_points: "本次没有纳入的测试点，请至少保留一个测试点。",
  source_collections_required: "请选择至少一个来源用例集。",
  source_cases_limit_exceeded: "来源用例超过500条，请缩小来源集合范围。",
  generation_new_collection_required: "选用资产需创建新集合，请新建对话后继续。",
  generation_asset_confirmation_required: "请先在对话区确认现有资产，再继续规划。",
  generation_asset_selection_not_pending: "资产选择已处理，请刷新工作区。",
  generation_asset_selection_invalid: "所选资产不在本次匹配范围内，请重新选择。",
  generation_assets_required: "请至少选择一条用例资产。",
  asset_target_scope_required: "请确认本轮影响的测试点，未选择的内容将保留。",
  asset_target_scope_invalid: "测试点范围已失效，请刷新后重新选择。",
  asset_target_scope_changed: "修改范围已变化，请重新搜索并确认可参考的资产。",
  generation_asset_changed: "所选资产已变化或测试对象无法确认，请重新检索。",
  reuse_confirmation_required: "请先在对话区确认是否复用用例管理中的用例。",
  reuse_test_object_mismatch: "测试对象不一致或无法确认，请重新分析或选择不复用。",
  reuse_plan_changed_reanalyze_required: "需求或测试规划已变化，请在对话区重新整理测试说明和复用建议后再确认。",
  workspace_generation_in_progress: "当前工作区已经在生成，请勿重复提交。",
  generation_job_already_terminal: "当前生成任务已经结束。",
  invalid_history_cursor: "历史对话分页状态已失效，请刷新后重试。",
  invalid_execution_step: "执行步骤状态已变化，请刷新后重试。",
  execution_result_reason_required: "请填写本次执行结果的原因或实际情况。",
  execution_record_changed: "该用例刚被其他成员更新，请确认最新结果后重试。",
  conversation_task_running: "当前任务正在执行，请等待完成后再发送消息。",
  invalid_finding_selection: "所选发现已发生变化，请重新打开检查结果。",
  source_task_not_ready: "来源任务尚未完成，请等待结果后继续。",
  revision_conflict: "该用例刚被其他成员修订，请刷新并基于最新版本重试。",
  candidate_changed: "该候选刚被其他成员更新，已停止覆盖，请刷新后重试。",
  planning_selection_not_executable: "选中范围含待澄清或待复核的测试点，请重新核对范围。",
  candidate_version_conflict: "候选版本或范围已变化，请刷新工作区后重新审阅。",
  candidate_review_running: "已有其他候选正在审阅，请稍后重试。",
  invalid_workspace_candidate: "候选内容不完整，请检查名称、步骤和预期结果。",
  candidate_changes_need_review: "所选候选存在待审阅的 AI 修改，请先采纳或丢弃建议，再纳入正式集合。",
  change_item_needs_completion: "这条建议未完成本轮修改，不能采纳。请重试完善，或丢弃建议并保留原内容。",
  no_included_workspace_candidates: "候选已被其他成员处理，请刷新工作区。",
  execution_run_has_no_cases: "空用例集合不能创建执行任务。",
  execution_run_assignees_required: "请至少选择一名执行人。",
  empty_collection_cannot_execute: "空用例集合不能创建执行任务。",
  empty_playlist_cannot_execute: "空 Playlist 不能创建执行任务。",
  playlist_contains_invalid_cases: "Playlist 包含无效或不可执行的用例。",
  playlist_contains_invalid_source_collections: "Playlist 包含无效的来源集合。",
  playlist_contains_unavailable_cases: "Playlist 中存在已删除或不可执行的用例，请先移除。",
  playlist_not_found: "Playlist 不存在或已删除。",
  execution_record_not_assignee: "只有当前执行人可以修改这条执行结果。",
  conversation_collection_locked: "当前对话已绑定其他集合，请新建对话后继续。",
  target_collection_mismatch: "所选节点不属于当前对话绑定的集合。",
  conversation_collection_required: "请先确认本对话要维护的用例集合。",
  conversation_operation_not_awaiting_collection: "集合确认状态已变化，请刷新后重试。",
  conversation_operation_predecessor_pending: "前一项操作尚未完成，请稍后继续。",
  requested_collection_mismatch: "目标集合已变化，请刷新后重试。",
  workspace_draft_changed: "另一窗口已更新输入草稿，未覆盖对方的修改。",
  workbench_destination_changed: "当前集合已变化，未保存旧工作区的操作。",
  chat_preview_plan_changed: "测试点或选择范围已变化，请刷新工作区后重新核对。",
  chat_preview_scope_changed: "此草案已按其他范围生成，请刷新工作区查看结果。",
  invalid_preview_points: "所选测试点无效，请重新核对生成范围。",
  chat_preview_project_changed: "当前项目已变化，请根据项目资料重新规划测试点。",
  space_access_denied: "当前账号无权访问该项目，请从 TestWeb 重新打开最新链接。",
};

export function publicErrorMessage(code: unknown): string {
  const normalized =
    typeof code === "string"
      ? code
      : Array.isArray(code)
        ? code
            .map((item) =>
              typeof item === "object" && item && "msg" in item
                ? String(item.msg)
                : "",
            )
            .filter(Boolean)
            .join("；")
        : "";
  return (
    publicErrors[normalized] ??
    (normalized.startsWith("api_request_failed_")
      ? "服务请求失败，请稍后重试。"
      : /[\u3400-\u9fff]/u.test(normalized)
        ? normalized
        : normalized
          ? `请求参数不符合要求：${normalized}`
        : "操作暂时未完成，请稍后重试。")
  );
}

export class CandidateConflict extends Error {
  constructor(code: string, readonly ids: string[]) {
    super(publicErrorMessage(code));
  }
}

export class CodexThreadError extends Error {
  constructor(readonly code: keyof typeof codexThreadErrors) {
    super(publicErrorMessage(code));
  }
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(isFormData ? {} : { "Content-Type": "application/json" }),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { detail?: unknown }
      | null;
    const detail = payload?.detail;
    if (typeof detail === "string" && Object.hasOwn(codexThreadErrors, detail)) {
      throw new CodexThreadError(detail as keyof typeof codexThreadErrors);
    }
    if (detail && typeof detail === "object" && "code" in detail && "candidate_ids" in detail &&
        typeof detail.code === "string" && Array.isArray(detail.candidate_ids)) {
      throw new CandidateConflict(detail.code, detail.candidate_ids);
    }
    throw new Error(
      publicErrorMessage(
        payload?.detail ?? `api_request_failed_${response.status}`,
      ),
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export type AccessTokenScope = "assets:read" | "cases:generate";
export type SpaceAccessToken = {
  id: string;
  name: string;
  scopes: AccessTokenScope[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
};

export function openApiOrigin() {
  return new URL(apiBaseUrl, window.location.origin).origin;
}

const accessTokensPath = (spaceId: string) =>
  `/api/v1/spaces/${encodeURIComponent(spaceId)}/access-tokens`;

export function listAccessTokens(spaceId: string, signal: AbortSignal) {
  return apiRequest<SpaceAccessToken[]>(accessTokensPath(spaceId), { signal, cache: "no-store" });
}

export function createAccessToken(
  spaceId: string,
  input: { name: string; scopes: AccessTokenScope[]; expires_in_days: number },
) {
  return apiRequest<SpaceAccessToken & { token: string }>(accessTokensPath(spaceId), {
    method: "POST", cache: "no-store", body: JSON.stringify(input),
  });
}

export function revokeAccessToken(spaceId: string, tokenId: string) {
  return apiRequest<void>(`${accessTokensPath(spaceId)}/${encodeURIComponent(tokenId)}`, {
    method: "DELETE", cache: "no-store",
  });
}

/** Call an extension in the current space using the same session and errors as core APIs. */
export function extensionRequest<T>(
  spaceId: string,
  path: readonly string[],
  { query, ...init }: RequestInit & { query?: URLSearchParams } = {},
): Promise<T> {
  const encodeSegment = (value: string) => {
    if (!value || value === "." || value === ".." || /[/\\]/.test(value)) {
      throw new Error("Invalid extension API path segment");
    }
    return encodeURIComponent(value);
  };
  const prefix = `/api/v1/spaces/${encodeSegment(spaceId)}/extensions`;
  const suffix = query?.size ? `?${query}` : "";
  return apiRequest<T>(`${prefix}/${path.map(encodeSegment).join("/")}${suffix}`, init);
}

export function startGeneration(input: {
  prompt: string;
  fileNames: string[];
  collectionId: string;
  modelId: AgentModelId;
  documentIds?: string[];
  knowledgeSourceIds?: string[];
  useSpaceKnowledge?: boolean;
}): Promise<GenerationJobDetail> {
  return apiRequest("/api/v1/generation-jobs", {
    method: "POST",
    body: JSON.stringify({
      prompt: input.prompt,
      markdown_content: input.prompt,
      file_names: input.fileNames,
      collection_id: input.collectionId,
      model_id: input.modelId,
      document_ids: input.documentIds ?? [],
      knowledge_source_ids: input.knowledgeSourceIds ?? [],
      use_space_knowledge: input.useSpaceKnowledge ?? true,
    }),
  });
}

export function listGenerationModels(spaceId?: string): Promise<GenerationModelsDto> {
  const scope = spaceId ? `?space_id=${encodeURIComponent(spaceId)}` : "";
  return apiRequest(`/api/v1/generation-models${scope}`);
}

export function watchGeneration(
  jobId: string,
  onStage: (stage: GenerationStage) => void,
  onDelta?: (content: string) => void,
): Promise<GenerationJobDetail> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let accumulated = "";
    const typewriter = createStreamTypewriter(onDelta);
    const source = new EventSource(
      `${apiBaseUrl}/api/v1/generation-jobs/${jobId}/events`,
      { withCredentials: true },
    );
    const timeout = window.setTimeout(() => {
      finish(() => reject(new Error("AI 生成超时，请稍后重试")));
    // Large collection reviews run in sequential model batches. Keep the
    // conversation attached while the server still reports a running job.
    }, 7_200_000);
    let polling = false;
    const poll = window.setInterval(() => {
      if (settled || polling) return;
      polling = true;
      void getGeneration(jobId)
        .then((job) => {
          if (settled) return;
          if (job.status === "running") {
            onStage({
              planning_preview: job.planning_preview,
              planning_progress: job.planning_progress,
              analysis_progress: job.analysis_progress,
              name: job.stage,
              progress: job.progress,
              retry_attempt: job.retry_attempt,
              batch_start_index: job.batch_start_index,
              batch_count: job.batch_count,
              active_batches: job.active_batches,
              started_at: job.started_at,
              generated_count: job.generated_count,
              total_count: job.total_count,
              count: job.stages?.filter((stage) => stage.stage === job.stage && stage.status === "completed").length ?? 0,
            });
          }
          if (job.status === "completed" || job.status === "awaiting_input") {
            finish(() => resolve(job));
          } else if (job.status === "cancelled") {
            finish(() => resolve(job));
          } else if (job.status === "failed") {
            finish(() =>
              reject(
                new Error(
                  publicErrorMessage(job.error_code ?? "generation_failed"),
                ),
              ),
            );
          }
        })
        .catch(() => {
          // SSE remains the primary channel; transient polling failures are ignored.
        })
        .finally(() => { polling = false; });
    }, 3_000);
    const close = () => {
      window.clearTimeout(timeout);
      window.clearInterval(poll);
      source.close();
      window.removeEventListener("pagehide", onPageHide);
    };
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) close();
    };
    window.addEventListener("pagehide", onPageHide);
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      close();
      void typewriter.finish().then(callback);
    };
    const handleStage = (event: Event) => {
      const payload = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as Omit<GenerationStage, "name">;
      onStage({
        planning_preview: payload.planning_preview,
        planning_progress: payload.planning_progress,
        analysis_progress: payload.analysis_progress,
        name: event.type,
        progress: payload.progress ?? 0,
        count: payload.count,
        retry_attempt: payload.retry_attempt,
        batch_start_index: payload.batch_start_index,
        batch_count: payload.batch_count,
        active_batches: payload.active_batches,
        started_at: payload.started_at,
        generated_count: payload.generated_count,
        total_count: payload.total_count,
      });
    };
    [
      "knowledge.searching", "documents.reading", "cases.searching",
      "cases.analyzing",
      "reuse.comparing", "reuse.compared",
      "context.prepared",
      "requirement.analyzed",
      "feature.generated",
      "test_point.generated",
      "test_case.allocated",
      "test_case.allocation_reviewed",
      "test_case.generated",
      "test_case.grounded",
      "generation.batch_completed",
      "rewrite.batch_completed",
      "enhancement.completed",
      "quality.completed",
      "knowledge.answered",
    ].forEach((eventName) => source.addEventListener(eventName, handleStage));
    source.addEventListener("qa.delta", (rawEvent) => {
      try {
        const payload = JSON.parse((rawEvent as MessageEvent<string>).data) as {
          delta?: string;
        };
        if (!payload.delta) return;
        accumulated += payload.delta;
        typewriter.push(accumulated);
      } catch {
        // Terminal polling remains authoritative if a transient event is malformed.
      }
    });
    for (const type of ["brief.completed", "brief.failed", "rewrite.completed", "rewrite.failed", "qa.completed", "generation.completed"]) {
      source.addEventListener(type, () => {
        finish(() => { void getGeneration(jobId).then(resolve, reject); });
      });
    }
    source.addEventListener("qa.failed", (event) => {
      const payload = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as { error_code?: string };
      finish(() =>
        reject(
          new Error(publicErrorMessage(payload.error_code ?? "generation_failed")),
        ),
      );
    });
    source.addEventListener("generation.awaiting_input", () => {
      finish(() => {
        void getGeneration(jobId).then(resolve, reject);
      });
    });
    source.addEventListener("generation.failed", (event) => {
      const payload = JSON.parse(
        (event as MessageEvent<string>).data,
      ) as { error_code?: string };
      finish(() =>
        reject(
          new Error(
            publicErrorMessage(payload.error_code ?? "generation_failed"),
          ),
        ),
      );
    });
    source.addEventListener("generation.cancelled", () => {
      finish(() => {
        void getGeneration(jobId).then(resolve, reject);
      });
    });
    source.onerror = () => {
      source.close();
    };
  });
}

export function getGeneration(jobId: string): Promise<GenerationJobDetail> {
  return apiRequest(`/api/v1/generation-jobs/${jobId}`);
}

export function answerGeneration(
  jobId: string,
  answers: { question_id: string; answer: string }[],
): Promise<GenerationJobDetail> {
  return apiRequest(`/api/v1/generation-jobs/${jobId}/answers`, {
    method: "POST",
    body: JSON.stringify({ answers }),
  });
}

export function retryGeneration(jobId: string): Promise<GenerationJobDetail> {
  return apiRequest(`/api/v1/generation-jobs/${jobId}/retry`, {
    method: "POST",
  });
}

export function cancelGeneration(jobId: string): Promise<GenerationJobDetail> {
  return apiRequest(`/api/v1/generation-jobs/${jobId}/cancel`, {
    method: "POST",
  });
}

export function createConversation(input: {
  spaceId?: string;
  collectionId?: string;
  title?: string;
  knowledgeSourceIds?: string[];
  documentIds?: string[];
  useSpaceKnowledge?: boolean;
}): Promise<ConversationDto> {
  return apiRequest("/api/v1/conversations", {
    method: "POST",
    body: JSON.stringify({
      collection_id: input.collectionId,
      space_id: input.spaceId,
      title: input.title ?? "AI 用例工作台对话",
      knowledge_source_ids: input.knowledgeSourceIds ?? [],
      document_ids: input.documentIds ?? [],
      use_space_knowledge: input.useSpaceKnowledge ?? true,
    }),
  });
}

export function bindConversationCollection(
  conversationId: string,
  collectionId: string,
): Promise<ConversationDto> {
  return apiRequest(`/api/v1/conversations/${conversationId}/collection`, {
    method: "PATCH",
    body: JSON.stringify({ collection_id: collectionId }),
  });
}

export type ChatPreviewDestination =
  | { collection_id: string }
  | { new_collection_name: string; custom_fields?: Record<string, string> };

export function prepareChatPreview(
  conversationId: string,
  messageId: string,
  destination: ChatPreviewDestination,
  directGeneration = false,
): Promise<ConversationDto> {
  return apiRequest(`/api/v1/conversations/${conversationId}/chat-preview/${messageId}/prepare`, {
    method: "POST",
    body: JSON.stringify({ ...destination, direct_generation: directGeneration || undefined }),
  });
}

export type CodexThreadAction = "reset" | "compact";

export function changeCodexThread(id: string, collection: string, version: number, action: CodexThreadAction): Promise<ConversationDto> {
  return apiRequest(`/api/v1/workspaces/${id}/codex-thread/${action}`, {
    method: "POST", body: JSON.stringify({ expected_collection_id: collection, base_version: version }),
  });
}

export function changeDesign(id: string, collection: string, version: number, change: object): Promise<ConversationDto> {
  return apiRequest("/api/v1/workspaces/" + id + "/design", {
    method: "POST", body: JSON.stringify({ ...change, collection_id: collection, version }),
  });
}

export function transcribeAudio(space: string, audio: Blob, signal: AbortSignal): Promise<{text: string}> {
  return apiRequest(`/api/v1/spaces/${space}/dictation`, {
    method: "POST", headers: { "Content-Type": audio.type }, body: audio, signal,
  });
}

export type ContextEditionScope = {
  expected_collection_id: string;
  expected_project_id: string | null;
};

export function reuseContext(id: string, version: number, current: number, scope: ContextEditionScope): Promise<ConversationDto> {
  return apiRequest(`/api/v1/workspaces/${id}/context/${version}/reuse?current_version=${current}`, {
    method: "POST", body: JSON.stringify(scope),
  });
}

export function publishContext(id: string, version: number, scope: ContextEditionScope): Promise<ConversationDto> {
  return apiRequest("/api/v1/workspaces/" + id + "/context/" + version + "/publish", {
    method: "POST", body: JSON.stringify(scope),
  });
}

export function confirmChatPreview(
  conversationId: string,
  messageId: string,
  collectionId: string,
  selectionVersion: number,
  pointNumbers?: number[],
): Promise<ConversationDto> {
  return apiRequest(`/api/v1/conversations/${conversationId}/chat-preview/${messageId}/confirm`, {
    method: "POST",
    body: JSON.stringify({ collection_id: collectionId, selection_version: selectionVersion, point_numbers: pointNumbers }),
  });
}

export function detachConversationAttachment(conversationId: string, documentId: string): Promise<ConversationDto> {
  return apiRequest(`/api/v1/conversations/${conversationId}/attachments/${documentId}`, { method: "DELETE" });
}

export async function uploadConversationAttachments(
  conversationId: string,
  files: File[],
  onProgress?: (percent: number) => void,
): Promise<KnowledgeUploadDto> {
  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  return uploadForm(`/api/v1/conversations/${conversationId}/attachments`, form, onProgress);
}

export function getLatestConversation(
  collectionId: string,
): Promise<ConversationDto> {
  return apiRequest(
    `/api/v1/collections/${collectionId}/conversations/latest`,
  );
}

const workbenchHeaders = { "X-CasePilot-View": "workbench" };

export function getOrCreateWorkspace(
  collectionId: string,
): Promise<ConversationDto> {
  return apiRequest(`/api/v1/collections/${collectionId}/workspace`, {
    method: "PUT", headers: workbenchHeaders,
  });
}

export function listConversationHistory(input?: {
  spaceId?: string;
  query?: string;
  cursor?: string;
  limit?: number;
}): Promise<ConversationHistoryPageDto> {
  const parameters = new URLSearchParams();
  if (input?.spaceId) parameters.set("space_id", input.spaceId);
  if (input?.query) parameters.set("q", input.query);
  if (input?.cursor) parameters.set("cursor", input.cursor);
  parameters.set("limit", String(input?.limit ?? 30));
  return apiRequest(`/api/v1/conversations/history?${parameters.toString()}`);
}

export function updateWorkbenchSelection(conversationId: string, input: {
  base_version: number; action: "replace" | "add" | "remove" | "clear"; targets?: ConversationTarget[];
  sources?: { ref: string; version: string }[];
}): Promise<ConversationDto> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/selection`, { method: "PATCH", body: JSON.stringify(input) });
}

export function updateWorkspaceState(
  conversationId: string,
  input: {
    draft_text?: string;
    draft_base_revision?: number;
    expected_collection_id?: string | null;
    model_id?: AgentModelId;
    selected_case_id?: string | null;
    selected_targets?: { label: string; target: ConversationTarget }[];
    active_view?: "list" | "map" | "plan" | "files" | "context";
    context_build_enabled?: boolean;
    search_query?: string;
    filters?: Record<string, unknown>;
    chat_width?: number;
    inspector_width?: number;
    selected_brief_version?: number;
  },
): Promise<ConversationDto> {
  return apiRequest(`/api/v1/workspaces/${conversationId}`, {
    method: "PATCH", headers: workbenchHeaders,
    body: JSON.stringify(input),
  });
}

export async function downloadTestBrief(
  conversationId: string,
  version: number,
): Promise<Blob> {
  const response = await fetch(
    `${apiBaseUrl}/api/v1/workspaces/${conversationId}/test-briefs/${version}/download`,
    { credentials: "include" },
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { detail?: unknown }
      | null;
    const detail = payload?.detail;
    if (detail && typeof detail === "object" && "code" in detail && "candidate_ids" in detail &&
        typeof detail.code === "string" && Array.isArray(detail.candidate_ids)) {
      throw new CandidateConflict(detail.code, detail.candidate_ids);
    }
    throw new Error(
      publicErrorMessage(
        payload?.detail ?? `api_request_failed_${response.status}`,
      ),
    );
  }
  return response.blob();
}

export function saveTestBrief(
  conversationId: string,
  content: TestBriefContentDto,
  baseVersion?: number,
): Promise<WorkspaceTestBriefDto> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/test-briefs`, {
    method: "POST",
    body: JSON.stringify({ content, base_version: baseVersion }),
  });
}

export function confirmTestBrief(
  conversationId: string,
  version: number,
  modelId: AgentModelId,
  selectedTestPointIds?: string[],
  reuseConfirmation?: "reuse" | "fresh",
): Promise<ConversationTurnDto> {
  return apiRequest(
    `/api/v1/workspaces/${conversationId}/test-briefs/confirm`,
    {
      method: "POST",
      body: JSON.stringify({ version, model_id: modelId, selected_test_point_ids: selectedTestPointIds, reuse_confirmation: reuseConfirmation }),
    },
  );
}

export function setWorkspaceDraftInclusion(
  workspaceId: string, collectionId: string, drafts: WorkspaceCandidateDto[], included: boolean,
): Promise<void> {
  return apiRequest(`/api/v1/workspaces/${workspaceId}/candidates/inclusion`, {
    method: "PATCH",
    body: JSON.stringify({
      expected_collection_id: collectionId,
      candidate_versions: Object.fromEntries(drafts.map(row => [row.id, row.version])),
      included,
    }),
  });
}

export function updateWorkspaceCandidate(
  candidateId: string,
  input: {
    baseVersion: number;
    snapshot?: Record<string, unknown>;
    included?: boolean;
  },
): Promise<WorkspaceCandidateDto> {
  return apiRequest(`/api/v1/workspace-candidates/${candidateId}`, {
    method: "PATCH",
    body: JSON.stringify({
      base_version: input.baseVersion,
      snapshot: input.snapshot,
      included: input.included,
    }),
  });
}

export function startCandidateReview(
  conversationId: string,
  candidates: CandidateReviewTarget[],
): Promise<CandidateAIReviewDto> {
  return apiRequest(`/api/v1/conversations/${conversationId}/candidate-reviews`, {
    method: "POST",
    body: JSON.stringify({ candidates: candidates.map(({ id, version }) => ({ id, version })) }),
  });
}

export function latestCandidateReview(conversationId: string, signal: AbortSignal): Promise<CandidateAIReviewDto | null> {
  return apiRequest(`/api/v1/conversations/${conversationId}/candidate-reviews/latest`, { signal, cache: "no-store" });
}

export function commitWorkspaceCandidates(
  conversationId: string,
  collectionId: string,
  candidateIds: string[],
  candidateVersions: Record<string, number>,
): Promise<TestCaseDto[]> {
  return apiRequest(
    `/api/v1/workspaces/${conversationId}/candidates/commit`,
    {
      method: "POST",
      body: JSON.stringify({ expected_collection_id: collectionId, candidate_ids: candidateIds, candidate_versions: candidateVersions }),
    },
  );
}

export function getConversation(
  conversationId: string,
): Promise<ConversationDto> {
  return apiRequest<ConversationDto>(`/api/v1/conversations/${conversationId}`, { headers: workbenchHeaders }).then((conversation) => {
    sendSubmission.acknowledge(conversationId, conversation.messages.flatMap((message) => {
      const requestId = message.metadata?.submission_request_id;
      return typeof requestId === "string" ? [requestId] : [];
    }));
    return conversation;
  });
}

const sendSubmission = createSubmissionSender(
  () => typeof window === "undefined" ? null : window.sessionStorage,
  () => crypto.randomUUID(),
);

export type ConversationRequestObserver = { isCurrent?: () => boolean; onRequest: (conversationId: string, requestId: string) => (() => void) | void };
export function workbenchAgentEventsUrl(conversationId: string, requestId: string) {
  return `${apiBaseUrl}/api/v1/conversations/${conversationId}/agent-runs/${requestId}/events`;
}
export function cancelWorkbenchAgentRun(conversationId: string, requestId: string): Promise<{status: "requested" | "already_terminal"; transport_aborted: false}> {
  return apiRequest(`/api/v1/conversations/${conversationId}/agent-runs/${requestId}/cancel`, { method: "POST" });
}

export type ContextMode = "requirement" | "excel" | "assets";
export type ContextDepth = "quick" | "standard" | "deep";
export type ContextDetailField = "product" | "feature" | "fr" | "platform" | "version" | "initial_state" |
  "speaker" | "input_role" | "input_method" | "input_sample" | "utterance" | "timing" | "acoustics" | "dialogue" | "trigger" |
  "output_artifact" | "reference" | "measurement" | "expected" | "included" | "impact";

export type ContextFact = { text: string; source: string };
export type ContextTarget = {
  id: string;
  capability: ContextFact;
  materials: (ContextFact & { id: string; role: "input" | "output" | "reference" | "dependency" })[];
  exclusions: ContextFact[];
};
export type ContextRule = {
  id: string; target_id: string;
  given: ContextFact[]; when: ContextFact | null;
  input_ids: string[]; output_id: string | null; reference_ids: string[];
  observe: ContextFact | null; criterion: ContextFact | null;
};
export type ContextClarification = { key: string; question: string; options: string[] };

export type ContextPack = {
  depth?: ContextDepth;
  user_rounds?: number;
  max_user_rounds?: number | null;
  changed?: string[];
  deferred?: string[];
  partial?: boolean;
  next_action?: "ask" | "confirm" | "stop";
  published?: boolean;
  version: number;
  status: "waiting" | "blocked" | "limited" | "ready" | "stale";
  mode: ContextMode;
  goal: string;
  rounds: number;
  updated_at: string;
  review?: {
    scope: string; facts: string[]; assumptions: string[]; question: string;
    project_kind?: "internal" | "external" | "unspecified";
    project_background?: ContextFact | null;
    knowledge_notes?: string[];
    constraints?: string[]; exclusions?: string[]; test_points?: string[];
    details?: { field: ContextDetailField; text: string; source: string }[];
    fact_sources?: string[]; constraint_sources?: string[]; options?: string[];
    verified_scope?: string;
    targets?: ContextTarget[];
    rules?: ContextRule[];
    verified_rule_ids?: string[];
    questions?: ContextClarification[];
    gaps?: { key: string; priority: "blocking" | "important" | "optional"; description: string; conflict: boolean; blocks?: string[] }[];
  };
  answers: { question: string; answer: string }[];
  sources: { id?: string; label: string; locator: string }[];
  unread_images?: string[];
  rebuild_input?: string;
  pins: { label: string; version: string; ref: string }[];
  lookups: {
    query: string; round: number; titles: string[]; failed: boolean; kind?: "document" | "knowledge";
    references?: {title: string; locator?: string; revision?: string}[];
  }[];
};
export type ContextOptions = {
  redesign?: {version: number; point_id: string};
  contextMode?: ContextMode;
  contextDepth?: ContextDepth;
  contextConfirmPartial?: boolean;
  contextPackVersion?: number;
  contextScope?: ContextEditionScope;
  contextRestart?: boolean;
};
export type WorkbenchAction = "generate" | "reference_excel" | "build_context" | "search" | "coverage" | "fill_gaps" | "reference" | "rewrite" | "regenerate";

/** Only new batches from a requirement or examples take a user-selected size. */
export function generationMode(action?: WorkbenchAction): ContextMode | undefined {
  if (action === "generate") return "requirement";
  if (action === "reference_excel") return "excel";
  if (action === "reference") return "assets";
}

export function prepareFollowupTask(conversationId: string, playlistId: string, description: string) {
  return apiRequest<unknown>(`/api/v1/workspaces/${conversationId}/task-proposals`, {
    method: "POST", body: JSON.stringify({playlist_id: playlistId, description}),
  });
}

export function preparePlaylistTask(conversationId: string, playlistId: string, description: string): Promise<unknown> {
  return apiRequest<unknown>(`/api/v1/workspaces/${conversationId}/playlist-task-proposals`, {
    method: "POST", body: JSON.stringify({ playlist_id: playlistId, description }),
  });
}

export function sendConversationMessage(
  conversationId: string,
  input: {
    content: string;
    modelId: AgentModelId;
    workbenchAction?: WorkbenchAction;
    requestedCaseCount?: number;
    contextOptions?: ContextOptions;
    coverageReportId?: string;
    scope: "current" | "module";
    targetCaseIds?: string[];
    targetCandidateSnapshots?: ConversationTargetSnapshot[];
    knowledgeSourceIds?: string[];
    documentIds?: string[];
    useSpaceKnowledge?: boolean;
    enabledToolNames?: string[];
    contextBuildEnabled?: boolean;
    directGeneration?: boolean;
    inheritAttachments?: boolean;
    intentOverride?: ConversationIntent;
    targetScope?: "inferred" | "selected";
    targets?: ConversationTarget[];
    sourceOperationId?: string;
    selectionVersion?: number;
    codexThreadVersion?: number;
    generationStrategy?: GenerationStrategy;
    preferExistingAssets?: boolean;
    internalProjectId?: string;
    sourceCollectionIds?: string[];
  },
  observer?: ConversationRequestObserver,
): Promise<ConversationTurnDto> {
  const body = JSON.stringify({
      content: input.content,
      workbench_action: input.workbenchAction,
      requested_case_count: generationMode(input.workbenchAction) ? input.requestedCaseCount : undefined,
      redesign: input.contextOptions?.redesign,
      context_pack_version: input.contextOptions?.contextPackVersion,
      context_scope: input.contextOptions?.contextScope,
      context_mode: input.contextOptions?.contextMode,
      context_depth: input.contextOptions?.contextDepth,
      context_confirm_partial: input.contextOptions?.contextConfirmPartial,
      context_restart: input.contextOptions?.contextRestart,
      coverage_report_id: input.coverageReportId,
      generation_strategy: input.generationStrategy,
      prefer_existing_assets: input.preferExistingAssets || undefined,
      internal_project_id: input.internalProjectId,
      source_collection_ids: input.sourceCollectionIds ?? [],
      source_operation_id: input.sourceOperationId,
      selection_version: input.selectionVersion,
      codex_thread_version: input.codexThreadVersion,
      model_id: input.modelId,
      scope: input.scope,
      target_case_ids: input.targetCaseIds ?? [],
      target_candidate_snapshots: input.targetCandidateSnapshots ?? [],
      knowledge_source_ids: input.knowledgeSourceIds ?? [],
      document_ids: input.documentIds ?? [],
      use_space_knowledge: input.useSpaceKnowledge ?? false,
      enabled_tool_names: input.enabledToolNames,
      context_build_enabled: input.contextBuildEnabled,
      direct_generation: input.directGeneration || undefined,
      inherit_attachments: input.inheritAttachments ?? true,
      intent_override: input.intentOverride,
      target_scope: input.targetScope ?? "inferred",
      targets: input.targets ?? [],
  });
  let cleanup: (() => void) | void;
  let observed = false;
  return sendSubmission.send(conversationId, body, (requestId) => {
    // Share the idempotency identity before POST; transport retries keep one stream.
    if (!observed) { observed = true; cleanup = observer?.onRequest(conversationId, requestId); }
    return apiRequest<ConversationTurnDto>(`/api/v1/conversations/${conversationId}/messages`, {
      method: "POST",
      body: JSON.stringify({...JSON.parse(body), client_request_id: requestId}),
    });
  }).finally(() => cleanup?.());
}

export function confirmConversationIntent(
  messageId: string,
  intent: ConversationIntent,
): Promise<ConversationTurnDto> {
  return apiRequest(
    `/api/v1/conversation-messages/${messageId}/confirm-intent`,
    {
      method: "POST",
      body: JSON.stringify({ intent }),
    },
  );
}

export function resumeConversationOperation(
  operationId: string,
  input?: {
    documentIds?: string[];
    knowledgeSourceIds?: string[];
    confirmModification?: boolean;
    content?: string;
    intent?: ConversationIntent;
    targets?: ConversationTarget[];
    targetCaseIds?: string[];
    targetCandidateSnapshots?: ConversationTargetSnapshot[];
  },
): Promise<ConversationTurnDto> {
  return apiRequest(`/api/v1/conversation-operations/${operationId}/resume`, {
    method: "POST",
    body: JSON.stringify({
      document_ids: input?.documentIds ?? [],
      knowledge_source_ids: input?.knowledgeSourceIds ?? [],
      confirm_modification: input?.confirmModification ?? false,
      intent: input?.intent,
      content: input?.content,
      targets: input?.targets ?? [],
      target_case_ids: input?.targetCaseIds ?? [],
      target_candidate_snapshots: input?.targetCandidateSnapshots ?? [],
    }),
  });
}

export function confirmConversationOperationCollection(
  operationId: string,
  input: { collectionId?: string; createCollectionName?: string; createCollectionFields?: Record<string, string> },
): Promise<ConversationTurnDto> {
  return apiRequest(
    `/api/v1/conversation-operations/${operationId}/confirm-collection`,
    {
      method: "POST",
      body: JSON.stringify({
        collection_id: input.collectionId,
        create_collection_name: input.createCollectionName,
        create_collection_fields: input.createCollectionName ? input.createCollectionFields : undefined,
      }),
    },
  );
}

export function continueOperationInNewConversation(
  operationId: string,
  collectionId: string,
): Promise<ConversationDto> {
  return apiRequest(
    `/api/v1/conversation-operations/${operationId}/continue-in-new-conversation`,
    {
      method: "POST",
      body: JSON.stringify({ collection_id: collectionId }),
    },
  );
}

export function cancelConversationOperation(
  operationId: string,
): Promise<ConversationOperationDto> {
  return apiRequest(`/api/v1/conversation-operations/${operationId}/cancel`, {
    method: "POST",
  });
}

export function retryConversationMessage(
  messageId: string,
): Promise<ConversationTurnDto> {
  return apiRequest(`/api/v1/conversation-messages/${messageId}/retry`, {
    method: "POST",
  });
}

export function answerConversationGeneration(
  conversationId: string,
  jobId: string,
  answers: { question_id: string; answer: string }[],
): Promise<ConversationDto> {
  return apiRequest(
    `/api/v1/conversations/${conversationId}/generation-jobs/${jobId}/answers`,
    {
      method: "POST",
      body: JSON.stringify({ answers }),
    },
  );
}

export async function waitForConversationJob(
  conversationId: string,
  jobId: string,
  timeoutMs = 900_000,
  onDelta?: (content: string) => void,
): Promise<ConversationMessageDto> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let accumulated = "";
    const typewriter = createStreamTypewriter(onDelta);
    const source = new EventSource(
      `${apiBaseUrl}/api/v1/generation-jobs/${jobId}/events`,
      { withCredentials: true },
    );
    const close = () => {
      window.clearTimeout(timeout);
      window.clearInterval(poll);
      source.close();
      window.removeEventListener("pagehide", onPageHide);
    };
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) close();
    };
    window.addEventListener("pagehide", onPageHide);
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      close();
      void typewriter.finish().then(callback);
    };
    let fetchingConversation = false;
    const resolveFromConversation = async () => {
      if (settled || fetchingConversation) return;
      fetchingConversation = true;
      try {
        const conversation = await getConversation(conversationId);
        if (settled) return;
        const message = conversation.messages.find(
          (item) => item.role === "assistant" && item.related_job_id === jobId,
        );
        if (
          message &&
          [
            "completed",
            "failed",
            "cancelled",
            "awaiting_clarification",
            "awaiting_confirmation",
          ].includes(message.status)
        ) {
          finish(() => resolve(message));
        }
      } finally {
        fetchingConversation = false;
      }
    };
    source.addEventListener("qa.delta", (rawEvent) => {
      const event = rawEvent as MessageEvent<string>;
      try {
        const payload = JSON.parse(event.data) as { delta?: string };
        if (!payload.delta) return;
        accumulated += payload.delta;
        typewriter.push(accumulated);
      } catch {
        // Ignore malformed transient events; terminal polling remains authoritative.
      }
    });
    source.addEventListener("qa.completed", () => {
      void resolveFromConversation().catch((error) => {
        finish(() => reject(error));
      });
    });
    source.addEventListener("qa.failed", () => {
      void resolveFromConversation().catch((error) => {
        finish(() => reject(error));
      });
    });
    const poll = window.setInterval(() => {
      void resolveFromConversation().catch(() => {
        // SSE remains primary; transient polling failures are ignored.
      });
    }, 1200);
    const timeout = window.setTimeout(() => {
      finish(() => reject(new Error("对话任务超时，请稍后重试")));
    }, timeoutMs);
  });
}

export function getCaseChangeSet(
  changeSetId: string,
): Promise<CaseChangeSetDto> {
  return apiRequest(`/api/v1/case-change-sets/${changeSetId}`);
}

export function applyCaseChangeSet(
  changeSetId: string,
  acceptedFields: Record<string, string[]> = {},
  reviewRefs?: string[],
): Promise<CaseChangeSetApplyDto> {
  return apiRequest(`/api/v1/case-change-sets/${changeSetId}/apply`, {
    method: "POST",
    body: JSON.stringify({ accepted_fields: acceptedFields, review_refs: reviewRefs }),
  });
}

export function rejectCaseChangeSet(
  changeSetId: string,
): Promise<CaseChangeSetDto> {
  return apiRequest(`/api/v1/case-change-sets/${changeSetId}/reject`, {
    method: "POST",
  });
}

export function listKnowledgeSources(
  spaceId: string,
): Promise<KnowledgeSourceDto[]> {
  return apiRequest(`/api/v1/spaces/${spaceId}/knowledge-sources`);
}

export function uploadKnowledgeFiles(
  spaceId: string,
  name: string,
  files: File[],
  persistence: "space" | "temporary",
  onProgress?: (percent: number) => void,
): Promise<{ source: KnowledgeSourceDto; document_ids: string[] }> {
  const form = new FormData();
  form.set("name", name);
  files.forEach((file) => form.append("files", file));
  const path =
    persistence === "space"
      ? `/api/v1/spaces/${spaceId}/knowledge-sources`
      : `/api/v1/spaces/${spaceId}/knowledge-documents`;
  return uploadForm(path, form, onProgress);
}

function uploadForm<T>(path: string, form: FormData, onProgress?: (percent: number) => void): Promise<T> {
  if (!onProgress) return apiRequest(path, { method: "POST", body: form });
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `${apiBaseUrl}${path}`);
    request.withCredentials = true;
    request.timeout = 120_000;
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100));
    };
    request.onerror = () => reject(new Error("附件上传失败，请检查网络后重试"));
    request.ontimeout = () => reject(new Error("附件上传超时，请重试"));
    request.onabort = () => reject(new Error("附件上传已取消"));
    request.onload = () => {
      try {
        const result = JSON.parse(request.responseText);
        if (request.status < 200 || request.status >= 300) {
          reject(new Error(publicErrorMessage(result.detail ?? `api_request_failed_${request.status}`)));
        } else {
          onProgress(100);
          resolve(result);
        }
      } catch {
        reject(new Error("附件上传响应异常，请重试"));
      }
    };
    request.send(form);
  });
}

export function reindexKnowledgeSource(
  sourceId: string,
): Promise<KnowledgeSourceDto> {
  return apiRequest(`/api/v1/knowledge-sources/${sourceId}/reindex`, {
    method: "POST",
  });
}

export function deleteKnowledgeSource(sourceId: string): Promise<void> {
  return apiRequest(`/api/v1/knowledge-sources/${sourceId}`, {
    method: "DELETE",
  });
}

export async function waitForKnowledgeSource(
  spaceId: string,
  sourceId: string,
  timeoutMs = 600_000,
): Promise<KnowledgeSourceDto> {
  const startedAt = Date.now();
  let delay = 200;
  while (Date.now() - startedAt < timeoutMs) {
    const source = await apiRequest<KnowledgeSourceDto>(`/api/v1/knowledge-sources/${sourceId}`);
    if (!source) throw new Error("知识来源不存在或已删除");
    if (source.space_id !== spaceId) throw new Error("知识来源不属于当前空间");
    if (source.status === "ready") return source;
    if (source.status === "failed") {
      throw new Error(publicErrorMessage(source.error_code ?? "资料解析失败，请重新上传。"));
    }
    await new Promise((resolve) => window.setTimeout(resolve, delay));
    delay = Math.min(1200, delay * 2);
  }
  throw new Error("资料解析超时，请稍后在知识库查看状态");
}

export function listCollections(spaceId: string): Promise<CaseCollectionDto[]> {
  return apiRequest(`/api/v1/spaces/${spaceId}/collections`);
}

export function getCaseProjectNavigation(
  caseProjectId: string,
  accessToken?: string,
): Promise<CaseProjectNavigationDto> {
  const query = accessToken
    ? `?access_token=${encodeURIComponent(accessToken)}`
    : "";
  return apiRequest(
    `/api/v1/case-projects/${encodeURIComponent(caseProjectId)}${query}`,
  );
}

export function createCollection(
  spaceId: string,
  input: CaseCollectionInput,
): Promise<CaseCollectionDto> {
  return apiRequest(`/api/v1/spaces/${spaceId}/collections`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateCollection(
  collectionId: string,
  input: Partial<CaseCollectionInput> & { mind_map_notes?: MindMapNote[] },
): Promise<CaseCollectionDto> {
  return apiRequest(`/api/v1/collections/${collectionId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteCollection(collectionId: string): Promise<void> {
  return apiRequest(`/api/v1/collections/${collectionId}`, {
    method: "DELETE",
  });
}

export function getCollection(collectionId: string): Promise<CaseCollectionDto> {
  return apiRequest(`/api/v1/collections/${collectionId}`);
}

export function listTestCases(collectionId: string): Promise<TestCaseDto[]> {
  return apiRequest(`/api/v1/collections/${collectionId}/test-cases`);
}

export const caseSearchPageSize = 100;

export function searchSpaceTestCases(
  spaceId: string,
  { query, collectionId, priority, automation, filters }: CaseSearchCriteria,
  offset = 0,
  signal?: AbortSignal,
): Promise<TestCaseDto[]> {
  const params = new URLSearchParams({ limit: String(caseSearchPageSize), offset: String(offset) });
  if (query.trim()) params.set("q", query.trim());
  if (collectionId) params.set("collection_id", collectionId);
  if (priority) params.set("priority", priority);
  if (automation) params.set("automation", automation);
  const conditions = filters.conditions
    .filter(row => row.value.trim())
    .map(({ field, operator, value }) => ({ field, operator, value: value.trim() }));
  if (conditions.length) params.set("filters", JSON.stringify({ mode: filters.mode, conditions }));
  return apiRequest(`/api/v1/spaces/${spaceId}/test-cases?${params}`, { signal });
}

export function getPlaylist(playlistId: string): Promise<PlaylistDto> {
  return apiRequest(`/api/v1/playlists/${encodeURIComponent(playlistId)}`);
}

export function listPlaylists(spaceId: string): Promise<PlaylistDto[]> {
  return apiRequest(`/api/v1/spaces/${spaceId}/playlists`);
}

export function createPlaylist(
  spaceId: string,
  input: PlaylistInput,
): Promise<PlaylistDto> {
  return apiRequest(`/api/v1/spaces/${spaceId}/playlists`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getPlaylistCreationSession(
  playlistCreationId: string,
): Promise<PlaylistCreationSessionDto> {
  return apiRequest(`/api/v1/playlist-creation-sessions/${playlistCreationId}`);
}

export function completePlaylistCreation(
  playlistCreationId: string,
  input: {
    name: string;
    description?: string;
    execution_notes?: string;
    case_ids: string[];
  },
): Promise<PlaylistCreationCompleteDto> {
  return apiRequest(
    `/api/v1/playlist-creation-sessions/${playlistCreationId}/complete`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function updatePlaylist(
  playlistId: string,
  input: PlaylistInput,
): Promise<PlaylistDto> {
  return apiRequest(`/api/v1/playlists/${playlistId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deletePlaylist(playlistId: string): Promise<void> {
  return apiRequest(`/api/v1/playlists/${playlistId}`, { method: "DELETE" });
}

export function createTestCase(
  collectionId: string,
  input: TestCaseInput,
): Promise<TestCaseDto> {
  return apiRequest(`/api/v1/collections/${collectionId}/test-cases`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function excelRecognitionApi(spaceId: string, signal: AbortSignal): ExcelRecognition {
  const base = `/api/v1/spaces/${spaceId}/case-import`;
  return {
    columns: columns => apiRequest(`${base}/columns`, {
      method: "POST", signal, body: JSON.stringify({ columns }),
    }),
    suggestions: (rows, modules) => apiRequest(`${base}/suggestions`, {
      method: "POST", signal, body: JSON.stringify({ rows, modules }),
    }),
  };
}

export function createTestCasesBatch(
  collectionId: string,
  inputs: TestCaseInput[],
): Promise<TestCaseDto[]> {
  return apiRequest(`/api/v1/collections/${collectionId}/test-cases/batch`, {
    method: "POST",
    body: JSON.stringify({ cases: inputs }),
  });
}

export function updateTestCase(
  caseId: string,
  input: TestCaseInput & { base_revision_id: string },
): Promise<TestCaseDto> {
  return apiRequest(`/api/v1/test-cases/${caseId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteTestCase(caseId: string): Promise<void> {
  return apiRequest(`/api/v1/test-cases/${caseId}`, {
    method: "DELETE",
  });
}

export function createExecutionRun(
  collectionId: string,
  input: { description: string; assignee_ids: string[] },
): Promise<ExecutionRunDto> {
  return apiRequest(`/api/v1/collections/${collectionId}/execution-runs`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function createPlaylistExecutionRun(
  spaceId: string,
  input: { playlist_id: string; description: string; assignee_ids: string[] },
): Promise<ExecutionRunDto> {
  return apiRequest(`/api/v1/spaces/${spaceId}/execution-runs`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listSpaceMembers(spaceId: string): Promise<SpaceMemberDto[]> {
  return apiRequest(`/api/v1/spaces/${spaceId}/members`);
}

export function addSpaceMember(
  spaceId: string,
  email: string,
): Promise<SpaceMemberDto> {
  return apiRequest(`/api/v1/spaces/${spaceId}/members`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function removeSpaceMember(
  spaceId: string,
  accountId: string,
): Promise<void> {
  return apiRequest(`/api/v1/spaces/${spaceId}/members/${accountId}`, {
    method: "DELETE",
  });
}

export function listExecutionRuns(
  collectionId: string,
): Promise<ExecutionRunSummaryDto[]> {
  return apiRequest(`/api/v1/collections/${collectionId}/execution-runs`);
}

export function listSpaceExecutionRuns(
  spaceId: string,
): Promise<ExecutionRunSummaryDto[]> {
  return apiRequest(`/api/v1/spaces/${spaceId}/execution-runs`);
}

export function getExecutionRun(runId: string): Promise<ExecutionRunDto> {
  return apiRequest(`/api/v1/execution-runs/${runId}`);
}

export function deleteExecutionRun(runId: string): Promise<void> {
  return apiRequest(`/api/v1/execution-runs/${runId}`, { method: "DELETE" });
}

export function closeExecutionRun(
  runId: string,
  status: "completed" | "aborted",
  allowIncomplete = false,
): Promise<ExecutionRunDto> {
  return apiRequest(`/api/v1/execution-runs/${runId}`, {
    method: "PATCH",
    body: JSON.stringify({ status, allow_incomplete: allowIncomplete }),
  });
}

export function updateExecutionRecord(
  recordId: string,
  input: {
    status: ExecutionStatusApi;
    completed_step_ids: string[];
    actual_result: string;
    defect_ref: string;
    base_updated_at: string;
  },
): Promise<ExecutionRecordDto> {
  return apiRequest(`/api/v1/execution-records/${recordId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function reassignExecutionRecord(
  recordId: string,
  assigneeId: string,
): Promise<ExecutionRecordDto> {
  return apiRequest(`/api/v1/execution-records/${recordId}/assignee`, {
    method: "PATCH",
    body: JSON.stringify({ assignee_id: assigneeId }),
  });
}

async function authRequest(
  path: string,
  init?: RequestInit,
): Promise<Account> {
  const response = await fetch(`${apiBaseUrl}/api/v1/auth${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  if (!response.ok) {
    if (response.status === 422) throw new Error("invalid_auth_input");
    const payload = (await response.json().catch(() => null)) as
      | { detail?: string }
      | null;
    throw new Error(payload?.detail ?? `auth_request_failed_${response.status}`);
  }
  return response.json() as Promise<Account>;
}

export function getCurrentAccount(): Promise<Account> {
  return authRequest("/me");
}

export function getLoginOptions(signal: AbortSignal): Promise<{ demo_enabled: boolean }> {
  return apiRequest("/api/v1/auth/options", { signal, cache: "no-store" });
}

export function loginDemoAccount(): Promise<Account> {
  return authRequest("/demo", { method: "POST" });
}

export function loginAccount(input: {
  email: string;
  password: string;
}): Promise<Account> {
  return authRequest("/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function registerAccount(input: {
  display_name: string;
  email: string;
  password: string;
}): Promise<Account> {
  return authRequest("/register", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function logoutAccount(): Promise<void> {
  const response = await fetch(`${apiBaseUrl}/api/v1/auth/logout`, {
    method: "POST",
    credentials: "include",
  });
  if (!response.ok && response.status !== 401) {
    throw new Error(`logout_failed_${response.status}`);
  }
}


export type TaskReviewDecisions = { selected: number[]; ignored: number[]; keep_by_finding: Record<number, string> };

export function saveTaskReview(operationId: string, decisions: TaskReviewDecisions): Promise<ConversationOperationDto> {
  return apiRequest(`/api/v1/conversation-operations/${operationId}/review`, {
    method: "PATCH", body: JSON.stringify(decisions),
  });
}

export function sendConversationFiles(id: string, files: {id: string; name: string}[], imageBlocked: boolean): Promise<ConversationDto> {
  const document_ids = files.map(file => file.id);
  const preview_only = files.filter(file => isVideoAttachment(file) || (imageBlocked && isImageAttachment(file))).map(file => file.id);
  return apiRequest(`/api/v1/conversations/${id}/attachments/send`, {
    method: "POST", body: JSON.stringify({ document_ids, preview_only }),
  });
}

export function mediaPreviewUrl(id: string) {
  return `${apiBaseUrl}/api/v1/knowledge-documents/${encodeURIComponent(id)}/media`;
}

export type DocumentPreview = {
  content: string;
  truncated: boolean;
  sheets?: { name: string; rows: { number: number; cells: string[] }[] }[];
};

export function previewKnowledgeDocument(documentId: string, signal?: AbortSignal): Promise<DocumentPreview> {
  return apiRequest(`/api/v1/knowledge-documents/${documentId}/preview`, { signal });
}

export async function downloadKnowledgeDocument(documentId: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(`${apiBaseUrl}/api/v1/knowledge-documents/${documentId}/download`, {
    signal,
    credentials: "include",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { detail?: unknown } | null;
    throw new Error(publicErrorMessage(payload?.detail ?? `api_request_failed_${response.status}`));
  }
  return response.blob();
}


export function savePlanningCaseLink(conversationId: string, payload: {
  brief_version: number; test_point_id: string; test_case_id: string; revision_id: string; remove?: boolean;
}): Promise<PlanningCaseLinkDto[]> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/test-point-links`, {
    method: "PUT", body: JSON.stringify(payload),
  });
}


export function confirmGenerationAssets(conversationId: string, version: number, caseIds: string[], testPointIds?: string[]): Promise<ConversationTurnDto> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/generation-assets/confirm`, {
    method: "POST", body: JSON.stringify({ version, case_ids: caseIds, test_point_ids: testPointIds }),
  });
}

export function confirmWorkbenchCollectionProposal(
  conversationId: string,
  proposalId: string,
  input: { name: string; collection_id?: string; custom_fields?: Record<string, string> },
): Promise<CollectionConfirmationReceipt> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/collection-proposals/${proposalId}/confirm`, { method: "POST", body: JSON.stringify(input) });
}
export function rejectWorkbenchCollectionProposal(conversationId: string, proposalId: string): Promise<{status: string}> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/collection-proposals/${proposalId}/reject`, { method: "POST" });
}

export type PlanningReviewRecord = {
  id: string; base_version: number; status: string; requests_used: number; request_limit: number;
  error_code: string | null; proposal_hash: string | null; applied_brief_id: string | null;
  sources: { excerpt: string; label?: string; locator?: string }[];
  selected: string[];
  review: { findings: { id: string; kind: string; point_ids: string[]; obligation_keys: string[];
    explanation: string; citations: { source: number; quote: string }[] }[]; unresolved: string[] } | null;
  proposal: { points: { point_id: string; action: string; title: string; scenario: string; objective: string;
    feature_ids: string[]; primary_feature_id: string; sources: number[]; issue_ids: string[] }[];
    obligations: { key: string; point_ids: string[]; feature_ids: string[]; basis: string;
    clarification: string; issue_ids: string[] }[]; unresolved: string[] } | null;
};
export function listPlanningReviews(workspaceId: string): Promise<PlanningReviewRecord[]> {
  return apiRequest(`/api/v1/workspaces/${workspaceId}/planning-reviews`);
}
export function startPlanningReview(workspaceId: string, baseVersion: number): Promise<PlanningReviewRecord> {
  return apiRequest(`/api/v1/workspaces/${workspaceId}/planning-reviews`, {
    method: "POST", body: JSON.stringify({base_version: baseVersion}),
  });
}
export function decidePlanningReview(workspaceId: string, review: PlanningReviewRecord,
  action: "revise" | "apply" | "cancel", issueIds: string[] = [], confirmCountChange = false): Promise<PlanningReviewRecord> {
  return apiRequest(`/api/v1/workspaces/${workspaceId}/planning-reviews/${review.id}/${action}`, {
    method: "POST", body: JSON.stringify({base_version: review.base_version, issue_ids: issueIds,
      confirm: action === "apply", confirm_count_change: confirmCountChange, proposal_hash: review.proposal_hash ?? ""}),
  });
}

export type CollectionReferenceSourceDto = {
  source_id: string;
  name: string;
  available: boolean;
  source_revision: number;
  documents: { id: string; name: string; mime_type: string; version: number; checksum: string }[];
};
export type CollectionReferencesDto = {
  collection_id: string;
  version: number;
  sources: CollectionReferenceSourceDto[];
  authority_policy: string;
};
export type WorkspaceReferenceContextDto = {
  selected_cases: { ref: string; version: string; snapshot: Record<string, unknown> }[];
  sources: (CollectionReferenceSourceDto & { origin: "collection" | "conversation" })[];
  warnings: string[];
  authority_policy: string;
};
export function getCollectionReferences(collectionId: string): Promise<CollectionReferencesDto> {
  return apiRequest(`/api/v1/collections/${collectionId}/references`);
}
export function updateCollectionReferences(
  collectionId: string, baseVersion: number, sourceIds: string[],
): Promise<CollectionReferencesDto> {
  return apiRequest(`/api/v1/collections/${collectionId}/references`, {
    method: "PUT", body: JSON.stringify({ base_version: baseVersion, source_ids: sourceIds }),
  });
}
export function getWorkspaceReferenceContext(
  conversationId: string,
): Promise<WorkspaceReferenceContextDto> {
  return apiRequest(`/api/v1/workspaces/${conversationId}/reference-context`);
}

export function getCollectionReferenceOptions(collectionId: string): Promise<KnowledgeSourceDto[]> {
  return apiRequest(`/api/v1/collections/${collectionId}/reference-options`);
}

export function resolveCodexExecutionProposal(
  cid: string, proposalId: string, version: number, decision: "confirm" | "cancel",
) {
  return apiRequest<{
    proposal_id: string; proposal_version?: number; status: string;
    execution_started: boolean; resource_id?: string; kind?: string; case_count?: number;
  }>(`/api/v1/workspaces/${cid}/codex-execution-proposals/${proposalId}/${decision}`, {
    method: "POST", body: JSON.stringify({ version }),
  });
}

export type WorkspacePlaylistPin = { case_id: string; revision_id: string };

export function prepareWorkspacePlaylist(cid: string, input: {
  collection_id: string;
  selection_version: number;
  request_id: string;
  name: string;
  cases: WorkspacePlaylistPin[];
}): Promise<unknown> {
  return apiRequest(`/api/v1/workspaces/${cid}/playlist-proposals`, {
    method: "POST", body: JSON.stringify(input),
  });
}
