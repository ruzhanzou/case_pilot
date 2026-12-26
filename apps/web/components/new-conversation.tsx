"use client";

import { Dictation } from "./dictation";
import { DepthPicker } from "./context-summary";
import type { ContextDepth } from "@/lib/casepilot-api";
import { ExecutionProposalConfirmation, parseExecutionProposal } from "@/components/execution-proposal-confirmation";
import { DurableAgentProgress } from "@/components/durable-agent-progress";
import { durableFromConversation } from "@/lib/workbench-durable-run";
import { CollectionProposalConfirmation } from "@/components/collection-proposal-confirmation";
import { CollectionFields, useCollectionFields } from "@/components/collection-fields";
import { parseCollectionProposal } from "@/lib/workbench-collection-proposal";
import { LiveAgentProgress } from "@/components/live-agent-progress";
import { useWorkbenchAgentRun } from "@/lib/use-workbench-agent-run";
import {
  composerTools, ContextPrepare, ConversationTools, PlanSwitch, toolCapabilities,
  type ToolCapabilities, type ToolPreferences,
} from "@/components/conversation-tools";
import { WorkspaceScopeRecovery } from "@/components/workspace-scope-recovery";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import styles from "./new-conversation.module.css";
import { WorkbenchAgentActivity } from "@/components/workbench-agent-activity";
import { SpaceCatalog } from "@/components/space-catalog";
import { useConversationProject } from "@/components/conversation-project";
import type { QuickItem } from "@/lib/quick-chat";

// UI identifiers must also work on HTTP origins without crypto.randomUUID.
import { attachmentAccept, clipboardImages, isImageAttachment } from "@/lib/image-attachments";
import { nanoid } from "nanoid/non-secure";

import { WorkspaceFiles } from "@/components/workspace-files";
import type { AttachmentImport } from "@/components/excel-attachment-import";
import { activeConversationAttachments, bindStoredFiles, ConversationAttachments, PreviewDialog, type ConversationAttachment, type UploadAttachment } from "@/components/conversation-attachments";

import {
  confirmConversationOperationCollection,
  listGenerationModels,
  sendConversationFiles,
  type AgentModelId,
  type GenerationStrategy,
  type CaseCollectionDto,
  type ChatPreviewDestination,
  type ConversationOperationDto,
  type ConversationDto,
  type ConversationIntent,
  type ConversationTurnDto,
  type ConversationRequestObserver,
} from "@/lib/casepilot-api";
import { conversationExamples } from "@/content/conversation-examples";
import { useI18n, type TranslationKey } from "@/lib/i18n";
import { operationStatusLabel } from "@/lib/operation-status";
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Bot,
  ChevronDown,
  History,
  Layers,
  Library,
  LoaderCircle,
  PanelRightOpen,
  Plus,
} from "lucide-react";
import {
  type FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Streamdown } from "streamdown";

export type WorkspaceRequest =
  | { kind: "confirmed"; turn: ConversationTurnDto }
  | { kind: "preview"; messageId: string; destination: ChatPreviewDestination; directGeneration: boolean }
  | { kind: "manual"; destination: ChatPreviewDestination; onCreated?: (id: string) => void };

type QuickDraft = {
  message: string;
  source: string;
  question?: string;
  items: QuickItem[];
  onBack: () => void;
  onChange: (draft: string) => void;
};

type NewConversationProps = {
  draftKey: string;
  quickDraft?: QuickDraft;
  onDirtyChange: (dirty: boolean) => void;
  toolPreferences: ToolPreferences;
  spaceId?: string;
  spaceName: string;
  saving: boolean;
  pendingMessage: string | null;
  conversation: ConversationDto | null;
  scopeRecovery?: { failed: boolean; onRetry: () => void };
  collections: CaseCollectionDto[];
  onAgentRefresh: (conversationId: string, isCurrent?: () => boolean) => Promise<void>;
  onSend: (input: {
    observer?: ConversationRequestObserver;
    draft: string;
    content: string;
    modelId: AgentModelId;
    useSpaceKnowledge: boolean;
    enabledToolNames: string[];
    contextBuildEnabled?: boolean;
    directGeneration?: boolean;
    contextDepth?: ContextDepth;
    generationStrategy?: GenerationStrategy;
    preferExistingAssets?: boolean;
    internalProjectId?: string;
    sourceCollectionIds: string[];
  }) => Promise<void>;
  onCollectionProposalResolved: () => Promise<void>;
  onOpenWorkspace: (request: WorkspaceRequest, readDraft: () => string) => Promise<void>;
  onRemoveAttachment: (id: string) => Promise<void>;
  onUploadFiles: (files: File[], onProgress?: (percent: number) => void, onStored?: (ids: string[]) => void) => Promise<void>;
  onImportExcel: (request: AttachmentImport) => void;
  onOpenLibrary: () => void;
  onOpenHistory: () => void;
  onContinueInNewConversation: (
    operationId: string,
    collectionId: string,
  ) => Promise<void>;
  onCancelOperation: (operationId: string) => Promise<void>;
  onConfirmIntent: (
    messageId: string,
    intent: ConversationIntent,
  ) => Promise<void>;
  onConfirmOperation: (
    operationId: string,
    intent: ConversationIntent,
  ) => Promise<void>;
};

const coreIntentLabelKeys: Record<ConversationIntent, TranslationKey> = {
  CASE_GENERATE: "intent.generate",
  CASE_MODIFY: "intent.modify",
  CASE_DELETE: "intent.delete",
  CASE_QUERY: "intent.query",
  CASE_REVIEW: "intent.review",
  CASE_DEDUP: "intent.dedup",
  COVERAGE_ANALYZE: "intent.coverage",
  KNOWLEDGE_QA: "intent.knowledge",
  SMALL_TALK: "intent.chat",
  UNRESOLVED: "intent.clarify",
};

