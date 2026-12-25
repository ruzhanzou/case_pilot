"use client";

import type { WorkbenchScope } from "@/extensions/sdk";
import { extensionSelection } from "@/extensions/scope";
import { queryReceipt, WorkspaceQueryMatches } from "@/components/workspace-query-matches";
import { CaseActionReceipts, CaseActions, CoveragePlan, currentPreviewPlan, PreviewPointPlan, workspaceFlow } from "@/components/codex-workflow";
import { CodexThreadControl, sharedThread, type ThreadFeedback } from "@/components/codex-thread-control";
import switchStyles from "./thread-switch.module.css";
import { useConversationProject } from "@/components/conversation-project";
import { ExecutionProposalConfirmation, parseExecutionProposal } from "@/components/execution-proposal-confirmation";
import { WorkbenchPlaylistComposer } from "@/components/workbench-playlist-composer";
import { CaseDrawerControls, ReviewCaseContent } from "@/components/case-review-drawer";
import { ChatReferences } from "@/components/chat-references";
import { CaseIdentifier } from "@/components/case-automation";
import { CaseFilterBar } from "@/components/case-filter-bar";
import { emptyCaseFilters } from "@/lib/case-filters";
import { adjacentIndex, useCaseNavigation } from "@/lib/use-case-navigation";
import { filterWorkbenchCases, workbenchPlaylistCases } from "@/lib/workbench-case-list";
import { workspaceAdoptions, candidateReviewInfo, candidateStage, formalCaseOrigin, formalCaseStage, filterCaseTags, type CaseTagFilter } from "@/lib/workspace-case-tags";
import { CaseTagBar, CaseTags } from "@/components/workspace-case-tags";
import { AdoptionActions } from "@/components/adoption-actions";
import { CandidateAIReview } from "@/components/candidate-ai-review";
import { CandidateReviewNotice } from "@/components/candidate-review-notice";
import { adoptionReceipt, maxCandidateAdoption, type CandidateAdoption } from "@/lib/candidate-adoption";

import { DurableAgentProgress } from "@/components/durable-agent-progress";
import { durableFromConversation } from "@/lib/workbench-durable-run";
import { CollectionReferencePanel } from "@/components/collection-reference-panel";
import { attachmentAccept, clipboardImages, isImageAttachment, isVideoAttachment } from "@/lib/image-attachments";
import { CandidateSource, CaseSource, type AssetProvenance } from "@/components/workspace-case-sources";
import { CompactModificationConfirmation } from "@/components/compact-modification-confirmation";
import { GenerationAssets } from "@/components/generation-assets";
import { candidateBrief, casePointText } from "@/lib/candidate-planning";
import { CandidatePointLinks, DraftPoint } from "@/components/candidate-point-links";

// UI identifiers must also work on HTTP origins without crypto.randomUUID.
import { nanoid } from "nanoid/non-secure";

import { DesignReview, type Design } from "@/components/design-review";
import { Dictation } from "./dictation";
import { ContextQuestion, DepthPicker } from "./context-summary";
import { changeCodexThread, changeDesign, CodexThreadError, publishContext, reuseContext, type CodexThreadAction } from "@/lib/casepilot-api";
import { ContextSwitch, WorkspaceContext } from "@/components/workspace-context";
import { WorkspaceFiles } from "@/components/workspace-files";
import type { AttachmentImport } from "@/components/excel-attachment-import";
import { activeConversationAttachments, ConversationAttachments, type ConversationAttachment, type UploadAttachment } from "@/components/conversation-attachments";
import { caseMapHints } from "@/lib/case-map-branches";
import { planningModuleAliases } from "@/lib/case-module-tree";
import { matchesRewriteScope, rewriteSelectionLabel, toggleRewriteSelection } from "@/lib/rewrite-selection";

import { summarizeWorkflowStages } from "@/lib/workflow-stages";
import { CasePolishDialog } from "@/components/case-polish-dialog";
import { CandidateEditorFields, canSaveCandidate } from "@/components/candidate-editor-fields";
import { mergeCaseEdit } from "@/lib/case-edit";
import { CaseTaskArtifacts, editableDrafts, QueryResults, WorkspaceTestPlan } from "@/components/case-task-artifacts";
import { LiveAgentProgress } from "@/components/live-agent-progress";
import { createJobObserverGuard, createWorkspaceSnapshotClock, refreshCurrentWorkspace } from "@/lib/workbench-refresh";
import { useWorkspaceScopeRecovery, WorkspaceScopeRecovery } from "@/components/workspace-scope-recovery";
import { useWorkbenchAgentRun } from "@/lib/use-workbench-agent-run";
import {
  composerTools, ConversationTools, PlanSwitch, toolCapabilities, type ToolCapabilities, type ToolPreferences,
} from "@/components/conversation-tools";
import { WorkbenchAgentActivity } from "@/components/workbench-agent-activity";
import { CollectionProposalConfirmation } from "@/components/collection-proposal-confirmation";
import { parseCollectionProposal } from "@/lib/workbench-collection-proposal";
import { ConversationCandidates } from "@/components/conversation-candidates";
import { canonicalSelection, createSelectionQueue, legacySelectionTargets } from "@/lib/workbench-selection";
import { appliedToTargets, needsReviewDecision, rememberReviewSelection, restoreReviewSelection, selectedReviewDecision } from "@/lib/workbench-review";
import { ConversationTaskFlow } from "@/components/conversation-task-flow";
import { WorkspacePlaylists } from "@/components/workspace-playlists";
import { aiReviewCandidates, candidateReviewGroups } from "@/lib/candidate-generation-review";
import { CaseTaskWorkspace, type WorkspaceTab } from "@/components/case-task-workspace";
import { candidatesForTask, contextPreparationIds, draftRevisionIds, resultTab, workspaceDestination, workspaceGenerationTask, workspaceTasks, workspaceIsRunning, workspaceJobNeedsWatch, taskScopeChanged, nextWorkspaceOperation, type WorkspaceEntry, type WorkspaceTask } from "@/lib/workspace-tasks";
import { operationStatusLabels } from "@/lib/operation-status";
import { useBriefPointScope } from "@/lib/use-point-scope";
import { TestPlanningMap } from "@/components/test-planning-map";
import { PlanningReviewPanel } from "@/components/planning-review-panel";
import { PlanningCoverageReview } from "@/components/planning-coverage-review";
import { PlanningBoundarySamples } from "@/components/planning-point-samples";
import { splitCaseTitle } from "@/lib/case-display";
import { CaseMindMap } from "@/components/case-mind-map";
import { CaseCollectionChanges } from "@/components/case-collection-changes";
import { CaseEditorDialog } from "@/components/case-editor-dialog";
import { CaseReviewPlan, type CaseReviewReport, type CaseReviewFinding } from "@/components/case-review-plan";
import {
  CollectionStatusBadge,
  collectionStatusFromPhase,
} from "@/components/collection-status-badge";
import {
  applyCaseChangeSet,
  cancelGeneration,
  CandidateConflict, commitWorkspaceCandidates,
  confirmChatPreview,
  confirmConversationIntent,
  confirmTestBrief,
  confirmGenerationAssets,
  type GenerationAssetSelection,
  saveTestBrief,
  savePlanningCaseLink,
  downloadTestBrief,
  getCaseChangeSet,
  getConversation,
  getOrCreateWorkspace,
  listGenerationModels,
  publicErrorMessage,
  rejectCaseChangeSet,
  retryConversationMessage,
  retryGeneration,
  resumeConversationOperation,
  generationMode, prepareFollowupTask, type WorkbenchAction,
  sendConversationMessage,
  sendConversationFiles,
  saveTaskReview,
  type TaskReviewDecisions,
  setWorkspaceDraftInclusion,
  updateWorkspaceCandidate,
  updateWorkspaceState,
  updateWorkbenchSelection,
  uploadConversationAttachments,
  detachConversationAttachment,
  waitForKnowledgeSource,
  watchGeneration,
  type AgentModelId,
  type CaseChangeSetDto,
  type CaseCollectionDto,
  type ConversationDto,
  type ConversationIntent,
  type ContextMode, type ContextDepth, type ContextPack, type ContextOptions,
  type ConversationTarget,
  type GenerationStage,
  type TestCaseDto,
  type TestCaseInput,
  type WorkspaceCandidateDto,
} from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import {
  Bot,
  Check,
  CheckCircle2,
  CircleAlert,
  Copy,
  Download,
  FileUp,
  GitFork,
  LayoutDashboard,
  BookOpenCheck,
  FileText,
  History,
  List,
  Layers3,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  PanelRightOpen,
  Paperclip,
  Pencil,
  Save,
  ArrowUp,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  Activity,
  Fragment,
  memo,
  type ComponentProps,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Streamdown } from "streamdown";
import { useStickToBottom } from "use-stick-to-bottom";

// Typing in the composer should not rebuild unchanged case labels and source details.
const CaseRowSummary = memo(function CaseRowSummary({
  testCase, candidate, adopted, workspace, sharedModule, point, stage, origin, source,
}: ComponentProps<typeof CaseTags> & {
  testCase: TestCaseDto;
  candidate?: WorkspaceCandidateDto;
  adopted?: WorkspaceCandidateDto;
  workspace: ConversationDto | null;
  sharedModule: boolean;
  point: string;
}) {
  const { pick } = useI18n();
  const title = splitCaseTitle(testCase.title);
  const pointRow = candidate ?? adopted;
  const codex = candidate?.ref.startsWith("codex-");
  return <>
    <span className="principle-case-row__main">
      <span className="case-row-title">
        <strong title={testCase.title}>{title.code && <span className="case-title-code">{title.code} </span>}{title.text}</strong>
      </span>
      <CaseTags stage={stage} origin={origin} source={source} />
      {pointRow?.ref.startsWith("codex-") &&
        <DraftPoint compact candidate={pointRow} point={point} />}
      {(!codex || !sharedModule) && <span className="case-row-meta">
        {!codex && <span>
          <span className="principle-case-row__key"><CaseIdentifier item={testCase} /></span>
          {candidate && ` · v${candidate.version}`}
        </span>}
        <span className="case-row-module" title={testCase.module}>{testCase.module || pick("Uncategorized", "未分类")}</span>
        {adopted && workspace && <CandidateSource candidate={adopted} conversation={workspace} />}
      </span>}
    </span>
    <i
      className={`priority-badge priority-badge--${testCase.priority.toLowerCase()}`}
    >
      {testCase.priority}
    </i>
  </>;
});

const draftViewKey = (workspace: ConversationDto) => `casepilot.draftView.v1:${workspace.id}:${workspace.collection_id}`;
const emptyCaseSearch = { collection: "", query: "", priority: "", filters: emptyCaseFilters, tag: "all" as CaseTagFilter };
const defaultChatWidth = 360;

type DraftEdit = { workspaceId: string; text: string; base: number };

function removeLocalDraft(id: string, text: string, base: number) {
  try {
    const key = `casepilot.draft.v2:${id}`;
    const stored = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (stored && (stored.workspaceId !== id || stored.text !== text || stored.base !== base)) return false;
    if (stored) sessionStorage.removeItem(key);
    if (stored || sessionStorage.getItem(`casepilot.draft.v1:${id}`) === text) {
      sessionStorage.removeItem(`casepilot.draft.v1:${id}`);
    }
  } catch { /* Browser storage may be unavailable. */ }
  return true;
}

function acknowledgeDraft(workspace: ConversationDto, text: string, base: number, revision: number, active: boolean) {
  if (!removeLocalDraft(workspace.id, text, base) || active) return;
  // The response outlived this view. Clear only the submitted revision in its original
  // collection, without writing the old panel state or refreshing the new conversation.
  if (workspace.context.draft_text || revision !== base) {
    void updateWorkspaceState(workspace.id, {
      expected_collection_id: workspace.collection_id, draft_text: "", draft_base_revision: revision,
    }).catch(() => { /* Keep the saved draft if its scope or revision changed. */ });
  }
}

type SelectionEdit = { id: string } & (
  { targets: ConversationTarget[] } | { sources: { ref: string; version: string }[] }
);

type CaseWorkbenchProps = {
  toolPreferences: ToolPreferences;
  renderActions?: (scope: WorkbenchScope) => ReactNode;
  spaceId: string;
  spaceName: string;
  accountName?: string;
  selectedCollection: CaseCollectionDto | null;
  cases: TestCaseDto[];
  loading: boolean;
  conversationId?: string;
  initialEntry?: WorkspaceEntry;
  pendingOperationId?: string;
  onSelectCase: (caseId: string) => void;
  onCreateCase: (module?: string) => void;
  onCreateCaseInline: (input: TestCaseInput) => Promise<void>;
  onEditCase: (testCase: TestCaseDto) => void;
  onSaveCase: (testCase: TestCaseDto, input: TestCaseInput) => Promise<void>;
  onCasesChanged: () => Promise<void>;
  onCollectionsChanged: (conversationId: string) => Promise<void>;
  onWorkspaceScopeChanged: (workspace: ConversationDto, isCurrent: () => boolean) => Promise<boolean>;
  onImportExcel: (request: AttachmentImport) => void;
  onOpenLibrary: () => void;
  onContinueInNewConversation: (
    operationId: string,
    collectionId: string,
  ) => Promise<void>;
  onCancelOperation: (operationId: string) => Promise<void>;
  onOpenHistory: () => void;
  onDirtyChange?: (dirty: boolean) => void;
};

const intentLabels: Record<ConversationIntent, string> = {
  CASE_GENERATE: "生成用例",
  CASE_MODIFY: "修改用例",
  CASE_DELETE: "删除用例",
  CASE_QUERY: "查询用例",
  CASE_REVIEW: "评审用例",
  CASE_DEDUP: "检查冗余",
  COVERAGE_ANALYZE: "分析覆盖缺口",
  KNOWLEDGE_QA: "知识问答",
  SMALL_TALK: "CasePilot",
  UNRESOLVED: "补充说明",
};

const intentActionLabels: Record<ConversationIntent, string> = {
  ...intentLabels,
  SMALL_TALK: "日常对话",
};
const actionableIntents = Object.keys(intentLabels).filter((intent) => intent !== "UNRESOLVED") as ConversationIntent[];

const phaseLabels: Record<string, string> = {
  design_review: "测试设计待确认",
  idle: "等待需求",
  brief_drafting: "正在整理测试说明",
  brief_review: "测试说明待确认",
  generating: "正在生成候选",
  candidate_review: "候选待审阅",
  maintenance: "正式用例维护",
};

const workflowStageLabels: Record<string, string> = {
  "knowledge.searching": "正在搜索知识库…",
  "documents.reading": "正在阅读参考资料…",
  "cases.searching": "正在搜索用例资产…",
  "reuse.objects_matching": "正在核对资产的测试对象…",
  "reuse.objects_matched": "测试对象核对完成",
  "reuse.comparing": "正在分析变更与可复用用例…",
  "reuse.compared": "复用分析已完成",
  queued: "任务已排队",
  "context.prepared": "检索并整理上下文",
  "cases.analyzing": "分批分析用例",
  "output_quantity.interpreted": "理解生成数量",
  "reuse.permissions_interpreted": "确认允许调整的字段",
  "rewrite.constraints_validated": "核对修改要求",
  "test_case.semantics_checked": "核对测试点要求",
  "requirement.analyzed": "分析测试需求",
  "generation.awaiting_input": "等待补充信息",
  "feature.generated": "整理功能点",
  "test_point.generated": "规划测试点",
  "test_case.allocated": "分配用例场景",
  "test_case.allocation_reviewed": "核对场景依据",
  "test_case.generated": "生成候选用例",
  "test_case.grounded": "核对预期与需求来源",
  "generation.batch_completed": "本批候选已更新",
  "rewrite.batch_completed": "本批改写已更新",
  "enhancement.completed": "补充边界与异常场景",
  "quality.completed": "执行质量检查",
  "knowledge.answered": "结合知识生成回答",
  completed: "处理完成",
  failed: "处理失败",
  cancelled: "已停止",
};

const englishIntentLabels: Record<ConversationIntent, string> = {
  CASE_GENERATE: "Generate test cases",
  CASE_MODIFY: "Modify test cases",
  CASE_DELETE: "Delete test cases",
  CASE_QUERY: "Query test cases",
  CASE_REVIEW: "Review cases",
  CASE_DEDUP: "Find duplicate cases",
  COVERAGE_ANALYZE: "Analyze coverage",
  KNOWLEDGE_QA: "Knowledge Q&A",
  SMALL_TALK: "CasePilot",
  UNRESOLVED: "More details needed",
};
const englishPhaseLabels: Record<string, string> = {
  design_review: "Review test design",
  idle: "Waiting for requirements",
  brief_drafting: "Drafting test brief",
  brief_review: "Test brief awaiting confirmation",
  generating: "Generating candidates",
  candidate_review: "Candidates awaiting review",
  maintenance: "Maintaining official test cases",
};
const englishWorkflowStageLabels: Record<string, string> = {
  "knowledge.searching": "Searching knowledge…", "documents.reading": "Reading reference documents…",
  "cases.searching": "Searching case assets…", "reuse.objects_matching": "Checking asset test objects…", "reuse.objects_matched": "Asset test objects checked", "reuse.comparing": "Comparing changes and reusable cases…",
  "reuse.compared": "Reuse analysis completed",
  queued: "Task queued", "context.prepared": "Preparing context", "cases.analyzing": "Reviewing case batches",
  "output_quantity.interpreted": "Interpreting requested quantities",
  "reuse.permissions_interpreted": "Checking allowed field changes",
  "rewrite.constraints_validated": "Checking rewrite requirements",
  "test_case.semantics_checked": "Checking test point requirements",
  "requirement.analyzed": "Analyzing requirements",
  "generation.awaiting_input": "Waiting for more details",
  "feature.generated": "Organizing features",
  "test_point.generated": "Planning test points",
  "test_case.allocated": "Allocating case scenarios",
  "test_case.allocation_reviewed": "Checking scenario evidence",
  "test_case.generated": "Generating candidate cases",
  "test_case.grounded": "Checking expectations against requirements",
  "generation.batch_completed": "Batch preview updated",
  "rewrite.batch_completed": "Rewrite preview updated",
  "enhancement.completed": "Adding boundary and negative scenarios",
  "quality.completed": "Running quality checks",
  "knowledge.answered": "Answering with workspace knowledge",
  completed: "Completed", failed: "Failed", cancelled: "Stopped",
};
const terminalWorkflowStatuses = new Set(["completed", "failed", "cancelled"]);
function clampPanelWidth(
  panel: "chat" | "inspector",
  value: number,
): number {
  const [minimum, maximum] = panel === "chat" ? [320, 720] : [280, 480];
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

function candidateToCase(candidate: WorkspaceCandidateDto, fallbackSource: string): TestCaseDto {
  const snapshot = candidate.snapshot;
  return {
    id: candidate.id,
    case_key: candidate.ref,
    collection_ids: [],
    current_revision_id: `candidate-${candidate.id}-v${candidate.version}`,
    revision_number: candidate.version,
    title: snapshot.title,
    module: snapshot.module,
    priority: snapshot.priority,
    case_type: snapshot.case_type,
    tags: snapshot.tags,
    preconditions: snapshot.preconditions,
    steps: snapshot.steps.map((step, index) => ({
      id: `candidate-${candidate.id}-step-${index}`,
      action: step.action,
      expected: step.expected,
    })),
    source: snapshot.source_refs[0]?.label ?? fallbackSource,
    source_refs: snapshot.source_refs,
    created_at: candidate.updated_at,
  };
}

function messageLabel(
  role: "user" | "assistant",
  intent: ConversationIntent | null,
  metadata: Record<string, unknown>,
  labels: Record<ConversationIntent, string>,
  userLabel: string,
  briefLabel: string,
): string {
  if (role === "user") return userLabel;
  if (metadata.workbench_agent || metadata.codex_work || metadata.action === "candidates_committed") return "CasePilot";
  if (
    intent === "CASE_GENERATE" &&
    ["draft", "update"].includes(String(metadata.brief_operation ?? ""))
  ) {
    return briefLabel;
  }
  return intent ? labels[intent] : "CasePilot";
}

function threadSwitchLabel(value: unknown, pick: (en: string, zh: string) => string) {
  if (!value || typeof value !== "object") return;
  const { number, reason } = value as Record<string, unknown>;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 2) return;
  const label = pick(`Switched to Thread #${number}`, `已切换到 Thread #${number}`);
  switch (reason) {
    case "manual": return label + pick(" · Started manually", " · 手动新建");
    case "scope": return label + pick(" · Workspace or access changed", " · 工作区设置或可用资料已变化");
    case "recovery": return label + pick(" · Previous Thread interrupted", " · 原线程中断后自动恢复");
  }
}

