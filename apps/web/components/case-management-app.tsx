"use client";

import { collectionDecisionDestination, loadCollectionDecisionSnapshot } from "@/lib/workbench-collection-proposal";
import { AccessTokenSettings } from "@/components/access-token-settings";
import { CaseEditorDialog } from "@/components/case-editor-dialog";
import type { AttachmentImport } from "@/components/excel-attachment-import";
import type { ExcelCaseImportPreview } from "@/lib/test-case-excel";
import { CaseImportDialog } from "@/components/case-import-dialog";
import { QuickChat } from "@/components/quick-chat";
import type { QuickHandoff, QuickKind, QuickScope } from "@/lib/quick-chat";
import { submitQuickDraft } from "@/lib/quick-chat-submit";
import { CaseLibrary, type CaseQuickFilters } from "@/components/case-library";
import { landingWorkspaceEntry, workspaceDestination, type WorkspaceEntry } from "@/lib/workspace-tasks";
import { CaseWorkbench } from "@/components/case-workbench";
import { currentPreviewPlan, workspaceFlow } from "@/components/codex-workflow";
import { CollectionEditorDialog } from "@/components/collection-editor-dialog";
import { ConversationHistoryDrawer } from "@/components/conversation-history-drawer";
import { ExecutionWorkspace, type TaskQuickFilters } from "@/components/execution-workspace";
import { PlaylistManager } from "@/components/playlist-manager";
import type { PlaylistSeed } from "@/components/playlist-picker";
import { KnowledgeBase } from "@/components/knowledge-base";
import { useToolPreferences } from "@/components/conversation-tools";
import { NewConversation, type WorkspaceRequest } from "@/components/new-conversation";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWorkspaceScopeRecovery } from "@/components/workspace-scope-recovery";
import { extensions } from "@/extensions/installed";
import type { CollectionListPosition, ExtensionContext, WorkbenchScope } from "@/extensions/sdk";
import {
  bindConversationCollection,
  cancelConversationOperation,
  continueOperationInNewConversation,
  createCollection,
  createConversation,
  createTestCase,
  createTestCasesBatch,
  confirmConversationIntent,
  deleteCollection,
  deleteTestCase,
  getCaseProjectNavigation,
  getCollection,
  getConversation,
  getPlaylistCreationSession,
  getPlaylist,
  getExecutionRun,
  listCollections,
  listTestCases,
  prepareChatPreview,
  publicErrorMessage,
  resumeConversationOperation,
  sendConversationMessage,
  type ConversationRequestObserver,
  updateCollection,
  updateTestCase,
  updateWorkspaceState,
  uploadConversationAttachments,
  detachConversationAttachment,
  waitForKnowledgeSource,
  waitForConversationJob,
  type Account,
  type AgentModelId,
  type CaseCollectionDto,
  type CaseCollectionInput,
  type ConversationDto,
  type ConversationIntent,
  type ConversationSummaryDto,
  type TestCaseDto,
  type TestCaseInput,
} from "@/lib/casepilot-api";
import { casePilotPath, type CasePilotRoute, type ExtensionRoute } from "@/lib/casepilot-route";
import { LanguageSwitcher, useI18n } from "@/lib/i18n";
import {
  ArrowLeft,
  BookOpen,
  Layers3,
  ListChecks,
  LoaderCircle,
  LogOut,
  MessageCircle,
  MessageSquarePlus,
  PencilLine,
  PlayCircle,
  Sparkles,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type CaseManagementAppProps = {
  account: Account;
  onLogout: () => Promise<void>;
  route: CasePilotRoute;
};

// Built-in pages derive their paths from the current selection. Extension pages
// keep their own path segments intact through navigation and history changes.
type ManagementPage = Exclude<CasePilotRoute["page"], "extension"> | ExtensionRoute;

function nextRunnableOperation(conversation: ConversationDto) {
  const operations = conversation.operation_plan?.operations ?? [];
  return operations.find(
    (operation) =>
      operation.status === "queued" &&
      operations
        .filter((item) => item.sequence < operation.sequence)
        .every((item) => ["completed", "skipped"].includes(item.status)),
  );
}

export function CaseManagementApp({
  account,
  onLogout,
  route,
}: CaseManagementAppProps) {
  const { t, pick, locale } = useI18n();
  const router = useRouter();
  const applyingRouteRef = useRef(true);
  const internalRoutePathRef = useRef("");
  const loadedSpaceRef = useRef("");
  const collectionSelectionRef = useRef(0);
  const libraryHome = extensions.libraryHome;
  const lastLibraryView = useRef<readonly string[]>([]);
  const [libraryVisit, setLibraryVisit] = useState<{
    spaceId: string; listPath: string; collectionId: string; position: CollectionListPosition;
  }>();
  const routePath = casePilotPath(route, libraryHome?.slug);
  const routePage = route.page === "extension" ? route : route.page;
  const routeConversationId =
    route.page === "workbench" ? route.conversationId : undefined;
  const routeCollectionId =
    "collectionId" in route ? route.collectionId : undefined;
  const routeCaseId = route.page === "library" ? route.caseId : undefined;
  const routePlaylistId = "playlistId" in route ? route.playlistId : undefined;
  const routeRunId = route.page === "execution" ? route.runId : undefined;
  const [selectedSpaceId, setSelectedSpaceId] = useState(
    account.spaces[0]?.id ?? "",
  );
  const space =
    account.spaces.find((item) => item.id === selectedSpaceId) ??
    account.spaces[0];
  const activeSpaceId = space?.id;
  const toolPreferences = useToolPreferences(account.id, activeSpaceId);
  const [page, setPage] = useState<ManagementPage>(routePage);
  const [playlistId, setPlaylistId] = useState(routePlaylistId);
  const [runId, setRunId] = useState(routeRunId);
  const [workbenchMode, setWorkbenchMode] = useState<
    "create" | "workspace"
  >(
    route.page === "workbench" &&
      (route.collectionId || route.conversationId)
      ? "workspace"
      : "create",
  );
  const [executionNavigation, setExecutionNavigation] = useState<{
    id: number;
    mode: "overview" | "create";
    seed?: PlaylistSeed;
  }>({ id: 0, mode: "overview" });
  const [playlistCreationId, setPlaylistCreationId] = useState("");
  const [deepLinkedCollectionId, setDeepLinkedCollectionId] = useState(
    "collectionId" in route ? (route.collectionId ?? "") : "",
  );
  const [collections, setCollections] = useState<CaseCollectionDto[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState(
    "collectionId" in route ? (route.collectionId ?? "") : "",
  );
  const [cases, setCases] = useState<TestCaseDto[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState(
    route.page === "library" ? (route.caseId ?? "") : "",
  );
  const [loading, setLoading] = useState(true);
  const [savingRecords, setSavingRecords] = useState(false);
  const [error, setError] = useState("");
  const [quickScope, setQuickScope] = useState<Partial<QuickScope>>();
  const [openQuery, setOpenQuery] = useState<QuickKind>();
  const [submittedCards, setSubmittedCards] = useState<Record<string, string>>({});
  const [transfer, setTransfer] = useState<QuickHandoff>();
  const [returnFilters, setReturnFilters] = useState<{
    spaceId: string; cases?: CaseQuickFilters; tasks?: TaskQuickFilters; playlists?: string;
  }>();
  const caseFilters = useRef<CaseQuickFilters | undefined>(undefined);
  const taskFilters = useRef<TaskQuickFilters | undefined>(undefined);
  const playlistFilters = useRef<string | undefined>(undefined);
  const restoredFilters = returnFilters?.spaceId === activeSpaceId ? returnFilters : undefined;
  const publishQuickScope = useCallback((scope: Partial<QuickScope> | undefined) => {
    setQuickScope(scope);
    if (scope) setReturnFilters(undefined);
  }, []);
  const [executionDirty, setExecutionDirty] = useState(false);
  const [workbenchDirty, setWorkbenchDirty] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [landingAction, setLandingAction] = useState<{ pendingMessage: string | null; uploading: boolean } | null>(null);
  const saving = savingRecords || landingAction !== null;
  const [landingConversation, setLandingConversation] =
    useState<(ConversationDto & { workspaceEntry?: WorkspaceEntry }) | null>(null);
  // Creating the first conversation ID belongs to the same composer. Explicit
  // navigation (even back to the same ID) starts a new one.
  const [composerEpoch, setComposerEpoch] = useState(0);
  const landingRequest = useRef<object | null>(null);
  useLayoutEffect(() => () => {
    if (landingRequest.current) {
      landingRequest.current = null;
      setLandingAction(null);
    }
  }, [page, workbenchMode, activeSpaceId, selectedCollectionId, composerEpoch]);
  const [caseEditor, setCaseEditor] = useState<
    | { mode: "create"; module?: string }
    | { mode: "edit"; testCase: TestCaseDto }
    | null
  >(null);
  const [collectionEditor, setCollectionEditor] = useState<
    { mode: "create" } | { mode: "edit"; collection: CaseCollectionDto } | null
  >(null);
  const [caseImport, setCaseImport] = useState<{
    spaceId: string;
    collection?: CaseCollectionDto;
    attachment?: AttachmentImport;
    onImported?: AttachmentImport["onImported"];
  }>();
  const [importingCollectionId, setImportingCollectionId] = useState("");

  const selectedCollection =
    collections.find((item) => item.id === selectedCollectionId) ?? null;
  const selectedCase =
    cases.find((item) => item.id === selectedCaseId) ?? null;
  const confirmDiscardPageChanges = () => {
    const dirty = ((page === "execution" || page === "playlists") && executionDirty) || (page === "workbench" && workbenchDirty);
    return (
      !dirty ||
      window.confirm(t("common.unsaved"))
    );
  };
  const startNewConversation = () => {
    if (!confirmDiscardPageChanges()) return;
    setTransfer(undefined);
    setOpenQuery(undefined);
    setComposerEpoch(current => current + 1);
    setLandingConversation(null);
    setWorkbenchMode("create");
    setPage("workbench");
  };

  const openDraft = (draft: QuickHandoff) => {
    if (draft.spaceId !== activeSpaceId) return;
    const submitted = submittedCards[draft.id];
    if (submitted) {
      void openHistoryConversation({ id: submitted }).catch(caught => setError(caught.message));
      return;
    }
    if (!confirmDiscardPageChanges()) return;
    setReturnFilters({
      spaceId: draft.spaceId, cases: draft.kind === "cases" ? caseFilters.current : undefined,
      tasks: draft.kind === "tasks" ? taskFilters.current : undefined,
      playlists: draft.kind === "playlists" ? playlistFilters.current : undefined,
    });
    setTransfer(old => old?.id === draft.id ? old : draft);
    setError("");
    setHistoryOpen(false);
    setLandingConversation(null);
    setComposerEpoch(epoch => epoch + 1);
    setWorkbenchMode("create");
    setPage("workbench");
  };
  const quickDraft = transfer?.spaceId === activeSpaceId && page === "workbench" &&
    workbenchMode === "create" && !landingConversation ? transfer : undefined;

  const extension = typeof page === "object" ? extensions.pages.get(page.slug) : undefined;
  const extensionContext: ExtensionContext = {
    accountId: account.id,
    spaceId: space?.id ?? "",
    spaceRole: space?.role ?? "",
    locale,
    openPage(slug, ...segments) {
      if (!extensions.pages.has(slug)) throw new Error(`Unknown extension page: ${slug}`);
      if (!confirmDiscardPageChanges()) return;
      setHistoryOpen(false);
      setPage({ page: "extension", slug, segments });
    },
  };
  const renderWorkbenchActions = space && extensions.workbenchActions.length
    ? (scope: WorkbenchScope) => extensions.workbenchActions.map(({ id, component: Action }) => (
        <Action key={id} {...extensionContext} {...scope} />
      ))
    : undefined;

  const refreshCollections = async (preferredId?: string) => {
    if (!space) return [];
    const result = await listCollections(space.id);
    setCollections(result);
    setSelectedCollectionId((current) => {
      if (preferredId && result.some((item) => item.id === preferredId)) {
        return preferredId;
      }
      if (result.some((item) => item.id === current)) return current;
      return result[0]?.id ?? "";
    });
    return result;
  };

  const collectionDecisionNavigation = useRef({ active: false });
  const scopeRequest = useRef(0);
  const historyRequest = useRef(0);
  const { transition: landingScope, current: landingScopeRef, run: recoverLandingScope } = useWorkspaceScopeRecovery();
  const landingScopeBlocked = Boolean(landingScope && landingConversation?.id === landingScope.conversationId);
  useLayoutEffect(() => {
    const identity = { active: true };
    collectionDecisionNavigation.current = identity;
    return () => { identity.active = false; };
  }, [page, workbenchMode, landingConversation?.id, selectedCollectionId, activeSpaceId, composerEpoch]);
  // The backend owns the conversation's active collection. Publish the binding,
  // collection catalog and matching cases together without changing the thread.
  const adoptConversationScope = useCallback(async (
    conversation: ConversationDto, stillCurrent: () => boolean = () => true, entry?: WorkspaceEntry,
  ) => {
    const navigation = collectionDecisionNavigation.current;
    const request = ++scopeRequest.current;
    const priorSelection = collectionSelectionRef.current;
    const id = conversation.collection_id;
    const [availableCollections, scopedCases] = await Promise.all([
      listCollections(conversation.space_id), id ? listTestCases(id) : Promise.resolve([]),
    ]);
    let catalog = availableCollections;
    const isCurrent = () => stillCurrent() && navigation.active &&
      collectionDecisionNavigation.current === navigation && scopeRequest.current === request &&
      collectionSelectionRef.current === priorSelection;
    if (!isCurrent()) return false;
    if (id && !catalog.some(item => item.id === id)) {
      const destination = await getCollection(id);
      if (!isCurrent()) return false;
      if (destination.space_id !== conversation.space_id) return false;
      catalog = [...catalog, destination];
    }
    collectionSelectionRef.current++;
    loadedSpaceRef.current = conversation.space_id;
    setCollections(catalog.map(item => item.id === id ? { ...item, case_count: scopedCases.length } : item));
    setSelectedSpaceId(conversation.space_id);
    setSelectedCollectionId(id ?? "");
    setDeepLinkedCollectionId(id ?? "");
    setCases(scopedCases);
    setSelectedCaseId("");
    setLandingConversation(entry ? { ...conversation, workspaceEntry: entry } : conversation);
    setComposerEpoch(current => current + 1);
    setWorkbenchMode(id ? "workspace" : "create");
    setPage("workbench");
    return true;
  }, []);
  const handoffLandingWorkspace = (conversation: ConversationDto, current: () => boolean, entry?: WorkspaceEntry) =>
    recoverLandingScope(conversation.id, current, () => adoptConversationScope(conversation, current, entry));
  const retryLandingWorkspace = () => {
    if (!landingScopeBlocked || !landingScope) return;
    const identity = collectionDecisionNavigation.current;
    const current = () => identity.active && identity === collectionDecisionNavigation.current;
    void recoverLandingScope(landingScope.conversationId, current, async () => {
      const authoritative = await getConversation(landingScope.conversationId);
      return adoptConversationScope(authoritative, current, { view: "restore" });
    });
  };
  const refreshCollectionDecision = async (conversationId: string) => {
    if (!space) return;
    const identity = collectionDecisionNavigation.current;
    await loadCollectionDecisionSnapshot({
      isCurrent: () => identity.active && collectionDecisionNavigation.current === identity,
      loadCollections: () => listCollections(space.id),
      loadConversation: () => getConversation(conversationId),
      apply: (catalog, conversation) => {
        setCollections(catalog);
        setLandingConversation(conversation);
        setSelectedCollectionId(current => collectionDecisionDestination(current, catalog));
        if (!conversation.collection_id) {
          setCases([]);
          setSelectedCaseId("");
          setWorkbenchMode("create");
        }
        setHistoryRevision(current => current + 1);
      },
    });
  };

  const displayedCollectionRef = useRef(selectedCollectionId);
  useEffect(() => { displayedCollectionRef.current = selectedCollectionId; }, [selectedCollectionId]);

  const refreshCases = async (collectionId: string, preferredId?: string) => {
    const navigationVersion = collectionSelectionRef.current;
    const [result, refreshedCollection] = await Promise.all([
      listTestCases(collectionId), getCollection(collectionId),
    ]);
    if (navigationVersion !== collectionSelectionRef.current || collectionId !== displayedCollectionRef.current) return result;
    setCases(result);
    setSelectedCaseId((current) => {
      if (preferredId && result.some((item) => item.id === preferredId)) {
        return preferredId;
      }
      if (result.some((item) => item.id === current)) return current;
      return result[0]?.id ?? "";
    });
    setCollections((current) =>
      current.map((collection) =>
        collection.id === collectionId
          ? { ...refreshedCollection, case_count: result.length }
          : collection,
      ),
    );
    return result;
  };

  const selectCollection = async (collectionId: string) => {
    const requestId = ++collectionSelectionRef.current;
    setLoading(true);
    setError("");
    try {
      const result = await listTestCases(collectionId);
      if (requestId !== collectionSelectionRef.current) return;
      setCases(result);
      setSelectedCaseId(result[0]?.id ?? "");
      setSelectedCollectionId(collectionId);
      setCollections((current) =>
        current.map((collection) =>
          collection.id === collectionId
            ? { ...collection, case_count: result.length }
            : collection,
        ),
      );
    } catch (caught) {
      if (requestId === collectionSelectionRef.current) {
        setError(caught instanceof Error ? caught.message : pick("Failed to load test cases", "用例加载失败"));
      }
    } finally {
      if (requestId === collectionSelectionRef.current) setLoading(false);
    }
  };

  const openLibrary = (segments?: readonly string[]) => {
    if (libraryHome) {
      if (!segments) setLibraryVisit(undefined);
      extensionContext.openPage(libraryHome.slug, ...(segments ?? []));
    } else if (confirmDiscardPageChanges()) {
      setHistoryOpen(false);
      setPage("library");
    }
  };

  const updateLandingStream = (jobId: string, content: string) => {
    setLandingConversation((current) =>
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
  };

  // The parent owns the pending UI even after the child stops observing the
  // request. A reply from an earlier visit must never release a newer action.
  const beginLandingRequest = ({ pendingMessage, bindDraft = false, uploading = false }: {
    uploading?: boolean;
    pendingMessage?: string;
    bindDraft?: boolean;
  } = {}) => {
    const navigation = collectionDecisionNavigation.current;
    const request = { pendingMessage: pendingMessage ?? null, uploading };
    landingRequest.current = request;
    setLandingAction(request);
    setError("");
    return {
      current: () => landingRequest.current === request && (bindDraft || navigation.active),
      finish() {
        if (landingRequest.current !== request) return;
        landingRequest.current = null;
        setLandingAction(null);
      },
    };
  };

  const draftKeyFor = (id?: string) => `casepilot.composer.v1:${account.id}:${activeSpaceId}:${id ?? "new"}`;
  const landingDraftKey = draftKeyFor(landingConversation?.id);
  const sendNewConversationMessage = async (input: {
    observer?: ConversationRequestObserver;
    draft: string;
    content: string;
    modelId: AgentModelId;
    useSpaceKnowledge: boolean;
    enabledToolNames: string[];
    contextBuildEnabled?: boolean;
    directGeneration?: boolean;
    contextDepth?: import("@/lib/casepilot-api").ContextDepth;
    generationStrategy?: "select" | "generate" | "select_and_generate";
    preferExistingAssets?: boolean;
    internalProjectId?: string;
    sourceCollectionIds: string[];
  }) => {
    if (!space || saving || (landingConversation && landingScopeRef.current?.conversationId === landingConversation.id)) return;
    const { current, finish } = beginLandingRequest({ pendingMessage: input.content, bindDraft: !landingConversation });
    const requestIsCurrent = () => current() && (input.observer?.isCurrent?.() ?? true);
    let messageAccepted = false;
    let submittedDraftKey = landingDraftKey;
    try {
      const prepared = quickDraft ? await submitQuickDraft(quickDraft, input.draft, requestIsCurrent, pick) : undefined;
      if (quickDraft && !prepared) return;
      if (!requestIsCurrent()) return;
      const conversation = prepared?.conversation ?? landingConversation ?? await createConversation({
        spaceId: space.id,
        title: pick("New conversation", "新对话"),
      });
      if (!requestIsCurrent()) return;
      if (conversation.space_id !== space.id) {
        throw new Error(pick("The conversation space changed. Reopen the conversation.", "对话所属空间已变化，请重新打开对话。"));
      }
      if (prepared?.proposed) {
        messageAccepted = true;
        toolPreferences.bindDraft(conversation.id);
        setHistoryRevision(value => value + 1);
        // A staged proposal lives in the conversation pane, including on narrow displays.
        if (quickDraft) setSubmittedCards(cards => ({ ...cards, [quickDraft.id]: conversation.id }));
        const opened = await handoffLandingWorkspace(conversation, requestIsCurrent);
        if (!opened && requestIsCurrent()) setLandingConversation(conversation);
        setTransfer(previous => previous?.id === quickDraft?.id ? undefined : previous);
        return;
      }
      if (!landingConversation && !prepared) {
        toolPreferences.bindDraft(conversation.id);
        setLandingConversation(conversation);
      }
      submittedDraftKey = draftKeyFor(conversation.id);
      const turn = await sendConversationMessage(conversation.id, {
        content: prepared?.content ?? input.content,
        targetCaseIds: prepared?.targetCaseIds,
        selectionVersion: prepared?.selectionVersion,
        targetScope: prepared?.targetCaseIds ? "selected" : undefined,
        intentOverride: prepared?.intentOverride,
        modelId: input.modelId,
        generationStrategy: input.generationStrategy,
        preferExistingAssets: input.preferExistingAssets,
        internalProjectId: input.internalProjectId,
        sourceCollectionIds: input.sourceCollectionIds,
        scope: "current",
        useSpaceKnowledge: input.useSpaceKnowledge,
        enabledToolNames: input.enabledToolNames,
        contextBuildEnabled: input.contextBuildEnabled,
        directGeneration: input.directGeneration,
        contextOptions: input.contextDepth ? { contextDepth: input.contextDepth } : undefined,
      }, input.observer);
      if (!requestIsCurrent()) return;
      messageAccepted = true;
      if (prepared) {
        if (quickDraft) setSubmittedCards(cards => ({ ...cards, [quickDraft.id]: conversation.id }));
        toolPreferences.bindDraft(conversation.id);
        setTransfer(undefined);
        setLandingConversation(conversation);
      }
      setLandingAction({ pendingMessage: null, uploading: false });
      setLandingConversation(current => current?.id === conversation.id
        ? {...current,
          context: {...current.context, pending_attachments: []},
          messages: [...current.messages.filter(message =>
            message.id !== turn.user_message.id && message.id !== turn.assistant_message?.id),
          {...turn.user_message, metadata: {...turn.user_message.metadata,
            attachments: current.context.pending_attachments ?? []}},
          ...(turn.assistant_message ? [turn.assistant_message] : [])]}
        : current);
      let refreshedConversation = await getConversation(conversation.id);
      if (!requestIsCurrent()) return;
      setLandingConversation(current => current?.id === refreshedConversation.id ? refreshedConversation : current);

      setHistoryRevision((current) => current + 1);

      const entry = landingWorkspaceEntry(refreshedConversation, turn) ??
        (prepared && refreshedConversation.collection_id ? { view: "restore" as const } : undefined);
      if (entry) {
        await handoffLandingWorkspace(refreshedConversation, requestIsCurrent, entry);
        return;
      }

      if (turn.action.job_id) {
        await waitForConversationJob(
          refreshedConversation.id,
          turn.action.job_id,
          900_000,
          (content) => { if (requestIsCurrent()) updateLandingStream(turn.action.job_id!, content); },
        );
        if (!requestIsCurrent()) return;
        refreshedConversation = await getConversation(
          refreshedConversation.id,
        );
        if (!requestIsCurrent()) return;
        setLandingConversation(current => current?.id === refreshedConversation.id ? refreshedConversation : current);
        setHistoryRevision((current) => current + 1);
      }
      for (let index = 0; index < 3; index += 1) {
        if (!requestIsCurrent()) return;
        const nextOperation = nextRunnableOperation(refreshedConversation);
        if (!nextOperation) break;
        const resumed = await resumeConversationOperation(nextOperation.id);
        if (!requestIsCurrent()) return;
        refreshedConversation = await getConversation(refreshedConversation.id);
        if (!requestIsCurrent()) return;
        setLandingConversation(current => current?.id === refreshedConversation.id ? refreshedConversation : current);
        setHistoryRevision((current) => current + 1);
        const nextEntry = landingWorkspaceEntry(refreshedConversation, resumed);
        if (nextEntry) {
          await handoffLandingWorkspace(refreshedConversation, requestIsCurrent, nextEntry);
          return;
        }
        if (resumed.action.job_id) {
          await waitForConversationJob(
            refreshedConversation.id,
            resumed.action.job_id,
            900_000,
            (content) => { if (requestIsCurrent()) updateLandingStream(resumed.action.job_id!, content); },
          );
          if (!requestIsCurrent()) return;
        }
        refreshedConversation = await getConversation(refreshedConversation.id);
        if (!requestIsCurrent()) return;
        setLandingConversation(current => current?.id === refreshedConversation.id ? refreshedConversation : current);
        setHistoryRevision((current) => current + 1);
      }
    } catch (caught) {
      if (!requestIsCurrent()) {
        // The original composer has unmounted. Recover only the unsent text in
        // its own thread, without changing a new conversation or retrying.
        if (!quickDraft && !messageAccepted && input.draft) {
          try {
            const next = sessionStorage.getItem(submittedDraftKey);
            sessionStorage.setItem(submittedDraftKey, next ? `${input.draft}\n${next}` : input.draft);
          } catch { /* Browser storage is unavailable. */ }
        }
        return;
      }
      setError(caught instanceof Error ? caught.message : pick("Failed to process message", "消息处理失败"));
      if (!messageAccepted) throw caught;
    } finally {
      finish();
    }
  };

  const uploadNewConversationFiles = async (files: File[], onProgress?: (percent: number) => void, onStored?: (ids: string[]) => void) => {
    if (!space || saving) return;
    const { current, finish } = beginLandingRequest({ bindDraft: !landingConversation, uploading: true });
    try {
      const conversation = landingConversation ?? await createConversation({
        spaceId: space.id,
        title: pick("New conversation", "新对话"),
      });
      if (!current() || conversation.space_id !== space.id) return;
      if (!landingConversation) {
        toolPreferences.bindDraft(conversation.id);
        setLandingConversation(conversation);
      }
      const refresh = async () => {
        if (!current()) return false;
        const snapshot = await getConversation(conversation.id);
        if (!current() || snapshot.id !== conversation.id || snapshot.space_id !== space.id) return false;
        setLandingConversation(snapshot);
        return true;
      };
      const uploaded = await uploadConversationAttachments(conversation.id, files, percent => {
        if (current()) onProgress?.(percent);
      });
      if (current()) onStored?.(uploaded.document_ids);
      if (!await refresh()) return;
      await waitForKnowledgeSource(space.id, uploaded.source.id);
      if (await refresh()) setHistoryRevision(revision => revision + 1);
    } catch (caught) {
      if (!current()) return;
      setError(caught instanceof Error ? caught.message : pick("Attachment upload failed", "附件上传失败"));
      throw caught;
    } finally {
      finish();
    }
  };

  const removeLandingAttachment = async (id: string) => {
    if (!landingConversation || landingConversation.space_id !== activeSpaceId || saving) return;
    const { current, finish } = beginLandingRequest();
    try {
      const updated = await detachConversationAttachment(landingConversation.id, id);
      if (!current() || updated.id !== landingConversation.id || updated.space_id !== activeSpaceId) return;
      setLandingConversation(updated);
    } catch (caught) {
      if (current()) setError(caught instanceof Error ? caught.message : pick("Failed to remove attachment", "附件移除失败"));
    } finally {
      finish();
    }
  };

  const confirmLandingCollection = async (request: WorkspaceRequest, readDraft: () => string) => {
    if (saving || !space || landingScopeBlocked) return;
    const { current, finish } = beginLandingRequest();
    try {
      let bound: ConversationDto;
      let expectedCollectionId: string | undefined;
      if (request.kind === "confirmed") {
        if (request.turn.conversation_id !== landingConversation?.id) return;
        bound = await getConversation(request.turn.conversation_id);
      } else if (request.kind === "preview") {
        if (!landingConversation || landingConversation.collection_id) return;
        if ("collection_id" in request.destination) expectedCollectionId = request.destination.collection_id;
        bound = await prepareChatPreview(landingConversation.id, request.messageId, request.destination, request.directGeneration);
      } else if (landingConversation?.collection_id) {
        // A bound conversation can also be shown in the chat-only landing view.
        bound = await getConversation(landingConversation.id);
      } else {
        const { destination } = request;
        if ("collection_id" in destination) {
          expectedCollectionId = destination.collection_id;
        } else {
          const created = await createCollection(space.id, {
            name: destination.new_collection_name, description: "", custom_fields: destination.custom_fields,
          });
          if (!current()) return;
          // If binding fails the user can retry with the existing collection.
          setCollections(items => [created, ...items.filter(item => item.id !== created.id)]);
          request.onCreated?.(created.id);
          expectedCollectionId = created.id;
        }
        bound = landingConversation
          ? await bindConversationCollection(landingConversation.id, expectedCollectionId)
          : await createConversation({ spaceId: space.id, collectionId: expectedCollectionId });
      }
      if (!current()) return;
      if (!bound.collection_id || (landingConversation && bound.id !== landingConversation.id) || bound.space_id !== space.id ||
        (expectedCollectionId && expectedCollectionId !== bound.collection_id)) {
        throw new Error(pick("Collection confirmation did not take effect", "集合确认未生效"));
      }
      if (!landingConversation) toolPreferences.bindDraft(bound.id);
      const text = readDraft();
      if (text) {
        // Match CaseWorkbench's revision-aware draft restoration, including an edit
        // typed while the confirmation was in flight. No message is submitted.
        const base = Number(bound.context.draft_revision ?? 0);
        try {
          sessionStorage.setItem(`casepilot.draft.v2:${bound.id}`, JSON.stringify({ workspaceId: bound.id, text, base }));
        } catch {
          await updateWorkspaceState(bound.id, {
            draft_text: text, draft_base_revision: base, expected_collection_id: bound.collection_id,
          });
          if (!current()) return;
        }
      }
      setHistoryRevision((current) => current + 1);
      // The mounted workbench observes the job. A detached landing watcher could
      // otherwise navigate back to this conversation after the user has left.
      const entry = request.kind === "confirmed" ? workspaceDestination(request.turn)
        : request.kind === "preview" ? {
          view: "plan" as const,
          id: currentPreviewPlan(workspaceFlow(bound)) ? ""
            : bound.messages.find(message => message.metadata.preview_message_id === request.messageId)?.id ?? "",
        } : undefined;
      const opened = await handoffLandingWorkspace(bound, current, entry ?? { view: "restore" });
      if (opened && text) {
        try { sessionStorage.removeItem(landingDraftKey); } catch { /* Already saved in the workspace. */ }
      }
      if (!opened && current() && !landingConversation) setLandingConversation(bound);
    } catch (caught) {
      if (!current()) return;
      setError(caught instanceof Error ? caught.message : pick("Failed to bind collection", "集合绑定失败"));
      throw caught;
    } finally {
      finish();
    }
  };

  const continueLandingInNewConversation = async (
    operationId: string,
    collectionId: string,
  ) => {
    if (saving || !space || !confirmDiscardPageChanges()) return;
    const { current, finish } = beginLandingRequest();
    try {
      const conversation = await continueOperationInNewConversation(
        operationId,
        collectionId,
      );
      if (!current()) return;
      if (conversation.space_id !== space.id || conversation.collection_id !== collectionId) {
        throw new Error(pick("The destination collection changed. Reopen the conversation.", "目标集合已变化，请重新打开对话。"));
      }
      if (!await adoptConversationScope(conversation, current)) {
        if (!current()) return;
        throw new Error(pick("Could not open the current workspace", "暂时无法打开当前工作区"));
      }
      setHistoryRevision((current) => current + 1);
    } catch (caught) {
      if (!current()) return;
      setError(caught instanceof Error ? caught.message : pick("Failed to create conversation", "新建对话失败"));
    } finally {
      finish();
    }
  };

  const cancelLandingOperation = async (operationId: string) => {
    if (saving) return;
    const { current, finish } = beginLandingRequest();
    try {
      await cancelConversationOperation(operationId);
      if (!current()) return;
      if (landingConversation) {
        const refreshed = await getConversation(landingConversation.id);
        if (!current() || refreshed.id !== landingConversation.id || refreshed.space_id !== activeSpaceId) return;
        setLandingConversation(refreshed);
      }
      setHistoryRevision((current) => current + 1);
    } catch (caught) {
      if (!current()) return;
      setError(caught instanceof Error ? caught.message : pick("Failed to cancel operation", "取消操作失败"));
    } finally {
      finish();
    }
  };

  const confirmLandingConversationIntent = async (
    messageId: string,
    intent: ConversationIntent,
  ) => {
    if (!landingConversation || saving) return;
    const { current, finish } = beginLandingRequest();
    try {
      const turn = await confirmConversationIntent(messageId, intent);
      if (!current()) return;
      let refreshedConversation = await getConversation(landingConversation.id);
      if (!current()) return;
      setLandingConversation(refreshedConversation);
      setHistoryRevision((current) => current + 1);

      const entry = landingWorkspaceEntry(refreshedConversation, turn);
      if (entry) {
        await handoffLandingWorkspace(refreshedConversation, current, entry);
        return;
      }

      if (turn.action.job_id) {
        await waitForConversationJob(
          refreshedConversation.id,
          turn.action.job_id,
          900_000,
          (content) => { if (current()) updateLandingStream(turn.action.job_id!, content); },
        );
        if (!current()) return;
        refreshedConversation = await getConversation(
          refreshedConversation.id,
        );
        if (!current()) return;
        setLandingConversation(refreshedConversation);
        setHistoryRevision((current) => current + 1);
      }
    } catch (caught) {
      if (!current()) return;
      setError(caught instanceof Error ? caught.message : pick("Failed to confirm action", "意图确认失败"));
      throw caught;
    } finally {
      finish();
    }
  };

  const confirmLandingOperation = async (
    operationId: string,
    intent: ConversationIntent,
  ) => {
    if (!landingConversation || saving) return;
    const { current, finish } = beginLandingRequest();
    try {
      const turn = await resumeConversationOperation(operationId, { intent });
      if (!current()) return;
      const refreshed = await getConversation(landingConversation.id);
      if (!current()) return;
      setLandingConversation(refreshed);
      setHistoryRevision((current) => current + 1);
      const entry = landingWorkspaceEntry(refreshed, turn);
      if (entry) {
        await handoffLandingWorkspace(refreshed, current, entry);
      } else if (turn.action.job_id) {
        await waitForConversationJob(
          refreshed.id,
          turn.action.job_id,
          900_000,
          (content) => { if (current()) updateLandingStream(turn.action.job_id!, content); },
        );
        if (!current()) return;
        const latest = await getConversation(refreshed.id);
        if (current()) setLandingConversation(latest);
      }
    } catch (caught) {
      if (!current()) return;
      setError(caught instanceof Error ? caught.message : pick("Failed to confirm action", "意图确认失败"));
      throw caught;
    } finally {
      finish();
    }
  };

  useEffect(() => {
    if (routePath === internalRoutePathRef.current) return;
    let active = true;
    applyingRouteRef.current = true;
    // Never carry a pending import into a history navigation or a different thread.
    queueMicrotask(() => { if (active) setCaseImport(undefined); });

    if (routePage === "workbench" && routeConversationId) {
      // Resolve the conversation before choosing a collection. Publish the
      // conversation and its cases together so the workspace never mixes scopes.
      void getConversation(routeConversationId)
        .then(async (conversation) => {
          if (!active) return;
          let availableCollections = await listCollections(conversation.space_id);
          if (!active) return;
          if (conversation.collection_id && !availableCollections.some(
            (collection) => collection.id === conversation.collection_id,
          )) {
            const linkedCollection = await getCollection(conversation.collection_id);
            if (!active) return;
            availableCollections = [linkedCollection, ...availableCollections];
          }
          const conversationCases = conversation.collection_id
            ? await listTestCases(conversation.collection_id)
            : [];
          if (!active) return;
          loadedSpaceRef.current = conversation.space_id;
          setCollections(availableCollections.map((collection) =>
            collection.id === conversation.collection_id
              ? { ...collection, case_count: conversationCases.length }
              : collection,
          ));
          setCases(conversationCases);
          setHistoryOpen(false);
          setComposerEpoch(current => current + 1);
          const openPlan = conversation.collection_id && new URLSearchParams(window.location.search).get("tab") === "plan";
          setLandingConversation(openPlan ? {
            ...conversation, workspaceEntry: { view: "plan", id: "", tab: "plan" },
          } : conversation);
          setSelectedSpaceId(conversation.space_id);
          setDeepLinkedCollectionId(conversation.collection_id ?? "");
          setSelectedCollectionId(conversation.collection_id ?? "");
          setSelectedCaseId("");
          setWorkbenchMode(
            conversation.collection_id ? "workspace" : "create",
          );
          setPage("workbench");
        })
        .catch((caught) => {
          if (!active) return;
          setHistoryOpen(false);
          setLandingConversation(null);
          setComposerEpoch(current => current + 1);
          setError(
            caught instanceof Error
              ? pick(`Failed to load conversation: ${publicErrorMessage(caught.message)}`, `对话加载失败：${publicErrorMessage(caught.message)}`)
              : pick("Failed to load conversation", "对话加载失败"),
          );
          setWorkbenchMode("create");
          setPage("workbench");
          router.replace("/workbench", { scroll: false });
        })
        .finally(() => {
          if (active) {
            applyingRouteRef.current = false;
            setLoading(false);
          }
        });
      return () => {
        active = false;
      };
    }

    queueMicrotask(() => {
      if (!active) return;
      setHistoryOpen(false);
      setPage(routePage);
      setPlaylistId(routePlaylistId);
      setRunId(routeRunId);
      if (routePage === "workbench") {
        setWorkbenchMode(routeCollectionId ? "workspace" : "create");
        if (routeCollectionId) {
          setDeepLinkedCollectionId(routeCollectionId);
          setSelectedCollectionId(routeCollectionId);
        }
        setSelectedCaseId("");
      } else if (routePage === "library") {
        setWorkbenchMode("create");
        setDeepLinkedCollectionId(routeCollectionId ?? "");
        if (routeCollectionId && routeCollectionId !== displayedCollectionRef.current) {
          collectionSelectionRef.current++;
          setCases([]);
          setLoading(true);
        }
        if (routeCollectionId) setSelectedCollectionId(routeCollectionId);
        setSelectedCaseId(routeCaseId ?? "");
      } else if (routePage === "execution") {
        setWorkbenchMode("create");
        setDeepLinkedCollectionId(routeCollectionId ?? "");
        if (routeCollectionId) setSelectedCollectionId(routeCollectionId);
        setSelectedCaseId("");
      } else {
        setWorkbenchMode("create");
        setSelectedCaseId("");
      }
      applyingRouteRef.current = false;
    });
    return () => {
      active = false;
    };
  }, [
    routeCaseId,
    routePlaylistId,
    routeRunId,
    routeCollectionId,
    routeConversationId,
    routePage,
    routePath,
    router,
    pick,
  ]);

  const activeRoute = useMemo<CasePilotRoute>(() => {
    if (typeof page === "object") return page;
    if (page === "playlists") return { page, playlistId };
    if (page === "knowledge") return { page: "knowledge" };
    if (page === "execution") {
      return {
        page: "execution",
        runId, playlistId,
        collectionId: selectedCollectionId || undefined,
      };
    }
    if (page === "library") {
      return {
        page: "library",
        collectionId: selectedCollectionId || undefined,
        caseId: selectedCaseId || undefined,
      };
    }
    if (
      landingConversation &&
      (workbenchMode === "create" ||
        landingConversation.collection_id === selectedCollectionId)
    ) {
      return {
        page: "workbench",
        conversationId: landingConversation.id,
      };
    }
    if (workbenchMode === "workspace") {
      return {
        page: "workbench",
        collectionId: selectedCollectionId || undefined,
      };
    }
    return { page: "workbench" };
  }, [
    landingConversation,
    page,
    runId,
    playlistId,
    selectedCaseId,
    selectedCollectionId,
    workbenchMode,
  ]);

  useEffect(() => {
    if (applyingRouteRef.current) return;
    const nextPath = casePilotPath(activeRoute, libraryHome?.slug);
    if (window.location.pathname === nextPath) {
      // A second navigation can win before the first conversation URL arrives.
      // Don't let the abandoned destination block loading the new space.
      if (internalRoutePathRef.current && internalRoutePathRef.current !== nextPath) {
        internalRoutePathRef.current = nextPath;
        router.replace(nextPath, { scroll: false });
      }
      return;
    }
    internalRoutePathRef.current = nextPath;
    if (window.location.pathname === "/") {
      router.replace(nextPath, { scroll: false });
    } else {
      router.push(nextPath, { scroll: false });
    }
  }, [activeRoute, router, libraryHome?.slug]);

  const targetCollectionId = routePage === "library" && routeCollectionId ? routeCollectionId : deepLinkedCollectionId;
  useEffect(() => {
    // A space switch can finish before the router leaves the old collection.
    // Let the destination load its scope instead of following the stale deep link.
    if (!applyingRouteRef.current && internalRoutePathRef.current &&
        routePath !== internalRoutePathRef.current) return;
    if (routePath === internalRoutePathRef.current &&
        (typeof routePage === "object" || loadedSpaceRef.current === activeSpaceId)) {
      internalRoutePathRef.current = "";
      return;
    }
    // Extension pages load their own data and don't depend on a default collection.
    if (routeConversationId || typeof routePage === "object") return;
    let active = true;
    if (!activeSpaceId) return;
    void (async () => {
      if (account.spaces.length > 1 && (routePlaylistId || routeRunId)) {
        const resource = routePlaylistId ? await getPlaylist(routePlaylistId) : await getExecutionRun(routeRunId!);
        if (!active) return;
        if (resource.space_id && resource.space_id !== activeSpaceId) {
          setSelectedSpaceId(resource.space_id);
          return;
        }
      }
      let availableCollections = await listCollections(activeSpaceId);
      if (!active) return;
      if (targetCollectionId && !availableCollections.some(
        (collection) => collection.id === targetCollectionId,
      )) {
        // A shared collection link may belong to a different space than the
        // account's default. Resolve it before selecting any fallback collection.
        const linkedCollection = await getCollection(targetCollectionId);
        if (!active) return;
        if (linkedCollection.space_id !== activeSpaceId) {
          setSelectedSpaceId(linkedCollection.space_id);
          return;
        }
        availableCollections = [linkedCollection, ...availableCollections];
      }
      const initialCollection =
        availableCollections.find(
          (collection) => collection.id === targetCollectionId,
        ) ?? availableCollections[0];
      const initialCases = initialCollection
        ? await listTestCases(initialCollection.id)
        : [];
      if (!active) return;
      loadedSpaceRef.current = activeSpaceId;
      setCollections(
        availableCollections.map((collection) =>
          collection.id === initialCollection?.id
            ? { ...collection, case_count: initialCases.length }
            : collection,
        ),
      );
      setSelectedCollectionId(initialCollection?.id ?? "");
      setCases(initialCases);
      const routedCaseId =
        routePage === "library" &&
        initialCases.some((item) => item.id === routeCaseId)
          ? routeCaseId
          : "";
      setSelectedCaseId(routedCaseId ?? "");
    })()
      .catch((caught) => {
        if (active) {
          setError(
            caught instanceof Error ? caught.message : pick("Failed to load test case data", "用例数据加载失败"),
          );
        }
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [
    activeSpaceId,
    account.spaces.length,
    targetCollectionId,
    routeCaseId,
    routePlaylistId,
    routeRunId,
    routePage,
    routePath,
    routeConversationId,
    pick,
  ]);

  const isExtensionRoute = typeof routePage === "object" && routePage.slug !== libraryHome?.slug;
  useEffect(() => {
    if (isExtensionRoute) return;
    const searchParams = new URLSearchParams(window.location.search);
    const creationId = searchParams.get("playlist_creation_id");
    const caseProjectId = searchParams.get("case_project_id");
    const caseProjectAccessToken = searchParams.get("access_token") ?? undefined;
    if (!creationId && !caseProjectId) return;
    let active = true;
    const request = creationId
      ? getPlaylistCreationSession(creationId).then((creation) => {
          if (!active) return;
          setPlaylistCreationId(creationId);
          setSelectedSpaceId(creation.space_id);
          setHistoryOpen(false);
          setExecutionNavigation((current) => ({
            id: current.id + 1,
            mode: "create",
          }));
          setPage("execution");
        })
      : getCaseProjectNavigation(caseProjectId!, caseProjectAccessToken).then((project) => {
          if (!active) return;
          setSelectedSpaceId(project.space_id);
          setDeepLinkedCollectionId(project.collection_id);
          setSelectedCollectionId(project.collection_id);
          setSelectedCaseId("");
          setHistoryOpen(false);
          setPage("library");
        });
    void request
      .catch((caught) => {
        if (active) {
          setError(
            caught instanceof Error
              ? pick(`${creationId ? "Playlist creation session" : "Test case project"} failed to load: ${publicErrorMessage(caught.message)}`, `${creationId ? "Playlist 创建会话" : "用例项目"}加载失败：${publicErrorMessage(caught.message)}`)
              : pick(`${creationId ? "Playlist creation session" : "Test case project"} failed to load`, `${creationId ? "Playlist 创建会话" : "用例项目"}加载失败`),
          );
        }
      });
    return () => {
      active = false;
    };
  }, [isExtensionRoute, pick]);

  const switchSpace = (spaceId: string) => {
    if (spaceId === space?.id) return;
    if (!confirmDiscardPageChanges()) return;
    setLandingConversation(null);
    setSavingRecords(false);
    setHistoryOpen(false);
    setWorkbenchMode("create");
    setPage("workbench");
    setLoading(true);
    setError("");
    // A previous collection link must not switch us back to its owning space.
    collectionSelectionRef.current++;
    setDeepLinkedCollectionId("");
    lastLibraryView.current = [];
    setLibraryVisit(undefined);
    setCollections([]);
    setSelectedCollectionId("");
    setCases([]);
    setSelectedCaseId("");
    setCaseImport(undefined);
    setCollectionEditor(null);
    setCaseEditor(null);
    setOpenQuery(undefined);
    setTransfer(undefined);
    setReturnFilters(undefined);
    setSubmittedCards({});
    setSelectedSpaceId(spaceId);
  };

  const openHistoryConversation = async (
    conversation: Pick<ConversationSummaryDto, "id">,
  ) => {
    if (!confirmDiscardPageChanges()) return;
    const navigation = collectionDecisionNavigation.current;
    const request = ++historyRequest.current;
    const current = () => navigation.active && navigation === collectionDecisionNavigation.current &&
      request === historyRequest.current;
    try {
      const detail = await getConversation(conversation.id);
      // History summary is not the binding: another tab may have moved this thread.
      if (!current()) return;
      if (!await adoptConversationScope(detail, current) && current()) {
        throw new Error(pick("Could not open the current workspace", "暂时无法打开当前工作区"));
      }
    } catch (caught) {
      if (current()) throw caught;
    }
  };

  const openCollection = (collectionId: string, position?: CollectionListPosition) => {
    if (!confirmDiscardPageChanges()) return;
    if (extension?.libraryHome && typeof page === "object") {
      lastLibraryView.current = page.segments;
      setLibraryVisit(position && activeSpaceId
        ? { spaceId: activeSpaceId, listPath: casePilotPath(page), collectionId, position } : undefined);
    } else if (page !== "workbench" || libraryVisit?.collectionId !== collectionId || libraryVisit.spaceId !== activeSpaceId) {
      setLibraryVisit(undefined);
    }
    router.push(casePilotPath({ page: "library", collectionId }), { scroll: false });
  };

  const saveCollection = async (input: CaseCollectionInput, startExecution = false) => {
    if (!space || !collectionEditor) return;
    setSavingRecords(true);
    setError("");
    try {
      const result =
        collectionEditor.mode === "create"
          ? await createCollection(space.id, input)
          : await updateCollection(collectionEditor.collection.id, input);
      if (collectionEditor.mode === "create" && extension && !startExecution) {
        setCollectionEditor(null);
        openCollection(result.id);
        return;
      }
      await refreshCollections(result.id);
      if (collectionEditor.mode === "create") {
        await selectCollection(result.id);
        if (startExecution) {
          loadedSpaceRef.current = space.id;
          setPlaylistId(undefined);
          setRunId(undefined);
          setExecutionNavigation((current) => ({
            id: current.id + 1,
            mode: "create",
          }));
          setPage("execution");
        }
      }
      setCollectionEditor(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to save collection", "用例集合保存失败"));
    } finally {
      setSavingRecords(false);
    }
  };

  const removeCollection = async () => {
    if (!selectedCollection) return;
    if (
      !window.confirm(
        pick(`Delete collection “${selectedCollection.name}”? Its cases will remain in the audit log.`, `确定删除用例集合“${selectedCollection.name}”吗？集合内用例仍保留在审计记录中。`),
      )
    ) {
      return;
    }
    setSavingRecords(true);
    setError("");
    try {
      await deleteCollection(selectedCollection.id);
      setCases([]);
      setSelectedCaseId("");
      const remaining = await refreshCollections();
      if (remaining[0]) {
        await selectCollection(remaining[0].id);
      } else if (libraryHome) {
        openLibrary(lastLibraryView.current);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to delete collection", "用例集合删除失败"));
    } finally {
      setSavingRecords(false);
    }
  };

  const saveCase = async (input: TestCaseInput) => {
    if (!selectedCollection || !caseEditor) return;
    setSavingRecords(true);
    setError("");
    try {
      const result =
        caseEditor.mode === "create"
          ? await createTestCase(selectedCollection.id, input)
          : await updateTestCase(caseEditor.testCase.id, {
              ...input,
              base_revision_id: caseEditor.testCase.current_revision_id,
            });
      await refreshCases(selectedCollection.id, result.id);
      setCaseEditor(null);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message === "case_key_already_exists"
            ? pick("This case ID already exists in the current space", "当前空间中已存在相同用例编号")
            : caught.message
          : pick("Failed to save test case", "用例保存失败"),
      );
    } finally {
      setSavingRecords(false);
    }
  };

  const saveCaseInline = async (
    testCase: TestCaseDto,
    input: TestCaseInput,
  ) => {
    if (!selectedCollection) return;
    setSavingRecords(true);
    setError("");
    try {
      const result = await updateTestCase(testCase.id, {
        ...input,
        base_revision_id: testCase.current_revision_id,
      });
      setCases((current) => current.map((item) => item.id === result.id ? result : item));
      setSelectedCaseId(result.id);
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : pick("Failed to save node. Try again.", "节点保存失败，请重试");
      setError(message);
      throw new Error(message);
    } finally {
      setSavingRecords(false);
    }
  };

  const createCaseInline = async (input: TestCaseInput) => {
    if (!selectedCollection) throw new Error(pick("Select a collection first", "请先选择用例集合"));
    try {
      const result = await createTestCase(selectedCollection.id, input);
      await refreshCases(selectedCollection.id, result.id);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : pick("Failed to create case", "创建用例失败");
      setError(message);
      throw new Error(message);
    }
  };

  const removeCase = async (testCase: TestCaseDto) => {
    if (!selectedCollection) return;
    if (!window.confirm(pick(`Delete test case ${testCase.case_key}?`, `确定删除用例 ${testCase.case_key} 吗？`))) return;
    setSavingRecords(true);
    setError("");
    try {
      await deleteTestCase(testCase.id);
      await refreshCases(selectedCollection.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to delete test case", "用例删除失败"));
    } finally {
      setSavingRecords(false);
    }
  };

  const savingImport = savingRecords || Boolean(landingAction && !landingAction.uploading);
  const openCaseImport = (attachment?: AttachmentImport, onImported = attachment?.onImported) => {
    if (!space || savingImport) return;
    const chooseDestination = page === "workbench" && workbenchMode === "create";
    if (!chooseDestination && !selectedCollection) return;
    setCaseImport({
      spaceId: space.id,
      collection: chooseDestination ? undefined : selectedCollection ?? undefined,
      attachment,
      onImported,
    });
  };

  const importExcel = async (
    preview: ExcelCaseImportPreview, targetId: string, newName: string, customFields?: Record<string, string>,
  ) => {
    if (!caseImport || caseImport.spaceId !== activeSpaceId || savingImport) return;
    const navigation = collectionDecisionNavigation.current;
    setSavingRecords(true);
    setError("");
    try {
      let target = collections.find(item => item.id === targetId);
      if (!caseImport.collection && targetId === "new" && newName) {
        target = await createCollection(caseImport.spaceId, {
          name: newName, description: "", custom_fields: customFields,
        });
        if (!navigation.active) return;
        const collection = target;
        setCollections(items => [collection, ...items]);
        // A failed batch can be retried against the collection we just created.
        setCaseImport({ ...caseImport, collection });
      }
      if (!target || target.space_id !== activeSpaceId ||
          (caseImport.collection && caseImport.collection.id !== target.id)) {
        throw new Error(pick("Select a target collection first", "请先选择目标用例集合"));
      }
      const id = target.id;
      setImportingCollectionId(id);
      const created = await createTestCasesBatch(id, preview.cases);
      if (!navigation.active) return;
      setCaseImport(undefined);
      caseImport.onImported?.(target.name, preview);
      // The batch is already committed. Never offer to submit it again if refresh fails.
      setCollections(items => items.map(item => item.id === id
        ? { ...item, case_count: item.case_count + created.length } : item));
      try {
        if (id === selectedCollectionId) {
          await refreshCases(id, created[0]?.id);
        } else if (!landingAction?.uploading) {
          // In an unbound chat, changing the backing collection invalidates
          // the pending attachment refresh. The catalog count is already current.
          await selectCollection(id);
        }
      } catch {
        if (navigation.active) setError(pick("Cases saved. Refresh to reload the list.", "用例已保存，请刷新列表查看。"));
      }
    } finally {
      setImportingCollectionId("");
      setSavingRecords(false);
    }
  };

  const loadingConversation = routeConversationId && landingConversation?.id !== routeConversationId;
  const queryKind: QuickKind | undefined = page === "library" || extension?.libraryHome ? "cases"
    : page === "execution" ? "tasks" : page === "playlists" ? "playlists" : undefined;
  const newConversationLabel = queryKind ? pick("Open CasePilot chat", "打开 CasePilot 对话")
    : pick("New conversation", "新建对话");

  return (
    <main className="management-app">
      <aside className="management-nav">
        <div className="management-brand" aria-label="CasePilot">
          <PencilLine size={21} />
        </div>
        <nav aria-label={t("nav.main")}>
          <button
            type="button"
            className={page === "knowledge" ? "is-active" : ""}
            onClick={() => {
              if (!confirmDiscardPageChanges()) return;
              setHistoryOpen(false);
              setPage("knowledge");
            }}
            aria-label={t("page.knowledge")}
          >
            <BookOpen size={20} />
            <span>{t("nav.knowledge")}</span>
          </button>
          <button
            type="button"
            className={page === "workbench" ? "is-active" : ""}
            onClick={() => {
              if (page === "workbench") {
                setHistoryOpen(false);
                return;
              }
              if (landingConversation) {
                void openHistoryConversation(landingConversation).catch(caught => {
                  setError(caught instanceof Error ? caught.message : pick("Failed to restore workspace", "工作区恢复失败"));
                });
                return;
              }
              if (!confirmDiscardPageChanges()) return;
              setHistoryOpen(false);
              setWorkbenchMode("create");
              setPage("workbench");
            }}
            aria-label={t("page.workbench")}
          >
            <Sparkles size={20} />
            <span>{t("nav.workbench")}</span>
          </button>
          <button
            type="button"
            className={page === "library" || extension?.libraryHome ? "is-active" : ""}
            onClick={() => openLibrary()}
            aria-label={t("page.library")}
          >
            <Layers3 size={20} />
            <span>{libraryHome?.title[locale] ?? t("nav.cases")}</span>
          </button>
          <button
            type="button"
            className={page === "playlists" ? "is-active" : ""}
            onClick={() => {
              if (!confirmDiscardPageChanges()) return;
              setHistoryOpen(false);
              setPlaylistId(undefined);
              setRunId(undefined);
              setPage("playlists");
            }}
            aria-label={pick("Manage Playlists", "管理 Playlist")}
          >
            <ListChecks size={20} /><span>Playlist</span>
          </button>
          <button
            type="button"
            className={page === "execution" ? "is-active" : ""}
            onClick={() => {
              if (!confirmDiscardPageChanges()) return;
              setPlaylistId(undefined);
              setRunId(undefined);
              setHistoryOpen(false);
              setExecutionNavigation((current) => ({
                id: current.id + 1,
                mode: "overview",
              }));
              setPage("execution");
            }}
            aria-label={t("page.execution")}
          >
            <PlayCircle size={20} />
            <span>{t("nav.execute")}</span>
          </button>
          {space && Array.from(extensions.pages.values(), ({ slug, title, icon: Icon, libraryHome }) => Icon && !libraryHome && (
            <button
              key={slug}
              type="button"
              className={extension?.slug === slug ? "is-active" : ""}
              onClick={() => extensionContext.openPage(slug)}
              aria-label={title[locale]}
            >
              <Icon size={20} />
              <span>{title[locale]}</span>
            </button>
          ))}
        </nav>
        <div className="management-nav__footer">
          <LanguageSwitcher compact />
          <AccessTokenSettings key={`${account.id}:${activeSpaceId}`} displayName={account.display_name} space={space} />
          <button
            type="button"
            onClick={() => {
              if (!confirmDiscardPageChanges()) return;
              void onLogout();
            }}
            aria-label={t("nav.logout")}
            title={t("nav.logout")}
          >
            <LogOut size={19} />
          </button>
        </div>
      </aside>

      <section
        className={`management-stage${
          historyOpen && page === "workbench"
            ? " management-stage--history-open"
            : ""
        }`}
      >
        <header className="management-topbar">
          <div>
            <span>{space?.name ?? t("common.localSpace")}</span>
            <strong>
              {extension ? extension.title[locale] : page === "workbench"
                ? workbenchMode === "create"
                  ? t("page.newConversation")
                  : t("page.workbench")
                : page === "knowledge"
                  ? t("page.knowledge")
                : page === "library"
                  ? libraryHome?.title[locale] ?? t("page.library")
                : page === "playlists" ? pick("Playlist management", "Playlist 管理")
                  : t("page.execution")}
            </strong>
          </div>
          {libraryHome && page === "library" && (
            <button className="management-button library-back" type="button"
              onClick={() => openLibrary(lastLibraryView.current)}>
              <ArrowLeft size={15} />{pick("Back to case assets", "返回用例资产")}
            </button>
          )}
          {page === "workbench" && workbenchMode === "create" && renderWorkbenchActions && (
            <div className="principle-canvas-actions">
              {renderWorkbenchActions({
                mode: "create",
                conversationId: landingConversation?.id,
                collectionId: landingConversation?.collection_id ?? undefined,
                selectedCaseIds: [],
                selectionVersion: null,
                selectionPending: false,
                busy: saving || loading,
              })}
            </div>
          )}
          <div className="management-topbar__status">
            {account.spaces.length > 1 && (
              <label className="management-space-switcher">
                <span className="sr-only">{pick("Current space", "当前空间")}</span>
                <select
                  aria-label={pick("Switch quality space", "切换质量空间")}
                  value={space?.id ?? ""}
                  onChange={(event) => switchSpace(event.target.value)}
                >
                  {account.spaces.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.role === "owner" ? t("common.owner") : t("common.member")}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <span>{account.display_name}</span>
          </div>
        </header>

        {error && (
          <div className="management-banner-error">
            <span>{error}</span>
            <button type="button" onClick={() => setError("")} aria-label={t("common.close")}>
              <X size={16} />
            </button>
          </div>
        )}

        <ConversationHistoryDrawer
          key={activeSpaceId}
          spaceId={space?.id ?? ""}
          open={historyOpen && page === "workbench"}
          revision={historyRevision}
          currentConversationId={landingConversation?.id}
          onClose={() => setHistoryOpen(false)}
          onNewConversation={startNewConversation}
          onOpenConversation={openHistoryConversation}
        />

        {extension && typeof page === "object" ? (
          space ? (
            <extension.component
              key={`${space.id}:${casePilotPath(page)}`}
              {...extensionContext}
              segments={page.segments}
              collectionListPosition={libraryVisit && libraryVisit.spaceId === activeSpaceId &&
                libraryVisit.listPath === casePilotPath(page) ? libraryVisit.position : undefined}
              onCreateCollection={() => setCollectionEditor({ mode: "create" })}
              openCollection={openCollection}
            />
          ) : <div role="alert">{pick("Space access required", "需要加入质量空间")}</div>
        ) : loadingConversation || (loading && !collections.length) ? (
          <div className="management-loading management-loading--page">
            <LoaderCircle className="auth-spinner" size={24} />
            {t("common.loadingWorkspace")}
          </div>
        ) : page === "workbench" && workbenchMode === "create" ? (
          <NewConversation
            key={`${activeSpaceId}:${composerEpoch}`}
            draftKey={landingDraftKey}
            quickDraft={quickDraft && {
              ...quickDraft, onBack: () => router.back(),
              onChange: message => setTransfer(old => old?.id === quickDraft.id ? { ...old, message } : old),
            }}
            onDirtyChange={setWorkbenchDirty}
            toolPreferences={toolPreferences}
            spaceId={space?.id}
            pendingMessage={landingAction?.pendingMessage ?? null}
            spaceName={space?.name ?? t("common.localSpace")}
            saving={saving}
            conversation={landingConversation}
            scopeRecovery={landingScopeBlocked && landingScope ? { failed: landingScope.failed, onRetry: retryLandingWorkspace } : undefined}
            collections={collections}
            onSend={sendNewConversationMessage}
            onAgentRefresh={async (id, isCurrent) => {
              const navigation = collectionDecisionNavigation.current;
              const current = await getConversation(id);
              if (!navigation.active || (isCurrent && !isCurrent())) return;
              setLandingConversation(previous => previous?.id === id ? current : previous);
            }}
            onCollectionProposalResolved={async () => {
              if (landingConversation) await refreshCollectionDecision(landingConversation.id);
            }}
            onRemoveAttachment={removeLandingAttachment}
            onImportExcel={openCaseImport}
            onUploadFiles={uploadNewConversationFiles}
            onOpenLibrary={() => openLibrary()}
            onOpenHistory={() => setHistoryOpen(true)}
            onOpenWorkspace={confirmLandingCollection}
            onContinueInNewConversation={continueLandingInNewConversation}
            onCancelOperation={cancelLandingOperation}
            onConfirmIntent={confirmLandingConversationIntent}
            onConfirmOperation={confirmLandingOperation}
          />
        ) : page === "workbench" ? (
          <CaseWorkbench
            accountName={account.display_name}
            toolPreferences={toolPreferences}
            renderActions={renderWorkbenchActions}
            key={`${selectedCollectionId}:${landingConversation?.collection_id === selectedCollectionId ? landingConversation.id : "workspace"}`}
            spaceId={space?.id ?? ""}
            spaceName={space?.name ?? t("common.localSpace")}
            selectedCollection={selectedCollection}
            cases={cases}
            loading={loading}
            conversationId={
              landingConversation?.collection_id === selectedCollectionId
                ? landingConversation.id
                : undefined
            }
            initialEntry={landingConversation?.collection_id === selectedCollectionId ? landingConversation.workspaceEntry : undefined}
            pendingOperationId={
              landingConversation?.operation_plan?.operations.find(
                (operation) => operation.status === "awaiting_target",
              )?.id
            }
            onSelectCase={setSelectedCaseId}
            onCreateCase={(module) => setCaseEditor({ mode: "create", module })}
            onCreateCaseInline={createCaseInline}
            onEditCase={(testCase) =>
              setCaseEditor({ mode: "edit", testCase })
            }
            onSaveCase={saveCaseInline}
            onCasesChanged={async () => {
              if (selectedCollection) {
                await refreshCases(selectedCollection.id, selectedCaseId);
              }
            }}
            onCollectionsChanged={async id => { if (id) await refreshCollectionDecision(id); }}
            onWorkspaceScopeChanged={adoptConversationScope}
            onImportExcel={openCaseImport}
            onOpenLibrary={() => selectedCollectionId ? openCollection(selectedCollectionId) : openLibrary()}
            onDirtyChange={setWorkbenchDirty}
            onContinueInNewConversation={continueLandingInNewConversation}
            onCancelOperation={cancelLandingOperation}
            onOpenHistory={() => setHistoryOpen(true)}
          />
        ) : page === "knowledge" ? (
          <KnowledgeBase spaceId={space?.id ?? ""} />
        ) : page === "playlists" ? (
          <PlaylistManager onQuickScope={publishQuickScope} quickFiltersRef={playlistFilters}
            initialQuickFilters={restoredFilters?.playlists} key={space?.id} spaceId={space?.id ?? ""} collections={collections}
            playlistId={playlistId} onChoose={setPlaylistId} onDirtyChange={setExecutionDirty} />
        ) : page === "library" ? (
          <CaseLibrary
            onQuickScope={publishQuickScope} quickFiltersRef={caseFilters} initialQuickFilters={restoredFilters?.cases}
            initialCaseId={routeCaseId}
            initialSearch={libraryVisit && libraryVisit.spaceId === activeSpaceId &&
              libraryVisit.collectionId === selectedCollectionId ? libraryVisit.position.search : undefined}
            collections={collections}
            selectedCollection={selectedCollection}
            cases={cases}
            selectedCase={selectedCase}
            loading={loading}
            importingCollectionId={importingCollectionId}
            onSelectCollection={(collectionId) => {
              if (collectionId !== selectedCollectionId) void selectCollection(collectionId);
            }}
            onCreateCollection={() => setCollectionEditor({ mode: "create" })}
            onImportExcel={onImported => openCaseImport(undefined, onImported)}
            onEditCollection={() =>
              selectedCollection &&
              setCollectionEditor({
                mode: "edit",
                collection: selectedCollection,
              })
            }
            onDeleteCollection={() => void removeCollection()}
            onCreateCase={(module) => setCaseEditor({ mode: "create", module })}
            onCreateCaseInline={createCaseInline}
            onOpenWorkbench={() => {
              setWorkbenchMode("workspace");
              setPage("workbench");
            }}
            onStartExecution={(seed) => {
              setPlaylistId(undefined);
              setPlaylistCreationId("");
              setRunId(undefined);
              setExecutionNavigation((current) => ({
                id: current.id + 1,
                mode: "create",
                seed,
              }));
              setPage("execution");
            }}
            onSelectCase={setSelectedCaseId}
            onEditCase={(testCase) =>
              setCaseEditor({ mode: "edit", testCase })
            }
            onSaveCase={saveCaseInline}
            onDeleteCase={(testCase) => void removeCase(testCase)}
          />
        ) : (
          <ExecutionWorkspace
            onQuickScope={publishQuickScope} quickFiltersRef={taskFilters} initialQuickFilters={restoredFilters?.tasks}
            key={`${space?.id}:${runId ?? ""}:${playlistId ?? ""}`}
            linkedRunId={runId}
            linkedPlaylistId={playlistId}
            onLeaveLink={() => { setPlaylistId(undefined); setRunId(undefined);
              setExecutionNavigation({id: 0, mode: "overview"}); }}
            spaceId={space?.id ?? ""}
            accountId={account.id}
            spaceRole={space?.role ?? "member"}
            collections={collections}
            preferredCollectionId={selectedCollectionId}
            navigationRequest={executionNavigation}
            playlistCreationId={playlistCreationId || undefined}
            onDirtyChange={setExecutionDirty}
          />
        )}
      </section>

      {space && (["cases", "playlists", "tasks"] as const).map(kind =>
        <QuickChat key={`${account.id}:${space.id}:${kind}`}
          scope={{
            ...(quickScope?.kind === kind && (!quickScope.spaceId || quickScope.spaceId === space.id) ? quickScope : {}),
            kind, spaceId: space.id, locale,
          }}
          visible={queryKind === kind && openQuery === kind && !historyOpen}
          onClose={() => setOpenQuery(undefined)} onEnter={openDraft} draftId={transfer?.id} submitted={submittedCards}
        />
      )}
      {space && !historyOpen && !loadingConversation && (!queryKind || openQuery !== queryKind) &&
        (page !== "workbench" || workbenchMode !== "create" || landingConversation) && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="management-new-conversation"
              aria-label={newConversationLabel}
              onClick={() => queryKind ? setOpenQuery(queryKind) : startNewConversation()}
            >
              {queryKind ? <MessageCircle size={22} /> : <MessageSquarePlus size={22} />}
            </button>
          </TooltipTrigger>
          <TooltipContent side="left" sideOffset={8}>{newConversationLabel}</TooltipContent>
        </Tooltip>
      )}

      {caseEditor && (
        <CaseEditorDialog
          key={
            caseEditor.mode === "edit"
              ? `${caseEditor.testCase.id}-${caseEditor.testCase.current_revision_id}`
              : "new-case"
          }
          testCase={caseEditor.mode === "edit" ? caseEditor.testCase : null}
          initialModule={
            caseEditor.mode === "create" ? caseEditor.module : undefined
          }
          saving={saving}
          onClose={() => setCaseEditor(null)}
          onSave={saveCase}
        />
      )}
      {caseImport && caseImport.spaceId === activeSpaceId && (
        <CaseImportDialog
          spaceId={caseImport.spaceId}
          collection={caseImport.collection}
          collections={collections}
          attachment={caseImport.attachment}
          saving={savingImport}
          onClose={() => setCaseImport(undefined)}
          onImport={importExcel}
        />
      )}

      {collectionEditor && (
        <CollectionEditorDialog
          key={
            collectionEditor.mode === "edit"
              ? collectionEditor.collection.id
              : "new-collection"
          }
          collection={
            collectionEditor.mode === "edit"
              ? collectionEditor.collection
              : null
          }
          saving={saving}
          onClose={() => setCollectionEditor(null)}
          onSave={saveCollection}
        />
      )}
    </main>
  );
}