const exampleKeys = [
  ["example.generate.title", "example.generate.description", "example.generate.prompt"],
  ["example.scope.title", "example.scope.description", "example.scope.prompt"],
  ["example.search.title", "example.search.description", "example.search.prompt"],
] as const;

const coreIntents: ConversationIntent[] = [
  "CASE_GENERATE",
  "CASE_MODIFY",
  "KNOWLEDGE_QA",
  "SMALL_TALK",
];

export function NewConversation({
  draftKey,
  quickDraft,
  onDirtyChange,
  toolPreferences,
  spaceId,
  spaceName,
  saving,
  pendingMessage,
  conversation,
  scopeRecovery,
  collections,
  onSend,
  onAgentRefresh,
  onUploadFiles,
  onRemoveAttachment,
  onCollectionProposalResolved,
  onOpenWorkspace,
  onImportExcel,
  onOpenLibrary,
  onOpenHistory,
  onContinueInNewConversation,
  onCancelOperation,
  onConfirmIntent,
  onConfirmOperation,
}: NewConversationProps) {
  const { t, pick, locale } = useI18n();
  const [capabilities, setCapabilities] = useState<ToolCapabilities>();
  const currentCapabilities = capabilities?.spaceId === spaceId ? capabilities : undefined;
  const agentRun = useWorkbenchAgentRun(conversation?.id, onAgentRefresh, currentCapabilities?.agent);
  const [prepareScope, setPrepareScope] = useState<string>();
  const draftScope = `${spaceId ?? ""}:${conversation?.messages.length ? conversation.id : ""}`;
  const [dictating, setDictating] = useState(false);
  const [depth, setDepth] = useState<{scope: string; value: ContextDepth}>();
  const contextDepth = depth?.scope === draftScope ? depth.value : "standard";
  // A handoff owns its source card's draft, never the ordinary "new" draft.
  // Keep that key isolated even if the card closes before a thread ID arrives.
  const [handoffKey] = useState(quickDraft ? draftKey : undefined);
  const [localPrompt, setPrompt] = useState(() => {
    if (quickDraft) return "";
    try { return sessionStorage.getItem(draftKey) ?? ""; } catch { return ""; }
  });
  const prompt = quickDraft?.message ?? localPrompt;
  const previousDraftKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (quickDraft || draftKey === handoffKey) return;
    try {
      if (prompt) sessionStorage.setItem(draftKey, prompt);
      else sessionStorage.removeItem(draftKey);
      if (previousDraftKey.current && previousDraftKey.current !== draftKey) sessionStorage.removeItem(previousDraftKey.current);
      previousDraftKey.current = draftKey;
    } catch {
      if (!prompt) return;
      onDirtyChange(true);
      const warn = (event: BeforeUnloadEvent) => event.preventDefault();
      window.addEventListener("beforeunload", warn);
      return () => {
        onDirtyChange(false);
        window.removeEventListener("beforeunload", warn);
      };
    }
  }, [draftKey, prompt, onDirtyChange, quickDraft, handoffKey]);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const [pickerScope, setPickerScope] = useState<string>();
  const workspaceScope = `${spaceId}:${conversation?.id ?? ""}`;
  const openWorkspace = (request: WorkspaceRequest) =>
    onOpenWorkspace(request, () => promptRef.current?.value ?? prompt);
  const [oneTimeStrategy, setOneTimeStrategy] = useState<GenerationStrategy>("generate");
  const [sourceCollectionIds, setSourceCollectionIds] = useState<string[]>([]);
  const reuse = currentCapabilities?.agent ? toolPreferences.reuse : undefined;
  const preferExisting = reuse?.enabled === true;
  const generationStrategy = preferExisting ? "select" : oneTimeStrategy;
  const changeStrategy = (next: GenerationStrategy) => {
    reuse?.change(next === "select");
    setOneTimeStrategy(reuse && next === "select" ? "generate" : next);
    setSourceCollectionIds([]);
  };
  // Explicit one-time operations keep their visible instruction. The persistent
  // preference travels separately so it never rewrites the user's message.
  const strategyInstruction = preferExisting ? "" : generationStrategy === "select"
    ? pick("Select existing test cases for a new collection.", "只选用现有用例组成新集合。")
    : generationStrategy === "select_and_generate"
      ? pick("Reuse existing test cases and fill coverage gaps.", "复用已有用例，补齐缺少的场景。")
      : "";
  const [previewId, setPreviewId] = useState("");
  const [sendingFiles, setSendingFiles] = useState(false);
  const [fileError, setFileError] = useState("");
  const [codex, setCodex] = useState(false);
  const canPrepare = codex && currentCapabilities?.agent === true;
  const allowPrepare = preferExisting || generationStrategy === "generate";
  const prepareContext = canPrepare && allowPrepare && prepareScope === draftScope;
  const [modelId, setModelId] = useState<AgentModelId>("auto");
  const [models, setModels] = useState([
    { id: "auto" as AgentModelId, label: t("model.auto"), supports_images: false },
  ]);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const streamScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<UploadAttachment[]>([]);
  const uploading = attachments.some(file => file.status === "uploading" || file.status === "processing");
  // Manual proposals live in the conversation context without an assistant turn.
  // When a turn owns the same proposal, keep its card in the original position.
  const executionProposal = parseExecutionProposal(conversation?.context.codex_execution_proposal);
  const proposalMessage = executionProposal && conversation?.messages.find(message =>
    message.role === "assistant" &&
    parseExecutionProposal(message.metadata.codex_execution_proposal)?.id === executionProposal.id);
  const proposalCard = executionProposal && conversation && (
    <ExecutionProposalConfirmation key={executionProposal.id} value={conversation.context.codex_execution_proposal}
      conversationId={conversation.id} busy={saving} onResolved={onCollectionProposalResolved} />
  );
  const hasConversation = Boolean(conversation?.messages.length || pendingMessage || executionProposal);
  const latestConversationMessage = conversation?.messages.at(-1);
  const hasRunningAssistant =
    latestConversationMessage?.role === "assistant" &&
    latestConversationMessage.status === "running";
  const collectionOperation = conversation?.operation_plan?.operations.find(
    (operation) => operation.status === "awaiting_collection",
  );
  const preparingCollection = collectionOperation?.payload?.action === "build_context";
  const project = useConversationProject({
    spaceId, conversation, projects: currentCapabilities?.projects, prompt,
    disabled: saving || sendingFiles || preparingCollection,
  });
  const tools = composerTools(currentCapabilities, toolPreferences.forConversation(conversation?.id), {
    contextOnly: prepareContext || preparingCollection,
  });
  useEffect(() => {
    let current = true;
    void listGenerationModels(spaceId)
      .then((result) => {
        if (!current) return;
        setCapabilities(toolCapabilities(spaceId, result));
        setModels(
          result.models.map((model) => ({
            id: model.id,
            label: model.label,
            supports_images: Boolean(model.supports_images),
          })),
        );
        setCodex(result.models.some(item => item.provider === "Codex App Server"));
        setModelId(result.models.find(item => item.id === conversation?.context.model_id)?.id ?? result.default_model_id);
      })
      .catch(() => {
        if (current) setCapabilities(toolCapabilities(spaceId));
      });
    return () => { current = false; };
  }, [spaceId, conversation?.context.model_id]);

  useEffect(() => {
    if (!hasConversation) return;
    if (hasRunningAssistant) {
      if (streamScrollTimerRef.current) return;
      streamScrollTimerRef.current = setTimeout(() => {
        streamScrollTimerRef.current = null;
        messageEndRef.current?.scrollIntoView({ behavior: "auto" });
      }, 96);
      return;
    }
    if (Array.isArray(conversation?.messages.at(-1)?.metadata.space_catalog)) {
      // Begin at the tabs even when results are taller than the chat viewport.
      messageEndRef.current?.previousElementSibling?.scrollIntoView({ block: "start" });
      return;
    }
    messageEndRef.current?.scrollIntoView({
      behavior: "smooth",
    });
  }, [conversation?.messages, hasConversation, hasRunningAssistant, agentRun.view?.events.length]);

  useEffect(
    () => () => {
      if (streamScrollTimerRef.current) {
        clearTimeout(streamScrollTimerRef.current);
      }
    },
    [],
  );

  const modelLabel = useMemo(
    () => models.find((model) => model.id === modelId)?.label ?? t("model.auto"),
    [modelId, models, t],
  );

  const uploadFiles = (files: File[]) => {
    if (!files.length || saving || uploading) return;
    const entries = files.map(file => ({ id: nanoid(), localFile: file, name: file.name, size: file.size, percent: 0, status: "uploading" as const }));
    const ids = new Set(entries.map(file => file.id));
    setAttachments(current => [...current, ...entries]);
    const update = (values: Partial<(typeof attachments)[number]>) => setAttachments(current => current.map(file => ids.has(file.id) ? { ...file, ...values } : file));
    void onUploadFiles(files,
      percent => update({ percent, status: percent === 100 ? "processing" : "uploading" }),
      documentIds => setAttachments(current => bindStoredFiles(current, entries, documentIds)),
    )
      .then(() => setAttachments(current => current.filter(file => !ids.has(file.id))))
      .catch(() => update({ status: "failed" }));
  };
  const pendingFiles = (conversation?.context.pending_attachments ?? []) as ConversationAttachment[];
  const activeAttachments = useMemo(
    () => activeConversationAttachments(conversation),
    [conversation],
  );
  const hasImages = pendingFiles.some(isImageAttachment) || activeAttachments.some(isImageAttachment) || attachments.some(isImageAttachment);
  const filesOnly = !prompt.trim() && pendingFiles.length > 0;
  const waitingForFiles = pendingFiles.some(file => file.status !== "ready");
  const workspaceBusy = !spaceId || saving || sendingFiles || uploading || waitingForFiles || hasRunningAssistant ||
    conversation?.workflow_runs?.some(run => run.status === "running" || run.status === "queued") ||
    conversation?.operation_plan?.operations.some(op => op.status === "running");
  const imageBlocked = hasImages && !models.find(model => model.id === modelId)?.supports_images;

  const sendDisabled = dictating || saving || preparingCollection || uploading || sendingFiles || waitingForFiles ||
    (filesOnly ? imageBlocked && !codex : !prompt.trim() || imageBlocked);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sendDisabled) return;
    setFileError("");
    if (filesOnly && conversation) {
      setSendingFiles(true);
      try {
        await sendConversationFiles(conversation.id, pendingFiles, imageBlocked);
        await onAgentRefresh(conversation.id);
      } catch (caught) {
        setFileError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        setSendingFiles(false);
      }
      return;
    }
    const content = strategyInstruction ? `${strategyInstruction}\n${prompt.trim()}` : prompt.trim();
    if (!quickDraft) setPrompt("");
    void onSend({
      observer: agentRun.createObserver(), draft: prompt, content, modelId,
      useSpaceKnowledge: tools.useSpaceKnowledge, enabledToolNames: tools.enabledToolNames,
      contextDepth: prepareContext ? contextDepth : undefined,
      contextBuildEnabled: canPrepare ? prepareContext : undefined,
      directGeneration: currentCapabilities?.directGeneration && !toolPreferences.plan.enabled,
      generationStrategy: preferExisting ? undefined : generationStrategy,
      preferExistingAssets: preferExisting && !prepareContext,
      internalProjectId: project.choice,
      sourceCollectionIds: prepareContext || generationStrategy === "generate" ? [] : sourceCollectionIds,
    }).then(() => {
      setPrepareScope(undefined);
      setOneTimeStrategy("generate");
      setSourceCollectionIds([]);
    }).catch(() => {
      if (!quickDraft) setPrompt(current => current ? `${prompt}\n${current}` : prompt);
    });
  };

  const sourceList = generationStrategy !== "generate" && (
    <div className="new-conversation__source-list">
      {collections.map(collection => <label key={collection.id}>
        <input type="checkbox" checked={sourceCollectionIds.includes(collection.id)}
          onChange={event => setSourceCollectionIds(current => event.target.checked
            ? [...current, collection.id] : current.filter(id => id !== collection.id))} />
        <span>{collection.name}<small>{pick(`${collection.case_count} cases`, `${collection.case_count} 条用例`)}</small></span>
      </label>)}
    </div>
  );
  const composer = (
    <form className="new-conversation__composer" onSubmit={submit}>
      {!pendingMessage && <ConversationAttachments pending onImportExcel={request => onImportExcel({
        ...request,
        onPrepareRepair: text => {
          (quickDraft?.onChange ?? setPrompt)([prompt, text].filter(Boolean).join("\n"));
          promptRef.current?.focus();
        },
      })} onOpenFile={setPreviewId} disabled={saving || sendingFiles}
        metadata={{ attachments: pendingFiles }} uploads={attachments} onRemove={id => void onRemoveAttachment(id)}
        onDismissUpload={id => setAttachments(current => current.filter(file => file.id !== id))} />}
      {fileError && <p role="alert">{fileError}</p>}
      {imageBlocked && <p role="alert">{filesOnly && codex ? pick(
        "Images will be sent for preview only. Select a vision model to analyze them.",
        "当前模型不支持图片。单独发送可预览，分析图片请切换视觉模型。",
      ) : pick(
        "The selected model cannot read images. Switch models or remove the image before sending.",
        "当前模型不支持图片，请切换支持图片的模型或移除图片附件后发送。",
      )}</p>}
      <textarea
        ref={promptRef}
        disabled={preparingCollection || Boolean(quickDraft && saving)}
        onPaste={quickDraft ? undefined : event => { const files = clipboardImages(event.clipboardData); if (files.length) { event.preventDefault(); uploadFiles(files); } }}
        value={prompt}
        onChange={(event) => (quickDraft?.onChange ?? setPrompt)(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }
        }}
        title={pick("Enter to send, Shift+Enter for a new line", "回车发送，Shift+回车换行")}
        placeholder={t("conversation.placeholder")}
        aria-label={t("conversation.write")}
        rows={2}
        autoFocus={!hasConversation}
      />
      <footer>
        <span className="sr-only" role="status">
          {uploading ? pick("Preparing attachment…", "正在准备附件…") : saving ? t("conversation.processing") : ""}
        </span>
        {quickDraft ? (
          <span className={styles.sendNote}>{pick("Send to prepare a proposal. Confirm to apply it.", "发送后生成方案，确认后生效。")}</span>
        ) : <>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept={attachmentAccept}
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (!files.length) return;
            uploadFiles(files);
          }}
        />
        <button
          type="button"
          className="new-conversation__add"
          disabled={saving || preparingCollection}
          onClick={() => fileRef.current?.click()}
          aria-label={t("conversation.addKnowledge")}
          title={t("conversation.uploadHint")}
        >
          <Plus size={20} />
        </button>
        {spaceId && <Dictation key={workspaceScope} space={spaceId} available={currentCapabilities?.dictation}
          format={currentCapabilities?.dictationFormat}
          disabled={saving || sendingFiles || preparingCollection || hasRunningAssistant} onBusy={setDictating}
          onText={text => { setPrompt(value => [value, text].filter(Boolean).join("\n")); promptRef.current?.focus(); }} />}
        <ConversationTools tools={tools} projectPicker={project.picker} disabled={saving || sendingFiles || preparingCollection}
          reuse={reuse && { enabled: preferExisting, change: enabled => changeStrategy(enabled ? "select" : "generate") }}>
          <label>
            {pick("Strategy", "生成方式")}
            <select aria-label={pick("Generation strategy", "用例生成策略")} value={generationStrategy}
              disabled={saving || prepareContext || !currentCapabilities}
              onChange={event => changeStrategy(event.target.value as GenerationStrategy)}>
              <option value="generate">{pick("Draft from requirements", "从需求新建")}</option>
              <option value="select">{reuse ? pick("Prefer existing assets", "优先复用已有用例")
                : pick("Select existing assets", "选择现有资产组成新集合")}</option>
              <option value="select_and_generate">{pick("Reuse, then fill gaps", "先复用，再补充生成")}</option>
            </select>
          </label>
          {preferExisting && !prepareContext && collections.length > 0 && <details>
            <summary>{pick("Source collections for this message", "本轮优先参考的用例集")}
              {sourceCollectionIds.length > 0 && ` (${sourceCollectionIds.length})`}</summary>
            {sourceList}
          </details>}
        </ConversationTools>
        {currentCapabilities?.directGeneration && <PlanSwitch preference={toolPreferences.plan} disabled={saving || sendingFiles || preparingCollection} />}
        {canPrepare && <ContextPrepare checked={prepareContext || preparingCollection}
          disabled={saving || sendingFiles || preparingCollection || !allowPrepare}
          onToggle={() => setPrepareScope(prepareContext ? undefined : draftScope)} />}
        {prepareContext && <DepthPicker value={contextDepth} change={value => setDepth({scope: draftScope, value})}
          disabled={saving || sendingFiles || preparingCollection} compact />}
        </>}
        <div className="new-conversation__submit">
          <label className="new-conversation__model">
            <span className="sr-only">{t("conversation.model")}</span>
            <select
              title={modelLabel}
              aria-label={t("conversation.model")}
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
              disabled={saving || preparingCollection}
            >
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
            <span aria-hidden="true">{modelLabel}</span>
            <ChevronDown aria-hidden="true" size={14} />
          </label>
          <button
            type="submit"
            className="new-conversation__send chat-send"
            disabled={sendDisabled}
            aria-label={saving ? t("conversation.sending") : t("conversation.send")}
          >
            {saving ? (
              <LoaderCircle className="auth-spinner" size={19} />
            ) : (
              <ArrowUp size={20} />
            )}
          </button>
        </div>
      </footer>
      {strategyInstruction && <fieldset className="new-conversation__sources" disabled={saving}>
        <legend>{pick("Source collections (multiple)", "来源用例集（可多选）")}</legend>
        <p>{strategyInstruction} {!sourceCollectionIds.length && pick("Leave empty to search by test object across this space.", "不选集合时，按测试对象检索当前空间的用例。")}</p>
        {sourceList}
      </fieldset>}
      {!hasConversation && !quickDraft && (
        <div className="new-conversation__context">
          <span>
            <BookOpen size={17} />
            <span title={spaceName}>{spaceName}</span>
          </span>
          <button type="button" onClick={onOpenLibrary}>
            <Library size={16} />
            {t("nav.cases")}
          </button>
        </div>
      )}
    </form>
  );

  if (scopeRecovery) return <WorkspaceScopeRecovery {...scopeRecovery} />;
  return (
    <section
      className={`new-conversation${
        hasConversation ? " new-conversation--active" : ""
      }`}
    >
      {previewId && conversation && <PreviewDialog title={pick("Workspace files", "工作区文件")} onClose={() => setPreviewId("")}>
        <WorkspaceFiles initialId={previewId} workspace={conversation} />
      </PreviewDialog>}
      <div className={`${styles.actions} ${quickDraft ? styles.returnActions : ""}`}>
        {quickDraft ? (
          <button type="button" className={styles.back} onClick={quickDraft.onBack} disabled={saving}>
            <ArrowLeft size={16} />
            <span>{pick(`Back to ${quickDraft.source}`, `返回${quickDraft.source}`)}</span>
          </button>
        ) : <Dialog open={pickerScope === workspaceScope} onOpenChange={open => {
          if (!saving) setPickerScope(open ? workspaceScope : undefined);
        }}>
          <DialogTrigger asChild>
            <button type="button" className={styles.open} disabled={workspaceBusy} onClick={event => {
              if (conversation?.collection_id) {
                event.preventDefault();
                void openWorkspace({ kind: "manual", destination: { collection_id: conversation.collection_id } })
                  .catch(() => { /* The parent displays the navigation error. */ });
                return;
              }
              // Use the visible confirmation, including any name or fields the user has edited.
              const prompts = threadRef.current?.querySelectorAll<HTMLFormElement>(".conversation-collection-picker");
              const picker = prompts?.[prompts.length - 1];
              if (picker) {
                event.preventDefault();
                picker.scrollIntoView({ block: "center" });
                picker.querySelector<HTMLElement>("select:enabled, input:enabled, button:enabled")?.focus({ preventScroll: true });
              }
            }}>
              <PanelRightOpen size={17} />
              {pick("Open workspace", "进入工作区")}
            </button>
          </DialogTrigger>
          <DialogContent className={styles.dialog} showCloseButton={!saving}>
            <CollectionPicker manual conversation={conversation} collections={collections}
              saving={Boolean(workspaceBusy)} onOpenWorkspace={openWorkspace} />
          </DialogContent>
        </Dialog>}
        <button type="button" className="new-conversation__history" onClick={onOpenHistory}>
          <History size={17} />
          {t("conversation.history")}
        </button>
      </div>

      {hasConversation && conversation ? (
        <div className="new-conversation__thread" ref={threadRef}>
          <div className="new-conversation__thread-top">
            <header>
              <span>CASEPILOT</span>
              <h1>{conversation.title}</h1>
            </header>
            {conversation.operation_plan &&
              conversation.operation_plan.operations.length > 1 && (
              <ol className="conversation-operation-plan" aria-label={pick("Multi-action progress", "多意图执行进度")}>
                {conversation.operation_plan.operations.map((operation) => (
                  <li key={operation.id} data-status={operation.status}>
                    <span>{operation.sequence + 1}</span>
                    <strong>{t(coreIntentLabelKeys[operation.intent])}</strong>
                    <small>{operationStatusLabel(operation.status, locale)}</small>
                    {operation.status === "awaiting_intent" && (
                      <div className="conversation-operation-confirmation">
                        {coreIntents.map((intent) => (
                          <button
                            type="button"
                            key={intent}
                            disabled={saving}
                            onClick={() => void onConfirmOperation(operation.id, intent)}
                          >
                            {t(coreIntentLabelKeys[intent])}
                          </button>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              )}
            {collectionOperation && (
              <CollectionPicker key={collectionOperation.id} operation={collectionOperation}
                conversation={conversation} collections={collections} saving={saving || uploading || sendingFiles}
                onOpenWorkspace={openWorkspace} onCancelOperation={onCancelOperation} />
            )}
          </div>
          <div className="new-conversation__messages" aria-live="polite">
            {conversation.messages.map((message) => (
              <article
                key={message.id}
                className={`new-conversation__message new-conversation__message--${message.role}`}
              >
                {message.role === "assistant" && (
                  <span className="new-conversation__avatar">
                    <Bot size={17} />
                  </span>
                )}
                <div>
                  {message.role === "assistant" && (
                    <strong>CasePilot</strong>
                  )}
                  <ConversationAttachments onOpenFile={setPreviewId} metadata={message.metadata}
                    disabled={saving || sendingFiles}
                    removableIds={activeAttachments.map(file => file.id)}
                    onRemove={id => { void onRemoveAttachment(id); }} />
                  {message.role === "assistant" && <WorkbenchAgentActivity value={message.metadata.workbench_agent} />}
                  {message.role === "assistant" && Array.isArray(message.metadata.space_catalog) && !message.metadata.workbench_agent
                    ? null : message.status === "running" && !message.content ? (
                    <span className="new-conversation__thinking">
                      <LoaderCircle className="auth-spinner" size={15} />
                      {t("conversation.thinking")}
                    </span>
                  ) : (
                    message.content && <Streamdown
                      className={message.role === "user" ? "chat-user-text" : undefined}
                      animated={{
                        animation: "fadeIn",
                        duration: 90,
                        easing: "ease-out",
                        sep: "char",
                        stagger: 8,
                      }}
                      caret="block"
                      isAnimating={message.status === "running"}
                    >
                      {message.content}
                    </Streamdown>
                  )}
                  {message.role === "assistant" && message.status === "completed" && !conversation.collection_id &&
                    !collectionOperation && Boolean(message.metadata.chat_preview) && (
                    <PreviewCollectionPicker directGeneration={!!currentCapabilities?.directGeneration && !toolPreferences.plan.enabled} value={message.metadata.chat_preview} messageId={message.id}
                      conversation={conversation} collections={collections} onOpenWorkspace={openWorkspace}
                      saving={saving || hasRunningAssistant || uploading || sendingFiles} />
                  )}
                  {message.role === "assistant" && Array.isArray(message.metadata.space_catalog) && (
                    <SpaceCatalog conversationId={conversation.id} pages={message.metadata.space_catalog} />
                  )}
                  {message.role === "assistant" && parseCollectionProposal(message.metadata.workbench_collection_proposal)?.id === parseCollectionProposal(conversation.context.workbench_collection_proposal)?.id && <CollectionProposalConfirmation key={parseCollectionProposal(conversation.context.workbench_collection_proposal)?.id} value={conversation.context.workbench_collection_proposal} conversationId={conversation.id} busy={saving} onResolved={onCollectionProposalResolved} />}
                  {message === proposalMessage && proposalCard}
                  {message.status === "awaiting_intent" && (
                    <div className="conversation-intent-confirmation">
                      <span>{t("conversation.intentUnknown")}</span>
                      <div>
                        {[
                          message.intent,
                          ...coreIntents.filter(
                            (intent) => intent !== message.intent,
                          ),
                        ]
                          .filter(
                            (intent): intent is ConversationIntent =>
                              Boolean(intent),
                          )
                          .slice(0, 4)
                          .map((intent) => (
                            <button
                              type="button"
                              key={intent}
                              disabled={saving}
                              onClick={() =>
                                void onConfirmIntent(message.id, intent)
                              }
                            >
                              {t(coreIntentLabelKeys[intent])}
                            </button>
                          ))}
                      </div>
                    </div>
                  )}
                  {message.metadata.action === "new_conversation_required" && (
                    <div className="conversation-cross-collection">
                      <span>{t("conversation.crossCollection")}</span>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          const operationId = String(
                            message.metadata.operation_id ?? "",
                          );
                          const collectionId = String(
                            message.metadata.requested_collection_id ?? "",
                          );
                          if (operationId && collectionId) {
                            void onContinueInNewConversation(operationId, collectionId);
                          }
                        }}
                      >
                        {t("conversation.openCollection")}
                      </button>
                      <button
                        type="button"
                        className="is-secondary"
                        disabled={saving}
                        onClick={() => {
                          const operationId = String(
                            message.metadata.operation_id ?? "",
                          );
                          if (operationId) void onCancelOperation(operationId);
                        }}
                      >
                        {t("conversation.cancel")}
                      </button>
                    </div>
                  )}
                </div>
              </article>
            ))}
            {!proposalMessage && proposalCard}
            {pendingMessage && (
              <article className="new-conversation__message new-conversation__message--user">
                <div>
                  <ConversationAttachments onOpenFile={setPreviewId} metadata={{ attachments: conversation?.context.pending_attachments ?? [] }} />
                  <p className="chat-user-text">{pendingMessage}</p>
                </div>
              </article>
            )}
            {saving && !uploading && !hasRunningAssistant && !agentRun.view && (
              <article className="new-conversation__message new-conversation__message--assistant">
                <span className="new-conversation__avatar">
                  <Bot size={17} />
                </span>
                <div>
                  <strong>CasePilot</strong>
                  <span className="new-conversation__thinking">
                    <LoaderCircle className="auth-spinner" size={15} />
                    {t("conversation.thinking")}
                  </span>
                </div>
              </article>
            )}
            <LiveAgentProgress run={agentRun.view} onCancel={() => void agentRun.cancel()} durableRun={durableFromConversation(conversation)} />
            {conversation && <DurableAgentProgress conversationId={conversation.id} value={durableFromConversation(conversation)} onRefresh={onAgentRefresh} />}
            <div ref={messageEndRef} />
          </div>
          <div className="new-conversation__dock">{!quickDraft && composer}</div>
        </div>
      ) : quickDraft ? (
        <div className={`new-conversation__landing ${styles.continuation}`}>
          <QuickDraftContext draft={quickDraft} />
          {composer}
        </div>
      ) : (
        <div className="new-conversation__landing">
          <div className="new-conversation__hero">
            <h1>{t("conversation.hero")}</h1>
            <p>{t("conversation.heroHint")}</p>
          </div>
          {composer}
          <p className="new-conversation__routing-note">
            {prepareContext
              ? pick("Choose a collection, then review requirements before generating cases.", "发送后先选择集合，核对整理出的需求后再生成用例。")
              : currentCapabilities?.directGeneration && toolPreferences.plan.enabled
              ? pick("Review the test points before drafting cases. Search needs no collection.", "先确认测试点，再生成候选用例。查询无需选择集合。")
              : currentCapabilities?.directGeneration
              ? pick("Simple requests go straight to drafts. Only accepted cases are saved.", "简单需求直接生成候选用例，采纳后才会入库。查询无需选择集合。")
              : t("conversation.routing")}
          </p>
          {!prompt.trim() && <div className="new-conversation__examples">
            <span>{t("conversation.examples")}</span>
            <div>
              {conversationExamples.map((example, index) => (
                <button
                  type="button"
                  key={example.title}
                  onClick={() => {
                    if (index !== 0) setPrepareScope(undefined);
                    setOneTimeStrategy("generate");
                    setSourceCollectionIds([]);
                    setPrompt(t(exampleKeys[index][2]));
                  }}
                >
                  <strong>{t(exampleKeys[index][0])}</strong>
                  <small>{t(exampleKeys[index][1])}</small>
                </button>
              ))}
            </div>
          </div>}
        </div>
      )}
    </section>
  );
}

function QuickDraftContext({ draft }: { draft: QuickDraft }) {
  const { pick } = useI18n();
  const { items, source, question } = draft;
  const count = items.length;
  const unit = items[0]?.kind === "cases" ? "条用例" : items[0]?.kind === "tasks" ? "个执行任务" : "个 Playlist";
  return (
    <>
      <h1>{pick("Continue this conversation", "继续这次对话")}</h1>
      <p>{pick(`From ${source}`, `来自${source}`)}{question && ` · ${question}`}</p>
      {count > 0 && (
        <details className={styles.references} open>
          <summary>
            <Layers size={16} />
            {pick(`${count} reference${count === 1 ? "" : "s"}`, `已引用 ${count} ${unit}`)}
            <span>{pick("Details", "引用详情")}</span>
            <ChevronDown size={16} />
          </summary>
          <ul>
            {items.map(item => (
              <li key={item.id}>
                <a href={item.href} target="_blank" rel="noopener noreferrer" title={item.title}>
                  <span>{item.title}</span>
                  <small>{item.detail}</small>
                  <ArrowUpRight size={16} aria-label={pick("Open in a new tab", "在新标签页打开")} />
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

type PickerProps = {
  conversation: ConversationDto | null;
  collections: CaseCollectionDto[];
  saving: boolean;
  onOpenWorkspace: (request: WorkspaceRequest) => Promise<void>;
};

type PreviewPickerProps = PickerProps & {
  directGeneration: boolean;
  messageId: string;
};

function PreviewCollectionPicker({ value, ...props }: PreviewPickerProps & { value: unknown }) {
  if (!value || typeof value !== "object") return null;
  const { case_count, topic, collection_id, consumed_at } = value as Record<string, unknown>;
  if (collection_id || consumed_at || typeof case_count !== "number" || !Number.isSafeInteger(case_count) || case_count < 1) return null;
  return <CollectionPicker {...props} preview={{ count: case_count, topic: typeof topic === "string" ? topic.trim() : "" }} />;
}

function CollectionPicker(props:
  | (PickerProps & { manual: true })
  | (PreviewPickerProps & { preview: { count: number; topic: string } })
  | (PickerProps & Pick<NewConversationProps, "onCancelOperation"> & { operation: ConversationOperationDto })
) {
  const { conversation, collections, saving } = props;
  const { t, pick } = useI18n();
  const manual = "manual" in props;
  const preview = "preview" in props ? props.preview : undefined;
  const collectionOperation = "operation" in props ? props.operation : undefined;
  const preparingCollection = collectionOperation?.payload?.action === "build_context";
  const [destination, setDestination] = useState<{ id: string; name: string }>();
  const [confirmingCollection, setConfirmingCollection] = useState(false);
  const [openingWorkbench, setOpeningWorkbench] = useState(false);
  const [collectionError, setCollectionError] = useState("");
  const collectionSubmitRef = useRef(false);
  const confirmedCollectionRef = useRef<ConversationTurnDto | null>(null);
  const collectionFields = useCollectionFields();
  const collectionPrompt = collectionOperation && conversation && [...conversation.messages]
    .reverse()
    .find((message) => message.status === "awaiting_collection" &&
      (!message.metadata.operation_id || message.metadata.operation_id === collectionOperation.id));
  const requireNew = Boolean(collectionPrompt?.metadata.require_new_collection);
  const suggestedCollectionId = requireNew ? "" : collections.find(
    (collection) => collection.id === collectionPrompt?.metadata.suggested_collection_id,
  )?.id ?? "";
  const allowCreateCollection = Boolean(manual || preview || collectionPrompt?.metadata.allow_create_collection);
  const effectiveCollectionChoice = requireNew ? "" : destination?.id ?? suggestedCollectionId;
  const suggestedName = () => {
    if (manual || !conversation) return "";
    // A conversation title summarizes its first turn, which might have been a search.
    const source = collectionOperation?.source_message_id ?? conversation.operation_plan?.source_message_id;
    const firstTurn = conversation.messages.find(message => message.role === "user");
    const title = preview?.topic || (source && source !== firstTurn?.id ? "" : conversation.title.trim());
    const name = !title || /^(新对话|New conversation)$/i.test(title) || requireNew || title.endsWith("…")
      ? pick("New test cases", "新用例集")
      : title.replace(/用例设计$/, "用例集").slice(0, 150);
    const taken = new Set(collections.map(item => item.name.trim().toLowerCase()));
    let candidate = name;
    for (let index = 2; taken.has(candidate.toLowerCase()); index++) candidate = `${name} (${index})`;
    return candidate;
  };
  const newCollectionName = allowCreateCollection && !effectiveCollectionChoice
    ? destination?.name ?? suggestedName() : "";

  const submitCollectionChoice = async () => {
    if (collectionSubmitRef.current || saving ||
      (!effectiveCollectionChoice && !newCollectionName.trim())) return;
    collectionSubmitRef.current = true;
    setConfirmingCollection(true);
    setCollectionError("");
    try {
      if (!("operation" in props)) {
        const target = effectiveCollectionChoice
          ? { collection_id: effectiveCollectionChoice }
          : { new_collection_name: newCollectionName.trim(), custom_fields: collectionFields.changes };
        await props.onOpenWorkspace("preview" in props
          ? { kind: "preview", messageId: props.messageId, destination: target, directGeneration: props.directGeneration }
          : { kind: "manual", destination: target, onCreated: id => setDestination({ id, name: "" }) });
      } else {
        const turn = confirmedCollectionRef.current ?? await confirmConversationOperationCollection(props.operation.id, {
          collectionId: effectiveCollectionChoice || undefined,
          createCollectionName: newCollectionName.trim() || undefined,
          createCollectionFields: newCollectionName.trim() ? collectionFields.changes : undefined,
        });
        confirmedCollectionRef.current = turn;
        setOpeningWorkbench(true);
        await props.onOpenWorkspace({ kind: "confirmed", turn });
      }
    } catch (error) {
      setCollectionError(error instanceof Error ? error.message : pick("Unable to open the workspace. Please retry.", "打开工作台失败，请重试。"));
    } finally {
      collectionSubmitRef.current = false;
      setConfirmingCollection(false);
      setOpeningWorkbench(false);
    }
  };

  return (
    <form
      className="conversation-collection-picker"
      onSubmit={(event) => {
        event.preventDefault();
        void submitCollectionChoice();
      }}
    >
      {manual ? <>
        <DialogTitle>{t("conversation.confirmCollection")}</DialogTitle>
        <DialogDescription>{pick(
          "Choose or create a collection for this conversation. Your draft and attachments will stay unsent.",
          "选择已有集合或新建集合，与当前对话绑定。草稿和附件会保留，不会发送。",
        )}</DialogDescription>
      </> : <>
      <strong>{requireNew ? pick("Name your new collection", "给新用例集命名") : t("conversation.confirmCollection")}</strong>
      <p>{preview && "directGeneration" in props && props.directGeneration
        ? pick("Generate drafts in this collection. Only accepted cases are saved.", "选择集合后直接生成候选用例，采纳后才会入库。")
        : preview
        ? pick("Review the test points before generating drafts. Only accepted cases are added to this collection.", "先在工作区审阅测试点，确认后生成候选用例。采纳后才会入库。")
        : preparingCollection
        ? pick("Confirm a collection to prepare the context. You can review it before generating cases.", "确认集合后将先整理需求，待你核对后再生成用例。")
        : allowCreateCollection
        ? pick("This conversation will use one collection. Review and accept drafts before they are saved as official cases.", "此对话仅操作一个集合。生成的候选用例经你采纳后才会入库。")
        : t("conversation.collectionLocked")}</p>
      </>}
      <div className="conversation-collection-picker__fields">
        {!requireNew && collections.length > 0 && (
          <label className="collection-field">
            {pick("Destination", "目标集合")}
            <select
              aria-label={t("conversation.chooseCollection")}
              value={effectiveCollectionChoice}
              disabled={saving || confirmingCollection}
              onChange={(event) => {
                const id = event.target.value;
                setDestination({ id, name: id ? "" : suggestedName() });
                collectionFields.reset();
              }}
            >
              <option value="" disabled={!allowCreateCollection}>{allowCreateCollection
                ? pick("Create a new collection", "新建用例集") : t("conversation.chooseCollection")}</option>
              {collections.map((collection) => (
                <option key={collection.id} value={collection.id}>
                  {collection.name}（{collection.case_count}）
                </option>
              ))}
            </select>
          </label>
        )}
        {allowCreateCollection && (collectionOperation || !effectiveCollectionChoice) && (
          <label className="collection-field">
            {pick("New collection name", "新集合名称")}
            <input
              value={newCollectionName}
              placeholder={t("conversation.newCollection")}
              maxLength={160}
              disabled={saving || confirmingCollection}
              onChange={(event) => {
                setDestination({ id: "", name: event.target.value });
                if (!event.target.value) collectionFields.reset();
              }}
            />
          </label>
        )}
        {allowCreateCollection && newCollectionName.trim() && (
          <CollectionFields {...collectionFields.inputs} disabled={saving || confirmingCollection} />
        )}
        {!allowCreateCollection && !collections.length && (
          <p role="status">{pick("No collections here yet. Create one in Test Cases first.", "此空间还没有集合，请先到用例资产中新建集合。")}</p>
        )}
      </div>
      <button
        type="submit"
        disabled={
          saving || confirmingCollection ||
          (!effectiveCollectionChoice && !newCollectionName.trim())
        }
        aria-busy={confirmingCollection}
      >
        {confirmingCollection && <LoaderCircle className="auth-spinner" size={17} aria-hidden="true" />}
        {confirmingCollection
          ? openingWorkbench ? pick("Opening workspace…", "正在打开工作台…") : pick("Confirming collection…", "正在确认集合…")
          : manual
          ? pick("Confirm and open workspace", "确认并进入工作区")
          : preview && "directGeneration" in props && props.directGeneration
          ? pick(`Generate drafts (${preview.count})`, `直接生成候选（${preview.count} 条）`)
          : preview
          ? pick(`Review test points (${preview.count})`, `审阅测试点（${preview.count} 个）`)
          : t("conversation.enterWorkbench")}
      </button>
      {"operation" in props && preparingCollection && <button type="button" className="cancel-context"
        disabled={saving || confirmingCollection} onClick={() => void props.onCancelOperation(props.operation.id)}>
        {t("conversation.cancel")}
      </button>}
      {confirmingCollection && <p role="status">{pick("Please wait while we prepare your workspace.", "正在准备工作台，请稍候。")}</p>}
      {collectionError && <p role="alert">{collectionError}</p>}
    </form>
  );
}