export function CaseWorkbench({
  toolPreferences,
  renderActions,
  spaceId,
  spaceName,
  accountName,
  selectedCollection,
  cases,
  loading,
  conversationId,
  initialEntry,
  pendingOperationId,
  onSelectCase,
  onCreateCaseInline,
  onSaveCase,
  onCasesChanged,
  onImportExcel,
  onCollectionsChanged,
  onWorkspaceScopeChanged,
  onContinueInNewConversation,
  onCancelOperation,
  onOpenHistory,
  onOpenLibrary,
  onDirtyChange,
}: CaseWorkbenchProps) {
  const { locale, pick } = useI18n();
  const localizedIntentLabels = locale === "en" ? englishIntentLabels : intentLabels;
  const localizedIntentActionLabels = locale === "en"
    ? { ...englishIntentLabels, SMALL_TALK: "Conversation" }
    : intentActionLabels;
  const localizedPhaseLabels = locale === "en" ? englishPhaseLabels : phaseLabels;
  const localizedWorkflowStageLabels = locale === "en" ? englishWorkflowStageLabels : workflowStageLabels;
  const localizedOperationStatusLabels = operationStatusLabels(locale);
  const changeAppliedNotice = pick("Changes applied and recorded in the audit log", "变更已应用并记录审计");
  const [workspace, setWorkspace] = useState<ConversationDto | null>(null);
  const { transition: scopeTransition, current: scopeRecovery, clear: clearScopeRecovery, run: recoverScope } = useWorkspaceScopeRecovery();
  const [dictating, setDictating] = useState(false);
  const [prompt, setPrompt] = useState("");
  // A workspace refresh can advance the remote revision without changing the text in this tab.
  const [promptRevision, setPromptRevision] = useState(0);
  const pendingDraftEdit = useRef<DraftEdit | null>(null);
  const draftWrites = useRef<Promise<void>>(Promise.resolve());
  const lastDraftWrite = useRef<{ workspaceId: string; from: number; to: number } | null>(null);
  const editPrompt = (text: string, base = promptRevision) => {
    if (workspace && !scopeRecovery.current) {
      const edit = { workspaceId: workspace.id, text, base };
      pendingDraftEdit.current = edit;
      try { sessionStorage.setItem(`casepilot.draft.v2:${workspace.id}`, JSON.stringify(edit)); } catch { /* Server autosave does not require browser storage. */ }
    }
    setPrompt(text);
  };
  const restoredDraftConversationRef = useRef("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [modelId, setModelId] = useState<AgentModelId>("auto");
  const [models, setModels] = useState<{ id: string; label: string; provider?: string; supports_images?: boolean }[]>([]);
  const effectiveModelId = !models.length || models.some((item) => item.id === modelId)
    ? modelId
    : models[0].id;
  const [caseSearch, setCaseSearch] = useState(emptyCaseSearch);
  const [playlistDraftScope, setPlaylistDraftScope] = useState("");
  const reviewActionLock = useRef(false);
  const [viewMode, setViewMode] = useState<"list" | "map" | "plan" | "files" | "context">(
    initialEntry && initialEntry.view !== "restore" ? initialEntry.view : "plan",
  );
  // Mount the graph on first use, then retain layout, zoom and measured nodes.
  // Activity pauses its effects while another result view is visible.
  const [mapVisited, setMapVisited] = useState(false);
  if (viewMode === "map" && !mapVisited) setMapVisited(true);
  // Only a fresh handoff from chat overrides the saved view. Opening history still restores it.
  const restoredViewCollectionIdRef = useRef(initialEntry && initialEntry.view !== "restore" ? selectedCollection?.id : "");
  const viewTouchedRef = useRef(false);
  const viewSaveRef = useRef<Promise<unknown>>(Promise.resolve());
  const [selectedCaseId, setSelectedCaseId] = useState("");
  const [mapFocusVersion, setMapFocusVersion] = useState(0);
  const [resumeTaskId, setResumeTaskId] = useState("");
  const [refineSourceId, setRefineSourceId] = useState("");
  const [resultPane, setResultPane] = useState({ key: "", pane: "changes" });
  const [reviewVersion, setReviewVersion] = useState({ taskId: "", latestId: "", operationId: "" });
  const [historicalChangeSet, setHistoricalChangeSet] = useState<CaseChangeSetDto | null>(null);
  const [resultLoadError, setResultLoadError] = useState("");
  const [taskFocus, setTaskFocus] = useState<{ id: string; tab?: WorkspaceTab; querySnapshot?: boolean; design?: { version: number; point?: string } }>({
    id: initialEntry?.view === "plan" ? initialEntry.id : "",
    querySnapshot: initialEntry?.view === "plan" && !!initialEntry.id,
    tab: initialEntry && "tab" in initialEntry ? initialEntry.tab : undefined,
  });
  const planMessageId = taskFocus.id;
  // An explicit task jump from chat, history or a running job takes precedence over a manual tab.
  const setPlanMessageId = (id: string) => setTaskFocus({ id, querySnapshot: !!id });
  const [polishOpen, setPolishOpen] = useState(false);
  const [editingCandidateId, setEditingCandidateId] = useState("");
  const [editingCase, setEditingCase] = useState<TestCaseDto | null>(null);
  const editingCaseId = editingCase?.id;
  const [formalDirty, setFormalDirty] = useState(false);
  const [draftViewScope, setDraftViewScope] = useState<string | null>(null);
  const [savingInWorkspace, setSavingInWorkspace] = useState(false);
  const [selectedTargets, setSelectedTargets] = useState<
    { key: string; label: string; target: ConversationTarget }[]
  >([]);
  const [queueRunning, setQueueRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [capabilities, setCapabilities] = useState<ToolCapabilities>();
  const currentCapabilities = capabilities?.spaceId === spaceId ? capabilities : undefined;
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const [runningSeconds, setRunningSeconds] = useState(0);
  const [currentJobId, setCurrentJobId] = useState("");
  const [progress, setProgress] = useState<GenerationStage | null>(null);
  const [liveStages, setLiveStages] = useState<GenerationStage[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [adoptionCheck, setAdoptionCheck] = useState<{
    request: CandidateAdoption; status: "checking" | "unknown" | "verified";
  } | null>(null);
  const currentCheck = adoptionCheck && adoptionCheck.request.conversationId === workspace?.id &&
    adoptionCheck.request.collectionId === workspace?.collection_id ? adoptionCheck : null;
  const adoptionPending = Boolean(currentCheck && currentCheck.status !== "verified");
  const [appliedReviewId, setAppliedReviewId] = useState("");
  const [selectedBriefVersion, setSelectedBriefVersion] = useState(0);
  const [planningFocusPointId, setPlanningFocusPointId] = useState("");
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [briefView, setBriefView] = useState<"map" | "text">("map");
  const [chatWidth, setChatWidth] = useState(defaultChatWidth);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [workspaceClosed, setWorkspaceClosed] = useState(false);
  // A reply may arrive after the user has closed the panel or chosen another result.
  const panelNavigation = useRef(0);
  const [mobilePane, setMobilePane] = useState<"conversation" | "results">(initialEntry ? "results" : "conversation");
  const [inspectorWidth, setInspectorWidth] = useState(300);
  const [inspectorHidden, setInspectorHidden] = useState(true);
  const [activeChangeSet, setActiveChangeSet] =
    useState<CaseChangeSetDto | null>(null);
  const [acceptedFields, setAcceptedFields] = useState<
    Record<string, string[]>
  >({});
  const reviewSelections = useRef<Record<string, Record<string, string[]>>>({});
  const [editedCandidate, setEditedCandidate] =
    useState<WorkspaceCandidateDto | null>(null);
  const [candidateFormReset, setCandidateFormReset] = useState(0);
  const [candidateSaving, setCandidateSaving] = useState(false);
  const [candidateSaveMessage, setCandidateSaveMessage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [attachments, setAttachments] = useState<UploadAttachment[]>([]);
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const promptSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchedJobRef = useRef("");
  const queueDispatchRef = useRef(false);
  const queueFailureRef = useRef("");
  const reviewSaveQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  const lastWorkspacePhaseRef = useRef("");
  const {
    scrollRef: messagesScrollRef,
    contentRef: messagesContentRef,
    scrollToBottom,
    stopScroll,
  } = useStickToBottom({ initial: "instant", resize: "smooth" });

  const savedPhase = String(workspace?.context.phase ?? "idle");
  const phase = savedPhase === "idle" && cases.length && workspace?.collection_id === selectedCollection?.id
    ? "maintenance" : savedPhase;
  const collectionStatus = collectionStatusFromPhase(phase, cases.length);
  const activeWorkspaceJobId = String(
    workspace?.context.active_job_id ?? "",
  );
  const planningPreview = phase === "brief_drafting" ? progress?.planning_preview : null;
  const planningProgress = progress?.planning_progress;
  const latestBrief = workspace?.test_briefs.at(-1) ?? null;
  const activeBrief = latestBrief;
  const briefAlreadyConfirmed = phase === "brief_review" && activeBrief?.status === "confirmed";
  const [pendingReuseBrief, setPendingReuseBrief] = useState<string | null>(null);
  const [assetScope, setAssetScope] = useState<{ version: number; ids: string[] } | null>(null);
  const [assetChoice, setAssetChoice] = useState<{ version: number; ids: string[] } | null>(null);
  const assetSelection = activeBrief?.status === "draft" && activeBrief.content.asset_selection?.status === "awaiting_confirmation"
    ? activeBrief.content.asset_selection as GenerationAssetSelection : null;
  const selectedAssetIds = assetChoice?.version === activeBrief?.version ? assetChoice?.ids ?? [] : assetSelection?.sources.map(source => source.case_id) ?? [];
  const selectedAssetScope = assetScope?.version === activeBrief?.version ? assetScope?.ids ?? [] : assetSelection?.target_points?.map(point => point.id) ?? [];
  const selectedBrief =
    workspace?.test_briefs.find(
      (item) => item.version === selectedBriefVersion,
    ) ?? latestBrief;
  const generateLabel = activeBrief?.status === "confirmed"
    ? (activeBrief.content.planning?.reuse ? pick("Create candidates again", "按当前选择再次生成候选") : pick("Generate again", "重新生成用例"))
    : (activeBrief?.content.planning?.reuse ? pick("Confirm choices and create candidates", "确认选择并生成候选") : pick("Confirm plan and generate", "确认规划并生成用例"));
  const blockingQuestions =
    activeBrief?.content.open_questions.filter((item) => item.blocking) ?? [];
  const candidates = useMemo(
    () => workspace?.candidates ?? [],
    [workspace?.candidates],
  );
  const sourceProvenance = useMemo(() => (workspace?.context.selected_asset_provenance ?? {}) as AssetProvenance, [workspace?.context.selected_asset_provenance]);
  const draftSource = pick("CasePilot candidate", "CasePilot 候选");
  const candidateCases = useMemo(
    () => candidates.map(row => candidateToCase(row, draftSource)),
    [candidates, draftSource],
  );
  const workspaceScope = workspace ? draftViewKey(workspace) : null;
  const reviewingDrafts = !!workspaceScope && draftViewScope === workspaceScope && candidates.length > 0;
  const visibleCases = reviewingDrafts ? candidateCases : cases;
  // The API remembers list/map. Only restore an explicit draft view in this tab.
  useEffect(() => {
    if (!workspaceScope) return;
    try {
      if (reviewingDrafts) sessionStorage.setItem(workspaceScope, "1");
      else sessionStorage.removeItem(workspaceScope);
    } catch { /* Storage is optional. */ }
  }, [workspaceScope, reviewingDrafts]);
  // Conversation links and rewrite targets can address either kind of row.
  // Collection queries and counts must only use the server's formal cases.
  const conversationCases = useMemo(() => [...candidateCases, ...cases], [candidateCases, cases]);
  const scopeFilter = caseSearch.collection === selectedCollection?.id
    ? caseSearch : { ...emptyCaseSearch, collection: selectedCollection?.id ?? "" };
  // The history includes adopted rows. Their display numbers must not be reassigned.
  const draftNumbers = useMemo(() => {
    const numbers = new Map<string, number>();
    for (const row of [...(workspace?.candidate_history ?? []), ...candidates]) {
      if (!numbers.has(row.id)) numbers.set(row.id, numbers.size + 1);
    }
    return numbers;
  }, [workspace?.candidate_history, candidates]);
  const draftsById = useMemo(() => new Map(candidates.map(candidate =>
    [candidate.id, { candidate, number: draftNumbers.get(candidate.id) }])), [candidates, draftNumbers]);
  const { caseIds: adoptedIds, byCandidate, adoptedDrafts } = useMemo(() => workspaceAdoptions(workspace, cases), [workspace, cases]);
  const draftPoints = useMemo(() => {
    const points = new Map<string, string>();
    if (workspace) {
      for (const row of candidates) {
        const label = casePointText(workspace, row);
        if (label) points.set(row.id, label);
      }
      for (const [id, row] of adoptedDrafts) {
        if (!row.ref.startsWith("codex-")) continue;
        const label = casePointText(workspace, row);
        if (label) points.set(id, label);
      }
    }
    return points;
  }, [candidates, adoptedDrafts, workspace]);
  const mapHints = useMemo(() => caseMapHints(workspace, candidates, adoptedDrafts, draftPoints),
    [workspace, candidates, adoptedDrafts, draftPoints]);
  const sharedModule = visibleCases.length > 1 && visibleCases.every(row => row.module === visibleCases[0].module);
  const listStage = (item: TestCaseDto) => {
    const draft = draftsById.get(item.id);
    return draft ? candidateStage(draft.candidate, workspace)
      : formalCaseStage(item, adoptedIds.has(item.id), sourceProvenance[item.id]);
  };
  const listTags = (item: TestCaseDto) => {
    const stage = listStage(item);
    const adopted = adoptedDrafts.get(item.id);
    if (stage !== "adopted") return { stage };
    if (!adopted) return { stage, origin: formalCaseOrigin(item, sourceProvenance[item.id]) };
    const { origin, source } = candidateReviewInfo(adopted, workspace);
    return { stage, origin, source: source === "examples" || source === "excel" ? source : undefined };
  };
  const searchedCases = useMemo(() => filterWorkbenchCases(
    visibleCases, scopeFilter.query, scopeFilter.priority, scopeFilter.filters, draftPoints, draftNumbers,
  ), [visibleCases, scopeFilter.query, scopeFilter.priority, scopeFilter.filters, draftPoints, draftNumbers]);
  const selectedIds = new Set(selectedTargets.flatMap(({ target }) => [
    ...(target.case_ids ?? []),
    ...candidates.filter(candidate => target.candidate_refs?.includes(candidate.ref)).map(candidate => candidate.id),
  ]));
  const { matches: filteredCases, counts: tagCounts } = filterCaseTags(searchedCases, scopeFilter.tag, listStage);
  const selectedInView = visibleCases.filter(row => selectedIds.has(row.id)).length;
  const hiddenSelectionCount = selectedInView - filteredCases.filter(row => selectedIds.has(row.id)).length;
  const selectedElsewhere = selectedIds.size - selectedInView;
  const includedCandidates = candidates.filter(row => row.included);
  const visibleIds = new Set(filteredCases.map(row => row.id));
  const visibleIncluded = includedCandidates.filter(row => visibleIds.has(row.id));
  const hiddenIncluded = viewMode === "list" ? includedCandidates.length - visibleIncluded.length : 0;
  const acknowledgedSelection = canonicalSelection(workspace?.context.workbench_selection);
  const selectedDraftPins = acknowledgedSelection?.items.filter(item => item.kind === "candidate") ?? [];
  const mixedReferences = selectedDraftPins.length > 0 && acknowledgedSelection?.items.some(item => item.kind === "asset");
  const playlistCases = workbenchPlaylistCases(acknowledgedSelection, selectedCollection?.id ?? "", cases);
  const playlistScope = JSON.stringify([workspace?.id, workspace?.collection_id,
    acknowledgedSelection?.version, playlistCases.map(row => row.current_revision_id)]);
  const latestPlaylistScope = useRef(playlistScope);
  latestPlaylistScope.current = playlistScope;
  const rawExecutionProposal = workspace?.context.codex_execution_proposal;
  const proposal = parseExecutionProposal(rawExecutionProposal);
  const codexEnabled = models.some(model => model.provider === "Codex App Server");
  const directGeneration = !!currentCapabilities?.directGeneration && !toolPreferences.plan.enabled;
  const flow = workspace && workspaceFlow(workspace);
  const manualPlaylist = proposal?.kind === "playlist" && proposal.status === "pending" &&
    (rawExecutionProposal as { source?: string } | null)?.source === "workbench";
  // Only store local edits. Clean forms read the selected row directly, so the
  // editor and the save target cannot disagree after map navigation or refresh.
  const selectedCase = editingCase ?? (editedCandidate ? candidateToCase(editedCandidate, draftSource) :
    visibleCases.find(item => item.id === selectedCaseId) ??
    visibleCases[0] ?? null);
  const selectedDraft = selectedCase && draftsById.get(selectedCase.id)?.candidate;
  const candidateDraft = editedCandidate ?? selectedDraft ?? null;
  const pointSource = candidateDraft ?? (selectedCase && adoptedDrafts.get(selectedCase.id));
  const candidateHasUnsavedChanges = !!editedCandidate;
  const changeDraft = (draft: WorkspaceCandidateDto | null) => {
    const original = draft && draftsById.get(draft.id)?.candidate;
    if (draft) {
      switchCaseScope(true);
      setSelectedCaseId(draft.id);
    } else if (editedCandidate) setSelectedCaseId(editedCandidate.id);
    setEditedCandidate(draft && JSON.stringify(draft.snapshot) !== JSON.stringify(original?.snapshot) ? draft : null);
    setCandidateSaveMessage("");
  };
  useEffect(() => {
    if (!candidateHasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [candidateHasUnsavedChanges]);
  const pendingWorkspaceOperation = workspace?.operation_plan?.operations.find((item) => item.status === "awaiting_target");
  // Natural-language continuation is interpreted by the server model.
  const effectivePendingOperationId = resumeTaskId || (workspace ? undefined : pendingOperationId);
  const activeOperation = workspace?.operation_plan?.operations.find((item) =>
    ["running", "awaiting_confirmation"].includes(item.status));
  const activeRewriteOperation = activeOperation?.intent === "CASE_MODIFY"
    ? activeOperation
    : undefined;
  const activeRewriteTargets = useMemo(() => {
    if (!activeRewriteOperation?.target.resolved) return selectedTargets;
    const ids = new Set([
      ...(activeRewriteOperation.target.case_ids as string[] ?? []),
      ...candidates.filter((candidate) =>
        (activeRewriteOperation.target.candidate_refs as string[] ?? []).includes(candidate.ref)
      ).map((candidate) => candidate.id),
    ]);
    return conversationCases.filter((item) => ids.has(item.id)).map((item) => ({
      key: item.id, label: item.title,
      target: { kind: "case", case_ids: [item.id] } as ConversationTarget,
    }));
  }, [activeRewriteOperation, candidates, conversationCases, selectedTargets]);
  const selectedRewriteTargets = useMemo(
    () => activeRewriteTargets.map((item) => item.target),
    [activeRewriteTargets],
  );
  const rewriteStatus: "idle" | "selected" | "running" | "review" | "applied" =
    !activeRewriteTargets.length || pendingWorkspaceOperation?.intent === "CASE_MODIFY"
      ? "idle"
      : activeRewriteOperation?.status === "running" || activeChangeSet?.status === "generating"
        ? "running"
        : activeChangeSet?.status === "ready" && activeChangeSet.items.some((item) => item.status === "ready")
          ? "review"
          : notice === changeAppliedNotice && historicalChangeSet?.id === appliedReviewId &&
              historicalChangeSet.conversation_id === workspace?.id &&
              appliedToTargets(historicalChangeSet, selectedRewriteTargets)
            ? "applied"
            : "selected";
  const inspectingCases = activeOperation?.status === "running" && activeOperation?.target.resolved
    ? new Set([
      ...(activeOperation.target.case_ids as string[] ?? []),
      ...candidates.filter(candidate => (activeOperation.target.candidate_refs as string[] ?? []).includes(candidate.ref)).map(candidate => candidate.id),
    ]) : null;
  const displayedAiTargets: ConversationTarget[] = inspectingCases?.size
    ? visibleCases.filter(item => inspectingCases.has(item.id)).map(item => ({ kind: "case" as const, case_ids: [item.id] }))
    : selectedRewriteTargets;
  const displayedAiStatus = inspectingCases?.size ? "running" : rewriteStatus;
  const workflowByMessageId = useMemo(
    () =>
      new Map(
        (workspace?.workflow_runs ?? []).map((run) => [run.message_id, run]),
      ),
    [workspace?.workflow_runs],
  );
  const messages =
    workspace?.messages.filter(
      (message) =>
        message.content.trim() || workflowByMessageId.has(message.id) ||
        (Array.isArray(message.metadata.attachments) && message.metadata.attachments.length > 0),
    ) ?? [];
  const pendingDocumentIds: string[] = (Array.isArray(workspace?.context.pending_attachments)
    ? workspace.context.pending_attachments : []).map((file: { id: string }) => file.id);
  const hasProcessingFiles = [
    ...messages.flatMap(message => Array.isArray(message.metadata.attachments) ? message.metadata.attachments : []),
    ...(Array.isArray(workspace?.context.pending_attachments) ? workspace.context.pending_attachments : []),
  ].some(file => ["uploaded", "processing", "parsing", "indexing"].includes(file.status));
  const fileWorkspaceId = workspace?.id;
  const tasks = useMemo(() => workspaceTasks(workspace, byCandidate.keys()), [workspace, byCandidate]);
  const contextOperations = useMemo(() => contextPreparationIds(workspace), [workspace]);
  const activeMutationTask = tasks.find(task => task.id === String(workspace?.context.active_mutation_task_id ?? ""));
  const resultTasks = tasks.filter(task => !task.message.metadata.space_catalog &&
    (!task.message.metadata.case_query || queryReceipt(task.message.metadata.case_query, workspace?.collection_id)) &&
    !["KNOWLEDGE_QA", "UNRESOLVED"].includes(task.message.intent ?? ""));
  const selectedTask = resultTasks.find((task) => task.id === planMessageId || task.messageIds.includes(planMessageId) || task.versions?.some(version => version.id === planMessageId))
    ?? (taskFocus.tab === "plan" ? workspaceGenerationTask(resultTasks, workspace) : undefined)
    ?? resultTasks.find((task) => task.status === "running")
    ?? resultTasks.find((task) => task.status.startsWith("awaiting_")) ?? resultTasks[0];
  const activePlanMessage = selectedTask?.message;
  const conversationRunning = Boolean(scopeTransition) || pendingMessage !== null || busy || queueRunning || workspaceIsRunning(workspace);
  const { scopeId, pointScope, selectedPointIds, selectPoints, emptyScope, scopeCount } =
    useBriefPointScope(workspace, activeBrief, conversationRunning);
  const assetReuseDecisions = activeBrief?.content.planning?.reuse?.asset_confirmation === "reuse" ? [] : activeBrief?.content.planning?.reuse?.decisions.filter(
    (item) => selectedPointIds?.includes(item.point_id) && item.action !== "new" && item.source?.kind === "formal"
      && !["new", "exclude"].includes(activeBrief.content.planning?.reuse?.user_choices?.[item.point_id] ?? ""),
  ) ?? [];
  const reuseCollectionNames = [...new Set(assetReuseDecisions.flatMap(
    (item) => item.source?.collections?.map((collection) => collection.name) ?? [],
  ))];
  const approvalMessage = activeBrief?.status === "draft" && workspace?.messages.findLast(message =>
    message.role === "assistant" && message.metadata.artifact_type === "test_brief" &&
    (message.metadata.brief_version === activeBrief.version ||
      (activeBrief.source_operation_id && message.metadata.operation_id === activeBrief.source_operation_id)));

  const runningLabel = pendingMessage !== null && !currentJobId
    ? pick("Thinking — understanding your request and selecting cases", "正在思考 · 理解需求并筛选用例")
    : progress?.analysis_progress
      ? pick(`Reviewing cases · ${progress.analysis_progress.completed_batches}/${progress.analysis_progress.total_batches} batches complete`, `分析用例 · 已完成 ${progress.analysis_progress.completed_batches}/${progress.analysis_progress.total_batches} 批`)
    : progress && ["knowledge.searching", "documents.reading", "cases.searching", "reuse.objects_matching", "reuse.objects_matched", "reuse.comparing", "reuse.compared"].includes(progress.name)
      ? localizedWorkflowStageLabels[progress.name]
    : planningProgress?.phase === "requirements"
      ? pick(`Analyzing requirements · ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} batches`, `分析测试需求 · 已完成 ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} 批`)
    : planningProgress?.phase === "features"
      ? pick(`Organizing features · ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} batches`, `整理功能点 · 已完成 ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} 批`)
    : planningProgress?.total_batches
      ? pick(`Planning · ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} batches · ${planningProgress.test_point_count ?? 0} test points ready`, `规划中 · ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} 批 · ${planningProgress.test_point_count ?? 0} 个测试点已就绪`)
    : progress?.total_count
      ? `${localizedWorkflowStageLabels[progress.name] ?? pick("Processing your request", "正在处理请求")} · ${pick(`${progress.generated_count ?? 0}/${progress.total_count ?? "?"} cases ready`, `${progress.generated_count ?? 0}/${progress.total_count ?? "?"} 条已就绪`)}`
      : progress
      ? localizedWorkflowStageLabels[progress.name] ?? pick("Processing your request", "正在处理请求")
      : pick("Preparing the next step", "正在准备下一步");

  useEffect(() => {
    if (!conversationRunning) return;
    const parsedStart = Date.parse(progress?.started_at ?? "");
    const startedAt = Number.isFinite(parsedStart) ? parsedStart : Date.now();
    const timer = window.setInterval(() => {
      setRunningSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [conversationRunning, progress?.started_at]);
  const taskVersions = selectedTask?.versions ?? (selectedTask ? [selectedTask] : []);
  const chosenVersion = reviewVersion.taskId === selectedTask?.id && reviewVersion.latestId === selectedTask?.operation?.id
    ? taskVersions.find(version => version.operation?.id === reviewVersion.operationId) : undefined;
  const hasLiveRewritePreview = activeChangeSet?.id === selectedTask?.operation?.related_change_set_id && activeChangeSet?.status === "generating" && activeChangeSet.items.length > 0;
  const hasLiveGenerationPreview = candidatesForTask(selectedTask, workspace).some(item => item.status === "generating");
  const generatingRevision = !hasLiveRewritePreview && !hasLiveGenerationPreview && taskVersions.length > 1 && ["running", "queued"].includes(selectedTask?.status ?? "");
  const resultVersion = chosenVersion ?? (generatingRevision ? taskVersions[taskVersions.length - 2] : selectedTask);
  const historicalVersion = resultVersion?.operation?.id !== selectedTask?.operation?.id;
  const resultReadOnly = historicalVersion || resultVersion?.operation?.result.scope_stale === true;
  const batch = candidatesForTask(resultVersion, workspace);
  const reviewGroups = workspace ? candidateReviewGroups(workspace, batch.length ? batch : candidates) : [];
  const reviewNotes = reviewGroups.flatMap(group => group.notes);
  const batchJobs = new Set(reviewGroups.map(group => group.key));
  const otherDrafts = batch.length ? candidates.filter(row => !batchJobs.has(row.generation_job_id ?? "manual")) : [];
  const otherNoteCount = workspace && otherDrafts.length
    ? candidateReviewGroups(workspace, otherDrafts).reduce((total, group) => total + group.notes.length, 0) : 0;
  const taskTab = resultTab(resultVersion);
  const lastGeneration = useRef<{ scope: string; id: string; version: typeof reviewVersion; pane: typeof resultPane } | null>(null);
  const generationScope = `${workspace?.id}:${workspace?.collection_id}`;
  useEffect(() => {
    if (selectedTask && (batch.length || taskTab === "plan")) {
      lastGeneration.current = { scope: generationScope, id: selectedTask.id, version: reviewVersion, pane: resultPane };
    }
  }, [selectedTask, batch.length, taskTab, generationScope, reviewVersion, resultPane]);
  // Collection-scoped plans have no generation task until the user confirms.
  const coveragePlan = flow?.events?.at(-1)?.kind === "coverage" ? flow.coverage : undefined;
  const previewPlan = currentPreviewPlan(flow);
  const latestPlan = coveragePlan || (previewPlan && flow?.events?.at(-1)?.kind === "preview_points");
  const designs = (workspace?.context.designs as Design[] | undefined) ?? [];
  const latestDesign = designs.at(-1);
  const reviewableDesigns = designs.filter(row => row.origin !== "native");
  const designAvailable = (version: number) => latestDesign?.origin !== "native" && reviewableDesigns.some(row => row.version === version);
  const unavailableDesign = pick("This design is unavailable in the current collection or project.", "当前集合或项目中无法查看此设计。");
  const workspaceTab = taskFocus.tab ?? ((latestPlan || latestDesign?.status === "draft") && !planMessageId ? "plan" : resultVersion ? taskTab : "query");
  const selectedChangeSetId = String(resultVersion?.message.metadata.change_set_id ?? "");
  const loadedTaskChangeSet = activeChangeSet?.id === selectedChangeSetId ? activeChangeSet
    : historicalChangeSet?.id === selectedChangeSetId ? historicalChangeSet : null;
  const staleReviewScope = Boolean(selectedChangeSetId && workspace?.operation_history?.some(
    op => op.related_change_set_id === selectedChangeSetId && op.result.scope_stale === true,
  ));
  const selectedTaskChangeSet = loadedTaskChangeSet && (historicalVersion || staleReviewScope) && ["ready", "no_changes"].includes(loadedTaskChangeSet.status)
    ? { ...loadedTaskChangeSet, status: "superseded" as const } : loadedTaskChangeSet;
  const showTaskChangeSet = Boolean(selectedTaskChangeSet && !(
    ["failed", "cancelled"].includes(selectedTask?.status ?? "") &&
    selectedTaskChangeSet.status === "generating" &&
    selectedTaskChangeSet.items.length === 0
  ));
  const resultPaneKey = `${selectedTask?.id}:${selectedChangeSetId}`;
  const showCandidatePane = !selectedChangeSetId || (resultPane.key === resultPaneKey && resultPane.pane === "candidates");
  const pendingCandidateRefs = [...new Set([activeChangeSet, historicalChangeSet].flatMap(change =>
    change?.status === "ready" && workspace?.operation_history?.some(op => op.related_change_set_id === change.id && op.status === "awaiting_confirmation" && op.result.scope_stale !== true)
      ? change.items.filter(item => item.target_type === "candidate" && !["applied", "rejected"].includes(item.status ?? "")).map(item => item.ref) : []))];
  const commitBlocked = conversationRunning || adoptionPending || candidateHasUnsavedChanges || candidateSaving;
  const selectedCandidatesNeedReview = candidates.some(candidate => candidate.included && pendingCandidateRefs.includes(candidate.ref));
  const selectedScopeChanged = taskScopeChanged(selectedTask, cases);
  const showMutationNotice = activeMutationTask && activeMutationTask.status !== "awaiting_target" &&
    (viewMode !== "plan" || selectedTask?.id !== activeMutationTask.id) && !planningPreview;
  useEffect(() => {
    if (!selectedChangeSetId) return;
    let cancelled = false;
    void getCaseChangeSet(selectedChangeSetId).then((result) => {
      if (cancelled) return;
      setHistoricalChangeSet(result);
      setResultLoadError("");
      if (result.status === "ready") setAcceptedFields(reviewSelections.current[result.id] ?? restoreReviewSelection(result));
    }, () => { if (!cancelled) setResultLoadError(pick("Unable to load this task result. Select the task again to retry.", "任务结果加载失败，请切换任务后重试。")); });
    return () => { cancelled = true; };
  }, [selectedChangeSetId, selectedTask?.status, selectedTask?.operation?.status, staleReviewScope, pick]);
  const activePlanReport = activePlanMessage?.metadata.analysis_report as CaseReviewReport | undefined;
  const changedSinceReview = selectedScopeChanged || Boolean(activePlanMessage && messages.slice(messages.findIndex((item) => item.id === activePlanMessage.id) + 1).some(
    (message) => ["applied", "candidates_committed"].includes(String(message.metadata.action)),
  ));
  const persistActiveView = (activeView: "list" | "map" | "plan" | "files" | "context") => {
    if (!workspace) return;
    const workspaceId = workspace.id;
    // Keep rapid tab changes in click order even when an earlier request is slow.
    viewSaveRef.current = viewSaveRef.current
      .then(() => updateWorkspaceState(workspaceId, {
        active_view: activeView, expected_collection_id: workspace.collection_id,
      }))
      .catch(caught => {
        setError(caught instanceof Error ? caught.message : pick("Failed to save view", "视图保存失败"));
      });
  };
  const showWorkspace = () => {
    panelNavigation.current++;
    setWorkspaceClosed(false);
    setMobilePane("results");
  };
  const openContext = () => {
    viewTouchedRef.current = true;
    setArtifactOpen(false);
    setViewMode("context");
    showWorkspace();
    persistActiveView("context");
  };
  const openWorkflowList = () => {
    openCaseView("list", false);
    showWorkspace();
  };
  const showConversation = () => {
    setChatCollapsed(false);
    setMobilePane("conversation");
  };
  const closeWorkspace = () => {
    panelNavigation.current++;
    setWorkspaceClosed(true);
    if (viewMode === "plan") setTaskFocus({ ...taskFocus, id: selectedTask?.id ?? planMessageId, tab: workspaceTab });
    showConversation();
    requestAnimationFrame(() => {
      const button = document.querySelector<HTMLElement>(".workbench-open-workspace");
      if (button?.getClientRects().length) button.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>(".workbench-mobile-nav button")?.focus({ preventScroll: true });
    });
  };
  const focusComposer = () => {
    showConversation();
    requestAnimationFrame(() => promptRef.current?.focus());
  };
  const [previewFile, setPreviewFile] = useState({ id: "", revision: 0 });
  const openFile = (id: string) => {
    viewTouchedRef.current = true;
    setPreviewFile(previous => ({ id, revision: previous.revision + 1 }));
    setArtifactOpen(false);
    setInspectorHidden(true);
    setViewMode("files");
    showWorkspace();
    persistActiveView("files");
  };
  const openReviewPlan = (messageId?: string, pane: "changes" | "candidates" = "changes") => {
    showWorkspace();
    if (messageId) {
      const task = resultTasks.find(item => item.id === messageId || item.messageIds.includes(messageId) || item.versions?.some(version => version.id === messageId));
      const version = task?.id === messageId ? undefined : task?.versions?.find(item => item.id === messageId || item.messageIds.includes(messageId));
      setResultPane({ key: `${task?.id ?? messageId}:${String((version ?? task)?.message.metadata.change_set_id ?? "")}`, pane });
      setPlanMessageId(task?.id ?? messageId);
      setReviewVersion(version?.operation && task?.operation
        ? { taskId: task.id, latestId: task.operation.id, operationId: version.operation.id }
        : { taskId: "", latestId: "", operationId: "" });
    } else {
      setResultPane({ key: resultPaneKey, pane });
    }
    viewTouchedRef.current = true;
    setArtifactOpen(false);
    setViewMode("plan");
    persistActiveView("plan");
  };
  const openDesign = (version?: number, point?: string) => {
    showWorkspace();
    setTaskFocus({id:"", tab:"plan", design: version ? {version, point} : undefined});
    viewTouchedRef.current = true;
    setArtifactOpen(false);
    setViewMode("plan");
    persistActiveView("plan");
  };
  const focusWorkspace = () => requestAnimationFrame(() => {
    const target = document.querySelector<HTMLElement>(".case-task-detail");
    target?.focus({ preventScroll: true });
    target?.closest(".principle-case-area")?.scrollTo({ top: 0, behavior: "instant" });
  });
  const navigateToReview = (id?: string) => { openReviewPlan(id); focusWorkspace(); };
  const focusBrief = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(".principle-brief")?.focus({ preventScroll: true }));
  const showingCases = viewMode === "list" || viewMode === "map";
  const showingDesign = viewMode === "plan" && workspaceTab === "plan";
  const showingWorkspace = (viewMode === "plan" && !showingDesign) || (showingCases && reviewingDrafts);
  const reviewableDrafts = showingCases && workspace && reviewingDrafts
    ? aiReviewCandidates(workspace, candidates) : [];
  const switchCaseScope = (drafts: boolean) => {
    setDraftViewScope(drafts ? workspaceScope : null);
    if (drafts !== reviewingDrafts) setCaseSearch(emptyCaseSearch);
  };
  const openCaseView = (view: "list" | "map", drafts = reviewingDrafts) => {
    if (drafts !== reviewingDrafts) {
      if (candidateSaving || savingInWorkspace) return;
      if ((editedCandidate || formalDirty) &&
        !window.confirm(pick("Discard unsaved changes?", "放弃当前用例未保存的修改？"))) return;
      setEditingCase(null);
      setFormalDirty(false);
      setEditedCandidate(null);
      setEditingCandidateId("");
      setCandidateSaveMessage("");
      setSelectedCaseId("");
      setInspectorHidden(true);
      switchCaseScope(drafts);
    }
    setArtifactOpen(false);
    panelNavigation.current++;
    viewTouchedRef.current = true;
    setViewMode(view);
    persistActiveView(view);
  };
  const focusCaseView = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(".principle-viewbar button.is-active")?.focus({ preventScroll: true }));
  const focusInspector = () => requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(".principle-inspector")?.focus({ preventScroll: true });
  });
  const closeInspector = () => {
    setInspectorHidden(true);
    requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>(".principle-case-row")).find(item => item.dataset.caseId === selectedCaseId);
      const target = viewMode === "list" ? row?.querySelector<HTMLElement>("button") : document.querySelector<HTMLElement>(".react-flow__node.selected");
      (target ?? document.querySelector<HTMLElement>("[data-details-toggle]"))?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  };
  const openPendingCandidateReview = () => {
    setResultPane({ key: "", pane: "changes" });
    const pending = [activeChangeSet, historicalChangeSet].find(change =>
      change?.status === "ready" && change.items.some(item =>
        item.target_type === "candidate" && pendingCandidateRefs.includes(item.ref)));
    const task = resultTasks.find(item => item.operation?.related_change_set_id === pending?.id
      || item.versions?.some(version => version.operation?.related_change_set_id === pending?.id));
    openReviewPlan(task?.id);
    requestAnimationFrame(() => document.getElementById("collection-changes")?.scrollIntoView({ block: "start", behavior: "smooth" }));
  };
  const openCaseEditor = (testCase: TestCaseDto) => openListCase(testCase, false, true);
  const operationPlan = workspace?.operation_plan ?? null;
  const pendingIntentOperations = operationPlan?.operations.filter((operation) =>
    operation.status === "awaiting_intent" && !messages.some((message) =>
      message.status === "awaiting_intent" && (message.metadata.operation_id === operation.id || message.id === operation.source_message_id))) ?? [];
  const showOperationPlan = pendingIntentOperations.length > 0;
  const latestMessageId = messages.at(-1)?.id;
  const inspectorCollapsed =
    inspectorHidden ||
    ((viewMode === "plan" || viewMode === "files" || viewMode === "context") && !editingCaseId) ||
    artifactOpen ||
    !visibleCases.length;

  const selectedCollectionId = selectedCollection?.id ?? "";
  const codexThread = sharedThread(workspace, selectedCollectionId,
    codexEnabled && (!conversationId || workspace?.id === conversationId));
  const [threadFeedback, setThreadFeedback] = useState<ThreadFeedback>();
  const refreshNavigation = useRef({ conversationId, selectedCollectionId, epoch: 0, active: false });
  const [selectionSync] = useState(() => createSelectionQueue(
    (version: number, { id, ...selection }: SelectionEdit) => updateWorkbenchSelection(id, {
      base_version: version, action: "replace", ...selection,
    }), result => canonicalSelection(result.context.workbench_selection)?.version ?? 0,
  ));
  const acknowledgedVersion = useSyncExternalStore(
    selectionSync.subscribe, selectionSync.acknowledgedVersion,
    selectionSync.acknowledgedVersion,
  );
  const selectionPending = acknowledgedVersion === null ||
    acknowledgedVersion !== (acknowledgedSelection?.version ?? 0) ||
    loading || !workspace || workspace.collection_id !== selectedCollection?.id ||
    workspace.space_id !== spaceId || Boolean(conversationId && workspace.id !== conversationId) ||
    Boolean(scopeTransition);
  const restoreCanonicalTargets = useCallback((result: ConversationDto) => {
    const canonical = canonicalSelection(result.context.workbench_selection);
    if (!canonical) return;
    const targets = canonical.targets.map(target => ({ target, key: JSON.stringify(target),
      label: canonical.items.filter(item => target.case_ids?.includes(item.case_id ?? "") || target.candidate_refs?.includes(item.candidate_ref ?? "")).map(item => item.label).join(" · ") || target.module || pick("Selected cases", "已选用例"),
    }));
    setSelectedTargets(targets);
  }, [pick]);
  // Selection is committed by the PATCH, even if the operation using it later fails.
  const submitTargetSelection = useCallback(async (edit: SelectionEdit) => {
    const { id } = edit;
    const navigation = refreshNavigation.current;
    const currentScope = () => navigation.active && navigation === refreshNavigation.current;
    try {
      const result = await selectionSync.submit(edit);
      if (!currentScope() || selectionSync.pending) return null;
      setWorkspace(current => current?.id === id ? { ...current, context: {
        ...current.context, workbench_selection: result.context.workbench_selection,
      } } : current);
      restoreCanonicalTargets(result);
      return result;
    } catch (caught) {
      if (!currentScope()) return null;
      setError(caught instanceof Error ? caught.message : pick("Selection changed. Review the latest selection.", "选择范围已变化，请检查最新范围。"));
      const current = await getConversation(id).catch(() => null);
      const saved = canonicalSelection(current?.context.workbench_selection);
      if (currentScope() && current && !selectionSync.pending && (saved?.version ?? 0) >= selectionSync.version) {
        selectionSync.rebase(saved?.version ?? 0);
        if (saved) {
          restoreCanonicalTargets(current);
        } else if (!legacySelectionTargets(current.context, "").length) {
          // A failed first edit has no saved selection to restore. Never submit
          // its optimistic pins or expand a narrowed legacy confirmation.
          setSelectedTargets([]);
        }
        setWorkspace(previous => previous?.id === id ? { ...previous, context: {
          ...previous.context, workbench_selection: current.context.workbench_selection,
          selected_targets: current.context.selected_targets,
        } } : previous);
      }
      throw caught;
    }
  }, [restoreCanonicalTargets, pick, selectionSync]);
  const persistTargetSelection = useCallback((next: typeof selectedTargets) => {
    if (!workspace) return;
    void submitTargetSelection({ id: workspace.id, targets: next.map(item => item.target) })
      .catch(() => { /* The failed edit has already been reported and reconciled. */ });
  }, [workspace, submitTargetSelection]);

  const ensureTargetSelectionSaved = async () => { await selectionSync.wait(); };

  const clearTargetSelection = () => {
    setSelectedTargets([]);
    persistTargetSelection([]);
  };

  const toggleTarget = useCallback(
    (target: ConversationTarget, label: string) => {
      const next = toggleRewriteSelection(selectedTargets, target, label,
        count => pick(`${count} cases`, `${count} 条用例`));
      setSelectedTargets(next);
      persistTargetSelection(next);
    },
    [selectedTargets, persistTargetSelection, pick],
  );

  const selectTarget = useCallback(
    (target: ConversationTarget, label: string) => {
      const next = [{ key: JSON.stringify(target), label, target }];
      setSelectedTargets(next);
      persistTargetSelection(next);
    },
    [persistTargetSelection],
  );

  const caseTarget = useCallback((testCase: TestCaseDto): ConversationTarget => {
    const candidate = candidates.find((item) => item.id === testCase.id);
    return candidate
      ? { kind: "case", candidate_refs: [candidate.ref] }
      : { kind: "case", case_ids: [testCase.id] };
  }, [candidates]);

  const knownWorkspaceId = useRef("");
  const snapshotClock = useRef(createWorkspaceSnapshotClock());
  const applyWorkspaceResult = useCallback((result: ConversationDto) => {
    knownWorkspaceId.current = result.id;
    setWorkspace(result);
    if (restoredDraftConversationRef.current !== result.id) {
      restoredDraftConversationRef.current = result.id;
      const serverText = String(result.context.draft_text ?? "");
      const revision = Number(result.context.draft_revision ?? 0);
      let local: DraftEdit | null = null;
      try {
        const stored = JSON.parse(sessionStorage.getItem(`casepilot.draft.v2:${result.id}`) ?? "null");
        if (stored?.workspaceId === result.id && typeof stored.text === "string" &&
            Number.isSafeInteger(stored.base) && stored.base >= 0) {
          local = stored;
        } else {
          const legacy = sessionStorage.getItem(`casepilot.draft.v1:${result.id}`);
          if (legacy !== null) local = { workspaceId: result.id, text: legacy, base: 0 };
        }
      } catch { /* Fall back to the saved server draft. */ }
      if (local?.text === serverText) {
        removeLocalDraft(result.id, local.text, local.base);
        local = null;
      }
      pendingDraftEdit.current = local;
      lastDraftWrite.current = null;
      setPromptRevision(local?.base ?? revision);
      setPrompt(local?.text ?? serverText);
    }
    const restoredModelId = String(result.context.model_id ?? "");
    if (restoredModelId) setModelId(restoredModelId);
    if (!viewTouchedRef.current && restoredViewCollectionIdRef.current !== selectedCollectionId) {
      restoredViewCollectionIdRef.current = selectedCollectionId;
      const key = draftViewKey(result);
      try {
        setDraftViewScope(result.candidates.length && sessionStorage.getItem(key) === "1" ? key : null);
      } catch { setDraftViewScope(null); }
      const oldIdleShell = result.context.phase === "idle" && result.messages.length === 0 &&
        selectedCollection?.lifecycle_status === "maintenance";
      setInspectorHidden(window.innerWidth <= 1500 || !(result.context.selected_case_id || result.context.active_view === "map"));
      setViewMode(result.context.active_view === "context" ? "context" : result.context.active_view === "files" ? "files" : result.context.active_view === "map" ? "map"
        : result.context.active_view === "list" || oldIdleShell ||
          (!result.context.active_view && ["maintenance", "candidate_review"].includes(String(result.context.phase))) ? "list" : "plan");
    }
    const restoredBriefVersion = Number(
      result.context.selected_brief_version ??
        result.test_briefs.at(-1)?.version ??
        0,
    );
    setSelectedBriefVersion(restoredBriefVersion);
    const workspacePhase = `${result.id}:${String(result.context.phase ?? "idle")}`;
    if (workspacePhase !== lastWorkspacePhaseRef.current) {
      const directPlan = !lastWorkspacePhaseRef.current && initialEntry && "tab" in initialEntry && initialEntry.tab === "plan";
      lastWorkspacePhaseRef.current = workspacePhase;
      setArtifactOpen(result.context.phase === "brief_review" && !directPlan);
    }
    const savedChatWidth = Number(result.context.chat_width ?? defaultChatWidth);
    setChatWidth(savedChatWidth < 320 || savedChatWidth === 520 ? 400 : clampPanelWidth("chat", savedChatWidth));
    setInspectorWidth(
      clampPanelWidth("inspector", Number(result.context.inspector_width ?? 300)),
    );
    const observedSelection = canonicalSelection(result.context.workbench_selection);
    const pinnedTarget = observedSelection?.items[0];
    const pinnedId = pinnedTarget?.case_id ??
      result.candidates.find(item => item.ref === pinnedTarget?.candidate_ref)?.id ?? "";
    const savedCaseId = String(result.context.selected_case_id ?? "");
    const restoredCaseId = observedSelection?.changed_by === "agent"
      ? pinnedId || savedCaseId : savedCaseId || pinnedId;
    setSelectedCaseId(restoredCaseId);
    if (!selectionSync.pending) {
      const canonical = canonicalSelection(result.context.workbench_selection);
      if (!canonical || canonical.version >= selectionSync.version) {
        selectionSync.rebase(canonical?.version ?? 0);
        if (canonical) restoreCanonicalTargets(result);
        else {
          const normalizedTargets = legacySelectionTargets(result.context, pick("Selected cases", "已选用例")).map(item => ({
            ...item,
            label: item.target.kind === "case" && /^\d+ cases$/.test(item.label)
              ? pick(item.label, `${item.label.split(" ")[0]} 条用例`) : item.label,
          }));
          setSelectedTargets(normalizedTargets);
        }
      }
    }
    const activeJobId = String(result.context.active_job_id ?? "");
    const jobIsRunning = workspaceJobNeedsWatch(result, activeJobId);
    setCurrentJobId(jobIsRunning ? activeJobId : "");
    setBusy(jobIsRunning);
  }, [initialEntry, selectedCollectionId, selectedCollection?.lifecycle_status, setSelectedBriefVersion, setArtifactOpen, pick, restoreCanonicalTargets, selectionSync]);
  // A new epoch also invalidates an A → B → A navigation and unmount.
  useLayoutEffect(() => {
    const identity = { conversationId, selectedCollectionId, epoch: refreshNavigation.current.epoch + 1, active: true };
    refreshNavigation.current = identity;
    snapshotClock.current = createWorkspaceSnapshotClock();
    knownWorkspaceId.current = "";
    return () => { identity.active = false; watchedJobRef.current = ""; };
  }, [conversationId, selectedCollectionId]);
  const acceptSnapshot = useCallback(async (result: ConversationDto, ticket: number, clock: ReturnType<typeof createWorkspaceSnapshotClock>, isCurrent: () => boolean) => {
    if (!isCurrent() || clock !== snapshotClock.current ||
      (knownWorkspaceId.current && knownWorkspaceId.current !== result.id) ||
      !clock.accept(ticket, result)) return null;
    if ((result.collection_id ?? "") !== selectedCollectionId) {
      knownWorkspaceId.current = result.id;
      const owns = () => isCurrent() && clock.owns(ticket);
      await recoverScope(result.id, owns, () => onWorkspaceScopeChanged(result, owns));
      return null;
    }
    if (scopeRecovery.current?.conversationId === result.id) clearScopeRecovery(null);
    return result;
  }, [clearScopeRecovery, onWorkspaceScopeChanged, recoverScope, scopeRecovery, selectedCollectionId]);
  const readWorkspaceSnapshot = useCallback(async (
    load: () => Promise<ConversationDto>, stillCurrent: () => boolean = () => true,
  ) => {
    const navigation = refreshNavigation.current;
    const clock = snapshotClock.current;
    const ticket = clock.issue();
    const isCurrent = () => navigation.active && navigation === refreshNavigation.current && stillCurrent();
    if (!isCurrent()) return null;
    const result = await acceptSnapshot(await load(), ticket, clock, isCurrent);
    if (!result || !isCurrent() || !clock.owns(ticket)) return null;
    knownWorkspaceId.current = result.id;
    setWorkspace(result);
    return result;
  }, [acceptSnapshot]);
  const refreshWorkspace = useCallback(async () => {
    if (!selectedCollectionId) return null;
    const navigation = refreshNavigation.current;
    const clock = snapshotClock.current;
    const ticket = clock.issue();
    const isCurrent = () => navigation.active && refreshNavigation.current === navigation
      && navigation.conversationId === conversationId && navigation.selectedCollectionId === selectedCollectionId;
    return refreshCurrentWorkspace({
      isCurrent,
      loadWorkspace: async () => {
        const id = conversationId || knownWorkspaceId.current;
        const result = await (id ? getConversation(id) : getOrCreateWorkspace(selectedCollectionId));
        return acceptSnapshot(result, ticket, clock, isCurrent);
      },
      applyWorkspace: result => {
        if (!clock.owns(ticket)) return false;
        applyWorkspaceResult(result);
        return true;
      },
      ownsSnapshot: () => clock.owns(ticket),
      loadChangeSet: getCaseChangeSet,
      applyChangeSet: changeSet => {
        setActiveChangeSet(changeSet);
        setAcceptedFields(reviewSelections.current[changeSet.id] ?? restoreReviewSelection(changeSet));
      },
    });
  }, [acceptSnapshot, applyWorkspaceResult, conversationId, selectedCollectionId]);
  useEffect(() => {
    if (viewMode !== "files" || uploading || !hasProcessingFiles || !fileWorkspaceId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refreshFiles = async () => {
      await readWorkspaceSnapshot(() => getConversation(fileWorkspaceId), () => !cancelled).catch(() => null);
      if (cancelled) return;
      timer = setTimeout(() => { void refreshFiles(); }, 2000);
    };
    timer = setTimeout(() => { void refreshFiles(); }, 2000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [fileWorkspaceId, hasProcessingFiles, readWorkspaceSnapshot, uploading, viewMode]);
  const agentRun = useWorkbenchAgentRun(workspace?.id, async id => {
    if (workspace?.id === id) await refreshWorkspace();
  }, currentCapabilities?.agent);
  const waitAndRefresh = useCallback(
    async (jobId: string, conversationId = workspace?.id ?? "", focusPlan = true) => {
      if (!conversationId || watchedJobRef.current === jobId) return;
      const navigation = refreshNavigation.current;
      if (!navigation.active) return;
      watchedJobRef.current = jobId;
      const isCurrentJob = createJobObserverGuard(navigation, refreshNavigation, watchedJobRef, jobId);
      if (focusPlan) {
        viewTouchedRef.current = true;
        setViewMode("plan");
        setArtifactOpen(false);
        const messageId = workspace?.workflow_runs.find(run => run.job_id === jobId)?.message_id
          ?? workspace?.messages.find(message => message.role === "assistant" && message.related_job_id === jobId)?.id;
        if (messageId) setPlanMessageId(messageId);
      }
      setBusy(true);
      setCurrentJobId(jobId);
      setProgress({ name: "queued", progress: 0 });
      setLiveStages([]);
      let previewRefresh: Promise<void> | null = null;
      let lastPreviewCount = 0;
      try {
        const job = await watchGeneration(
          jobId,
          (stage) => {
            if (!isCurrentJob()) return;
            if (stage.generated_count && stage.generated_count > lastPreviewCount && !previewRefresh) {
              const count = stage.generated_count;
              previewRefresh = readWorkspaceSnapshot(() => getConversation(conversationId), isCurrentJob).then(async (result) => {
                if (!result || !isCurrentJob()) return;
                const operation = result.operation_history?.find(item => item.related_job_id === jobId);
                if (operation?.related_change_set_id && watchedJobRef.current === jobId) {
                  const preview = await getCaseChangeSet(operation.related_change_set_id);
                  if (isCurrentJob()) setActiveChangeSet(preview);
                }
                lastPreviewCount = count;
              }).catch(() => undefined).finally(() => { previewRefresh = null; });
            }
            setProgress((current) => ({
              ...stage,
              analysis_progress: stage.analysis_progress && (!current?.analysis_progress || stage.analysis_progress.completed_batches >= current.analysis_progress.completed_batches)
                ? stage.analysis_progress : current?.analysis_progress,
              planning_preview: (stage.planning_progress?.phase === current?.planning_progress?.phase && (stage.planning_progress?.completed_batches ?? 0) < (current?.planning_progress?.completed_batches ?? 0))
                ? current?.planning_preview : stage.planning_preview ?? current?.planning_preview,
              planning_progress: (stage.planning_progress?.phase === current?.planning_progress?.phase && (stage.planning_progress?.completed_batches ?? 0) < (current?.planning_progress?.completed_batches ?? 0))
                ? current?.planning_progress : stage.planning_progress ?? current?.planning_progress,
              progress: Math.max(stage.progress, current?.progress ?? 0),
              started_at: stage.started_at ?? current?.started_at,
              retry_attempt: stage.retry_attempt ?? current?.retry_attempt,
              batch_start_index: stage.batch_start_index ?? current?.batch_start_index,
              batch_count: stage.batch_count ?? current?.batch_count,
              active_batches: stage.active_batches ?? current?.active_batches,
              generated_count: stage.generated_count === undefined ? current?.generated_count : Math.max(stage.generated_count, current?.generated_count ?? 0),
              total_count: stage.total_count ?? current?.total_count,
            }));
            setLiveStages((current) => {
              const existingIndex = current.findIndex(
                (item) => item.name === stage.name,
              );
              if (existingIndex === -1) return [...current, stage];
              return current.map((item, index) =>
                index === existingIndex ? stage : item,
              );
            });
          },
          (content) => {
            if (!isCurrentJob()) return;
            setWorkspace((current) =>
              current
                ? {
                    ...current,
                    messages: current.messages.map((message) =>
                      message.role === "assistant" &&
                      message.related_job_id === jobId
                        ? { ...message, content, status: "running" }
                        : message,
                    ),
                  }
                : current,
            );
          },
        );
        await previewRefresh;
        if (!isCurrentJob()) return;
        if (job.status === "failed") {
          throw new Error(job.error_code ?? pick("Task failed. Try again later.", "任务处理失败，请稍后重试"));
        }
        await refreshWorkspace();
      } catch (caught) {
        await previewRefresh;
        if (!isCurrentJob()) return;
        await refreshWorkspace().catch(() => undefined);
        if (!isCurrentJob()) return;
        throw caught;
      } finally {
        if (isCurrentJob()) {
          watchedJobRef.current = "";
          setBusy(false);
          setCurrentJobId("");
          setProgress(null);
          setLiveStages([]);
        }
      }
    },
    [pick, readWorkspaceSnapshot, refreshWorkspace, workspace, setArtifactOpen],
  );

  const retryFailedMessage = async (messageId: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const failedWorkflow = workflowByMessageId.get(messageId);
      openReviewPlan(messageId);
      if (failedWorkflow && ["generate", "draft_brief"].includes(failedWorkflow.operation)) {
        await retryGeneration(failedWorkflow.job_id);
        await refreshWorkspace();
        await waitAndRefresh(failedWorkflow.job_id);
      } else {
        const turn = await retryConversationMessage(messageId);
        await refreshWorkspace();
        if (turn.action.job_id) await waitAndRefresh(turn.action.job_id);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Retry failed", "重试失败"));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let current = true;
    void listGenerationModels(spaceId)
      .then((result) => {
        if (!current) return;
        setCapabilities(toolCapabilities(spaceId, result));
        setModels(
          result.models.map((item) => ({ id: item.id, label: item.label, provider: item.provider, supports_images: item.supports_images })),
        );
        setModelId((current) =>
          current === "auto" || !result.models.some((model) => model.id === current)
            ? result.default_model_id
            : current,
        );
      })
      .catch(() => {
        if (!current) return;
        setCapabilities(toolCapabilities(spaceId));
        setModels([{ id: "auto", label: pick("Default model", "默认模型") }]);
      });
    return () => { current = false; };
  }, [pick, spaceId]);

  useEffect(() => {
    if (!selectedCollectionId) return;
    viewTouchedRef.current = false;
    let ignored = false;
    void refreshWorkspace()
      .then((result) => {
        if (ignored || !result) return;
        setError("");
        setNotice("");
        setThreadFeedback(undefined);
      })
      .catch((caught) => {
        if (ignored) return;
        setError(caught instanceof Error ? caught.message : pick("Failed to restore workspace", "工作区恢复失败"));
      });
    return () => {
      ignored = true;
    };
  }, [pick, refreshWorkspace, selectedCollectionId]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setSelectedTargets([]);
    });
    return () => {
      active = false;
    };
  }, [selectedCollectionId]);

  useEffect(() => {
    if (
      !workspace ||
      !activeWorkspaceJobId ||
      !workspaceJobNeedsWatch(workspace, activeWorkspaceJobId)
    ) {
      return;
    }
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      void waitAndRefresh(activeWorkspaceJobId, workspace.id, false).catch((caught) => {
        setError(caught instanceof Error ? caught.message : pick("Failed to restore task", "任务恢复失败"));
      });
    });
    return () => { active = false; };
  }, [activeWorkspaceJobId, phase, pick, waitAndRefresh, workspace]);

  useEffect(() => {
    onDirtyChange?.(candidateHasUnsavedChanges || formalDirty);
  }, [candidateHasUnsavedChanges, formalDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    // Opening the playlist composer or sending a message scrolls to the end. The resize
    // observer follows subsequent events unless the reader scrolls up.
    if (pendingMessage !== null || playlistDraftScope) {
      void scrollToBottom({ animation: "smooth" });
    }
  }, [pendingMessage, playlistDraftScope, scrollToBottom]);

  useEffect(() => {
    if (!latestMessageId) return;
    if (currentJobId) {
      if (streamScrollTimerRef.current) return;
      streamScrollTimerRef.current = setTimeout(() => {
        streamScrollTimerRef.current = null;
        void scrollToBottom({ animation: "instant", preserveScrollPosition: true });
      }, 96);
      return;
    }
    void scrollToBottom({ animation: "smooth", preserveScrollPosition: true });
  }, [currentJobId, latestMessageId, scrollToBottom]);

  useEffect(
    () => () => {
      if (streamScrollTimerRef.current) {
        clearTimeout(streamScrollTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const edit = pendingDraftEdit.current;
    if (!workspace || !edit || scopeTransition || edit.workspaceId !== workspace.id || edit.text !== prompt ||
        edit.base !== Number(workspace.context.draft_revision ?? 0) || prompt === String(workspace.context.draft_text ?? "")) {
      return;
    }
    if (promptSaveTimer.current) clearTimeout(promptSaveTimer.current);
    promptSaveTimer.current = setTimeout(() => {
      draftWrites.current = draftWrites.current.then(async () => {
        if (pendingDraftEdit.current !== edit || scopeRecovery.current || knownWorkspaceId.current !== edit.workspaceId) return;
        const navigation = refreshNavigation.current;
        const clock = snapshotClock.current;
        const ticket = clock.issue();
        const current = () => navigation.active && refreshNavigation.current === navigation;
        try {
          const saved = await updateWorkspaceState(edit.workspaceId, {
            draft_text: edit.text, draft_base_revision: edit.base, expected_collection_id: workspace.collection_id,
          });
          if (!current()) return;
          if (saved.collection_id !== workspace.collection_id) {
            await acceptSnapshot(saved, ticket, clock, current);
            return;
          }
          const revision = Number(saved.context.draft_revision ?? 0);
          const ownRevision = edit.base + 1;
          const pending = pendingDraftEdit.current;
          if (revision !== ownRevision || saved.context.draft_text !== edit.text) {
            if (pending?.workspaceId === edit.workspaceId) setError(publicErrorMessage("workspace_draft_changed"));
          } else {
            lastDraftWrite.current = { workspaceId: edit.workspaceId, from: edit.base, to: revision };
            setPromptRevision(revision);
            if (pending === edit) {
              pendingDraftEdit.current = null;
              removeLocalDraft(saved.id, edit.text, edit.base);
            } else if (pending?.workspaceId === saved.id && pending.base === edit.base) {
              pending.base = revision;
              try { sessionStorage.setItem(`casepilot.draft.v2:${saved.id}`, JSON.stringify(pending)); } catch { /* Keep the unsaved draft in memory. */ }
            }
          }
          setWorkspace(current => current?.id === saved.id && revision >= Number(current.context.draft_revision ?? 0)
            ? { ...current, context: { ...current.context, draft_text: saved.context.draft_text, draft_revision: revision } }
            : current);
        } catch (caught) {
          if (!current()) return;
          if (caught instanceof Error && caught.message === publicErrorMessage("workbench_destination_changed")) {
            await refreshWorkspace().catch(() => undefined);
          } else if (pendingDraftEdit.current === edit) {
            setError(caught instanceof Error ? caught.message : pick("Draft could not be saved", "草稿暂未保存"));
          }
        }
      });
    }, 500);
    return () => {
      if (promptSaveTimer.current) clearTimeout(promptSaveTimer.current);
    };
  }, [acceptSnapshot, pick, prompt, refreshWorkspace, scopeRecovery, scopeTransition, workspace]);

  const removeAttachment = async (documentId: string) => {
    if (!workspace || conversationRunning || uploading) return;
    setUploading(true);
    try {
      const saved = await readWorkspaceSnapshot(() => detachConversationAttachment(workspace.id, documentId));
      if (!saved) return;
      setSourceIds((current) => current.filter(id => (saved.context.knowledge_source_ids as string[] | undefined)?.includes(id)));
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to remove attachment", "附件移除失败"));
    } finally { setUploading(false); }
  };

  const handleFiles = async (files: File[]) => {
    if (uploading || conversationRunning) return;
    if (!files.length || !spaceId || !workspace) return;
    setUploading(true);
    setError("");
    const entries = files.map((file) => ({ id: nanoid(), localFile: file, name: file.name, size: file.size, percent: 0, status: "uploading" as const }));
    const ids = new Set(entries.map((entry) => entry.id));
    setAttachments((current) => [...current, ...entries]);
    const update = (values: Partial<(typeof attachments)[number]>) => setAttachments((current) => current.map((item) => ids.has(item.id) ? { ...item, ...values } : item));
    let persisted = false;
    try {
      const result = await uploadConversationAttachments(
        workspace.id,
        files,
        (percent) => update({ percent, status: percent === 100 ? "processing" : "uploading" }),
      );
      persisted = true;
      update({ percent: 100, status: "processing" });
      await readWorkspaceSnapshot(() => getConversation(workspace.id));
      await waitForKnowledgeSource(spaceId, result.source.id);
      setSourceIds((current) => [...new Set([...current, result.source.id])]);
      await readWorkspaceSnapshot(() => getConversation(workspace.id));
      setAttachments(current => current.filter(file => !ids.has(file.id)));
      setNotice(pick("Attachment saved to the current workspace", "附件已自动保存到当前工作区"));
    } catch (caught) {
      update({ status: "failed" });
      // Parsing can fail after a successful upload; refresh persisted document statuses too.
      const refreshed = await readWorkspaceSnapshot(() => getConversation(workspace.id)).catch(() => null);
      if (refreshed) {
        // The persisted card owns parsing status and recovery actions after upload.
        if (persisted) setAttachments(current => current.filter(file => !ids.has(file.id)));
      }
      setError(caught instanceof Error ? caught.message : pick("Failed to save attachment", "附件保存失败"));
    } finally {
      setUploading(false);
    }
  };

  const continueTaskQueue = useCallback(async (initial: ConversationDto | null) => {
    if (queueDispatchRef.current || scopeRecovery.current) return initial;
    queueDispatchRef.current = true;
    setQueueRunning(true);
    let attemptingId = "";
    try {
    let result = initial;
    for (let index = 0; index < 8; index += 1) {
      if (scopeRecovery.current) break;
      const next = nextWorkspaceOperation(result);
      if (!next) break;
      attemptingId = next.id;
      const turn = await resumeConversationOperation(next.id);
      setPlanMessageId(next.id);
      setViewMode("plan");
      setArtifactOpen(false);
      await refreshWorkspace();
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id);
      result = await refreshWorkspace();
    }
    return result;
    } catch (caught) {
      queueFailureRef.current = attemptingId;
      throw caught;
    } finally { queueDispatchRef.current = false; setQueueRunning(false); }
  }, [refreshWorkspace, scopeRecovery, waitAndRefresh, setArtifactOpen]);

  useEffect(() => {
    const next = nextWorkspaceOperation(workspace);
    if (conversationRunning || !next || queueDispatchRef.current || queueFailureRef.current === next.id) return;
    void continueTaskQueue(workspace).catch((caught) => setError(caught instanceof Error ? caught.message : pick("Could not continue task queue", "后续任务启动失败")));
  }, [conversationRunning, workspace, continueTaskQueue, pick]);

  const persistReviewDecisions = (operationId: string, decisions: TaskReviewDecisions) => {
    setWorkspace((current) => current ? { ...current, operation_history: current.operation_history?.map((operation) => operation.id === operationId ? { ...operation, result: { ...operation.result, review_decisions: decisions } } : operation) } : current);
    reviewSaveQueueRef.current = reviewSaveQueueRef.current.catch(() => undefined)
      .then(() => saveTaskReview(operationId, decisions))
      .catch((caught) => setError(caught instanceof Error ? caught.message : pick("Could not save review choices", "审阅选择保存失败")));
  };

  const runFollowup = async (action: "generate" | "rewrite" | "merge", findings: CaseReviewFinding[], keepIds?: string[]) => {
    if (!workspace || conversationRunning || !selectedTask) return;
    const refs = new Set(findings.flatMap((item) => item.case_refs));
    const selectedIds = keepIds ?? cases.filter((item) => refs.has(item.id)).map((item) => item.id);
    const intent: ConversationIntent = action === "generate" ? "CASE_GENERATE" : "CASE_MODIFY";
    const instruction = action === "generate"
      ? pick("Generate additional candidate cases for the selected gaps; use verified requirements and flag assumptions.", "为选中的覆盖缺口生成补充候选用例，依据已验证需求并标注待核实假设。")
      : action === "merge"
        ? pick("Merge all unique checks into the selected kept case. Prepare a rewrite for review; preserve every distinct scenario.", "将分组中所有独有验证点合并到选中的保留用例，生成改写审阅方案，保留各自独立场景。")
        : pick("Prepare case rewrites for the selected findings, with clear steps and verifiable expectations.", "针对选中的质量问题生成用例改写方案，明确操作步骤和可验证的预期结果。");
    const content = `${instruction}\n\n${findings.map((finding, index) => [
      `${index + 1}. ${finding.title}`,
      `${pick("Evidence", "依据")}：${finding.evidence}`,
      `${pick("Recommendation", "建议")}：${finding.recommendation}`,
      ...(finding.unique_coverage?.length ? [`${pick("Unique checks", "独有验证点")}：${finding.unique_coverage.join("；")}`] : []),
    ].join("\n")).join("\n\n")}`;
    if (content.length > 8000) { setError(pick("Select fewer findings and process them in batches.", "所选发现内容较多，请分批处理。")); return; }
    setBusy(true);
    setError("");
    setPlanMessageId("");
    try {
      const targets: ConversationTarget[] = selectedIds.length ? Array.from({ length: Math.ceil(selectedIds.length / 100) }, (_, index) => ({ kind: "case" as const, case_ids: selectedIds.slice(index * 100, (index + 1) * 100) }))
        : selectedTask.operation ? [{ kind: "previous_result", source_operation_id: selectedTask.operation.id }] : [];
      if (!await submitTargetSelection({ id: workspace.id, targets })) return;
      const turn = await sendConversationMessage(workspace.id, {
        enabledToolNames,
        content,
        modelId: effectiveModelId, scope: "current", intentOverride: intent,
        selectionVersion: selectionSync.version,
        sourceOperationId: selectedTask.operation?.id,
        targets,
      });
      await refreshWorkspace();
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id);
      await continueTaskQueue(await refreshWorkspace());
    } catch (caught) { setError(caught instanceof Error ? caught.message : pick("Could not start follow-up task", "后续任务启动失败")); }
    finally { setBusy(false); }
  };

  const editingCandidate = candidateDraft &&
    (candidateHasUnsavedChanges || candidateDraft.id === editingCandidateId);
  const activeListCaseId = editingCaseId ?? editedCandidate?.id ?? (inspectorCollapsed ? selectedCaseId : selectedCase?.id);
  const activeListIndex = filteredCases.findIndex(item => item.id === activeListCaseId);
  const caseListRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const nextEdit = viewMode === "list" && activeListIndex >= 0
    ? filteredCases.slice(activeListIndex + 1).find(row => draftsById.has(row.id) === Boolean(selectedDraft))
    : undefined;
  const selectCaseRow = (testCase: TestCaseDto, edit: boolean, keyboard = false, keepMapFocus = false) => {
    const candidate = draftsById.get(testCase.id)?.candidate;
    switchCaseScope(!!candidate);
    if (!keepMapFocus) setInspectorHidden(false);
    setSelectedCaseId(testCase.id);
    setEditingCandidateId(edit && candidate ? candidate.id : "");
    setEditedCandidate(null);
    setEditingCase(edit && !candidate ? testCase : null);
    setFormalDirty(false);
    setCandidateSaveMessage("");
    onSelectCase(testCase.id);
    if (workspace) {
      viewSaveRef.current = viewSaveRef.current.then(() => updateWorkspaceState(workspace.id, {
        selected_case_id: testCase.id, expected_collection_id: workspace.collection_id,
      })).catch(() => undefined);
    }
    if (keepMapFocus) return;
    requestAnimationFrame(() => {
      const row = caseListRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
      const inspector = inspectorRef.current;
      inspector?.scrollTo({ top: 0 });
      // Opening the inspector can reflow the toolbar above the selected row.
      if (row?.getClientRects().length) {
        if (keyboard) row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      if (!keyboard && !edit) {
        inspector?.focus({ preventScroll: true });
      }
    });
  };

  const openListCase = (testCase: TestCaseDto, keyboard = false, edit = false, keepMapFocus = false) => {
    if (candidateSaving || savingInWorkspace) return false;
    if (editingCaseId === testCase.id || editedCandidate?.id === testCase.id) {
      if (!keepMapFocus) setInspectorHidden(false);
      return true;
    }
    if (editedCandidate || (editingCase && formalDirty)) {
      if (keyboard || keepMapFocus) {
        setCandidateSaveMessage(pick("Save your changes before switching cases.", "请先保存候选修改，再切换用例。"));
        setInspectorHidden(false);
        return false;
      }
      if (!window.confirm(pick("Discard unsaved changes?", "放弃当前用例未保存的修改？"))) return false;
    }
    selectCaseRow(testCase, edit, keyboard, keepMapFocus);
    return true;
  };

  const locateWorkspaceCase = (id: string, edit = false) => {
    const item = conversationCases.find(row => row.id === id);
    if (!item || !openListCase(item, false, edit)) return;
    setCaseSearch(emptyCaseSearch);
    setArtifactOpen(false);
    viewTouchedRef.current = true;
    setViewMode("list");
    persistActiveView("list");
  };
  const moveListCase = (direction: -1 | 1) => {
    const next = adjacentIndex(filteredCases.length, activeListIndex, direction);
    if (filteredCases[next] && (next !== activeListIndex || inspectorCollapsed)) openListCase(filteredCases[next], true);
  };
  useCaseNavigation(viewMode === "list" && !loading && !artifactOpen && !editingCaseId && !polishOpen &&
    !candidateSaving && filteredCases.length > 0, (direction, target) => {
    if (target.closest(".case-navigation")) return false;
    if (target !== document.body && !target.closest(".principle-case-area, .principle-inspector")) return false;
    if (!caseListRef.current?.getClientRects().length && !inspectorRef.current?.getClientRects().length) return false;
    moveListCase(direction);
    return true;
  });

  const polishCase = async (content: string) => {
    if (!workspace || !selectedCase || conversationRunning || candidateSaving) return;
    const target = caseTarget(selectedCase);
    setBusy(true);
    setError("");
    try {
      if (candidateDraft && candidateHasUnsavedChanges) {
        await persistCandidate(candidateDraft);
      }
      if (!await submitTargetSelection({ id: workspace.id, targets: [target] })) return;
      const turn = await sendConversationMessage(workspace.id, {
        enabledToolNames,
        content, modelId: effectiveModelId, scope: "current", intentOverride: "CASE_MODIFY", targetScope: "selected", selectionVersion: selectionSync.version,
        targets: [target], knowledgeSourceIds: sourceIds, documentIds: pendingDocumentIds, useSpaceKnowledge,
      });
      setPolishOpen(false);
      openReviewPlan(turn.operation_plan?.current_operation_id ?? turn.operation_plan?.operations[0]?.id);
      await refreshWorkspace();
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id);
      await refreshWorkspace();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Could not generate suggestions", "生成建议失败"));
      throw caught;
    } finally { setBusy(false); }
  };

  const discardTask = async (task: WorkspaceTask) => {
    if (!task.operation || conversationRunning) return;
    setBusy(true);
    setError("");
    try { await onCancelOperation(task.operation.id); await refreshWorkspace(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : pick("Could not discard proposal", "放弃方案失败")); }
    finally { setBusy(false); }
  };

  const resumeTask = async (task: WorkspaceTask) => {
    if (!task.operation || conversationRunning) return;
    if (task.status === "awaiting_target") {
      setResumeTaskId(task.operation.id);
      promptRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (task.status === "failed" && task.workflow && ["generate", "draft_brief"].includes(task.workflow.operation)) {
        await retryGeneration(task.workflow.job_id);
        await refreshWorkspace();
        await waitAndRefresh(task.workflow.job_id);
      } else {
        const turn = await resumeConversationOperation(task.operation.id);
        await refreshWorkspace();
        if (turn.action.job_id) await waitAndRefresh(turn.action.job_id);
      }
      await continueTaskQueue(await refreshWorkspace());
    } catch (caught) { setError(caught instanceof Error ? caught.message : pick("Task retry failed", "任务重试失败")); }
    finally { setBusy(false); }
  };

  const pendingFiles = (workspace?.context.pending_attachments ?? []) as ConversationAttachment[];
  const activeAttachments = useMemo(
    () => activeConversationAttachments(workspace),
    [workspace],
  );
  const hasImages = pendingFiles.some(isImageAttachment) || activeAttachments.some(isImageAttachment) || attachments.some(isImageAttachment);
  const filesOnly = !effectivePendingOperationId && !prompt.trim() && pendingDocumentIds.length > 0;
  const waitingForFiles = pendingFiles.some(file => file.status !== "ready");
  const imageBlocked = hasImages && !models.find(model => model.id === effectiveModelId)?.supports_images;

  const project = useConversationProject({
    spaceId, conversation: workspace, projects: currentCapabilities?.projects, prompt,
    collectionName: selectedCollection?.name,
    disabled: conversationRunning || !workspace || !!effectivePendingOperationId,
  });
  const editionScope = {
    expected_collection_id: selectedCollectionId,
    expected_project_id: (workspace?.context.internal_project as { id?: string } | undefined)?.id ?? null,
  };
  const savedPack = workspace?.context.context_pack as ContextPack | undefined;
  // New files invalidate the source binding even while the model is awaiting an answer.
  // A different project also invalidates the goal, including any previous rebuild input.
  const pack: ContextPack | undefined = project.changed && savedPack
    ? { version: savedPack.version, updated_at: savedPack.updated_at, mode: savedPack.mode, status: "stale",
      goal: "", rounds: 0, answers: [], sources: [], pins: [], lookups: [] }
    : pendingFiles.length && savedPack && ["ready", "waiting", "blocked"].includes(savedPack.status)
    ? { ...savedPack, status: "stale", review: undefined } : savedPack;
  const contextEnabled = codexEnabled && workspace?.context.context_build_enabled === true;
  const [contextChoice, setContextChoice] = useState<{ scope: string; mode: ContextMode }>();
  const contextScope = `${workspace?.id}:${selectedCollectionId}`;
  // The workflow panel remounts on tool receipts. Keep the choice with this conversation.
  const [draftCount, setDraftCount] = useState<{ scope: string; count: number }>();
  const requestedCaseCount = draftCount?.scope === contextScope ? draftCount.count : undefined;
  const excelCount = [...activeAttachments, ...pendingFiles].filter(file =>
    file.status === "ready" && /\.xlsx?$/i.test(file.name)).length;
  const contextMode = contextChoice?.scope === contextScope ? contextChoice.mode : pack?.mode ?? "requirement";
  const currentPack = pack?.mode === contextMode ? pack : undefined;
  const [depthChoice, setDepthChoice] = useState<{scope: string; value: ContextDepth}>();
  const depthScope = contextScope + ":" + (pack?.version ?? 0);
  const contextDepth = depthChoice?.scope === depthScope ? depthChoice.value : pack?.depth ?? "standard";
  const changeDepth = (value: ContextDepth) => setDepthChoice({ scope: depthScope, value });
  const depthChanged = !!currentPack && currentPack.status !== "stale" && contextDepth !== (currentPack.depth ?? "standard");
  const readyMode = contextEnabled && pack?.status === "ready" ? pack.mode : undefined;
  const contextReady = readyMode === contextMode && currentPack?.status === "ready";
  const contextUsed = currentPack?.status === "ready" && workspace?.messages.some(message =>
    (message.metadata.codex_work as {context_pack_version?: number} | undefined)?.context_pack_version === currentPack.version);
  const contextWaiting = contextEnabled && (currentPack?.status === "waiting" || currentPack?.status === "blocked");
  const correcting = contextReady && !currentPack?.published && currentPack.rounds < 15 && !!prompt.trim();
  const canStartContext = !depthChanged && (contextMode !== "excel" || excelCount > 0) &&
    (contextMode !== "assets" || selectedIds.size > 0) &&
    !(contextEnabled && currentPack?.status === "limited") &&
    (contextReady || !!prompt.trim() || (!contextWaiting && (contextMode !== "requirement" ||
      pendingFiles.length + activeAttachments.length > 0)));
  const contextBusy = dictating || conversationRunning || candidateSaving || uploading;
  const [savingContext, setSavingContext] = useState(false);
  const workflowDisabled = contextBusy || savingContext || selectionPending || imageBlocked || waitingForFiles;

  const toggleContext = async () => {
    if (!workspace || savingContext || conversationRunning) return;
    setSavingContext(true);
    try {
      const updated = await readWorkspaceSnapshot(() => updateWorkspaceState(workspace.id, {
        context_build_enabled: !contextEnabled, expected_collection_id: workspace.collection_id,
      }));
      if (updated?.context.context_build_enabled && viewMode !== "context") {
        openContext();
        focusComposer();
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally { setSavingContext(false); }
  };
  const reportThreadError = async (failure: CodexThreadError) => {
    if (!workspace || knownWorkspaceId.current !== workspace.id || scopeRecovery.current) return;
    if (failure.code === "codex_thread_busy" || failure.code === "codex_thread_compaction_failed") {
      const message = failure.code === "codex_thread_busy"
        ? "The shared Thread is busy. Try again shortly."
        : "Could not compact the shared Thread. Try again shortly.";
      setThreadFeedback({ error: true, text: pick(message, failure.message) });
      return;
    }
    // Read only the new snapshot. Never replay a draft into another member's new Thread.
    const navigation = refreshNavigation.current;
    const updated = await readWorkspaceSnapshot(() => getConversation(workspace.id)).catch(() => null);
    if (!navigation.active || scopeRecovery.current) return;
    if (failure.code === "codex_thread_missing" || failure.code === "codex_thread_incompatible") {
      const message = failure.code === "codex_thread_missing"
        ? "The shared Thread is unavailable. Start a new Thread."
        : "The shared Thread is incompatible with this workspace. Start a new Thread.";
      setThreadFeedback({ error: true, text: pick(message, failure.message) });
      return;
    }
    const latest = sharedThread(updated, selectedCollectionId, codexEnabled);
    setThreadFeedback({ error: true, text: latest
      ? pick(`Shared Thread changed to #${latest.version + 1}. Review your draft before retrying.`,
          `共享 Thread 已更新为 #${latest.version + 1}，请核对草稿后重试。`)
      : pick("The shared Thread changed. Reload before retrying.", "共享 Thread 已更新，请刷新页面后重试。") });
  };
  const workflowAction = async (operation: () => Promise<void>) => {
    if (!workspace || workspace.collection_id !== selectedCollectionId || conversationRunning ||
        scopeRecovery.current || reviewActionLock.current || candidateSaving) return;
    if (candidateHasUnsavedChanges) {
      setError(pick("Save the edited draft before continuing.", "请先保存正在编辑的候选。"));
      return;
    }
    reviewActionLock.current = true;
    setError("");
    setBusy(true);
    try {
      await ensureTargetSelectionSaved();
      if (!scopeRecovery.current && knownWorkspaceId.current === workspace.id) await operation();
    } catch (caught) {
      if (caught instanceof CodexThreadError) await reportThreadError(caught);
      else setError(caught instanceof Error ? caught.message : pick("Action failed", "操作失败"));
    } finally {
      reviewActionLock.current = false;
      setBusy(false);
    }
  };

  const manageThread = (action: CodexThreadAction) => workflowAction(async () => {
    if (!workspace || !codexThread || (action === "compact" && !codexThread.active)) return;
    const navigation = refreshNavigation.current;
    setThreadFeedback(undefined);
    try {
      const updated = await readWorkspaceSnapshot(() =>
        changeCodexThread(workspace.id, selectedCollectionId, codexThread.version, action));
      if (!navigation.active || scopeRecovery.current) return;
      const current = sharedThread(updated, selectedCollectionId, codexEnabled);
      if (!current || (action === "reset" ? current.version <= codexThread.version
        : current.version !== codexThread.version || !current.active)) {
        throw new CodexThreadError("codex_thread_version_conflict");
      }
      setThreadFeedback({ error: false, text: action === "compact"
        ? pick("Shared Thread compacted.", "共享 Thread 已压缩。")
        : pick(`Switched to Thread #${current.version + 1}. Recent context will be restored with your next chat message.`,
            `已切换到 Thread #${current.version + 1}。下次对话将恢复近期上下文。`) });
    } catch (caught) {
      if (!navigation.active) return;
      if (caught instanceof CodexThreadError) throw caught;
      setThreadFeedback({ error: true, text: pick(
        "Could not confirm the change. Reload to check the Thread.", "未能确认操作结果，请刷新页面查看 Thread 状态。",
      ) });
    }
  });

  const previewWarning = !previewPlan ? ""
    : previewPlan.selection_version !== (acknowledgedSelection?.version ?? 0) || acknowledgedSelection?.items.length
    ? pick("Selection changed. Request a new plan in chat.", "选择范围已变化，请在对话中重新规划测试点。")
    : workspace?.context.internal_project || project.changed
    ? pick("The project changed. Review the project requirements first.", "项目已变化，请先核对项目需求。")
    : workspace?.context.context_build_enabled
    ? pick("Turn off context preparation to use this chat preview.", "如需沿用对话草案，请先关闭「先梳理需求」。") : "";
  const previewDisabled = contextBusy || savingContext || selectionPending || candidateHasUnsavedChanges;
  const confirmPreviewPoints = (pointNumbers?: number[]) => workflowAction(async () => {
    if (!workspace || !previewPlan || previewDisabled || previewWarning ||
        selectionSync.acknowledgedVersion() !== previewPlan.selection_version) return;
    const navigationAtSend = panelNavigation.current;
    const result = await readWorkspaceSnapshot(() => confirmChatPreview(
      workspace.id, previewPlan.message_id, selectedCollectionId, previewPlan.selection_version, pointNumbers,
    ));
    if (!result || panelNavigation.current !== navigationAtSend) return;
    const receipt = result.messages.find(message => message.metadata.preview_message_id === previewPlan.message_id);
    if (!receipt) throw new Error(pick("Drafts unavailable. Refresh the workspace.", "无法读取生成结果，请刷新工作区。"));
    setCaseSearch(emptyCaseSearch);
    setInspectorHidden(true);
    setEditingCandidateId("");
    navigateToReview(receipt.id);
  });

  const clearSentDraft = async (
    id: string, revision: number, presentation: Parameters<typeof updateWorkspaceState>[1],
    isCurrent: () => boolean,
  ) => {
    const saved = await readWorkspaceSnapshot(async () => {
      try {
        return await updateWorkspaceState(id, {
          ...presentation, draft_text: "", draft_base_revision: revision,
        });
      } catch (error) {
        if (!(error instanceof Error) || !["workspace_draft_changed", "workbench_destination_changed"]
          .some(code => error.message === publicErrorMessage(code)) || !isCurrent()) throw error;
        return getConversation(id);
      }
    }, isCurrent);
    if (saved && isCurrent() && !pendingDraftEdit.current) {
      // A conflict leaves the other tab's newer draft intact. Show it after sending ours.
      setPromptRevision(Number(saved.context.draft_revision ?? 0));
      setPrompt(String(saved.context.draft_text ?? ""));
    }
    return saved;
  };

  const runShortcut = (workbenchAction: WorkbenchAction, content: string, contextOptions?: ContextOptions) => workflowAction(async () => {
    if (!workspace || imageBlocked) return;
    const navigationAtSend = panelNavigation.current;
    const observer = agentRun.createObserver();
    // A shortcut consumes the composer just like Enter. Cancel its pending
    // debounce and wait for any in-flight save before taking the base revision.
    const submitted = pendingDraftEdit.current;
    const consumesDraft = !!prompt.trim();
    if (consumesDraft) pendingDraftEdit.current = null;
    await draftWrites.current;
    const base = promptRevision;
    const saved = lastDraftWrite.current;
    const revision = saved?.workspaceId === workspace.id && saved.from === base ? saved.to : base;
    if (observer.isCurrent?.() === false || scopeRecovery.current) return;
    setPendingMessage(content);
    setThreadFeedback(undefined);
    const turn = await sendConversationMessage(workspace.id, {
      enabledToolNames,
      codexThreadVersion: codexThread?.version,
      internalProjectId: project.choice,
      directGeneration: directGeneration && !contextOptions?.redesign &&
        ["generate", "reference", "reference_excel", "fill_gaps"].includes(workbenchAction),
      content, workbenchAction, requestedCaseCount, modelId: effectiveModelId, scope: "current",
      contextOptions: contextOptions?.contextPackVersion === undefined
        ? contextOptions : { ...contextOptions, contextScope: editionScope },
      coverageReportId: workbenchAction === "fill_gaps" ? flow?.coverage?.id : undefined,
      knowledgeSourceIds: sourceIds, documentIds: pendingDocumentIds, useSpaceKnowledge,
      selectionVersion: selectionSync.version,
    }, observer).catch(error => {
      if (consumesDraft && knownWorkspaceId.current === workspace.id && !pendingDraftEdit.current) {
        pendingDraftEdit.current = submitted && { ...submitted, base: revision };
      }
      throw error;
    }).finally(() => {
      if (knownWorkspaceId.current === workspace.id) setPendingMessage(null);
    });
    if (consumesDraft) acknowledgeDraft(workspace, prompt, base, revision, observer.isCurrent?.() !== false);
    if (observer.isCurrent?.() === false || scopeRecovery.current) return;
    if (requestedCaseCount && generationMode(workbenchAction) &&
        turn.action.type === "generation" && turn.action.status === "awaiting_review") {
      setDraftCount(undefined);
    }
    snapshotClock.current.invalidatePending();
    if (consumesDraft && !pendingDraftEdit.current) {
      setPrompt("");
      if (!await clearSentDraft(workspace.id, revision, { expected_collection_id: workspace.collection_id },
        () => observer.isCurrent?.() !== false)) return;
    }
    await refreshWorkspace();
    if (observer.isCurrent?.() === false) return;
    if (panelNavigation.current !== navigationAtSend) return;
    const destination = workspaceDestination(turn);
    if (turn.assistant_message?.status === "failed" || turn.action.status === "failed") return;
    if (turn.action.type === "test_design") {
      setDraftCount(undefined);
      openDesign();
    } else if (destination?.view === "context") {
      openContext();
      if (turn.action.status === "waiting") focusComposer();
    } else if (destination?.view === "plan") {
      if (turn.action.type === "generation") {
        setCaseSearch(emptyCaseSearch);
        setInspectorHidden(true);
        setEditingCandidateId("");
      }
      if (!destination.id) setPlanMessageId("");
      navigateToReview(destination.id);
    }
  });

  const redesignPoint = (id: string) => {
    const matches = latestDesign?.points.filter(p => p.id.toLowerCase() === id.toLowerCase()) ?? [];
    if (!latestDesign || latestDesign.origin === "native" || matches.length !== 1) {
      setError(pick("Check the point ID in the latest test design before redesigning.",
        "请在最新测试设计中核对测试点编号，再重新设计。"));
      return;
    }
    if (contextEnabled && (!contextReady || contextMode !== "requirement")) {
      openContext();
      setError(pick("Finish the requirements context before redesigning this point.",
        "请先完成需求梳理，再重新设计此测试点。"));
      return;
    }
    const [point] = matches;
    const instruction = [pick("Redesign only this point", "只重新设计这个测试点"), point.id,
      point.module, point.objective, point.trigger, point.expected, prompt.trim()].filter(Boolean).join(" · ");
    return runShortcut("generate", instruction, {
      redesign: { version: latestDesign.version, point_id: point.id },
      ...(contextEnabled ? { contextPackVersion: pack?.version, contextMode } : {}),
    });
  };

  const runContext = (restart = false, mode = contextMode, confirmPartial = false) => {
    if (contextBusy || waitingForFiles || savingContext || imageBlocked) return;
    const sameMode = pack?.mode === mode;
    const waiting = sameMode && (pack.status === "waiting" || pack.status === "blocked");
    const finishEarly = contextEnabled && confirmPartial && !restart && sameMode &&
      pack.status === "waiting" && !!pack.review?.verified_rule_ids?.length && !prompt.trim() && !depthChanged;
    if (contextEnabled && waiting && !restart && !prompt.trim() && !finishEarly) {
      openContext();
      focusComposer();
      return;
    }
    if (!restart && mode === contextMode && !canStartContext && !finishEarly) return;
    const update = !restart && sameMode && correcting;
    const building = contextEnabled && !finishEarly && (readyMode !== mode || restart || update);
    if (!building && pack?.partial && !confirmPartial) {
      openContext();
      return;
    }
    const original = restart && sameMode && pack.goal
      ? [pack.goal, ...pack.answers.map(row => row.answer)].join("\n") : "";
    // A restart clears the server's previous goal and answers. A depth change
    // keeps them with this draft. For stale files only replay server-approved input.
    const previous = contextEnabled && pendingFiles.length && sameMode
      ? pack.rebuild_input : depthChanged ? original : "";
    const supplemental = [previous, prompt.trim()].filter(Boolean).join("\n");
    const instruction = finishEarly ? directGeneration
      ? pick("Draft cases for the confirmed scope only.", "仅按已明确范围生成候选。") : pick("Design confirmed scope only.", "仅设计已明确范围。") :
      supplemental || original || (readyMode === mode
      ? directGeneration ? pick("Draft cases from these requirements.", "确认需求并生成候选。")
        : pick("Generate test points from these requirements.", "确认需求并生成测试点。")
      : mode === "requirement" ? pick("Use the attached requirements.", "依据所附需求生成待审用例。")
      : mode === "excel" ? pick("Draft cases from the Excel examples.", "参考 Excel 生成新用例。")
      : pick("Draft cases from selected examples.", "参考选中用例生成新用例。"));
    const action = building ? "build_context" : mode === "excel" ? "reference_excel"
      : mode === "assets" ? "reference" : "generate";
    showConversation();
    return runShortcut(action, instruction, contextEnabled ? {
      contextPackVersion: pack?.version ?? 0, contextMode: mode, contextDepth,
      contextConfirmPartial: finishEarly || !building && pack?.partial && confirmPartial || undefined,
      contextRestart: building && (restart || (!waiting && !update)),
    } : undefined);
  };

  const runWorkflowAction = (action: WorkbenchAction, content: string) => {
    if (action === "fill_gaps" && project.changed) {
      setError(publicErrorMessage("coverage_scope_changed"));
      return;
    }
    const mode = generationMode(action);
    if (!contextEnabled || !mode) return runShortcut(action, content);
    setContextChoice({ scope: contextScope, mode });
    const continuing = pack?.mode === mode && (pack.status === "waiting" || pack.status === "blocked");
    return runContext(!continuing && !(correcting && mode === contextMode) && !!prompt.trim(), mode);
  };

  const selectPins = (pins: {ref: string; version: string}[], compose = false) =>
    workflowAction(async () => {
      if (!workspace) return;
      const result = await submitTargetSelection({
        id: workspace.id,
        sources: pins.map(({ ref, version }) => ({ ref, version })),
      }).finally(refreshWorkspace);
      if (!result) return;
      const selection = canonicalSelection(result.context.workbench_selection);
      const rows = workbenchPlaylistCases(selection, selectedCollectionId, cases);
      if (!compose) {
        focusComposer();
        return;
      }
      openCaseView("list", false);
      if (rows.length !== pins.length) throw new Error(pick("Reload the case list.", "请刷新用例列表后重试。"));
      setPlaylistDraftScope(JSON.stringify([workspace.id, workspace.collection_id,
        selection?.version, rows.map(row => row.current_revision_id)]));
    });

  const reviewSelectedCases = async () => {
    if (!workspace || !selectedCollection || workspace.collection_id !== selectedCollection.id ||
      !playlistCases.length || scopeRecovery.current || conversationRunning || reviewActionLock.current) return;
    const captured = playlistScope;
    const observer = agentRun.createObserver();
    reviewActionLock.current = true;
    setBusy(true);
    setError("");
    try {
      await ensureTargetSelectionSaved();
      if (observer.isCurrent?.() === false || scopeRecovery.current || latestPlaylistScope.current !== captured) return;
      const turn = await sendConversationMessage(workspace.id, {
        enabledToolNames,
        content: pick("Review the selected cases for executable steps and verifiable expected results.",
          "审阅所选用例的步骤可执行性与预期结果可验证性。"),
        modelId: effectiveModelId, scope: "current", intentOverride: "CASE_REVIEW", targetScope: "selected",
        targetCaseIds: playlistCases.map(row => row.id), selectionVersion: selectionSync.version,
        useSpaceKnowledge: false, inheritAttachments: false,
      }, observer);
      if (observer.isCurrent?.() === false || scopeRecovery.current) return;
      const operation = turn.operation_plan?.operations.find(item => item.intent === "CASE_REVIEW");
      await refreshWorkspace();
      if (observer.isCurrent?.() === false || scopeRecovery.current) return;
      navigateToReview(operation?.id ?? turn.assistant_message?.id);
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id);
    } catch (caught) {
      if (observer.isCurrent?.() !== false) {
        setError(caught instanceof Error ? caught.message : pick("Could not start review", "无法开始审阅"));
        await refreshWorkspace().catch(() => undefined);
      }
    } finally {
      reviewActionLock.current = false;
      setBusy(false);
    }
  };

  // Opening Context explicitly starts its generation flow. In a case view, Enter
  // must still be able to revise existing cases while Context Build is enabled.
  const inContextMode = contextEnabled && (viewMode === "context" || !conversationCases.length) &&
    !(contextReady && contextUsed) && !effectivePendingOperationId && !filesOnly;
  const tools = composerTools(currentCapabilities, toolPreferences.forConversation(workspace?.id), {
    contextOnly: inContextMode,
    collection: !!workspace?.collection_id && workspace.collection_id === selectedCollectionId,
    selectionReady: !selectionPending && !!acknowledgedSelection?.items.length &&
      acknowledgedSelection.items.every(item => item.kind === "asset"),
  });
  const { useSpaceKnowledge, enabledToolNames } = tools;
  const sendDisabled = dictating || !workspace || selectionPending || candidateSaving || uploading || conversationRunning || waitingForFiles || savingContext ||
    (inContextMode ? !canStartContext || imageBlocked :
    (filesOnly ? imageBlocked && !codexEnabled : imageBlocked || (!prompt.trim() && !(effectivePendingOperationId && selectedTargets.length))));

  const submitMessage = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspace || scopeRecovery.current || sendDisabled || reviewActionLock.current) return;
    if (candidateHasUnsavedChanges) {
      setError(pick("Save the edited draft before continuing.", "请先保存正在编辑的候选。"));
      return;
    }
    // A standalone point command uses the same versioned action as the design panel.
    // Questions, multi-target requests and case edits stay with the conversation agent.
    const pointCommand = /^(?:请\s*)?(?:重新设计(?:测试点)?|redesign(?:\s+test\s+point)?)\s*(TP-[\w-]{1,64})[。.!！]?$/i.exec(prompt.trim());
    if (pointCommand && codexEnabled && !effectivePendingOperationId && !contextWaiting) {
      await redesignPoint(pointCommand[1]);
      return;
    }
    if (inContextMode) {
      await runContext();
      return;
    }
    if (filesOnly) {
      await workflowAction(async () => {
        await sendConversationFiles(workspace.id, pendingFiles, imageBlocked);
        await refreshWorkspace();
      });
      return;
    }
    const navigationAtSend = panelNavigation.current;
    const requestObserver = agentRun.createObserver();
    const content = prompt.trim();
    // Explicit UI selections are context; the server model resolves the request.
    const structuredTargets = selectedTargets.map((item) => item.target);
    const refinementSourceId = refineSourceId;
    let consumedDraftRevision = promptRevision;
    let messageAccepted = false;
    let resolvedCaseId = selectedCaseId;
    let resolvedSelections = selectedTargets;
    setBusy(true);
    setThreadFeedback(undefined);
    setPendingMessage(content);
    setRunningSeconds(0);
    setCurrentJobId("");
    setProgress(null);
    pendingDraftEdit.current = null;
    setPrompt("");
    setError("");
    setNotice("");
    try {
      await Promise.all([ensureTargetSelectionSaved(), draftWrites.current, viewSaveRef.current]);
      const completedSave = lastDraftWrite.current;
      if (completedSave?.workspaceId === workspace.id && completedSave.from === consumedDraftRevision) {
        consumedDraftRevision = completedSave.to;
      }
      if (requestObserver.isCurrent?.() === false || scopeRecovery.current) return;
      const turn = effectivePendingOperationId
        ? await resumeConversationOperation(effectivePendingOperationId, {
            documentIds: pendingDocumentIds,
            knowledgeSourceIds: sourceIds,
            targets: structuredTargets,
            content: content || undefined,
          })
        : await sendConversationMessage(workspace.id, {
            enabledToolNames,
            codexThreadVersion: codexThread?.version,
            directGeneration,
            preferExistingAssets: currentCapabilities?.agent && toolPreferences.reuse.enabled,
            internalProjectId: project.choice,
            content,
            modelId: effectiveModelId,
            scope: "current",
            knowledgeSourceIds: sourceIds,
            documentIds: pendingDocumentIds,
            useSpaceKnowledge,
            sourceOperationId: refinementSourceId || undefined,
            selectionVersion: selectionSync.version,
            targets: structuredTargets,
          }, requestObserver);
      acknowledgeDraft(workspace, prompt, promptRevision, consumedDraftRevision, requestObserver.isCurrent?.() !== false);
      if (requestObserver.isCurrent?.() === false) return;
      messageAccepted = true;
      const switchLabel = threadSwitchLabel(turn.user_message.metadata.codex_thread_switch, pick);
      if (switchLabel) setThreadFeedback({ error: false, text: switchLabel });
      snapshotClock.current.invalidatePending();
      // Replace the optimistic echo with the server's messages before any
      // follow-up requests, so slow state saves do not hide the accepted turn.
      setWorkspace((current) => {
        if (!current || current.id !== turn.conversation_id) return current;
        const incoming = [turn.user_message, ...(turn.assistant_message ? [turn.assistant_message] : [])];
        const ids = new Set(incoming.map((message) => message.id));
        return { ...current, messages: [...current.messages.filter((message) => !ids.has(message.id)), ...incoming] };
      });
      setPendingMessage(null);
      setRefineSourceId("");
      // A rewrite arrives as a generation receipt even when its intent is KNOWLEDGE_QA.
      // Reuse the current review (and its filters) only for the same live batch.
      const response = turn.assistant_message;
      const destination = panelNavigation.current === navigationAtSend ? workspaceDestination(turn) : undefined;
      const revisedIds = draftRevisionIds(response?.metadata.codex_work);
      const revised = candidates.filter(item => revisedIds.includes(item.id));
      const revisedCase = revised.find(item => item.id === selectedCaseId) ?? revised.at(0);
      const keepReview = viewMode === "plan" && workspaceTab === "review" && showCandidatePane && !resultReadOnly &&
        revised.every(item => batch.some(row => row.id === item.id));
      const nextView = revisedCase ? (keepReview || viewMode === "map" ? viewMode : "list") : destination?.view;
      if (turn.action.type === "test_design" && panelNavigation.current === navigationAtSend) {
        openDesign();
      } else if (destination && nextView) {
        showWorkspace();
        viewTouchedRef.current = true;
        if (revisedCase) {
          switchCaseScope(true);
          resolvedCaseId = revisedCase.id;
          setSelectedCaseId(resolvedCaseId);
          setMapFocusVersion(version => version + 1);
          onSelectCase(resolvedCaseId);
          if (nextView === "list") {
            if (!filteredCases.some(row => row.id === resolvedCaseId)) setCaseSearch(emptyCaseSearch);
            setInspectorHidden(false);
          }
        } else if (destination.view === "plan") {
          setPlanMessageId(destination.id);
        }
        setViewMode(nextView);
        if (turn.action.type === "generation" && !revisedCase) {
          setCaseSearch(emptyCaseSearch);
          setInspectorHidden(true);
          setEditingCandidateId("");
        }
        setArtifactOpen(false);
      }
      if (turn.action.type === "module_created") await onCasesChanged();
      const resolvedOperation = turn.operation_plan?.operations.find((item) =>
        item.id === (effectivePendingOperationId || turn.assistant_message?.metadata.operation_id || turn.operation_plan?.current_operation_id)
      ) ?? turn.operation_plan?.operations.findLast((item) => item.target.resolved);
      if (!revisedCase && resolvedOperation?.target.resolved) {
        const ids = new Set(resolvedOperation.target.case_ids as string[] ?? []);
        const refs = new Set(resolvedOperation.target.candidate_refs as string[] ?? []);
        const candidateIds = new Set(candidates.filter((item) => refs.has(item.ref)).map((item) => item.id));
        const matched = conversationCases.filter((item) => ids.has(item.id) || candidateIds.has(item.id));
        resolvedSelections = [];
        for (let offset = 0; offset < matched.length; offset += 100) {
          const group = matched.slice(offset, offset + 100);
          const targets = group.map(caseTarget);
          const target: ConversationTarget = {
            kind: "case",
            case_ids: targets.flatMap((item) => item.case_ids ?? []),
            candidate_refs: targets.flatMap((item) => item.candidate_refs ?? []),
          };
          resolvedSelections.push({
            key: JSON.stringify(target), target,
            label: group.length === 1 ? group[0].title : pick(`${group.length} cases`, `${group.length} 条用例`),
          });
        }
        setSelectedTargets(resolvedSelections);
        if (matched[0]) {
          resolvedCaseId = matched[0].id;
          setSelectedCaseId(resolvedCaseId);
          setMapFocusVersion((version) => version + 1);
          onSelectCase(resolvedCaseId);
        }
      }
      const agentState = turn.assistant_message?.metadata.workbench_agent as { receipts?: { tool?: string }[] } | undefined;
      const navigationReceipt = agentState?.receipts?.some(receipt =>
        receipt.tool === "select_collection" || receipt.tool === "select_assets");
      // Selection receipts already contain the server's exact refs and new versions.
      // Never overwrite them with the pre-send labels while clearing the input.
      const preserveSelection = navigationReceipt || !!revisedCase || !!acknowledgedSelection;
      const retainedSelections = ["CASE_MODIFY", "CASE_DELETE"].includes(turn.intent) ? resolvedSelections : [];
      if (!preserveSelection) setSelectedTargets(retainedSelections);
      const presentation = navigationReceipt && !revisedCase ? {} : {
        ...(destination && { active_view: nextView }), expected_collection_id: workspace.collection_id,
        selected_case_id: resolvedCaseId,
        ...(!preserveSelection && {
          selected_targets: retainedSelections.map(item => ({
            label: rewriteSelectionLabel(item, cases, candidates), target: item.target,
          })),
        }),
      };
      const updatedWorkspace = await clearSentDraft(workspace.id, consumedDraftRevision, presentation,
        () => requestObserver.isCurrent?.() !== false);
      if (!updatedWorkspace || requestObserver.isCurrent?.() === false) return;
      const jobId = turn.action.job_id;
      // The turn already selected its destination. Watching a job (including Q&A)
      // must not override that choice or a manual tab change.
      if (jobId) await waitAndRefresh(jobId, workspace.id, false);
      if (requestObserver.isCurrent?.() === false) return;
      if (turn.action.change_set_id) {
        const changeSet = await getCaseChangeSet(turn.action.change_set_id);
        if (requestObserver.isCurrent?.() === false) return;
        setActiveChangeSet(changeSet);
        setAcceptedFields(restoreReviewSelection(changeSet));
      }
      if (effectivePendingOperationId) setResumeTaskId("");
      if (!turn.action.change_set_id && requestObserver.isCurrent?.() !== false) {
        await continueTaskQueue(await refreshWorkspace());
      }
    } catch (caught) {
      if (requestObserver.isCurrent?.() === false) return;
      if (!messageAccepted) editPrompt(prompt, consumedDraftRevision);
      else await refreshWorkspace().catch(() => undefined);
      if (requestObserver.isCurrent?.() === false) return;
      if (caught instanceof CodexThreadError) return await reportThreadError(caught);
      setError(caught instanceof Error ? caught.message : pick("Failed to process message", "消息处理失败"));
    } finally {
      if (requestObserver.isCurrent?.() !== false) {
        setPendingMessage(null);
        setBusy(false);
      }
    }
  };

  const confirmModification = async (operationId: string) => {
    if (conversationRunning) return;
    if (!selectedTargets.length) {
      setError(pick("Select the cases to modify before confirming.", "请先选择要修改的用例，再确认修改。"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await ensureTargetSelectionSaved();
      const operation = workspace?.operation_plan?.operations.find(item => item.id === operationId);
      const targets = selectedTargets.map(item => item.target);
      const content = prompt.trim();
      const confirmedInstruction = (operation?.payload.modification_confirmation as { instruction?: string } | undefined)?.instruction?.trim();
      // A lost response can leave the already-submitted instruction in the
      // composer. Only genuinely new content needs another preview.
      const newContent = content === confirmedInstruction ? "" : content;
      const confirmedDocuments = (operation?.payload.attachment_context as { document_ids?: string[] } | undefined)?.document_ids ?? [];
      const newAttachments = pendingDocumentIds.some(id => !confirmedDocuments.includes(id));
      const changed = newContent || newAttachments || !matchesRewriteScope(targets, operation?.target ?? {});
      // Changed scope or unsent requirements need a new preview, not execution
      // of the confirmation text that was rendered before those edits.
      const turn = await resumeConversationOperation(operationId, {
        documentIds: pendingDocumentIds,
        knowledgeSourceIds: sourceIds,
        ...(changed ? { targets, content: newContent || undefined } : { confirmModification: true }),
      });
      if (content) editPrompt("");
      if (turn.action.job_id) {
        openReviewPlan(operationId);
        await waitAndRefresh(turn.action.job_id);
      } else await refreshWorkspace();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Confirmation failed", "修改确认失败"));
    } finally {
      setBusy(false);
    }
  };

  const confirmOperation = async (
    operationId: string,
    intent: ConversationIntent,
  ) => {
    setBusy(true);
    setError("");
    try {
      const turn = await resumeConversationOperation(operationId, { intent });
      if (workspaceDestination(turn)?.view === "plan") openReviewPlan(operationId);
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id, workspace?.id, false);
      else await refreshWorkspace();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to confirm action", "意图确认失败"));
    } finally {
      setBusy(false);
    }
  };

  const stopGeneration = async () => {
    if (!currentJobId) return;
    const jobId = currentJobId;
    const navigation = refreshNavigation.current;
    const isCurrent = () => navigation.active && refreshNavigation.current === navigation
      && (!watchedJobRef.current || watchedJobRef.current === jobId);
    let ended = false;
    setError("");
    try {
      const result = await cancelGeneration(jobId);
      if (!isCurrent()) return;
      ended = terminalWorkflowStatuses.has(result.status);
      await refreshWorkspace();
      if (!isCurrent()) return;
      setNotice(result.status === "cancelled"
        ? pick("Draft task stopped. No formal changes were applied by stopping it.", "草稿任务已停止，停止操作未应用正式变更。")
        : ended ? pick("This task has already finished.", "本次任务已结束。")
        : pick("Stop requested. Waiting for the task's actual state.", "已请求停止，等待任务实际状态。"));
    } catch (caught) {
      if (!isCurrent()) return;
      const refreshed = await refreshWorkspace().catch(() => null);
      if (!isCurrent()) return;
      ended = Boolean(refreshed?.workflow_runs.some((run) =>
        run.job_id === jobId && terminalWorkflowStatuses.has(run.status)
      ));
      if (ended) setNotice(pick("This task has already finished.", "本次任务已结束。"));
      else setError(caught instanceof Error ? caught.message : pick("Failed to stop task; it may still be running.", "停止任务失败，任务可能仍在执行。"));
    } finally {
      if (isCurrent() && ended) {
        setBusy(false);
        setCurrentJobId("");
        setProgress(null);
      }
    }
  };

  const confirmAssetSelection = async () => {
    if (!workspace || !activeBrief || !assetSelection) return;
    setBusy(true);
    setError("");
    try {
      const navigationAtSend = panelNavigation.current;
      const turn = await confirmGenerationAssets(workspace.id, activeBrief.version, selectedAssetIds, selectedAssetScope);
      await refreshWorkspace();
      if (panelNavigation.current === navigationAtSend) {
        if (assetSelection.strategy === "select") openWorkflowList();
        else if (turn.action.job_id) openReviewPlan(turn.assistant_message?.id);
      }
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id, workspace.id, false);
      await onCasesChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Could not confirm assets", "资产确认失败"));
    } finally { setBusy(false); }
  };

  const confirmBriefAndGenerate = async (expectedVersion: number, reuseConfirmation?: "reuse" | "fresh") => {
    if (!workspace || conversationRunning || emptyScope) return;
    if (activeBrief?.version !== expectedVersion) {
      setError(pick("The plan changed. Review the latest version before confirming.", "测试规划已更新，请审阅最新版本后确认。"));
      return;
    }
    if (assetSelection) { setArtifactOpen(false); return; }
    if (assetReuseDecisions.length && !reuseConfirmation) {
      setPendingReuseBrief(scopeId);
      setNotice(pick("Confirm historical case reuse in the conversation first.", "请先在对话区确认是否复用历史用例。"));
      setArtifactOpen(false);
      return;
    }
    setBusy(true);
    setProgress({ name: "queued", progress: 0 });
    setLiveStages([]);
    setError("");
    setNotice(pick("Generation requested. Starting the CasePilot workflow…", "已提交生成请求，正在启动 CasePilot 工作流…"));
    try {
      const navigationAtSend = panelNavigation.current;
      const turn = await confirmTestBrief(
        workspace.id,
        activeBrief.version,
        effectiveModelId,
        selectedPointIds,
        reuseConfirmation,
      );
      setNotice("");
      setPendingReuseBrief(null);
      await refreshWorkspace();
      if (turn.action.job_id) {
        if (panelNavigation.current === navigationAtSend) {
          const destination = workspaceDestination(turn);
          openReviewPlan(destination?.view === "plan" ? destination.id : turn.assistant_message?.id);
        }
        await waitAndRefresh(turn.action.job_id, workspace.id, false);
      } else {
        setBusy(false);
        setProgress(null);
      }
      await continueTaskQueue(await refreshWorkspace());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to confirm test brief", "测试说明确认失败"));
      setNotice("");
      setBusy(false);
      setProgress(null);
      setLiveStages([]);
    }
  };

  const confirmPendingIntent = async (
    messageId: string,
    intent: ConversationIntent,
  ) => {
    if (!workspace || busy) return;
    setBusy(true);
    setError("");
    setNotice(pick("Action confirmed. Continuing…", "已确认意图，正在继续处理…"));
    try {
      const turn = await confirmConversationIntent(messageId, intent);
      const destination = workspaceDestination(turn);
      if (destination?.view === "plan") openReviewPlan(destination.id || messageId);
      await refreshWorkspace();
      if (turn.action.job_id) await waitAndRefresh(turn.action.job_id, workspace.id, false);
      if (turn.action.change_set_id) {
        const changeSet = await getCaseChangeSet(turn.action.change_set_id);
        setActiveChangeSet(changeSet);
        setAcceptedFields(restoreReviewSelection(changeSet));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to confirm action", "意图确认失败"));
    } finally {
      setBusy(false);
    }
  };

  const setCandidateInclusion = async (
    target: WorkspaceCandidateDto | WorkspaceCandidateDto[],
    included: boolean,
  ) => {
    if (!workspace || conversationRunning || candidateSaving || adoptionPending) return;
    const rows = Array.isArray(target) ? target : [target];
    if (!rows.length || (Array.isArray(target) && !workspace.collection_id)) return;
    const versions = new Map(rows.map(row => [row.id, row.version]));
    const navigation = refreshNavigation.current;
    const updateSelection = (value: boolean) => {
      const apply = (row: WorkspaceCandidateDto) =>
        row.status === "candidate" && versions.get(row.id) === row.version ? { ...row, included: value } : row;
      setWorkspace(current => current?.id === workspace.id && current.collection_id === workspace.collection_id ? {
        ...current,
        candidates: current.candidates.map(apply),
        candidate_history: current.candidate_history?.map(apply),
      } : current);
    };
    setBusy(true);
    setError("");
    try {
      if (Array.isArray(target)) {
        await setWorkspaceDraftInclusion(workspace.id, workspace.collection_id!, target, included);
        if (navigation.active) updateSelection(included);
      } else {
        updateSelection(included);
        await updateWorkspaceCandidate(target.id, { baseVersion: target.version, included });
      }
    } catch (caught) {
      if (!navigation.active) return;
      if (!Array.isArray(target)) updateSelection(target.included);
      setError(caught instanceof Error ? caught.message : pick("Failed to save candidate status", "候选状态保存失败"));
    } finally {
      setBusy(false);
    }
  };

  const persistCandidate = async (draft: WorkspaceCandidateDto) => {
    if (!canSaveCandidate(draft)) {
      throw new Error(pick("Add a title, an action and a checkpoint.", "请填写标题、至少一项操作和一项校验点。"));
    }
    const navigation = refreshNavigation.current;
    setCandidateSaving(true);
    setCandidateSaveMessage("");
    try {
      const saved = await updateWorkspaceCandidate(draft.id, {
        baseVersion: draft.version,
        snapshot: draft.snapshot as unknown as Record<string, unknown>,
      });
      if (!navigation.active) return;
      const replace = (row: WorkspaceCandidateDto) => row.id === saved.id && row.version <= saved.version ? saved : row;
      setWorkspace(current => current && {
        ...current, candidates: current.candidates.map(replace),
        candidate_history: current.candidate_history?.map(replace),
      });
      setEditedCandidate(null);
      setEditingCandidateId("");
      setSelectedCaseId(saved.id);
      setCandidateSaveMessage(pick("Changes saved", "修改已保存"));
      // Refresh selection versions after a successful save. A failed read
      // must not turn a successful PATCH into a second write on retry.
      await refreshWorkspace().catch(() => {
        if (navigation.active) setNotice(pick("Saved. Refresh to sync the latest selection.", "已保存，请刷新以同步最新选区。"));
      });
      if (navigation.active) setSelectedCaseId(saved.id);
    } finally {
      setCandidateSaving(false);
    }
  };
  const saveCandidate = async (next = false) => {
    if (!candidateDraft || candidateSaving || busy) return;
    try {
      if (candidateHasUnsavedChanges) await persistCandidate(candidateDraft);
      if (next && nextEdit) selectCaseRow(nextEdit, true);
    } catch (caught) {
      setCandidateSaveMessage(caught instanceof Error ? caught.message : pick("Failed to save candidate", "候选保存失败"));
    }
  };

  const checkAdoption = useCallback(async (request: CandidateAdoption, cause?: unknown) => {
    const navigation = refreshNavigation.current;
    setAdoptionCheck({ request, status: "checking" });
    setError("");
    // This path only reads. The server may have committed just before the
    // connection dropped. Never resubmit an approval to find out.
    const latest = await refreshWorkspace().catch(() => null);
    if (!navigation.active) return;
    if (!latest) {
      setAdoptionCheck({ request, status: "unknown" });
      return;
    }
    const receipt = adoptionReceipt(request, latest);
    if (!receipt) {
      setAdoptionCheck(null);
      setError(cause instanceof Error && !(cause instanceof TypeError || cause instanceof SyntaxError)
        ? cause.message : pick("No matching receipt found. Check the refreshed drafts and collection before proceeding.",
          "未查到本次入库回执，已刷新候选。请先核对候选和正式集合。"));
      return;
    }
    setAdoptionCheck({ request, status: "verified" });
    setSelectedCaseId(receipt.target_case_ids[0]);
    setArtifactOpen(false);
    setViewMode(latest.context.active_mutation_task_id ? "plan" : "list");
    setDraftViewScope(null);
    setCaseSearch(emptyCaseSearch);
    await onCasesChanged().catch(() => {
      if (navigation.active) setError(pick("Adoption verified. Refresh to see the latest collection.",
        "已核实入库，请刷新以查看最新集合。"));
    });
  }, [refreshWorkspace, onCasesChanged, pick]);

  useEffect(() => {
    if (currentCheck?.status !== "unknown" || conversationRunning || candidateHasUnsavedChanges) return;
    const reconcile = () => void checkAdoption(currentCheck.request);
    window.addEventListener("online", reconcile, { once: true });
    return () => window.removeEventListener("online", reconcile);
  }, [checkAdoption, currentCheck, conversationRunning, candidateHasUnsavedChanges]);

  const commitCandidates = async (candidateIds?: string[]) => {
    if (!workspace?.collection_id || candidateIds?.length === 0 || conversationRunning || adoptionPending) return;
    if (candidateHasUnsavedChanges) {
      setError(pick("Save the draft before adoption.", "请先保存候选修改，再确认入库。"));
      return;
    }
    const ids = candidateIds ?? candidates.filter(candidate => candidate.included).map(candidate => candidate.id);
    if (ids.length > maxCandidateAdoption) {
      setError(pick(`Select at most ${maxCandidateAdoption} candidates per adoption.`, `每次最多采纳 ${maxCandidateAdoption} 条候选，请缩小范围。`));
      return;
    }
    const included = new Set(ids);
    const versions = Object.fromEntries(candidates.filter(item => included.has(item.id) && item.included)
      .map(item => [item.id, item.version]));
    if (!ids.length || Object.keys(versions).length !== ids.length) return;
    const request = { conversationId: workspace.id, collectionId: workspace.collection_id, versions };
    const navigation = refreshNavigation.current;
    setError("");
    setAdoptionCheck(null);
    setBusy(true);
    let committedCount: number | undefined;
    let submitted = false;
    try {
      await ensureTargetSelectionSaved();
      if (!navigation.active) return;
      submitted = true;
      const committed = await commitWorkspaceCandidates(workspace.id, request.collectionId, ids, versions);
      if (!navigation.active) return;
      committedCount = committed.length;
      await onCasesChanged();
      if (!navigation.active) return;
      setSelectedCaseId(committed[0]?.id ?? "");
      setSelectedTargets([]);
      await updateWorkspaceState(workspace.id, {
        selected_case_id: committed[0]?.id ?? "",
        selected_targets: [],
        expected_collection_id: workspace.collection_id,
      });
      setNotice(pick(`${committed.length} candidates adopted as existing or new cases`, `已采纳 ${committed.length} 条候选（复用已有或新建正式用例）`));
      setArtifactOpen(false);
      const refreshed = await refreshWorkspace();
      setDraftViewScope(null);
      setCaseSearch(emptyCaseSearch);
      setViewMode(refreshed?.context.active_mutation_task_id ? "plan" : "list");
      await continueTaskQueue(refreshed);
    } catch (caught) {
      if (!navigation.active) return;
      if (committedCount !== undefined) {
        await refreshWorkspace().catch(() => undefined);
        setNotice(pick(`${committedCount} candidates adopted. Refresh if the latest view is missing.`,
          `已采纳 ${committedCount} 条候选；如未显示最新结果，请刷新。`));
      } else if (submitted) {
        if (caught instanceof CandidateConflict) {
          const scope = new Set(caught.ids);
          const affected = candidates.filter(c => included.has(c.id) && scope.has(c.id));
          const titles = affected.slice(0, 5).map(c => c.snapshot.title).join("、");
          const more = affected.length > 5 ? pick(' and ' + (affected.length - 5) + ' more', ' 等 ' + affected.length + ' 条') : '';
          await checkAdoption(request, new Error([caught.message, titles + more].join(" ")));
        } else await checkAdoption(request, caught);
      } else {
        setError(caught instanceof Error ? caught.message : pick("Failed to add candidates", "候选纳入失败"));
      }
    } finally {
      if (navigation.active) setBusy(false);
    }
  };

  const showReviewResult = (result: CaseChangeSetDto) => {
    // Both partial and final decisions submit refs. Only the returned review
    // can say whether there are suggestions remaining.
    setAppliedReviewId(result.status === "applied" ? result.id : "");
    setNotice(result.status === "applied" ? changeAppliedNotice
      : result.status === "rejected" ? pick("Changes discarded", "已丢弃修改建议")
      : pick("Review decision saved. Other suggestions remain.", "本条审阅决定已保存，其余建议可继续审阅"));
  };

  const applyChangeSet = async (selection = acceptedFields, reviewRefs?: string[]) => {
    if (!selectedTaskChangeSet || !["ready", "no_changes"].includes(selectedTaskChangeSet.status) || historicalVersion || staleReviewScope || conversationRunning) return;
    setBusy(true);
    setError("");
    try {
      const applied = await applyCaseChangeSet(selectedTaskChangeSet.id, selection, reviewRefs);
      if (applied.change_set.status === "applied" && applied.candidate_snapshots.length) {
        setResultPane({ key: resultPaneKey, pane: "candidates" });
      }
      setHistoricalChangeSet(applied.change_set);
      setActiveChangeSet(null);
      await onCasesChanged();
      await continueTaskQueue(await refreshWorkspace());
      showReviewResult(applied.change_set);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to apply changes", "变更应用失败"));
      if (selectedChangeSetId) {
        const result = await getCaseChangeSet(selectedChangeSetId).catch(() => null);
        if (result) setHistoricalChangeSet(result);
        if (result?.status === "applied" || (reviewRefs?.length && result?.items.some((item) => reviewRefs.includes(item.ref) && ["applied", "rejected"].includes(item.status ?? "")))) {
          setActiveChangeSet(null);
          setError("");
          try {
            await onCasesChanged();
            await continueTaskQueue(await refreshWorkspace());
            showReviewResult(result);
          } catch {
            setError(pick("Changes were saved, but the latest view could not be loaded. Reopen this conversation when the connection recovers.", "变更已保存，但最新结果暂未加载。网络恢复后请重新打开此会话查看。"));
          }
        } else if (result?.status === "conflict") {
          setActiveChangeSet(null);
          await refreshWorkspace();
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const rejectChangeSet = async () => {
    if (!selectedTaskChangeSet || !["ready", "no_changes"].includes(selectedTaskChangeSet.status) || historicalVersion || staleReviewScope || conversationRunning) return;
    setBusy(true);
    setError("");
    try {
      await rejectCaseChangeSet(selectedTaskChangeSet.id);
      setHistoricalChangeSet(null);
      setActiveChangeSet(null);
      await refreshWorkspace();
      setNotice(pick("Remaining suggestions discarded. Previously accepted changes are kept.", "未采纳的建议已丢弃，已采纳的变更保留。"));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to reject changes", "拒绝变更失败"));
    } finally {
      setBusy(false);
    }
  };

  const prepareReviewDeletion = async (caseIds: string[], duplicate = true) => {
    if (!workspace || !caseIds.length || activeChangeSet) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const targets = Array.from({ length: Math.ceil(caseIds.length / 100) }, (_, index) => ({
        kind: "case" as const, case_ids: caseIds.slice(index * 100, (index + 1) * 100),
      }));
      if (!await submitTargetSelection({ id: workspace.id, targets })) return;
      const turn = await sendConversationMessage(workspace.id, {
        enabledToolNames,
        selectionVersion: selectionSync.version,
        content: duplicate
          ? "删除选中的重复用例；保留用例已在检查计划中指定。"
          : "删除选中的用例。",
        modelId: effectiveModelId,
        scope: "current",
        targetCaseIds: caseIds,
        intentOverride: "CASE_DELETE",
        sourceOperationId: selectedTask?.operation?.id,
      });
      setPlanMessageId("");
      if (!turn.action.change_set_id) throw new Error(pick("Could not prepare deletion review", "未能生成删除审阅单"));
      const changeSet = await getCaseChangeSet(turn.action.change_set_id);
      setActiveChangeSet(changeSet);
      setAcceptedFields(Object.fromEntries(changeSet.items.map((item) => [item.ref, ["delete"]])));
      await refreshWorkspace();
      setNotice(pick("Deletion review is ready. Confirm the affected cases in the workspace.", "删除审阅单已生成，请在工作区核对受影响用例。"));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Could not prepare deletion review", "未能生成删除审阅单"));
    } finally {
      setBusy(false);
    }
  };

  const persistPanelWidth = (
    panel: "chat" | "inspector",
    value: number,
  ) => {
    if (!workspace) return;
    void updateWorkspaceState(
      workspace.id,
      panel === "chat"
        ? { chat_width: value, expected_collection_id: workspace.collection_id }
        : { inspector_width: value, expected_collection_id: workspace.collection_id },
    ).catch(() => undefined);
  };

  const startPanelResize = (
    panel: "chat" | "inspector",
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    const separator = event.currentTarget;
    const pointerId = event.pointerId;
    separator.setPointerCapture(pointerId);
    const startX = event.clientX;
    const startWidth = panel === "chat" ? chatWidth : inspectorWidth;
    let latestWidth = startWidth;
    let frameId: number | null = null;
    const renderPreview = () => {
      frameId = null;
      if (panel === "chat") setChatWidth(latestWidth);
      else setInspectorWidth(latestWidth);
    };
    const move = (pointerEvent: PointerEvent) => {
      const delta =
        panel === "chat"
          ? pointerEvent.clientX - startX
          : startX - pointerEvent.clientX;
      const next = clampPanelWidth(panel, startWidth + delta);
      latestWidth = next;
      if (frameId === null) {
        frameId = window.requestAnimationFrame(renderPreview);
      }
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      if (separator.hasPointerCapture(pointerId)) {
        separator.releasePointerCapture(pointerId);
      }
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
        frameId = null;
      }
      separator.style.transform = "";
      if (panel === "chat") setChatWidth(latestWidth);
      else setInspectorWidth(latestWidth);
      persistPanelWidth(panel, latestWidth);
      document.documentElement.classList.remove("is-resizing-workbench");
    };
    document.documentElement.classList.add("is-resizing-workbench");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
    window.addEventListener("pointercancel", stop, { once: true });
    window.addEventListener("blur", stop, { once: true });
  };

  const resizeWithKeyboard = (
    panel: "chat" | "inspector",
    key: string,
  ) => {
    if (!["ArrowLeft", "ArrowRight"].includes(key)) return;
    const direction = key === "ArrowRight" ? 1 : -1;
    const delta = panel === "chat" ? direction * 16 : direction * -16;
    const current = panel === "chat" ? chatWidth : inspectorWidth;
    const next = clampPanelWidth(panel, current + delta);
    if (panel === "chat") setChatWidth(next);
    else setInspectorWidth(next);
    persistPanelWidth(panel, next);
  };

  const resetPanelWidth = (panel: "chat" | "inspector") => {
    const defaultWidth = panel === "chat" ? defaultChatWidth : 300;
    if (panel === "chat") setChatWidth(defaultWidth);
    else setInspectorWidth(defaultWidth);
    persistPanelWidth(panel, defaultWidth);
  };

  const selectBriefVersion = (version: number, moveFocus = true) => {
    if (moveFocus) showWorkspace();
    setSelectedBriefVersion(version);
    setArtifactOpen(true);
    if (moveFocus) focusBrief();
    if (workspace) {
      void updateWorkspaceState(workspace.id, {
        selected_brief_version: version,
        expected_collection_id: workspace.collection_id,
      }).catch(() => undefined);
    }
  };

  const copyBrief = async () => {
    if (!selectedBrief) return;
    try {
      await navigator.clipboard.writeText(selectedBrief.markdown_content);
      setNotice(pick(`Copied structured test brief V${selectedBrief.version}`, `已复制结构化测试说明 V${selectedBrief.version}`));
    } catch {
      setError(pick("Copy failed. Check browser clipboard permissions.", "复制失败，请检查浏览器剪贴板权限。"));
    }
  };

  const saveBriefFile = async () => {
    if (!workspace || !selectedBrief || !selectedCollection) return;
    try {
      const blob = await downloadTestBrief(workspace.id, selectedBrief.version);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const safeName =
        selectedCollection.name.replace(/[\\/:*?"<>|]/g, "").trim() ||
        "CasePilot";
      anchor.href = url;
      anchor.download = `${safeName}-${pick("structured-test-brief", "结构化测试说明")}-V${selectedBrief.version}.md`;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice(pick(`Downloaded structured test brief V${selectedBrief.version}`, `已下载结构化测试说明 V${selectedBrief.version}`));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to download test brief", "下载测试说明失败"));
    }
  };

  if (scopeTransition) {
    return <WorkspaceScopeRecovery failed={scopeTransition.failed} onRetry={() => {
      const navigation = refreshNavigation.current;
      void recoverScope(scopeTransition.conversationId,
        () => navigation.active && navigation === refreshNavigation.current,
        async () => Boolean(await refreshWorkspace()));
    }} />;
  }

  if (!selectedCollection) {
    return <div className="principle-empty">{pick("Select a test case collection first", "请先选择一个用例集合")}</div>;
  }

  const caseModules = () => {
    const aliases = planningModuleAliases(selectedBrief?.content.planning);
    const modules = new Set(visibleCases.map(item => aliases[item.module] ?? item.module));
    for (const note of selectedCollection.mind_map_notes ?? []) {
      if (note.kind === "module") modules.add(note.module);
    }
    return modules.size;
  };
  const moduleCount = showingCases && !reviewingDrafts ? caseModules() : 0;
  const hasWorkflow = workspace?.collection_id === selectedCollection.id && (codexEnabled || Boolean(flow?.events));
  const qualityTask = resultTasks.find(item => resultTab(item) === "quality");
  const chooseTab = (tab: WorkspaceTab) => {
    panelNavigation.current++;
    // A query or quality report has its own history entry. Return to the user's
    // generation and revision, while keeping unconfirmed collection plans first.
    const saved = lastGeneration.current?.scope === generationScope ? lastGeneration.current : undefined;
    if ((tab === "plan" && !previewPlan && !coveragePlan && !batch.length && taskTab !== "plan") ||
        (tab === "review" && taskTab !== "review" && saved)) {
      const source = workspaceGenerationTask(resultTasks, workspace, saved?.id, tab);
      if (source) {
        setTaskFocus({ id: source.id, tab });
        if (saved?.id === source.id) {
          setReviewVersion(saved.version);
          setResultPane(saved.pane);
        }
        return;
      }
    }
    // A batch's own test points and AI review take priority over unrelated history.
    const match = tab === "plan" || (tab === "quality" && batch.length) ? undefined : resultTasks.find(item => resultTab(item) === tab);
    // A tab click opens the live collection. Chat and history links open the
    // exact query receipt, which may include unadopted candidates.
    if (tab === "query" && (match?.message.metadata.case_query || resultVersion?.message.metadata.case_query)) {
      setTaskFocus({ id: taskTab === "query" ? selectedTask?.id ?? planMessageId : match?.id ?? "", tab });
      return;
    }
    if (tab !== taskTab && match) {
      openReviewPlan(match.versions?.at(-1)?.id ?? match.id);
      return;
    }
    setTaskFocus({ id: selectedTask?.id ?? planMessageId, tab });
  };
  const openTaskSection = (design: boolean) => {
    if (design && showingDesign) return;
    // Keep the active batch when moving between a design and its review.
    if (viewMode !== "plan") openReviewPlan();
    if (design) chooseTab("plan");
    else if (workspaceTab === "plan") chooseTab("review");
    focusWorkspace();
  };
  const workspacePanel = () => {
    if (!workspace) return null;
    if (workspaceTab === "query") {
      const receipt = queryReceipt(resultVersion?.message.metadata.case_query, workspace.collection_id);
      const result = receipt ?? (taskTab !== "query" && flow?.matches ? { matches: flow.matches } : undefined);
      if (result) {
        const snapshot = !!taskFocus.querySnapshot;
        const showQuery = (querySnapshot: boolean) => setTaskFocus({ ...taskFocus, tab: "query", querySnapshot });
        return <>
          <div className="task-result-switch query-source-switch" role="group" aria-label={pick("Query source", "查询范围")}>
            <button type="button" aria-pressed={!snapshot} onClick={() => showQuery(false)}>
              {pick("Current collection", "当前集合")} · {cases.length}
            </button>
            <button type="button" aria-pressed={snapshot} onClick={() => showQuery(true)}>
              {pick("Query snapshot", "查询快照")} · {result.matches.length}
            </button>
          </div>
          {snapshot ? <WorkspaceQueryMatches result={result} key={resultVersion?.message.id}
            cases={cases} candidates={candidates} selection={acknowledgedSelection} disabled={workflowDisabled} onSelect={rows => void selectPins(rows)} />
            : <QueryResults current snapshots={cases} cases={cases} onLocate={locateWorkspaceCase} />}
        </>;
      }
    }
    if (workspaceTab === "plan" && taskFocus.design && !designAvailable(taskFocus.design.version)) {
      return <p role="status">{unavailableDesign}</p>;
    }
    if (workspaceTab === "plan" && (!planMessageId || taskFocus.tab === "plan")) {
      if (previewPlan && !taskFocus.design) return <PreviewPointPlan plan={previewPlan} warning={previewWarning}
        disabled={previewDisabled} onConfirm={numbers => void confirmPreviewPoints(numbers)} />;
      if (coveragePlan && !taskFocus.design) return <CoveragePlan report={coveragePlan} projectChanged={project.changed} selectionVersion={acknowledgedSelection?.version ?? 0}
        disabled={workflowDisabled} onGenerate={instruction => void runWorkflowAction("fill_gaps", [instruction, prompt.trim()].filter(Boolean).join("\n"))} />;
    }
    if (workspaceTab === "plan" && workspace && latestDesign && latestDesign.origin !== "native" && (!previewPlan || taskFocus.design)) {
      return <DesignReview key={[workspace.id, latestDesign.version, taskFocus.design?.version, taskFocus.design?.point].join(":")}
        initial={taskFocus.design} workspaceId={workspace.id}
        designs={reviewableDesigns}
        busy={previewDisabled} onLocate={locateWorkspaceCase}
        onRedesign={point => void redesignPoint(point.id)}
        onChange={change => void workflowAction(async () => {
          const navigationAtSend = panelNavigation.current;
          const result = await readWorkspaceSnapshot(() => changeDesign(workspace.id, selectedCollectionId, latestDesign.version, change));
          if (!result || panelNavigation.current !== navigationAtSend) return;
          if (change.action === "confirm") {
            setInspectorHidden(true);
            setCaseSearch(emptyCaseSearch);
            navigateToReview(result.messages.at(-1)?.id);
          } else openDesign();
        })}/>;
    }
    if (workspaceTab === taskTab) return null;
    switch (workspaceTab) {
      case "query":
        return <QueryResults current snapshots={cases} cases={cases} onLocate={locateWorkspaceCase} />;
      case "review":
        return <div className="case-task-empty">
          <h3>{pick("No cases to review yet", "暂无待审阅用例")}</h3>
          <button type="button" onClick={openWorkflowList}>{pick("View test cases", "查看用例列表")}</button>
        </div>;
      case "plan": {
        const source = resultVersion && workspaceGenerationTask([resultVersion], workspace);
        return <WorkspaceTestPlan key={source?.id} task={source} conversation={workspace} onBrief={selectBriefVersion}
          adoptions={byCandidate} cases={cases} onLocate={locateWorkspaceCase} />;
      }
      case "quality": {
        const drafts = resultVersion && batch.length ? editableDrafts(resultVersion, workspace, batch, resultReadOnly) : candidates;
        return <div className="workspace-quality">
          {batch.length || candidates.length
            ? <CandidateReviewNotice expanded conversation={workspace} candidates={batch.length ? batch : candidates}
                aiReview={viewMode === "plan" && drafts.length ? {
                  conversationId: workspace.id, scope: batch.length ? "batch" : "all", candidates: drafts,
                  unsaved: candidateHasUnsavedChanges || candidateSaving,
                } : undefined} />
            : <p>{pick("No draft review is available.", "暂无候选用例审阅结果。")}</p>}
          {otherNoteCount > 0 && <details className="quality-other-batches">
            <summary>{pick("Review notes from other batches", "其他批次待核对说明")} · {otherNoteCount}</summary>
            <CandidateReviewNotice expanded conversation={workspace} candidates={otherDrafts} />
          </details>}
          {qualityTask && <button type="button" onClick={() => navigateToReview(qualityTask.id)}>
            {pick("View latest quality report", "查看最近的质量报告")}
          </button>}
          {phase === "maintenance" && !!playlistCases.length && <button type="button"
            disabled={conversationRunning || selectionSync.pending} onClick={() => void reviewSelectedCases()}>
            {pick("Review selected cases", "审阅所选用例")}
          </button>}
        </div>;
      }
      case "playlists":
        return viewMode === "plan" && <WorkspacePlaylists key={String(proposal?.status)} spaceId={spaceId}
          collectionId={selectedCollection.id} selectedCount={playlistCases.length}
          busy={conversationRunning || selectionSync.pending || workspace.collection_id !== selectedCollection.id}
          draftOpen={playlistDraftScope === playlistScope || manualPlaylist}
          onChoose={openWorkflowList} onCompose={() => {
            if (!manualPlaylist && !playlistCases.length) return;
            setPlaylistDraftScope(playlistScope);
            showConversation();
          }} />;
    }
  };

  return (
    <section
      className="principle-workbench"
      aria-busy={busy}
      data-chat-collapsed={chatCollapsed}
      data-workspace-closed={workspaceClosed}
      data-inspector-collapsed={inspectorCollapsed}
      data-mobile-pane={mobilePane}
      style={
        {
          "--chat-width": `${chatWidth}px`,
          "--inspector-width": `${inspectorWidth}px`,
        } as CSSProperties
      }
    >
      <nav className="workbench-mobile-nav" aria-label={pick("Workbench panels", "工作区面板")}>
        <button type="button" aria-pressed={mobilePane === "conversation"} onClick={showConversation}>{pick("Conversation", "对话")}</button>
        <button type="button" aria-pressed={mobilePane === "results"} onClick={showWorkspace}>{pick("Results & review", "结果与审阅")}</button>
      </nav>
      <aside id="workbench-chat" className="principle-chat" aria-label={pick("CasePilot conversation", "CasePilot 对话")}>
        <div className="principle-context-card" title={spaceName}>
          <div className="workbench-agent-heading">
            <Bot size={19} /><strong>CasePilot</strong>
            <span className="workbench-agent-state" data-busy={conversationRunning}>{conversationRunning ? pick("Working", "处理中") : pick("Ready", "就绪")}</span>
            {workspaceClosed && <div className="workbench-conversation-actions">
              <button type="button" aria-label={pick("Conversation history", "历史对话")} title={pick("Conversation history", "历史对话")} onClick={onOpenHistory}>
                <History size={16} />
              </button>
              <button type="button" className="workbench-open-workspace" aria-controls="workbench-results"
                onClick={() => {
                  showWorkspace();
                  requestAnimationFrame(() => document.getElementById("workbench-results")?.focus({ preventScroll: true }));
                }}>
                <PanelRightOpen size={16} />{pick("Open workspace", "进入工作区")}
              </button>
            </div>}
          </div>
          <div className="workbench-context-scope"><span>{pick("Collection", "当前集合")}</span><strong>{selectedCollection.name}</strong></div>
          <div className="workbench-space">{spaceName}{accountName && accountName !== spaceName && <span>{accountName}</span>}</div>
          {codexThread && <CodexThreadControl thread={codexThread} feedback={threadFeedback}
            disabled={loading || contextBusy || savingContext || selectionPending || candidateHasUnsavedChanges}
            onAction={action => void manageThread(action)} />}
        </div>

        <div
          className="principle-messages"
          aria-live="polite"
          ref={messagesScrollRef}
        >
          <div className="principle-messages-content" ref={messagesContentRef}>
            {!messages.length && pendingMessage === null && (
              <div className="principle-agent-intro">
                <Bot size={20} />
                <div>
                  <strong>CasePilot</strong>
                  <p>
                    {pick("Ask about cases or describe what you want to test.", "直接查询用例，或说明你想测试的功能。")}
                  </p>
                </div>
              </div>
            )}
            {messages.map((message) => {
            // An unbound collection picker is obsolete once this chat is in its workspace.
            if (workspace?.collection_id && message.role === "assistant" &&
                Array.isArray(message.metadata.collection_candidates) && "allow_create_collection" in message.metadata) return null;
            const result = message.metadata.codex_work as { type?: string; version?: number } | undefined;
            const revisionIds = draftRevisionIds(result);
            const editedCase = revisionIds.length === 1 ? candidateCases.find(item => item.id === revisionIds[0]) : undefined;

            const [summary, ...notes] = result?.type === "generation" ? message.content.split("\n\n") : [message.content];
            const workflow = workflowByMessageId.get(message.id);
            const isLiveWorkflow = Boolean(currentJobId) &&
              !(workflow && terminalWorkflowStatuses.has(workflow.status)) &&
              (workflow?.job_id === currentJobId || message.related_job_id === currentJobId);
            const persistedStages = workflow?.stages ?? [];
            const renderedStages = summarizeWorkflowStages(
              isLiveWorkflow && liveStages.length
                ? liveStages
                    .filter((stage) => stage.name !== progress?.name)
                    .map((stage) => ({
                      stage: stage.name,
                      progress: stage.progress,
                      status: "completed",
                    }))
                : persistedStages).filter(stage => !isLiveWorkflow || stage.stage !== progress?.name);
            const report = message.metadata.analysis_report as CaseReviewReport | undefined;
            const conversationTask = tasks.find((task) => task.messageIds.includes(message.id));
            const hasReviewNotice = Boolean(conversationTask && (
              activeMutationTask ? showMutationNotice && activeMutationTask.id === conversationTask.id
                : activeChangeSet && message.metadata.change_set_id === activeChangeSet.id
            ));
            const reviewingThisTask = !workspaceClosed && viewMode === "plan" && workspaceTab === "review" &&
              selectedTask?.id === conversationTask?.id && !!conversationTask && !resultReadOnly &&
              (showCandidatePane ? batch.length > 0 : showTaskChangeSet);
            const hasTaskFlow = conversationTask?.message.id === message.id && !result && !message.metadata.workbench_agent;
            const querySnapshots = message.intent === "CASE_QUERY" && conversationTask?.message.id === message.id ? conversationTask.operation?.result.query_cases as TestCaseDto[] | undefined : undefined;
            const artifactVersion = Number(message.metadata.brief_version ?? 0);
            const reviewingPlan = artifactOpen && !planningPreview && selectedBrief?.version === artifactVersion;
            const reviewingScope = !artifactOpen && !workspaceClosed && viewMode === "plan" && workspaceTab === "plan" &&
              taskTab === "plan" && !resultReadOnly && resultVersion?.message.metadata.brief_version === artifactVersion &&
              !previewPlan && !coveragePlan;
            const isAdoptionReceipt = message.role === "assistant" && message.metadata.action === "candidates_committed"
              && message.metadata.collection_id === selectedCollection.id;
            const analysisCount = Number(
              message.metadata.target_count ?? message.metadata.checked_case_count ?? 0,
            );
            const hasAnalysisReport = Boolean(report);
            const showAnalysisDetails = !hasAnalysisReport;
            const affectedCaseCount = report ? new Set(report.findings.flatMap((finding) => finding.case_refs)).size : 0;
            const highFindingCount = report?.findings.filter((finding) => finding.severity === "high").length ?? 0;
            const isModificationConfirmation = message.role === "assistant" && message.metadata.modification_confirmation === true;
            const isHistoricalConfirmation = isModificationConfirmation && messages.findLast(item => item.metadata.modification_confirmation === true && item.metadata.operation_id === message.metadata.operation_id)?.id !== message.id;
            const isMutationSummary = !isModificationConfirmation && message.role === "assistant" &&
              ["CASE_GENERATE", "CASE_MODIFY", "CASE_DELETE"].includes(message.intent ?? "") &&
              (Boolean(message.metadata.change_set_id) || artifactVersion > 0 || Boolean(workflow));
            const resolvedChange = message.metadata.change_set_id ? messages.findLast((item) =>
              item.metadata.change_set_id === message.metadata.change_set_id && ["applied", "rejected"].includes(String(item.metadata.action)),
            ) : undefined;
            const mutationSummary = resolvedChange && resolvedChange.id !== message.id
              ? resolvedChange.metadata.action === "applied" ? pick("This change has been applied.", "此变更已应用。") : pick("This change was cancelled.", "此变更已取消。")
              : ["applied", "partially_reviewed", "rejected", "candidates_committed"].includes(String(message.metadata.action)) || message.status === "failed" || message.status === "cancelled"
              ? message.content
              : conversationTask?.operation?.result.no_changes || message.metadata.no_changes
                ? pick("Review complete. No changes are needed; existing cases are unchanged.", "检查已完成，无需修改，现有用例保持不变。")
              : artifactVersion > 0 && message.metadata.artifact_type === "test_brief"
                ? (workspace?.test_briefs.find(brief => brief.version === artifactVersion)?.content.asset_search_empty ? pick("No matching assets were found. Test points were planned from your requirements. ", "未找到测试对象一致的可用资产，已按当前需求规划测试点。") : "") + pick(`Test brief V${artifactVersion} is ready. Review it in the workspace.`, `测试说明 V${artifactVersion} 已准备好，请在工作区审阅。`)
                : message.status === "running"
                  ? pick("Processing your request. A summary will appear here; case results will appear in the workstation.", "正在处理请求。这里将展示结果摘要，用例结果将在工作区展示。")
                  : message.intent === "CASE_GENERATE"
                    ? pick("Candidate cases are ready for review in the workspace.", "候选用例已准备好，请在工作区审阅并纳入集合。")
                    : Number(message.metadata.task_revision ?? 1) > 1
                      ? pick(`Updated ${message.target_case_ids?.length ?? 0} cases this round. This task contains ${message.metadata.task_case_count ?? message.target_case_ids?.length ?? 0} cases for review.`, `本轮调整 ${message.target_case_ids?.length ?? 0} 条用例，本任务共 ${message.metadata.task_case_count ?? message.target_case_ids?.length ?? 0} 条用例待审阅，请在工作区确认。`)
                    : pick(`Prepared changes for ${message.target_case_ids?.length ?? 0} cases. Review and confirm them in the workspace.`, `已准备 ${message.target_case_ids?.length ?? 0} 条用例的变更，请在工作区审阅确认。`);
            const switchLabel = message.role === "user" && threadSwitchLabel(message.metadata.codex_thread_switch, pick);
            return (
              <Fragment key={message.id}>
              {switchLabel && <div className={switchStyles.boundary}>{switchLabel}</div>}
              <article
                id={`case-message-${message.id}`}
                className={`principle-message is-${message.role}`}
                tabIndex={-1}
              >
                <span>
                  {message.role === "assistant" && contextOperations.has(String(message.metadata.operation_id))
                    ? pick("Clarify requirements", "梳理需求") : messageLabel(
                    message.role,
                    message.intent,
                    message.metadata,
                    localizedIntentLabels,
                    pick("You", "你"),
                    pick("Test brief", "测试说明"),
                  )}
                </span>
                {hasAnalysisReport && (
                  <div className="principle-analysis-summary">
                    <div>
                      <strong>{pick("What I found", "检查结论")}</strong>
                      <p className="principle-review-answer">{report?.summary || pick("The review is complete. See the findings below.", "检查已完成，具体发现如下。")}</p>
                      <p className="principle-review-count">{pick(
                        `Checked ${analysisCount} cases. Found ${report?.findings.length ?? 0} groups (${highFindingCount} high priority), involving ${affectedCaseCount} case references. Changes require review and confirmation.`,
                        `已检查 ${analysisCount} 条用例，发现 ${report?.findings.length ?? 0} 组问题（高优先级 ${highFindingCount} 组），涉及 ${affectedCaseCount} 条用例引用。变更需审阅并确认。`,
                      )}</p>
                    </div>
                    <button type="button" onClick={() => navigateToReview(message.id)}>
                      {pick("View plan in workspace", "在工作区查看计划")}
                      {(report?.findings.length ?? 0) > 3 && ` · ${report?.findings.length}`}
                    </button>
                    {message.id === messages.findLast((item) => Boolean(item.metadata.analysis_report))?.id && (
                      <div className="principle-review-followups">
                        <span>{pick("Continue from these findings", "接下来可以")}</span>
                        <button type="button" disabled={busy || Boolean(prompt.trim())} onClick={() => {
                          editPrompt(pick(
                            `Explain the evidence and priorities for these findings, without changing cases: ${report?.summary} ${report?.findings.slice(0, 3).map((item) => item.title).join("; ")}`,
                            `请解释以下检查发现的依据和处理优先级，暂不修改用例：${report?.summary} ${report?.findings.slice(0, 3).map((item) => item.title).join("；")}`,
                          ));
                          promptRef.current?.focus();
                        }}>{pick("Discuss priorities", "继续分析处理优先级")}</button>
                        {message.intent === "COVERAGE_ANALYZE" && Boolean(report?.findings.length) && (
                          <button type="button" disabled={busy || Boolean(prompt.trim())} onClick={() => {
                            editPrompt(pick(
                              `Prepare additional candidate cases for the current collection based on these coverage suggestions, for my review before inclusion: ${report?.findings.map((item) => `${item.title}: ${item.recommendation}`).join("; ")}`,
                              `请针对以下覆盖建议，为当前集合补充候选用例，先供我审阅再纳入正式集合：${report?.findings.map((item) => `${item.title}：${item.recommendation}`).join("；")}`,
                            ));
                            promptRef.current?.focus();
                          }}>{pick("Draft missing cases", "补充遗漏用例")}</button>
                        )}
                        <small>{pick("Adds a draft to the composer for you to edit and send.", "点击填入输入框，可调整后发送。")}</small>
                      </div>
                    )}
                  </div>
                )}
                {isMutationSummary && !isLiveWorkflow && message.status !== "running" && (
                  <p className="principle-mutation-result">{mutationSummary}</p>
                )}
                {querySnapshots && <div className="principle-analysis-summary"><div><strong>{pick(`Found ${querySnapshots.length} cases`, `找到 ${querySnapshots.length} 条用例`)}</strong><p>{[...new Set(querySnapshots.map((item) => item.module))].join(" · ") || pick("No matching cases", "暂无匹配用例")}</p></div><button type="button" onClick={() => navigateToReview(message.id)}>{pick("View table", "查看结果表格")}</button></div>}
                <ConversationAttachments onOpenFile={openFile} metadata={message.metadata} />
                {message.role === "assistant" && <WorkbenchAgentActivity value={message.metadata.workbench_agent} />}
                {isModificationConfirmation && <CompactModificationConfirmation content={message.content} historical={isHistoricalConfirmation} />}
                {message.content && showAnalysisDetails && !isMutationSummary && !querySnapshots && !isModificationConfirmation && (
                  <Streamdown
                    className={message.role === "user" ? "chat-user-text" : undefined}
                    animated={{
                      animation: "fadeIn",
                      duration: 90,
                      easing: "ease-out",
                      sep: "char",
                      stagger: 8,
                    }}
                    caret="block"
                    isAnimating={isLiveWorkflow}
                  >
                    {summary}
                  </Streamdown>
                )}
                {notes.length > 0 && <details className="workbench-review-notes">
                  <summary>{pick("Review notes", "需人工核对的说明")}</summary>
                  <Streamdown>{notes.join("\n\n")}</Streamdown>
                </details>}
                {message.status === "awaiting_intent" && (
                  <div className="conversation-intent-confirmation">
                    <span>{pick("Choose what you want CasePilot to do:", "请选择这句话希望 CasePilot 执行的操作：")}</span>
                    <div>
                      {[
                        ...(message.intent && message.intent !== "UNRESOLVED" ? [message.intent] : []),
                        ...actionableIntents.filter((intent) => intent !== message.intent),
                      ]
                        .filter(
                          (intent): intent is ConversationIntent =>
                            Boolean(intent),
                        )
                        .map((intent) => (
                          <button
                            type="button"
                            key={intent}
                            disabled={busy}
                            onClick={() =>
                              void confirmPendingIntent(message.id, intent)
                            }
                          >
                            {localizedIntentActionLabels[intent]}
                          </button>
                        ))}
                    </div>
                  </div>
                )}
                {conversationTask?.message.id === message.id && conversationTask.operation?.status === "awaiting_target" && (
                  <div className="principle-review-followups">
                    <span>{pick("Reply below to clarify this task.", "直接在下方回复，即可补充当前任务。")}</span>
                    {message.metadata.modification_confirmation === true && (
                      <button type="button" disabled={busy || conversationRunning} onClick={() => void confirmModification(conversationTask.operation!.id)}>{pick("Confirm modification", "确认修改并生成建议")}</button>
                    )}
                    <button type="button" disabled={conversationRunning} onClick={() => { setResumeTaskId(conversationTask.id); promptRef.current?.focus(); }}>{pick("Provide details", "补充信息")}</button>
                    <button type="button" disabled={conversationRunning} onClick={() => { setResumeTaskId(""); void discardTask(conversationTask); }}>{pick("End task", "结束任务")}</button>
                  </div>
                )}
                {message.metadata.action === "new_conversation_required" && (
                  <div className="conversation-cross-collection">
                    <span>{pick("This conversation is locked to this collection and cannot make cross-collection changes.", "当前对话已锁定此集合，不会执行跨集合变更。")}</span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const collectionId = String(
                          message.metadata.requested_collection_id ?? "",
                        );
                        const operationId = String(
                          message.metadata.operation_id ?? "",
                        );
                        if (operationId && collectionId) {
                          void onContinueInNewConversation(
                            operationId,
                            collectionId,
                          );
                        }
                      }}
                    >
                      {pick("Start a conversation in that collection", "新建对话并打开该集合")}
                    </button>
                    <button
                      type="button"
                      className="is-secondary"
                      disabled={busy}
                      onClick={() => {
                        const operationId = String(
                          message.metadata.operation_id ?? "",
                        );
                        if (operationId) {
                          void onCancelOperation(operationId).then(async () => {
                            if (workspace) {
                              await readWorkspaceSnapshot(() => getConversation(workspace.id));
                            }
                          });
                        }
                      }}
                    >
                      {pick("Cancel this operation", "取消本次操作")}
                    </button>
                  </div>
                )}
                {!message.metadata.hidden_progress &&
                  (workflow || isLiveWorkflow) &&
                  (
                  <details
                    open={workflow?.status === "failed"}
                    className="principle-workflow is-compact"
                    data-status={workflow?.status ?? "running"}
                  >
                    <summary>{pick("Processing steps", "处理过程")} · {isLiveWorkflow ? pick("In progress", "进行中") : workflow?.status === "failed" ? pick("Failed", "未完成") : workflow?.status === "cancelled" ? pick("Stopped", "已停止") : pick("Completed", "已完成")}</summary>
                    {renderedStages.map((stage, index) => (
                      <div
                        key={`${stage.stage}-${index}`}
                        className={`principle-workflow-stage is-${stage.status}`}
                      >
                        {stage.status === "completed" ? <Check size={13} /> : <CircleAlert size={13} />}
                        <span>
                          {localizedWorkflowStageLabels[stage.stage] ?? pick("Processing task", "处理任务")}
                        </span>

                      </div>
                    ))}
                    {isLiveWorkflow && progress && (
                      <div className="principle-workflow-stage is-running">
                        <LoaderCircle className="auth-spinner" size={13} />
                        <span>
                          {localizedWorkflowStageLabels[progress.name] ?? pick("Processing", "正在处理")}
                        </span>
                        <small>{progress.progress}%</small>
                      </div>
                    )}
                    {workflow &&
                      terminalWorkflowStatuses.has(workflow.status) && (
                        <div
                          className={`principle-workflow-result is-${workflow.status}`}
                        >
                          {workflow.status === "completed"
                            ? pick("Completed", "处理完成")
                            : workflow.status === "cancelled"
                              ? pick("Stopped. You can edit or start again.", "已停止，可继续修改或重新开始")
                              : pick("Processing did not complete. Try again.", "处理未完成，请重试")}
                        </div>
                      )}
                    {message.status === "failed" &&
                      message.related_job_id &&
                      workflow?.status === "failed" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void retryFailedMessage(message.id)}
                        >
                          {pick("Retry this request", "重试本次请求")}
                        </button>
                      )}
                  </details>
                  )}
                {artifactVersion > 0 && message.role === "assistant" && message.metadata.artifact_type === "test_brief" && (
                  <button
                    type="button"
                    className="principle-artifact-link"
                    onClick={() => selectBriefVersion(artifactVersion)}
                  >
                    <FileUp size={14} />
                    {pick("Structured test brief", "结构化测试说明")} V{artifactVersion}.md
                  </button>
                )}
                {!reviewingPlan && workspace && activeBrief?.content.planning && activeBrief.status === "draft" && artifactVersion === activeBrief.version && message.metadata.artifact_type === "test_brief" &&
                  <PlanningReviewPanel key={`${workspace.id}:${activeBrief.version}`} workspaceId={workspace.id} version={activeBrief.version}
                    planning={activeBrief.content.planning} onApplied={() => void refreshWorkspace()} />}
                {isAdoptionReceipt && <AdoptionActions message={message} collection={selectedCollection} onOpenLibrary={onOpenLibrary} />}
                {conversationTask && !hasTaskFlow && !hasReviewNotice && !result && !isAdoptionReceipt && !message.metadata.space_catalog && message.role === "assistant" && !["KNOWLEDGE_QA", "UNRESOLVED"].includes(message.intent ?? "") && !hasAnalysisReport && !querySnapshots && !message.metadata.case_query && message.metadata.artifact_type !== "test_brief" && !message.metadata.workstation_task_id && (
                  <button type="button" className="principle-artifact-link" onClick={() => navigateToReview(message.id)}>
                    <Sparkles size={14} />{pick("View case result", "查看用例结果")}
                  </button>
                )}
                {!hasReviewNotice && Boolean(message.metadata.workstation_task_id) && <button type="button" className="principle-artifact-link" onClick={() => navigateToReview(String(message.metadata.workstation_task_id))}>{pick("Go to workstation review", "前往工作区审阅")}</button>}
                {!reviewingPlan && !reviewingScope && message.role === "assistant" && message.metadata.artifact_type === "test_brief"
                  && approvalMessage && message.id === approvalMessage.id && activeBrief?.status === "draft"
                  && !assetSelection && !blockingQuestions.length && activeBrief.content.generation_strategy !== "select"
                  && <div className="conversation-plan-approval">
                    <small>{pick("Review candidates before saving them to the collection.", "生成后可逐条审阅候选，确认纳入后才会写入正式集合。")}</small>
                    <div><button type="button"
                      disabled={conversationRunning || emptyScope}
                      onClick={() => void confirmBriefAndGenerate(activeBrief.version)}
                    >{pick(`Confirm V${activeBrief.version} & generate`, `确认 V${activeBrief.version} 并生成候选`)}{scopeCount}</button></div>
                  </div>}
                {hasTaskFlow && <ConversationTaskFlow tasks={[conversationTask]} labels={localizedIntentLabels}
                  reviewing={reviewingThisTask}
                  statusLabels={localizedOperationStatusLabels} busy={conversationRunning} onResume={(task) => void resumeTask(task)}
                  onResult={hasReviewNotice || message.metadata.workstation_task_id || message.metadata.artifact_type === "test_brief"
                    || isAdoptionReceipt || querySnapshots || message.metadata.case_query || hasAnalysisReport ? undefined : navigateToReview} />}
                {workspaceClosed && conversationTask?.message.id === message.id && !message.metadata.codex_work && !["failed", "cancelled", "superseded", "not_applied"].includes(conversationTask.status) && <ConversationCandidates conversation={workspace}
                  candidates={candidatesForTask(conversationTask, workspace).flatMap(item => {
                    const current = candidates.find(candidate => candidate.id === item.id);
                    return current?.included && !pendingCandidateRefs.includes(current.ref) ? [current] : [];
                  })} busy={conversationRunning || adoptionPending} onCommit={ids => void commitCandidates(ids)} onInspect={() => navigateToReview(conversationTask.id)} />}
                {message.role === "assistant" && workspace && parseCollectionProposal(message.metadata.workbench_collection_proposal)?.id === parseCollectionProposal(workspace.context.workbench_collection_proposal)?.id && <CollectionProposalConfirmation
                  key={parseCollectionProposal(workspace.context.workbench_collection_proposal)?.id} value={workspace.context.workbench_collection_proposal} conversationId={workspace.id} busy={conversationRunning} onResolved={async () => { const refreshed = await refreshWorkspace(); if (refreshed) await onCollectionsChanged(refreshed.id); }} />}
                {message.role === "assistant" && workspace && parseExecutionProposal(message.metadata.codex_execution_proposal)?.id
                    && parseExecutionProposal(message.metadata.codex_execution_proposal)?.id === parseExecutionProposal(workspace.context.codex_execution_proposal)?.id
                    && <ExecutionProposalConfirmation key={parseExecutionProposal(workspace.context.codex_execution_proposal)?.id}
                      value={workspace.context.codex_execution_proposal} conversationId={workspace.id} busy={conversationRunning} onResolved={refreshWorkspace} />}
                {result?.type === "test_design" && (designAvailable(Number(result.version))
                  ? <button type="button" className="flow-pack" onClick={() => openDesign(Number(result.version))}>
                      {pick("Review test design", "审阅测试设计")} · V{result.version}</button>
                  : <small>V{result.version} · {unavailableDesign}</small>)}
                {result?.type === "context_pack" && result.version === currentPack?.version &&
                  inContextMode && contextWaiting && currentPack && !pendingMessage && !depthChanged &&
                  <ContextQuestion pack={currentPack} disabled={contextBusy} draft={prompt} answer={text => {
                    editPrompt(text);
                    focusComposer();
                  }} />}
                {contextEnabled && result?.type === "context_pack" && pack && result.version === pack.version &&
                  <button type="button" className="principle-artifact-link" onClick={() => {
                    setContextChoice({ scope: contextScope, mode: pack.mode });
                    openContext();
                  }}><Layers3 size={14} />{pick("Review requirements", "查看需求梳理")} · v{pack.version}</button>}
                {message.intent === "CASE_QUERY" && message.role === "assistant" && !querySnapshots &&
                  !!queryReceipt(message.metadata.case_query, workspace?.collection_id) && <button type="button" className="principle-artifact-link"
                    onClick={() => navigateToReview(message.id)}><List size={14} />{pick("View results", "查看查询结果")}</button>}
                {result?.type === "generation" && candidates.length > 0 &&
                  <button type="button" className="principle-artifact-link" data-review-open={reviewingThisTask && !editedCase} onClick={() => {
                    if (!editedCase && conversationTask?.message.intent === "CASE_GENERATE") {
                      navigateToReview(conversationTask.id);
                      return;
                    }
                    showWorkspace();
                    if (editedCase) locateWorkspaceCase(editedCase.id);
                    else openCaseView("list", true);
                  }}>
                    <List size={14} />{editedCase ? pick("View updated draft", "查看修改后的候选") : pick("Review current drafts", "审阅当前候选")}</button>}
                {message.citations.length > 0 && (
                  <small>
                    {pick("Sources: ", "来源：")}
                    {message.citations.map((item) => item.label).join("、")}
                  </small>
                )}
              </article>
              </Fragment>
            );
            })}
            <ConversationTaskFlow tasks={tasks.filter(task => !messages.some(message => message.id === task.message.id))} labels={localizedIntentLabels} statusLabels={localizedOperationStatusLabels} busy={conversationRunning} onResume={(task) => void resumeTask(task)} onResult={navigateToReview} />
            {assetSelection && activeBrief && <article className="principle-message is-assistant">
              <p>{assetSelection.sources.length ? pick(`Found ${assetSelection.sources.length} same-object assets. Confirm the sources in the workspace before continuing.`, `找到 ${assetSelection.sources.length} 条同测试对象的可参考用例，请在工作区确认来源范围后继续。`) : pick("No eligible assets found. Open the workspace to choose the next step.", "未找到测试对象一致的可用资产，请在工作区查看下一步。")}</p>
              <button type="button" onClick={() => selectBriefVersion(activeBrief.version)}>{pick("Review sources in workspace", "在工作区确认来源")}</button>
            </article>}
                {activeBrief &&
                  (activeBrief.status === "draft" || pendingReuseBrief === scopeId) && assetReuseDecisions.length > 0 && (
                  <article className="principle-message is-assistant"><div className="conversation-intent-confirmation">
                    <strong>{pick("Confirm case collection reuse", "确认复用用例集")}</strong>
                    <p>{pick("Test object: ", "本次测试对象：")}{activeBrief.content.test_object}</p>
                    <p>{reuseCollectionNames.length ? reuseCollectionNames.join("、") : pick("Historical cases from case management", "用例管理中的历史用例")}</p>
                    <p>{pick("Only cases for the same test object may be reused. Confirm whether to use these suggestions before generating candidates.", "仅测试对象一致的用例可以复用。请确认是否使用这些复用建议，再生成候选用例。")}</p>
                    <div>
                      <button type="button" disabled={busy || conversationRunning || blockingQuestions.length > 0 || emptyScope} onClick={() => void confirmBriefAndGenerate(activeBrief.version, "reuse")}>{pick("Confirm reuse and generate", "确认复用并生成")}{scopeCount}</button>
                      <button type="button" disabled={busy || conversationRunning || blockingQuestions.length > 0 || emptyScope} onClick={() => void confirmBriefAndGenerate(activeBrief.version, "fresh")}>{pick("Generate without reuse", "不复用，生成新用例")}{scopeCount}</button>
                    </div>
                  </div></article>
                )}
            {workspace && workspace.collection_id === selectedCollection.id && <div
              className="chat-extras" hidden={pendingMessage !== null}>
              {!codexEnabled && currentCapabilities?.directGeneration && <div className="flow-heading">
                <PlanSwitch preference={toolPreferences.plan} disabled={conversationRunning} />
              </div>}
              {hasWorkflow && codexEnabled && <div className="flow-heading">
                {requestedCaseCount !== undefined && <small>
                  {pick(`Next generation · ${requestedCaseCount} new drafts`, `下次生成 · 新增 ${requestedCaseCount} 条候选`)}
                </small>}
                {!effectivePendingOperationId && !contextEnabled && !selectedIds.size && !excelCount &&
                  pendingFiles.some(file => !isVideoAttachment(file)) && <button type="button" className="flow-pack"
                    disabled={workflowDisabled} onClick={() => void runWorkflowAction("generate", [
                      pick("Draft cases using the attached requirements", "依据附件和以下需求生成待审用例"), prompt.trim(),
                    ].filter(Boolean).join("\n"))}>
                    {pick("From files", "用附件生成")}
                  </button>}
                {inContextMode && currentPack && <button type="button" className="flow-pack" onClick={openContext}>
                  {depthChanged ? pick("Review depth change", "查看新深度")
                    : contextWaiting ? pick("Needs input", "待补充") : contextReady ? pick("Pack v", "需求 V") + currentPack.version : pick("Rebuild", "需重建")}
                </button>}
                <PlanSwitch preference={toolPreferences.plan} disabled={workflowDisabled || savingContext} />
                <div className="flow-clarify">
                  <ContextSwitch enabled={contextEnabled}
                    disabled={contextBusy || savingContext} onToggle={() => void toggleContext()} />
                  {contextEnabled && <DepthPicker value={contextDepth} change={changeDepth}
                    disabled={contextBusy || savingContext} compact />}
                </div>
              </div>}
              {hasWorkflow && flow && <CaseActionReceipts flow={flow} />}
              {proposal?.kind === "execute_task" && proposal.status === "pending" &&
                (rawExecutionProposal as {source?: string}).source === "workbench" &&
                <ExecutionProposalConfirmation value={rawExecutionProposal} key={proposal.id}
                  conversationId={workspace.id} busy={conversationRunning} onResolved={refreshWorkspace} />}
              {(playlistDraftScope === playlistScope || manualPlaylist) && <WorkbenchPlaylistComposer
                  key={playlistScope} conversationId={workspace.id} collectionId={selectedCollection.id}
                  selectionVersion={acknowledgedSelection?.version ?? 0} rows={playlistCases}
                  visibleProposal={rawExecutionProposal} busy={conversationRunning}
                  beforeStage={async () => {
                    await ensureTargetSelectionSaved();
                    return !scopeRecovery.current && latestPlaylistScope.current === playlistScope;
                  }} onRefresh={async () => {
                    // A proposal restored after reload has no local draft. Keep its
                    // receipt visible when refreshing removes the pending state.
                    if (manualPlaylist && latestPlaylistScope.current === playlistScope) {
                      setPlaylistDraftScope(playlistScope);
                    }
                    return refreshWorkspace();
                  }} />}
            </div>}
            {pendingMessage !== null && (
              <article className="principle-message is-user" data-testid="pending-conversation-message">
                <span>{pick("You", "你")}</span>
                <ConversationAttachments onOpenFile={openFile} metadata={{ attachments: pendingFiles }} />
                <p className="chat-user-text" style={{ whiteSpace: "pre-wrap" }}>{pendingMessage || pick("Continue this task", "继续当前任务")}</p>
              </article>
            )}
            {pendingMessage !== null && !agentRun.view && (
              <article className="principle-message is-assistant" role="status" aria-live="polite" data-testid="scope-thinking">
                <span><LoaderCircle className="auth-spinner" size={16} /> {pick("Thinking…", "正在思考…")}</span>
                <p>{pick("Understanding your request and selecting relevant cases…", "正在理解你的需求并筛选相关用例…")}</p>
                <small aria-hidden="true">{pick(`Elapsed ${runningSeconds}s`, `已等待 ${runningSeconds} 秒`)}</small>
                {runningSeconds >= 20 && <p>{pick("Still analyzing. Selected cases will appear when ready.", "仍在分析中，完成后会展示选中的用例。")}</p>}
              </article>
            )}
            {conversationRunning && !agentRun.view && pendingMessage === null && <div className="case-conversation-running" role="status">
              <LoaderCircle size={16} className="auth-spinner" />
              <span>{runningLabel}{progress?.active_batches?.length ? pick(` · Processing ${progress.active_batches.length} batches`, ` · 同时处理 ${progress.active_batches.length} 批`) : progress?.batch_start_index && progress?.batch_count ? pick(` · Current batch: cases ${progress.batch_start_index}–${progress.batch_start_index + progress.batch_count - 1}`, ` · 当前批次：第 ${progress.batch_start_index}–${progress.batch_start_index + progress.batch_count - 1} 条`) : ""}{progress ? ` · ${progress.progress}%` : ""} · {pick(`Elapsed ${runningSeconds}s`, `已等待 ${runningSeconds} 秒`)}</span>
            </div>}
            <LiveAgentProgress run={agentRun.view} onCancel={() => void agentRun.cancel()} durableRun={durableFromConversation(workspace)} />
            {workspace && <DurableAgentProgress conversationId={workspace.id} value={durableFromConversation(workspace)} onRefresh={async id => { if (workspace.id === id) await refreshWorkspace(); }} />}
          </div>
        </div>

        {showMutationNotice && <div className="principle-change-set-link" role="status" data-testid="active-mutation-task-notice">
          <span>{pick("This task is still open. Further edits stay here until you accept or abandon it. Queries are separate tasks.", "当前任务尚未结束，后续修改将继续此任务；查询会单独建立任务。请在工作区完成采纳或放弃，之后才可开始新的生成或修改任务。")}</span>
          <button type="button" onClick={() => navigateToReview(activeMutationTask.id)}>{pick("Go to workstation review", "前往工作区审阅")}</button>
        </div>}
        {activeChangeSet && !activeMutationTask && (
          <div className="principle-change-set-link" data-review-open={!workspaceClosed && viewMode === "plan" &&
            workspaceTab === "review" && showTaskChangeSet && !showCandidatePane && selectedTaskChangeSet?.id === activeChangeSet.id}>
            <span>{activeChangeSet.status === "no_changes"
              ? pick("Review the unchanged result", "核对无需修改的结果")
              : pick(`${activeChangeSet.items.filter(needsReviewDecision).length} cases awaiting change review`, `${activeChangeSet.items.filter(needsReviewDecision).length} 条用例待审阅变更`)}</span>
            <button type="button" onClick={() => navigateToReview(tasks.find((task) => task.message.metadata.change_set_id === activeChangeSet.id)?.id)}>{pick("Review changes", "审阅变更")}</button>
          </div>
        )}

        <form className="principle-composer" onSubmit={submitMessage}>

          {showOperationPlan && operationPlan && (
              <ol className="conversation-operation-plan" aria-label={pick("Multi-action progress", "多意图执行进度")}>
                {pendingIntentOperations.map((operation) => (
                  <li key={operation.id} data-status={operation.status}>
                    <span>{operation.sequence + 1}</span>
                    <strong>{localizedIntentActionLabels[operation.intent]}</strong>
                    <small>
                      {localizedOperationStatusLabels[operation.status] ?? pick("Processing", "处理中")}
                    </small>
                    {operation.status === "awaiting_intent" && (
                      <div className="conversation-operation-confirmation">
                        {actionableIntents.map((intent) => (
                          <button
                            type="button"
                            key={intent}
                            disabled={conversationRunning}
                            onClick={() => void confirmOperation(operation.id, intent)}
                          >
                            {localizedIntentActionLabels[intent]}
                          </button>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          {rewriteStatus !== "idle" && rewriteStatus !== "selected" && (
            <div
              className={`principle-rewrite-status is-${rewriteStatus}`}
              aria-label={pick("AI rewrite status", "AI 改写状态")}
              aria-live="polite"
            >
              <span className="principle-rewrite-status__icon">
                {rewriteStatus === "running" ? (
                  <LoaderCircle size={16} />
                ) : rewriteStatus === "review" ? (
                  <Sparkles size={16} />
                ) : (
                  <CheckCircle2 size={16} />
                )}
              </span>
              <span>
                <strong>
                  {rewriteStatus === "running"
                    ? (activeRewriteOperation ? localizedIntentLabels[activeRewriteOperation.intent] : pick("Working", "正在处理"))
                    : rewriteStatus === "review"
                      ? pick("Rewrite complete, awaiting review", "改写完成，等待审阅")
                      : pick("Changes applied", "修改已应用")}
                </strong>
                <small>
                  {rewriteStatus === "running"
                    ? pick(`Working on ${activeRewriteTargets.length} cases. Review results in the workspace.`, `正在处理 ${activeRewriteTargets.length} 条用例，请在工作区审阅结果。`)
                    : rewriteStatus === "review"
                      ? pick("Review the field differences; only confirmed changes will be saved", "请检查字段差异；确认后才保存所选修改")
                      : pick("Saved as a new version and synced to the workspace", "已保存为新版本，工作区内容已同步更新")}
                </small>
              </span>
              {rewriteStatus === "running" && (
                <i className="principle-rewrite-status__track" aria-hidden="true" />
              )}
            </div>
          )}
          {pendingMessage === null && <ConversationAttachments pending onImportExcel={onImportExcel} onOpenFile={openFile} disabled={conversationRunning || uploading}
            excelReference={codexEnabled && !effectivePendingOperationId ? {
              build: contextEnabled, disabled: workflowDisabled,
              onStart: () => runWorkflowAction("reference_excel", [
                pick("Draft new cases from Excel examples", "参考 Excel 中的用例生成新候选，保留原始示例"),
                prompt.trim(),
              ].filter(Boolean).join("\n")),
            } : undefined}
            metadata={{ attachments: pendingFiles }} uploads={attachments} onRemove={id => void removeAttachment(id)}
            onDismissUpload={id => setAttachments(current => current.filter(file => file.id !== id))} />}
          {resumeTaskId && <div className="case-conversation-running"><span>{pick("Replying to task clarification", "正在补充当前任务信息")}</span><button type="button" disabled={conversationRunning} onClick={() => setResumeTaskId("")}>{pick("Cancel reply", "取消补充")}</button></div>}
          {refineSourceId && <p role="status">{pick("Refining the selected result; earlier edits will be preserved.", "正在继续调整所选结果；未要求改变的已有修改将保留。")} <button type="button" onClick={() => setRefineSourceId("")}>{pick("Cancel", "取消续改")}</button></p>}
          {imageBlocked && <p role="alert">{filesOnly && codexEnabled ? pick(
        "Images will be sent for preview only. Select a vision model to analyze them.",
        "当前模型不支持图片。单独发送可预览，分析图片请切换视觉模型。",
      ) : pick(
            "The selected model cannot read images. Switch models or remove the image before sending.",
            "当前模型不支持图片，请切换支持图片的模型或移除图片附件后发送。",
          )}</p>}
          {workspace?.collection_id === selectedCollection.id && !scopeTransition && !loading &&
            (!conversationId || workspace.id === conversationId) && <ChatReferences targets={selectedTargets}
              selection={acknowledgedSelection?.active_collection_id === selectedCollection.id ? acknowledgedSelection : null}
              cases={cases} candidates={candidates} draftNumbers={draftNumbers}
              pending={selectionSync.pending} disabled={conversationRunning || candidateSaving}
              onKeepDrafts={codexThread && mixedReferences && !selectionPending && !savingContext
                ? () => void selectPins(selectedDraftPins) : undefined}
              onRemove={toggleTarget} onClear={clearTargetSelection} />}
          {workspace && !conversationRunning && promptRevision !== Number(workspace.context.draft_revision ?? 0) &&
            <details className="workbench-composer-hint workbench-draft-conflict">
              <summary>{pick("Draft changed in another window. Autosave paused. Compare drafts.",
                "其他窗口已更新草稿，已暂停自动保存。展开核对两份内容。")}</summary>
              <p>{String(workspace.context.draft_text || pick("Empty draft", "空草稿"))}</p>
              <button type="button" onClick={() => {
                removeLocalDraft(workspace.id, prompt, promptRevision);
                pendingDraftEdit.current = null;
                setPromptRevision(Number(workspace.context.draft_revision ?? 0));
                setPrompt(String(workspace.context.draft_text ?? ""));
              }}>{pick("Discard local edits and use this draft", "放弃本地修改并使用此草稿")}</button>
            </details>}
          <textarea
            onPaste={event => { const files = clipboardImages(event.clipboardData); if (files.length) { event.preventDefault(); void handleFiles(files); } }}
            ref={promptRef}
            value={prompt}
            onChange={(event) => editPrompt(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (event.repeat) return;
              const form = event.currentTarget.form;
              const submitButton = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
              if (submitButton && !submitButton.disabled) form?.requestSubmit(submitButton);
            }}
            title={inContextMode && depthChanged ? pick("Rebuild at the new depth first", "请先按新深度重新梳理")
              : pick("Enter to send, Shift+Enter for a new line", "回车发送，Shift+回车换行")}
            placeholder={
              inContextMode && !conversationRunning
                ? depthChanged ? pick("Optional details for the new review…", "可继续输入补充内容，重新梳理时一起提交…")
                  : currentPack?.status === "blocked" ? pick("Add a missing rule when known…", "确认规则后，可输入文字或录音补充…")
                  : contextWaiting ? pick("Choose an answer, type or dictate…", "点选答案、输入文字或录音补充…")
                  : contextReady && currentPack.partial ? pick("Review the confirmed scope in Context", "请在「需求梳理」核对已明确的范围")
                  : contextReady && directGeneration ? pick("Enter to draft cases, or add details…", "回车生成候选用例，也可补充要求…")
                  : contextReady
                  ? pick("Enter to generate test points, or add details…", "回车生成测试点，也可补充要求…")
                  : pick("Describe the feature to build context…", "输入测试目标，回车梳理需求…")
                : conversationRunning ? pick("Describe an adjustment, then pause to continue…", "可输入调整要求，暂停当前任务后继续…") : effectivePendingOperationId
                ? pick("Describe which cases to change and how…", "说明要修改哪些用例、如何修改…")
                : conversationCases.length
                  ? pick("Ask about cases or describe a change…", "查询用例，或用编号、标题说明要修改的用例和内容…")
                : codexEnabled ? pick("Describe a requirement or a change…", "输入测试需求，或说明要修改的内容…")
                : pick("Continue refining the test brief, maintain test cases, or ask about the requirements…", "继续修改测试说明、维护当前用例，或询问需求内容…")
            }
            aria-label={pick("Conversation message", "对话消息")}
            rows={2}
            disabled={(conversationRunning && !currentJobId) || !workspace}
          />
          {(filesOnly || inContextMode) && <p className="workbench-composer-hint">{filesOnly
            ? pick("Enter sends files only. Add instructions to generate cases.", "回车仅发送附件。可输入需求后生成用例。")
            : depthChanged ? pick("Rebuild at the new depth in Requirements review or switch back to continue.",
                "请在「需求梳理」按新深度重新梳理，或切回原深度继续。")
            : contextWaiting ? pick("Enter submits your answer", "回车提交补充")
            : correcting ? pick("Enter updates Context", "回车更新需求")
            : contextReady && currentPack.partial ? pick("Confirm the scope in Context", "请在「需求梳理」确认已明确范围")
            : contextReady && directGeneration ? pick("Enter confirms requirements and drafts cases", "回车确认需求并生成候选")
            : contextReady ? pick("Enter confirms requirements and generates test points", "回车确认需求并生成测试点")
            : directGeneration ? pick("Enter reviews requirements before drafting cases", "回车先梳理需求，核对后再生成候选")
            : pick("Enter reviews requirements before generating test points", "回车先梳理需求，核对后再生成测试点")}</p>}
          <div>
            <input
              ref={fileRef}
              hidden
              type="file"
              accept={attachmentAccept}
              multiple
              disabled={uploading || conversationRunning || !workspace || !spaceId}
              onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; void handleFiles(files); }}
            />
            <button
              type="button"
              className="is-icon"
              onClick={() => fileRef.current?.click()}
              disabled={uploading || conversationRunning || !workspace || !spaceId}
              aria-label={pick("Add attachment", "添加附件")}
            >
              {uploading ? (
                <LoaderCircle className="auth-spinner" size={18} />
              ) : (
                <Paperclip size={18} />
              )}
            </button>
            {workspace && <Dictation key={workspace.id} space={spaceId} available={currentCapabilities?.dictation}
              format={currentCapabilities?.dictationFormat}
              disabled={conversationRunning || uploading || savingContext} onBusy={setDictating}
              onText={text => { editPrompt([prompt, text].filter(Boolean).join("\n")); focusComposer(); }} />}
            <ConversationTools tools={tools} projectPicker={project.picker} disabled={conversationRunning || !workspace}
              reuse={currentCapabilities?.agent ? toolPreferences.reuse : undefined}
              caseActions={hasWorkflow && workspace ? close =>
                <CaseActions onDismiss={close} projectChanged={project.changed}
                  workspace={workspace} instructions={prompt} hasExcel={!!excelCount} selected={selectedIds.size}
                  requestedCaseCount={requestedCaseCount}
                  onCaseCount={codexEnabled ? count => setDraftCount(count ? { scope: contextScope, count } : undefined) : undefined}
                  readyMode={readyMode}
                  included={selectedCandidatesNeedReview || adoptionPending ? 0 : includedCandidates.length}
                  disabled={workflowDisabled}
                  selectionVersion={acknowledgedSelection?.version ?? 0}
                  pending={proposal?.status === "pending"} onAction={(action, content) => void runWorkflowAction(action, content)}
                  onMatches={() => {
                    const query = resultTasks.find(item => item.message.metadata.case_query);
                    navigateToReview(query?.id);
                    if (!query) setTaskFocus({ id: planMessageId, tab: "query", querySnapshot: true });
                  }}
                  onCommit={() => void commitCandidates()}
                  onPlaylist={() => void selectPins((flow?.adopted ?? []).map(item => ({
                    ref: "asset:" + item.case_id, version: item.revision_id,
                  })), true)}
                  onTask={(id, description) => void workflowAction(async () => {
                    await prepareFollowupTask(workspace.id, id, description);
                    setPlaylistDraftScope("");
                    await refreshWorkspace();
                  })} /> : undefined} />
            <select
              aria-label={pick("Generation model", "生成模型")}
              value={effectiveModelId}
              title={models.find(model => model.id === effectiveModelId)?.label}
              onChange={(event) => {
                const nextModelId = event.target.value;
                setModelId(nextModelId);
                if (workspace) {
                  void updateWorkspaceState(workspace.id, {
                    model_id: nextModelId,
                    expected_collection_id: workspace.collection_id,
                  }).catch(() => undefined);
                }
              }}
              disabled={conversationRunning}
            >
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
            {conversationRunning && currentJobId ? (
              <button
                type="button"
                className="principle-stop"
                onClick={() => void stopGeneration()}
              >
                <Square size={16} /> {pick("Stop running task", "停止运行中的任务")}
              </button>
            ) : conversationRunning ? (
              <button className="chat-send" type="button" disabled aria-label={pick("Processing", "正在处理")}>
                <LoaderCircle className="auth-spinner" size={16} />
              </button>
            ) : (
              <button
                type="submit"
                className="chat-send"
                disabled={sendDisabled}
                aria-label={pick("Send", "发送")}
                title={pick("Send (Enter)", "发送（回车）")}
              >
                <ArrowUp size={20} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </form>
      </aside>

      <div
        className="principle-resizer"
        role="separator"
        aria-label={pick("Resize conversation panel", "调整对话区域宽度")}
        aria-orientation="vertical"
        aria-valuemin={320}
        aria-valuemax={720}
        aria-valuenow={chatWidth}
        tabIndex={0}
        onPointerDown={(event) => startPanelResize("chat", event)}
        onDoubleClick={() => resetPanelWidth("chat")}
        onKeyDown={(event) => {
          if (event.key.startsWith("Arrow")) event.preventDefault();
          resizeWithKeyboard("chat", event.key);
        }}
      >
        <i />
      </div>

      <main id="workbench-results" className="principle-canvas" tabIndex={-1}>
        <header>
          <div>
            <div className="principle-title-row">
              <button type="button" className="workbench-chat-toggle" aria-controls="workbench-chat"
                aria-expanded={!chatCollapsed}
                title={chatCollapsed ? pick("Show conversation", "显示对话") : pick("Hide conversation", "收起对话")}
                aria-label={chatCollapsed ? pick("Show conversation", "显示对话") : pick("Hide conversation", "收起对话")}
                onClick={() => setChatCollapsed(value => !value)}>
                {chatCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
              </button>
              <span className="workbench-breadcrumb" title={spaceName}>{spaceName}</span>
              <h1 title={selectedCollection.name}>{selectedCollection.name}</h1>
              {!briefAlreadyConfirmed && <CollectionStatusBadge status={collectionStatus} />}
            </div>
            <p>
              {(briefAlreadyConfirmed || phase !== "candidate_review") && <>
                {briefAlreadyConfirmed ? pick("Test brief confirmed", "测试说明已确认")
                  : previewPlan ? pick("Test points awaiting confirmation", "测试点待确认")
                  : localizedPhaseLabels[phase] ?? pick("Workspace restored", "工作区已恢复")} · {" "}
              </>}
              {pick("This conversation only maintains this collection", "本对话仅维护此集合")}
            </p>
          </div>
          <div className="principle-canvas-actions">
            {renderActions?.({
              mode: "workspace",
              collectionId: selectedCollection.id,
              openCurrentCollection: onOpenLibrary,
              conversationId: workspace?.id ?? conversationId,
              ...extensionSelection(
                acknowledgedSelection, playlistCases, selectedCollection.id,
                selectionPending,
              ),
              busy: conversationRunning || selectionPending,
            })}
            {visibleCases.length > 0 && !artifactOpen && (viewMode === "list" || viewMode === "map") && (
              <button
                type="button"
                aria-label={inspectorCollapsed ? pick("Show case details", "显示用例详情") : pick("Hide case details", "隐藏用例详情")}
                title={inspectorCollapsed ? pick("Show case details", "显示用例详情") : pick("Hide case details", "隐藏用例详情")}
                aria-pressed={!inspectorCollapsed}
                data-details-toggle
                onClick={() => { if (inspectorCollapsed) { setInspectorHidden(false); focusInspector(); } else closeInspector(); }}
              >
                <PanelRight size={17} />
                <span>{inspectorCollapsed
                  ? pick("Show case details", "显示用例详情")
                  : pick("Hide case details", "隐藏用例详情")}</span>
              </button>
            )}
            <button type="button" onClick={onOpenHistory} aria-label={pick("Conversation history", "历史对话")} title={pick("Conversation history", "历史对话")}>
              <History size={17} />
              <span>{pick("Conversation history", "历史对话")}</span>
            </button>
            <button type="button" className="workbench-close-workspace" aria-controls="workbench-results"
              aria-label={pick("Close workspace", "关闭工作区")} title={pick("Close workspace", "关闭工作区")}
              onClick={closeWorkspace}>
              <X size={17} />
            </button>
          </div>
        </header>


        {currentCheck && <div className={`principle-banner ${currentCheck.status === "verified" ? "is-success" : currentCheck.status === "unknown" ? "is-error" : ""}`} role="status">
          {currentCheck.status === "checking" ? <>
            <LoaderCircle className="auth-spinner" size={17} />
            <span>{pick("Checking the adoption receipt…", "正在核对入库结果…")}</span>
          </> : currentCheck.status === "unknown" ? <>
            <CircleAlert size={17} />
            <span>{pick("Could not verify the receipt. Check again before submitting more drafts.", "暂时无法确认入库结果，请先核对回执。")}</span>
            <button type="button" disabled={conversationRunning} onClick={() => void checkAdoption(currentCheck.request)}>
              {pick("Check receipt", "核对入库结果")}
            </button>
          </> : <>
            <Check size={17} />
            <span>{pick(`Verified adoption of ${Object.keys(currentCheck.request.versions).length} drafts.`,
              `已核实 ${Object.keys(currentCheck.request.versions).length} 条候选入库。`)}</span>
            <button type="button" aria-label={pick("Dismiss notification", "关闭提示")} onClick={() => setAdoptionCheck(null)}><X size={16} /></button>
          </>}
        </div>}
        {error && (
          <div className="principle-banner is-error" role="alert">
            <CircleAlert size={17} />
            <span>{error}</span>
            <button type="button" aria-label={pick("Dismiss notification", "关闭提示")} onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}

        {planningPreview ? (
          <section className="principle-brief planning-live-preview" aria-label={pick("Live test planning", "实时测试规划")}>
            <header className="principle-brief-toolbar">
              <div className="principle-brief-identity">
                <LoaderCircle className="auth-spinner" size={19} />
                <div>
                  <strong>{planningPreview.test_object || pick("Test planning", "测试规划")}</strong>
                  <span role="status">{planningProgress?.total_batches
                    ? pick(`${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} batches complete · ${planningProgress.test_point_count ?? 0} test points ready`,
                      `已完成 ${planningProgress.completed_batches ?? 0}/${planningProgress.total_batches} 批 · ${planningProgress.test_point_count ?? 0} 个测试点已就绪`)
                    : pick("Requirements ready · Organizing features", "需求说明已就绪 · 正在拆解功能点")}</span>
                </div>
              </div>
              <div className="planning-live-progress">
                <progress aria-label={pick("Planning progress", "规划进度")} value={planningProgress?.progress ?? 22} max={100} />
                <span>{planningProgress?.progress ?? 22}%</span>
              </div>
            </header>
            <div className="principle-brief-guidance">
              {pick("Completed batches appear below. You can confirm the plan when all batches finish.", "每完成一批就显示在下方，全部完成后即可确认规划并生成用例。")}
              {!!planningProgress?.active_batches?.length && <p>{pick("Generating: ", "正在生成：")}{planningProgress.active_batches.map(batch => batch.features.join("、")).join("；")}</p>}
            </div>
            <p className="planning-live-objective">{planningPreview.test_objective}</p>
            <div className="planning-live-features">
              {planningPreview.planning?.feature_points.map(feature => {
                const points = planningPreview.planning!.test_points.filter(point => point.feature_point_ids.includes(feature.id));
                return <details key={feature.id} open>
                  <summary>{feature.name} · {points.length ? pick(`${points.length} test points ready`, `${points.length} 个测试点已就绪`) : pick("Pending", "等待生成")}</summary>
                  <p>{feature.description}</p>
                  <ul>{points.map(point => <li key={point.id}><strong>{point.title}</strong><p>{point.objective}</p></li>)}</ul>
                </details>;
              })}
            </div>
          </section>
        ) : artifactOpen && selectedBrief ? (
          <section className="principle-brief" tabIndex={-1} aria-label={pick("Test planning workspace", "测试规划工作区")}>
            <header className="principle-brief-toolbar">
              <div className="principle-brief-identity">
                <Sparkles size={19} />
                <strong>{pick("Structured test brief", "结构化测试说明")}</strong>
                <select
                  aria-label={pick("Test brief version", "测试说明版本")}
                  value={selectedBrief.version}
                  onChange={(event) =>
                    selectBriefVersion(Number(event.target.value), false)
                  }
                >
                  {workspace?.test_briefs
                    .slice()
                    .reverse()
                    .map((brief) => (
                      <option key={brief.id} value={brief.version}>
                        V{brief.version}
                        {brief.status === "confirmed"
                          ? pick(" · Confirmed", " · 已确认")
                          : brief.status === "superseded"
                            ? pick(" · Superseded", " · 历史已失效")
                            : pick(" · Autosaved draft", " · 自动保存草稿")}
                      </option>
                    ))}
                </select>
              </div>
              <details className="principle-brief-more">
                <summary>{pick("More", "更多")}</summary>
                <div>
                  <button type="button" onClick={() => void copyBrief()}><Copy size={16} />{pick("Copy", "复制")}</button>
                  <button type="button" onClick={() => void saveBriefFile()}><Download size={16} />{pick("Download .md", "下载 .md")}</button>
                </div>
              </details>
              {!!selectedBrief.content.planning?.test_points?.length && <div className="principle-brief-views">
                <button type="button" aria-pressed={briefView === "map"} onClick={() => setBriefView("map")}>{pick("Planning map", "规划脑图")}</button>
                <button type="button" aria-pressed={briefView === "text"} onClick={() => setBriefView("text")}>{pick("Test brief", "测试说明")}</button>
              </div>}
              {(visibleCases.length > 0 || viewMode === "plan") && (
                <button type="button" onClick={() => { setArtifactOpen(false); focusCaseView(); }}>
                  {viewMode === "plan" && workspaceTab === "plan"
                    ? pick("Back to test plan", "返回测试计划") : pick("Back to test cases", "返回用例")}
                </button>
              )}
              {selectedBrief.version === activeBrief?.version &&
                activeBrief.content.generation_strategy !== "select" &&
                ["draft", "confirmed"].includes(activeBrief.status) &&
                ["brief_review", "candidate_review", "maintenance"].includes(phase) && (
                  <button
                    type="button"
                    className="is-primary"
                    aria-label={busy ? pick("Starting generation…", "正在启动生成…") : generateLabel + scopeCount}
                    onClick={() => void confirmBriefAndGenerate(selectedBrief.version)}
                    disabled={conversationRunning || Boolean(assetSelection) || blockingQuestions.length > 0 || emptyScope}
                  >
                    {busy ? (
                      <LoaderCircle className="auth-spinner" size={16} />
                    ) : (
                      <Check size={16} />
                    )}
                    {busy ? pick("Starting generation…", "正在启动生成…") : <>
                      <span className="planning-generate-label">{generateLabel}{scopeCount}</span>
                      <span className="planning-generate-compact">{activeBrief.status === "confirmed"
                        ? pick("Regenerate", "再次生成") : pick("Generate", "生成候选")}{scopeCount}</span>
                    </>}
                  </button>
                )}
            </header>
            {assetSelection && activeBrief && <GenerationAssets selection={assetSelection} scope={selectedAssetScope} onScopeChange={ids => setAssetScope({ version: activeBrief.version, ids })} selected={selectedAssetIds} busy={busy || conversationRunning} preview
              onChange={ids => setAssetChoice({ version: activeBrief.version, ids })} onConfirm={() => void confirmAssetSelection()} />}
            {notice && <p role="status" className="principle-brief-guidance">{notice}</p>}
            <div className="planning-insights">
              <PlanningCoverageReview planning={selectedBrief.content.planning} />
              {selectedBrief.content.planning?.reuse && <details className="principle-brief-strategy">
                <summary><span>{pick("Generation strategy", "生成策略")} · </span>{({fresh: pick("Fresh", "全新生成"), regression: pick("Regression", "回归补充"), change: pick("Change-based", "按变更生成")})[selectedBrief.content.planning.reuse.strategy]}</summary>
                <p>{pick("Inspect each test point to review the original case and choose reuse, regeneration, or exclusion. Confirm after reviewing your choices.", "点击测试点的「查看关联与复用依据」，检查历史用例，选择使用建议、重新生成或不纳入本次，再确认生成候选。")}</p>
              </details>}
              {workspace && selectedBrief.content.planning && selectedBrief.status === "draft" &&
                <PlanningReviewPanel key={`${workspace.id}:${selectedBrief.version}`} workspaceId={workspace.id} version={selectedBrief.version}
                  planning={selectedBrief.content.planning} onApplied={() => void refreshWorkspace()} />}
            </div>
            {(!selectedBrief.content.planning?.test_points?.length || briefView === "text") && <div className="principle-brief-guidance">
              {pick("This is a read-only Markdown artifact. Use the CasePilot conversation on the left to make changes.", "这是一份只读 Markdown 产物。如需调整，请在左侧与 CasePilot 对话。")}
            </div>}
            {briefView === "map" && !!selectedBrief.content.planning?.test_points?.length && <TestPlanningMap
              key={`${workspace?.id}:${selectedBrief.version}:${planningFocusPointId}`}
              initialPointId={planningFocusPointId}
              planning={selectedBrief.content.planning}
              showCoverageReview={false}
              caseLinks={(workspace?.planning_case_links ?? []).filter(link => link.brief_version === selectedBrief.version)}
              existingCases={cases}
              onOpenCase={locateWorkspaceCase}
              onLinkCase={async (pointId, item, remove) => {
                if (!workspace) return;
                setBusy(true); setError(""); setNotice("");
                try {
                  await savePlanningCaseLink(workspace.id, { brief_version: selectedBrief.version, test_point_id: pointId,
                    test_case_id: item.id, revision_id: item.current_revision_id, remove });
                  await refreshWorkspace();
                  setSelectedBriefVersion(selectedBrief.version); setArtifactOpen(true);
                  setNotice(remove ? "关联已解除" : "用例已关联测试点");
                } catch (caught) { setError(caught instanceof Error ? caught.message : "关联保存失败"); }
                finally { setBusy(false); }
              }}
              generatedPointIds={candidates.filter(candidate => workspace && candidateBrief(workspace, candidate)?.version === selectedBrief.version).flatMap(candidate => candidate.snapshot.test_point_ids ?? [])}
              candidates={candidates.filter(candidate => workspace && candidateBrief(workspace, candidate)?.version === selectedBrief.version)}
              onOpenCandidate={locateWorkspaceCase}
              title={selectedBrief.content.test_object.length > 120 ? selectedCollection.name : selectedBrief.content.test_object}
              busy={busy}
              editable={selectedBrief.version === activeBrief?.version && !assetSelection && !conversationRunning && blockingQuestions.length === 0}
              selection={selectedBrief.id === activeBrief?.id && pointScope.explicit ? selectedPointIds : undefined}
              onSelectionChange={selectPoints}
              onGenerate={() => void confirmBriefAndGenerate(selectedBrief.version)}
              onChooseReuse={async (pointId, choice) => {
                if (!workspace || !selectedBrief.content.planning?.reuse) return;
                setNotice("");
                setBusy(true);
                setError("");
                try {
                  const content = structuredClone(selectedBrief.content);
                  const choices = { ...content.planning!.reuse!.user_choices };
                  if (choice === "suggested") delete choices[pointId];
                  else choices[pointId] = choice;
                  content.planning!.reuse!.user_choices = choices;
                  const saved = await saveTestBrief(workspace.id, content, selectedBrief.version);
                  await refreshWorkspace();
                  setSelectedBriefVersion(saved.version);
                  setArtifactOpen(true);
                  setNotice(pick("Selection saved", "处理方式已保存"));
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "处理方式保存失败");
                } finally { setBusy(false); }
              }}
              onChooseMany={async (pointIds, choice) => {
                if (!workspace || !selectedBrief.content.planning?.reuse) return;
                setNotice("");
                setBusy(true);
                setError("");
                try {
                  const content = structuredClone(selectedBrief.content);
                  const choices = { ...content.planning!.reuse!.user_choices };
                  for (const pointId of pointIds) {
                    if (choice === "suggested") delete choices[pointId];
                    else choices[pointId] = choice;
                  }
                  content.planning!.reuse!.user_choices = choices;
                  const saved = await saveTestBrief(workspace.id, content, selectedBrief.version);
                  await refreshWorkspace();
                  setSelectedBriefVersion(saved.version);
                  setArtifactOpen(true);
                  setNotice(pick("Selection saved", "处理方式已保存"));
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "处理方式保存失败");
                } finally { setBusy(false); }
              }}
              onSavePoint={async (pointId, title, scenario, confirmedObjective) => {
                if (!workspace || !selectedBrief.content.planning) return;
                setBusy(true);
                setError("");
                try {
                  const content = structuredClone(selectedBrief.content);
                  const point = content.planning!.test_points.find((item) => item.id === pointId)!;
                  point.title = title;
                  point.scenario = scenario;
                  if (point.executable === false && confirmedObjective) {
                    point.objective = confirmedObjective;
                    point.executable = true;
                    point.executable_analysis = "已人工复核测试目标和预期依据";
                  }
                  const saved = await saveTestBrief(workspace.id, content, selectedBrief.version);
                  await refreshWorkspace();
                  setSelectedBriefVersion(saved.version);
                  setArtifactOpen(true);
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "规划保存失败");
                } finally { setBusy(false); }
              }}
            />}
            {(!selectedBrief.content.planning?.test_points?.length || briefView === "text") && <PlanningBoundarySamples planning={selectedBrief.content.planning} />}
            {(!selectedBrief.content.planning?.test_points?.length || briefView === "text") && <article className="principle-markdown" aria-label={pick("Structured test brief", "结构化测试说明")}>
              <Streamdown key={selectedBrief.id}>
                {selectedBrief.markdown_content}
              </Streamdown>
            </article>}
            {selectedBrief.version === activeBrief?.version &&
              blockingQuestions.length > 0 && (
                <div className="principle-brief-blocker">
                  <CircleAlert size={17} />
                  {pick("The test target is not clear yet. Add details in the conversation before generating test cases.", "尚未明确测试对象，请先通过对话补充，再生成用例。")}
                </div>
              )}
          </section>
        ) : workspace ? (
          <section className="principle-case-area" data-view={viewMode}>
            <div className="case-navigation">
              <nav className="principle-viewbar" aria-label={pick("Workbench sections", "工作台分区")}>
                <div>
                  <button type="button" aria-pressed={showingCases && !reviewingDrafts} aria-label={pick("Test cases", "测试用例")}
                    className={showingCases && !reviewingDrafts ? "is-active" : ""} onClick={() => openCaseView("list", false)}>
                    <BookOpenCheck size={16} aria-hidden="true" />
                    <span>{pick("Test cases", "测试用例")}</span><span className="view-short">{pick("Cases", "用例")}</span>
                    {candidates.length > 0 && cases.length}
                  </button>
                  <button type="button" aria-pressed={showingDesign} aria-label={pick("Test design", "测试设计")}
                    className={showingDesign ? "is-active" : ""} onClick={() => openTaskSection(true)}>
                    <GitFork size={16} aria-hidden="true" />
                    <span>{pick("Test design", "测试设计")}</span><span className="view-short">{pick("Design", "设计")}</span>
                  </button>
                  <button type="button" aria-pressed={showingWorkspace} aria-label={pick("Case workspace", "用例工作区")}
                    className={showingWorkspace ? "is-active" : ""} onClick={() => openTaskSection(false)}>
                    <LayoutDashboard size={16} aria-hidden="true" />
                    <span>{pick("Case workspace", "用例工作区")}</span><span className="view-short">{pick("Workspace", "工作区")}</span>
                  </button>
                  <button type="button" aria-pressed={viewMode === "files"} aria-label={pick("Uploaded files", "上传文件")}
                    className={viewMode === "files" ? "is-active" : ""} onClick={() => {
                      panelNavigation.current++;
                      viewTouchedRef.current = true;
                      setViewMode("files");
                      persistActiveView("files");
                    }}>
                    <Paperclip size={16} aria-hidden="true" />
                    <span>{pick("Uploaded files", "上传文件")}</span><span className="view-short">{pick("Files", "文件")}</span>
                  </button>
                  <button type="button" aria-pressed={viewMode === "context"}
                    className={viewMode === "context" ? "is-active" : ""} onClick={openContext}>
                    <Layers3 size={16} aria-hidden="true" />{pick("Context", "需求梳理")}
                  </button>
                  {selectedBrief && (
                    <button type="button" disabled={Boolean(editingCaseId)} aria-label={pick("Structured brief", "结构化测试说明")}
                      onClick={() => { setArtifactOpen(true); focusBrief(); }}>
                      <FileText size={16} aria-hidden="true" />
                      <span>{pick("Structured brief", "结构化测试说明")}</span><span className="view-short">{pick("Brief", "说明")}</span>
                    </button>
                  )}
                </div>
              </nav>
              {showingCases && <div className="workspace-tabbar case-view-tabs">
                <div role="tablist" aria-label={reviewingDrafts ? pick("Candidate drafts", "待采纳候选") : pick("Test cases", "测试用例")}>
                  {(["list", "map"] as const).map(key => (
                    <button key={key} type="button" role="tab" id={"case-view-" + key} aria-selected={viewMode === key}
                      tabIndex={viewMode === key ? 0 : -1} aria-controls={"case-panel-" + key}
                      className={viewMode === key ? "is-active" : ""} onClick={() => openCaseView(key)}
                      onKeyDown={event => {
                        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                        event.preventDefault();
                        const next = event.key === "Home" ? "list" : event.key === "End" ? "map" : key === "list" ? "map" : "list";
                        openCaseView(next);
                        document.getElementById("case-view-" + next)?.focus();
                      }}>
                      {key === "list" ? <><List size={15} />{pick("Test case list", "用例列表")}</>
                        : <><GitFork size={15} />{pick("Mind map", "用例脑图")}</>}
                    </button>
                  ))}
                </div>
                <span>
                  <span className="case-view-count" aria-live="polite">{reviewingDrafts ? (
                    pick(`Drafts · ${includedCandidates.length} of ${candidates.length} checked`, `候选 · 已勾选 ${includedCandidates.length} / ${candidates.length} 条`)
                  ) : pick(
                    `${visibleCases.length} test ${visibleCases.length === 1 ? "case" : "cases"} · ${moduleCount} ${moduleCount === 1 ? "module" : "modules"}`,
                    `${visibleCases.length} 条用例 · ${moduleCount} 个模块`,
                  )}</span>
                  {reviewingDrafts && <>
                    {hiddenIncluded > 0 && <button type="button" className="is-primary"
                      disabled={commitBlocked || !visibleIncluded.length || visibleIncluded.some(item => pendingCandidateRefs.includes(item.ref))}
                      onClick={() => void commitCandidates(visibleIncluded.map(item => item.id))}>
                      {pick(`Add checked matches only (${visibleIncluded.length})`, `仅纳入筛选内勾选项（${visibleIncluded.length}）`)}
                    </button>}
                    <button type="button" className={hiddenIncluded ? "adopt-all" : "is-primary"}
                      onClick={() => void commitCandidates()} disabled={commitBlocked || !includedCandidates.length || selectedCandidatesNeedReview}>
                      <Save size={16} /> {hiddenIncluded
                        ? pick(`Add all checked to collection (${includedCandidates.length})`, `纳入全部勾选（${includedCandidates.length}）`)
                        : pick(`Adopt ${includedCandidates.length} ${includedCandidates.length === 1 ? "draft" : "drafts"}`, `采纳入库 ${includedCandidates.length} 条`)}
                    </button>
                  </>}
                </span>
              </div>}
            </div>
            {reviewableDrafts.length > 0 && <div className="case-view-review">
              <CandidateAIReview key={workspace.id} conversationId={workspace.id} candidates={reviewableDrafts}
                scope="all" unsaved={candidateHasUnsavedChanges || candidateSaving} />
            </div>}
            {reviewingDrafts && selectedCandidatesNeedReview && showingCases && <button type="button" disabled={conversationRunning} onClick={openPendingCandidateReview}>
              <Sparkles size={16} /> {pick("Review AI changes before accepting candidates", "先审阅 AI 修改，再采纳候选")}
            </button>}
            {viewMode === "list" && <div className="workbench-case-filter">
              {(scopeFilter.tag !== "all" || tagCounts.generate + tagCounts.adopted + tagCounts.reuse > 0) &&
                <CaseTagBar value={scopeFilter.tag} counts={tagCounts}
                  onChange={tag => setCaseSearch({ ...scopeFilter, tag })} />}
              <CaseFilterBar value={scopeFilter.filters}
                onChange={filters => setCaseSearch({ ...scopeFilter, filters })}
                onClearExtra={scopeFilter.query || scopeFilter.priority || scopeFilter.tag !== "all" ? () => setCaseSearch(emptyCaseSearch) : undefined}>
                <label>
                  <span className="sr-only">{pick("Search cases", "搜索用例")}</span>
                  <input type="search" value={scopeFilter.query} placeholder={draftPoints.size
                    ? pick("Title, test point, ID, module, or tag", "标题、测试点、编号、模块或标签")
                    : pick("Title, ID, module, or tag", "标题、编号、模块或标签")}
                    onChange={event => setCaseSearch({ ...scopeFilter, query: event.target.value })} />
                </label>
                <label>
                  <span>{pick("Priority", "优先级")}</span>
                  <select aria-label={pick("Priority", "优先级")} value={scopeFilter.priority} onChange={event => setCaseSearch({ ...scopeFilter, priority: event.target.value })}>
                    <option value="">{pick("All", "全部")}</option><option>P0</option><option>P1</option><option>P2</option>
                  </select>
                </label>
              </CaseFilterBar>
              {(filteredCases.length !== visibleCases.length || selectedIds.size > 0) && <span role="status">
                {pick(`${filteredCases.length} ${filteredCases.length === 1 ? "match" : "matches"}`, `${filteredCases.length} 条命中`)}
                {selectedInView > 0 && pick(` · ${selectedInView} in chat`, ` · 对话引用 ${selectedInView} 条`)}
                {hiddenSelectionCount > 0 && pick(` (${hiddenSelectionCount} hidden by filters)`, `（${hiddenSelectionCount} 条不在当前结果）`)}
                {selectedElsewhere > 0 && pick(` · ${selectedElsewhere} references outside this view`, ` · 视图外另有 ${selectedElsewhere} 条引用`)}
                {reviewingDrafts && hiddenIncluded > 0 && pick(` · ${hiddenIncluded} checked drafts outside the filter`, ` · 筛选外另有 ${hiddenIncluded} 条勾选项`)}
              </span>}
              {/* A cleared selection can retain a case target with two empty ID arrays. */}
              {phase === "maintenance" && !reviewingDrafts && !selectedIds.size &&
                selectedTargets.every(({ target }) => target.kind === "case" && !target.candidate_refs?.length) &&
                !acknowledgedSelection?.items.length && filteredCases.length > 1 && filteredCases.length <= 100 &&
                <button type="button" disabled={workflowDisabled || conversationRunning || candidateSaving}
                  title={pick("Add these visible cases to chat", "将当前筛选出的正式用例加入对话")}
                  onClick={() => void selectPins(filteredCases.map(row => ({
                    ref: "asset:" + row.id, version: row.current_revision_id,
                  })))}>
                  {pick(`Reference results (${filteredCases.length})`, `引用当前结果（${filteredCases.length}）`)}
                </button>}
              {selectedIds.size > 0 && <button type="button" disabled={conversationRunning}
                onClick={clearTargetSelection}>
                {pick("Clear references", "清空引用")}
              </button>}
              {phase === "maintenance" && selectedInView > 0 && <>
              <button type="button" disabled={conversationRunning || !playlistCases.length || selectionSync.pending}
                onClick={() => void reviewSelectedCases()}>{pick("Review selected cases", "审阅所选用例")}</button>
              <button type="button" disabled={conversationRunning || !playlistCases.length || selectionSync.pending}
                onClick={() => { setPlaylistDraftScope(scope => scope === playlistScope ? "" : playlistScope); showConversation(); }}
                aria-expanded={playlistDraftScope === playlistScope}>{pick("Create playlist", "创建 Playlist")}</button>
              </>}
            </div>}
            <div hidden={viewMode !== "plan"} style={viewMode !== "plan" ? { display: "none" } : undefined}><CaseTaskWorkspace
              tab={workspaceTab} onTab={chooseTab} panel={workspacePanel()}
              compact={batch.length > 0 && showCandidatePane}
              qualityNotes={reviewNotes.length + otherNoteCount}
              tasks={resultTasks}
              displayedVersion={resultVersion}
              selectedId={selectedTask?.id ?? ""}
              onSelect={navigateToReview}
              onBrowseDrafts={candidates.length ? () => openCaseView("list", true) : undefined}
              labels={localizedIntentLabels}
              statusLabels={localizedOperationStatusLabels}
              running={conversationRunning}
              hasLiveResults={hasLiveGenerationPreview || hasLiveRewritePreview}
              onDiscard={(task) => void discardTask(task)}
              activeTaskId={activeMutationTask?.id}
              onConversation={(id) => {
                showConversation();
                // Release automatic scrolling before jumping to a request. On narrow
                // screens the conversation only becomes visible after this render.
                stopScroll();
                if (streamScrollTimerRef.current) {
                  clearTimeout(streamScrollTimerRef.current);
                  streamScrollTimerRef.current = null;
                }
                requestAnimationFrame(() => {
                  if (!id) return promptRef.current?.focus();
                  const message = document.getElementById(`case-message-${id}`);
                  message?.focus({ preventScroll: true });
                  message?.scrollIntoView({ behavior: "instant", block: "center" });
                });
              }}
              onArtifact={(task) => {
                if (task.message.metadata.action === "module_created") { openCaseView("map", false); return; }
                const version = Number(task.message.metadata.brief_version ?? 0);
                if (version) selectBriefVersion(version);
                else if (task.message.metadata.change_set_id && selectedTaskChangeSet) document.getElementById("collection-changes")?.scrollIntoView({ behavior: "smooth" });
                else openWorkflowList();
              }}
            >
            {resultVersion?.message.metadata.action === "assets_selected" && <div role="status">
              <p>{resultVersion.message.content}</p>
              <button type="button" onClick={openWorkflowList}>{pick("View selected cases", "查看已选用例")}</button>
            </div>}
            {selectedChangeSetId && batch.length > 0 && <div className="task-result-switch" role="group" aria-label={pick("Result content", "结果内容")}>
              <button type="button" aria-pressed={!showCandidatePane} onClick={() => { setResultPane({ key: resultPaneKey, pane: "changes" }); focusWorkspace(); }}>{pick("Review changes", "修改审阅")}</button>
              <button type="button" aria-pressed={showCandidatePane} onClick={() => { setResultPane({ key: resultPaneKey, pane: "candidates" }); focusWorkspace(); }}>{pick("Candidate cases", "候选用例")} · {batch.length}</button>
            </div>}
            {taskVersions.length > 1 && <details className="case-task-revisions" open={historicalVersion || generatingRevision} aria-label={pick("Revision history", "修改版本历史")}>
              <summary>{pick("Revision history", "修改历史")} · {taskVersions.length}</summary>
              <label>{pick("Revision", "修改版本")} <select aria-label={pick("Review revision", "查看修改版本")} value={resultVersion?.operation?.id ?? ""} onChange={event => setReviewVersion({ taskId: selectedTask!.id, latestId: selectedTask!.operation!.id, operationId: event.target.value })}>
                {taskVersions.map((version, index) => <option key={version.id} value={version.operation?.id}>V{index + 1}{index === taskVersions.length - 1 ? pick(" · Latest", " · 最新") : ""} · {String(version.operation?.payload.instruction ?? version.request?.content ?? "")}</option>)}
              </select></label>
              {historicalVersion && <button type="button" onClick={() => { setReviewVersion({ taskId: "", latestId: "", operationId: "" }); focusWorkspace(); }}>{pick("Back to latest revision", "返回最新版本")}</button>}
              <p role="status">{generatingRevision ? pick("Updating this task. The previous proposal remains available while the new revision is prepared.", "正在更新本任务，生成期间可继续查看上一版方案。") : historicalVersion ? pick("Viewing a historical revision. Return to the latest revision to continue editing or accept changes.", "当前为历史版本，返回最新版本后可继续修改或采纳。") : selectedTask?.id === activeMutationTask?.id ? pick("All revisions belong to this task. Continue editing until you are satisfied, then accept the changes.", "这些版本属于同一任务，可继续修改，满意后再采纳。") : pick("This task has ended. Further changes start a new task; these revisions remain available for review.", "当前任务已结束，再次修改会新建任务；历史版本仍可在此审阅。")}</p>
            </details>}
            {selectedScopeChanged && <p className="task-version-notice">{pick("This result is based on earlier case versions. Review again before preparing changes.", "此结果基于历史用例版本，请重新检查后再生成变更。")}</p>}
            {selectedChangeSetId && !selectedTaskChangeSet && <p role="status">{resultLoadError || pick("Loading task result…", "正在加载任务结果…")}</p>}
        {selectedTaskChangeSet && showTaskChangeSet && !showCandidatePane && (
          <div id="collection-changes">
            <CaseCollectionChanges
              key={selectedTaskChangeSet.id}
              onCandidates={() => {
                const refs = new Set(selectedTaskChangeSet.items.map((item) => item.ref));
                if (candidatesForTask(resultVersion, workspace).some(item => refs.has(item.ref))) {
                  setResultPane({ key: resultPaneKey, pane: "candidates" });
                } else {
                  const source = resultTasks.find(task => candidatesForTask(task, workspace).some(item => refs.has(item.ref)));
                  if (source) openReviewPlan(source.id, "candidates");
                }
                focusWorkspace();
              }}
              onRefine={!historicalVersion && selectedTask?.operation ? () => {
                setRefineSourceId(selectedTask.operation!.id);
                focusComposer();
              } : undefined}
              cases={cases}
              changeSet={selectedTaskChangeSet}
              acceptedFields={acceptedFields}
              onSelectFields={(selection) => {
                const next = { ...acceptedFields, ...selection };
                reviewSelections.current[selectedTaskChangeSet.id] = next;
                rememberReviewSelection(selectedTaskChangeSet, next);
                setAcceptedFields(next);
              }}
              busy={conversationRunning}
              onToggleField={(ref, field) => {
                const next = {
                  ...acceptedFields,
                  [ref]: acceptedFields[ref]?.includes(field)
                    ? acceptedFields[ref].filter((item) => item !== field)
                    : [...(acceptedFields[ref] ?? []), field],
                };
                reviewSelections.current[selectedTaskChangeSet.id] = next;
                rememberReviewSelection(selectedTaskChangeSet, next);
                setAcceptedFields(next);
              }}
              onApply={async scope => {
                // The API checks current versions for the actual writes. An
                // unrelated stale row must not block the checked subset.
                const { fields, refs } = selectedReviewDecision(selectedTaskChangeSet, acceptedFields, scope);
                if (refs.length) await applyChangeSet(fields, refs);
              }}
              onAcceptUnchanged={async () => {
                if (selectedTaskChangeSet.status !== "no_changes") return;
                if (selectedScopeChanged) {
                  setError(pick("Review the latest case versions first.", "请先重新核对最新用例版本。"));
                  return;
                }
                await applyChangeSet({});
              }}
              onDiscardItem={ref => applyChangeSet({ [ref]: [] }, [ref])}
              onReject={rejectChangeSet}
              onRetryIncomplete={historicalVersion ? undefined : (refs) => {
                editPrompt(pick(
                  `Retry the incomplete edit for ${refs.join(", ")}. Keep all accepted cases and other pending suggestions unchanged, and satisfy the previous instruction: ${selectedTaskChangeSet.instruction}`,
                  `重试完善未完成的用例 ${refs.join("、")}。保留已采纳用例和其他待审阅建议不变，并完整满足上一轮要求：${selectedTaskChangeSet.instruction}`,
                ));
                if (selectedTask?.operation) setRefineSourceId(selectedTask.operation.id);
                focusComposer();
              }}
            />
          </div>
        )}
            {resultVersion && workspace && showCandidatePane && <CaseTaskArtifacts
              key={`${resultVersion.id}:${resultVersion.operation?.id}`}
              readOnly={resultReadOnly}
              onQuality={() => chooseTab("quality")} hasErrors={reviewNotes.some(item => item.severity === "error")}
              generationProgress={!historicalVersion && resultVersion.operation?.related_job_id === currentJobId ? progress : null}
              task={resultVersion} conversation={workspace} cases={cases} busy={conversationRunning || candidateSaving || adoptionPending} pendingCandidateRefs={pendingCandidateRefs} onReviewChanges={openPendingCandidateReview}
              selectedIds={selectedIds} adoptions={byCandidate} draftNumbers={draftNumbers}
              candidateDraft={candidateDraft} candidateHasUnsavedChanges={candidateHasUnsavedChanges}
              onDraftChange={changeDraft} onSaveCandidate={persistCandidate}
              onSelectTarget={toggleTarget} onClearTargets={clearTargetSelection}
              onModify={candidate => {
                selectTarget({ kind: "case", candidate_refs: [candidate.ref] }, candidate.snapshot.title);
                focusComposer();
              }}
              onLocate={id => locateWorkspaceCase(id, taskTab !== "plan")}
              onInclude={setCandidateInclusion}
              onPoint={(version, pointId) => { setPlanningFocusPointId(pointId); selectBriefVersion(version); setBriefView("map"); }}
              onCommit={(candidateIds) => void commitCandidates(candidateIds)} onBrief={selectBriefVersion}
              pointScope={pointScope}
              onGenerate={version => void confirmBriefAndGenerate(version)}
            />}
            {activePlanReport && !["running", "queued"].includes(selectedTask?.status ?? "") && (
              <CaseReviewPlan
                hidden={viewMode !== "plan"}
                changedSinceReview={changedSinceReview}
                key={activePlanMessage?.id}
                report={activePlanReport}
                intent={selectedTask?.message.intent ?? undefined}
                decisions={selectedTask?.operation?.result.review_decisions as TaskReviewDecisions | undefined}
                onSaveDecisions={selectedTask?.operation ? (decisions) => {
                  persistReviewDecisions(selectedTask.operation!.id, decisions);
                } : undefined}
                onFollowup={(action, findings, keepIds) => void runFollowup(action, findings, keepIds)}
                checkedCount={Number(activePlanMessage?.metadata.checked_case_count ?? activePlanMessage?.metadata.target_count ?? 0)}
                cases={cases}
                candidates={candidates}
                candidateCases={candidateCases}
                onEdit={openCaseEditor}
                onPrepareDelete={prepareReviewDeletion}
                changeSet={staleReviewScope ? null : activeChangeSet}
                busy={conversationRunning}
                onUseAsTarget={(caseId) => {
                  if (scopeRecovery.current || conversationRunning) return;
                  const target = cases.find((item) => item.id === caseId) ??
                    candidateCases.find((item) => item.id === caseId);
                  if (!target) return;
                  selectTarget(caseTarget(target), target.title);
                  focusComposer();
                }}
                onLocate={(caseId) => {
                  const target = cases.find((item) => item.id === caseId) ??
                    candidateCases.find((item) => item.id === caseId);
                  if (!target || scopeRecovery.current) return;
                  if (visibleCases.includes(target)) {
                    setMapFocusVersion(version => version + 1);
                    setViewMode("map");
                  } else {
                    setViewMode("list");
                  }
                  openListCase(target);
                }}
              />
            )}
            </CaseTaskWorkspace></div>
            {viewMode === "context" && workspace && <WorkspaceContext
              directGeneration={directGeneration} pack={pack} correcting={correcting} depth={contextDepth} onDepth={changeDepth}
              internalProjectBound={!!editionScope.expected_project_id && !project.changed}
              onReuse={row => void workflowAction(async () => {
                const updated = await readWorkspaceSnapshot(() => reuseContext(workspace.id, row.version, pack?.version ?? 0, editionScope));
                if (updated) setContextChoice({ scope: contextScope, mode: row.mode });
              })}
              history={project.changed ? [] : (workspace.context.context_history as ContextPack[] | undefined) ?? []}
              designs={designs}
              onDesign={openDesign}
              onPublish={() => void workflowAction(async () => {
                if (pack) await readWorkspaceSnapshot(() => publishContext(workspace.id, pack.version, editionScope));
              })}
              enabled={contextEnabled} used={!!contextUsed} mode={contextMode} disabled={contextBusy || savingContext}
              canStart={canStartContext && !imageBlocked && !waitingForFiles} mcp={useSpaceKnowledge} codex={codexEnabled}
              selected={selectedIds.size} excelCount={excelCount}
              onMode={mode => setContextChoice({ scope: contextScope, mode })}
              onAnswer={focusComposer} onToggle={() => void toggleContext()} onStart={() => void runContext(false, contextMode, true)}
              onRestart={() => void runContext(true)}
              onSearch={() => { void runShortcut("search", prompt.trim() || pick("Find relevant cases", "查找本集合的已有用例")); }}
              onUpload={() => fileRef.current?.click()}>
              {workspace?.collection_id && <CollectionReferencePanel
                key={`${workspace.id}:${workspace.collection_id}`} spaceId={spaceId}
                collectionId={workspace.collection_id} conversationId={workspace.id}
                revision={workspace.updated_at} onChanged={() => void refreshWorkspace()} />}
              {activeAttachments.length > 0 && <details className="workbench-reference-files"><summary>{pick(`Reference files · ${activeAttachments.length}`, `引用文件 · ${activeAttachments.length}`)}</summary><ConversationAttachments onOpenFile={openFile} active onRemove={id => { void removeAttachment(id); }} disabled={conversationRunning || uploading} metadata={{ attachments: activeAttachments }} /></details>}
            </WorkspaceContext>}
            {viewMode === "files" && !contextEnabled && workspace?.collection_id && <details className="workbench-reference-files">
              <summary>{pick("Collection references", "集合参考资料")}</summary>
              <CollectionReferencePanel key={workspace.id + workspace.collection_id} spaceId={spaceId}
                collectionId={workspace.collection_id} conversationId={workspace.id}
                revision={workspace.updated_at} onChanged={() => void refreshWorkspace()} />
            </details>}
            {viewMode === "files" && workspace && <WorkspaceFiles key={workspace.id + previewFile.revision} initialId={previewFile.id} workspace={workspace} />}
            {mapVisited && <Activity mode={viewMode === "map" ? "visible" : "hidden"}>
              <div className="case-map-panel" role="tabpanel" aria-labelledby="case-view-map" id="case-panel-map">
              <CaseMindMap
                key={`${selectedCollection.id}:${reviewingDrafts ? "candidates" : "official"}`}
                collection={selectedCollection}
                cases={visibleCases}
                caseHints={mapHints}
                moduleAliases={planningModuleAliases(selectedBrief?.content.planning)}
                selectedCaseId={selectedCaseId}
                focusVersion={mapFocusVersion}
                onSaveCase={!reviewingDrafts && phase === "maintenance" ? async (row, input) => {
                  await onSaveCase(row, input);
                  await refreshWorkspace().catch(() => {
                    setNotice(pick("Saved. Reload to check coverage.", "已保存，请刷新以核对覆盖。"));
                  });
                } : undefined}
                onSelectCase={(caseId, source) => {
                  const row = visibleCases.find(item => item.id === caseId);
                  if (row) openListCase(row, false, false, source === "navigation");
                }}
                onCreateCaseInline={!reviewingDrafts && phase === "maintenance" ? onCreateCaseInline : undefined}
                onEditCase={openCaseEditor}
                onSelectTarget={(target, label) => {
                  if (target.kind === "case" && target.case_ids?.length === 1) {
                    const testCase = visibleCases.find((item) => item.id === target.case_ids?.[0]);
                    if (testCase) {
                      selectTarget(caseTarget(testCase), label);
                      return;
                    }
                  }
                  selectTarget(target, label);
                }}
                rewriteTargets={displayedAiTargets}
                rewriteStatus={displayedAiStatus}
              />
              </div>
            </Activity>}
            {viewMode === "list" && (
              <div className="principle-case-list" role="tabpanel" id="case-panel-list" aria-labelledby="case-view-list" ref={caseListRef} data-testid="workspace-case-sources">
                {!filteredCases.length && <p className="principle-empty">{!reviewingDrafts && !cases.length && candidates.length
                  ? pick("No cases in this collection yet. Adopt drafts to add them here.", "当前集合暂无用例。采纳候选后，用例会显示在这里。")
                  : pick("No matching cases. Adjust or clear the filters.", "没有匹配用例，请调整或清空筛选条件。")}</p>}
                {filteredCases.map((testCase) => {
                  const draft = draftsById.get(testCase.id);
                  const candidate = draft?.candidate;
                  const adopted = adoptedDrafts.get(testCase.id);
                  return (
                    <div
                      key={testCase.id}
                      data-case-id={testCase.id}
                      className={[
                        "principle-case-row",
                        activeListCaseId === testCase.id ? "is-active" : "",
                        displayedAiTargets.some(
                          (target) =>
                            (target.kind === "case" && (
                              target.case_ids?.includes(testCase.id) ||
                              (candidate && target.candidate_refs?.includes(candidate.ref))
                            )) || (target.kind === "module" && (
                              testCase.module === target.module ||
                              testCase.module.startsWith(`${target.module}/`)
                            )),
                        )
                          ? `is-ai-target is-ai-${displayedAiStatus}`
                          : "",
                      ].filter(Boolean).join(" ")}
                    >
                      <button
                        type="button"
                        aria-pressed={activeListCaseId === testCase.id}
                        aria-expanded={!inspectorCollapsed && activeListCaseId === testCase.id}
                        aria-keyshortcuts="ArrowUp ArrowDown"
                        onKeyDown={event => {
                          if (event.key === "Escape" && !inspectorCollapsed && !editingCaseId) closeInspector();
                        }}
                        onClick={() => openListCase(testCase)}
                      >
                        <CaseRowSummary testCase={testCase} candidate={candidate} adopted={adopted}
                          workspace={adopted ? workspace : null} sharedModule={sharedModule}
                          point={draftPoints.get(testCase.id) ?? ""} {...listTags(testCase)} />
                      </button>
                      <CaseSource compact item={testCase} provenance={sourceProvenance[testCase.id]}
                        candidate={candidate ?? adopted} />
                      {candidate && !!candidate.snapshot.test_point_ids?.length && workspace && !candidate.ref.startsWith("codex-") && <CandidatePointLinks candidate={candidate} conversation={workspace} onOpen={(version, pointId) => { setPlanningFocusPointId(pointId); selectBriefVersion(version); setBriefView("map"); }} />}
                      {!candidate && workspace?.planning_case_links?.some(link => link.test_case_id === testCase.id) && <div className="case-row-point-links" aria-label={pick("Linked test points", "用例关联测试点")}><span className="point-links-label">{pick("Test points", "测试点")}</span>
                        {(workspace?.planning_case_links ?? []).filter(link => link.test_case_id === testCase.id).map(link => {
                          const point = workspace?.test_briefs.find(brief => brief.version === link.brief_version)?.content.planning?.test_points?.find(point => point.id === link.test_point_id);
                          return <button type="button" title={point?.title ?? link.test_point_id} key={`${link.brief_version}:${link.test_point_id}`} onClick={() => { setPlanningFocusPointId(link.test_point_id); selectBriefVersion(link.brief_version); setBriefView("map"); }}>V{link.brief_version} · {point?.title ?? link.test_point_id}{link.stale ? pick(" · Review again", " · 需重新确认") : ""}</button>;
                        })}
                      </div>}
                      {candidate && (
                        <div className="draft-choice">
                        <label className="chat-reference-choice" title={pick("Reference this draft in chat", "在对话中引用这条候选")}><input type="checkbox" checked={selectedIds.has(testCase.id)}
                          aria-label={pick("Add to chat · " + testCase.title, "加入对话 · " + testCase.title)}
                          disabled={conversationRunning || candidateSaving}
                          onChange={() => toggleTarget(caseTarget(testCase), testCase.title)} />
                          {selectedIds.has(testCase.id) ? pick("In chat", "已引用") : pick("Add to chat", "加入对话")}</label>
                        <button type="button" disabled={conversationRunning || candidateSaving}
                          aria-label={pick("Edit " + testCase.title, "编辑 " + testCase.title)}
                          title={pick("Edit", "编辑")} onClick={() => openListCase(testCase, false, true)}>
                          <Pencil size={13} /><span>{pick("Edit", "编辑")}</span>
                        </button>
                        <label title={pick("Include for adoption", "勾选待采纳")}>
                          <input
                            type="checkbox"
                            aria-label={codexEnabled ? pick("Include for adoption", "勾选待采纳") : undefined}
                            disabled={conversationRunning || candidateSaving}
                            checked={candidate.included}
                            onChange={(event) =>
                              void setCandidateInclusion(
                                candidate,
                                event.target.checked,
                              )
                            }
                          />
                          {pick("Include", "待采纳")}
                        </label></div>
                      )}
                      {!candidate && <div className="formal-choice">
                        {(phase === "maintenance" || adoptedIds.has(testCase.id)) && <label className="chat-reference-choice" title={pick("Reference this case in chat", "在对话中引用这条正式用例")}>
                          <input
                            type="checkbox"
                            checked={selectedIds.has(testCase.id)}
                            aria-label={pick(`Add to chat · ${testCase.case_key}`, `加入对话 · ${testCase.case_key}`)}
                            disabled={conversationRunning}
                            onChange={() =>
                              toggleTarget(
                                { kind: "case", case_ids: [testCase.id] },
                                testCase.title,
                              )
                            }
                          />
                          {selectedIds.has(testCase.id) ? pick("In chat", "已引用") : pick("Add to chat", "加入对话")}
                        </label>}
                        <button type="button" disabled={savingInWorkspace}
                          aria-label={pick("Edit " + testCase.case_key, "编辑 " + testCase.case_key)}
                          title={pick("Edit", "编辑")} onClick={() => openCaseEditor(testCase)}>
                          <Pencil size={13} /><span>{pick("Edit", "编辑")}</span>
                        </button>
                      </div>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <div className="principle-blank-state">
            {loading || !workspace ? (
              <>
                <LoaderCircle className="auth-spinner" size={24} />
                <strong>{pick("Restoring workspace", "正在恢复工作区")}</strong>
              </>
            ) : (
              <>
                <FileUp size={30} />
                <strong>{pick("The mind map and test case list are empty", "脑图和用例列表保持空白")}</strong>
                <p>
                  {pick("Enter your generation request, then review and confirm the structured test brief. Existing cases remain hidden until candidate generation is complete.", "输入生成需求后，先审阅并确认结构化测试说明；候选生成完成前不会展示旧用例。")}
                </p>
              </>
            )}
          </div>
        )}
      </main>

      {!inspectorCollapsed && (
        <div
          className="principle-resizer principle-resizer--inspector"
          role="separator"
          aria-label={pick("Resize details panel", "调整详情区域宽度")}
          aria-orientation="vertical"
          aria-valuemin={280}
          aria-valuemax={520}
          aria-valuenow={inspectorWidth}
          tabIndex={0}
          onPointerDown={(event) => startPanelResize("inspector", event)}
          onDoubleClick={() => resetPanelWidth("inspector")}
          onKeyDown={(event) => {
            if (event.key.startsWith("Arrow")) event.preventDefault();
            resizeWithKeyboard("inspector", event.key);
          }}
        >
          <i />
        </div>
      )}

      {(!inspectorCollapsed || editingCase) && (
        <aside style={inspectorCollapsed ? { display: "none" } : undefined} className={viewMode === "list" ? "principle-inspector case-panel-drawer" : "principle-inspector"} ref={inspectorRef} tabIndex={-1} aria-label={pick("Case details", "用例详情")} onKeyDown={(event) => { if (event.key === "Escape" && !editingCaseId && !polishOpen) { event.preventDefault(); event.stopPropagation(); closeInspector(); } }}>
          {editingCase ? (
            <CaseEditorDialog
              key={editingCaseId}
              inline
              testCase={editingCase}
              saving={savingInWorkspace}
              onDirtyChange={setFormalDirty}
              onClose={() => { setFormalDirty(false); setEditingCase(null); }}
              onNext={nextEdit ? () => selectCaseRow(nextEdit, true) : undefined}
              onSave={async (input, next) => {
                const current = cases.find(item => item.id === editingCase.id);
                const merged = current && mergeCaseEdit(editingCase, current, input);
                if (!current || !merged) throw new Error(pick(
                  "This case was removed or the same field changed elsewhere. Copy your edits and reopen the latest revision.",
                  "用例已移除或同一字段已在其他位置修改。当前输入已保留，请复制修改后重新打开最新版本。",
                ));
                setSavingInWorkspace(true);
                try {
                  await onSaveCase(current, merged);
                  await refreshWorkspace().catch(() => {
                    setNotice(pick("Saved. Reload to check coverage.", "已保存，请刷新以核对覆盖。"));
                  });
                  if (next && nextEdit) selectCaseRow(nextEdit, true);
                  else {
                    setSelectedCaseId(current.id);
                    setFormalDirty(false);
                    setEditingCase(null);
                  }
                } finally {
                  setSavingInWorkspace(false);
                }
              }}
            />
          ) : selectedCase ? (
            <>
              {viewMode === "list" && <div className="case-drawer-bar">
                <strong>{pick("Case details", "用例详情")}</strong>
                <CaseDrawerControls index={activeListIndex} count={filteredCases.length} move={moveListCase} close={closeInspector} />
              </div>}
              <header>
                <span>{viewMode !== "list" ? pick("CASE DETAILS", "用例详情")
                  : candidateDraft?.ref.startsWith("codex-") ? pick("Draft ", "候选 ") + draftsById.get(candidateDraft.id)?.number + " · v" + candidateDraft.version
                  : selectedCase.case_key}</span>
                <button type="button" className="case-polish-trigger" disabled={!workspace || conversationRunning || candidateSaving} onClick={() => setPolishOpen(true)}><Sparkles size={15} /> {pick("AI polish", "AI 润色")}</button>
                {viewMode !== "list" && <button type="button" className="case-details-close" aria-label={pick("Close case details", "关闭用例详情")} title={pick("Close case details", "关闭用例详情")} onClick={closeInspector}><X size={16} /></button>}
                {candidateDraft && !editingCandidate &&
                  <button type="button" onClick={() => setEditingCandidateId(candidateDraft.id)}>
                    <Pencil size={15} /> {pick("Edit", "编辑")}
                  </button>}
                {!candidateDraft && (
                  <button type="button" onClick={() => openCaseEditor(selectedCase)}>
                    <Pencil size={15} /> {pick("Edit", "编辑")}
                  </button>
                )}
              </header>
              {viewMode === "list" && !filteredCases.some(row => row.id === selectedCase.id) && (
                <p className="case-filter-note" role="status">{pick("The open case is outside the current filters.", "当前打开的用例不在筛选结果中。")}</p>
              )}
              {!editingCandidate && <>
                <h2>{selectedCase.title}</h2>
                <CaseTags {...listTags(selectedCase)} />
                {pointSource?.ref.startsWith("codex-") &&
                  <DraftPoint candidate={pointSource} point={draftPoints.get(selectedCase.id) ?? ""} />}
                <ReviewCaseContent item={candidateDraft?.snapshot ?? selectedCase} />
                {candidateDraft && candidateSaveMessage && <p role="status">{candidateSaveMessage}</p>}
              </>}
              <CaseSource item={selectedCase} provenance={sourceProvenance[selectedCase.id]}
                candidate={candidateDraft ?? adoptedDrafts.get(selectedCase.id)} />
              {candidateDraft && !candidateDraft.ref.startsWith("codex-") && !!candidateDraft.snapshot.test_point_ids?.length && workspace && <CandidatePointLinks candidate={candidateDraft} conversation={workspace} onOpen={(version, pointId) => { setPlanningFocusPointId(pointId); selectBriefVersion(version); setBriefView("map"); setInspectorHidden(true); }} />}
              {!candidateDraft && workspace?.planning_case_links?.some(link => link.test_case_id === selectedCase.id) && <section className="case-point-links" aria-label={pick("Linked test points", "关联测试点")}>
                <strong>{pick("Linked test points", "关联测试点")}</strong>
                {(workspace?.planning_case_links ?? []).filter(link => link.test_case_id === selectedCase.id).map(link => {
                  const point = workspace?.test_briefs.find(brief => brief.version === link.brief_version)?.content.planning?.test_points?.find(point => point.id === link.test_point_id);
                  return <button key={`${link.brief_version}:${link.test_point_id}`} type="button" onClick={() => {
                    setSelectedBriefVersion(link.brief_version); setPlanningFocusPointId(link.test_point_id);
                    setBriefView("map"); setArtifactOpen(true); setInspectorHidden(true);
                  }}>V{link.brief_version} · {point?.title ?? link.test_point_id}{link.stale ? pick(" · Case version changed", " · 用例版本已变化") : ""}</button>;
                })}
              </section>}
              {candidateDraft && editingCandidate && (
                <fieldset className="principle-candidate-editor" disabled={candidateSaving} onKeyDown={event => {
                  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                    event.preventDefault();
                    if (!event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229) void saveCandidate();
                  }
                }}>
                  <CandidateEditorFields key={`${candidateDraft.id}:${candidateFormReset}`} candidate={candidateDraft} onChange={changeDraft}
                    focusTitle={viewMode === "list"} />
                  <div className="case-candidate-save">
                    {candidateSaveMessage && <p role="status">{candidateSaveMessage}</p>}
                    {!canSaveCandidate(candidateDraft) && <p role="status">{pick("Enter a title, action and checkpoint.", "请填写标题、至少一项操作和一项校验点。")}</p>}
                    <button type="button" className="management-button management-button--primary"
                      aria-keyshortcuts="Control+s Meta+s" title={pick("Save (Ctrl/⌘ + S)", "保存 (Ctrl/⌘ + S)")}
                      disabled={candidateSaving || busy || !candidateHasUnsavedChanges || !canSaveCandidate(candidateDraft)}
                      onClick={() => void saveCandidate()}>
                      <Save size={16} /> {candidateSaving ? pick("Saving…", "正在保存…") : pick("Save candidate changes", "保存候选修改")}
                    </button>
                    {nextEdit && <button type="button" className="management-button" disabled={busy || !canSaveCandidate(candidateDraft)}
                      onClick={() => void saveCandidate(true)}>
                      {candidateHasUnsavedChanges ? pick("Save and next", "保存并下一条") : pick("Next case", "下一条")}
                    </button>}
                    <button type="button" className="management-button" onClick={() => {
                      changeDraft(null);
                      setCandidateFormReset(value => value + 1);
                      setEditingCandidateId("");
                    }}>{pick("Cancel", "取消编辑")}</button>
                  </div>
                </fieldset>
              )}
            </>
          ) : (
            <div className="principle-inspector-empty">
              <Sparkles size={24} />
              <strong>{pick("CasePilot workspace", "CasePilot 工作区")}</strong>
              <p>{pick("Confirm the test brief and finish candidate generation to review detailed steps here.", "确认测试说明并完成候选生成后，可在这里审阅详细步骤。")}</p>
            </div>
          )}
        </aside>
      )}
      {polishOpen && selectedCase && <CasePolishDialog
        key={selectedCase.id}
        title={candidateDraft?.snapshot.title ?? selectedCase.title}
        hasUnsavedChanges={candidateHasUnsavedChanges}
        onClose={() => setPolishOpen(false)}
        onGenerate={polishCase}
      />}
    </section>
  );
}
