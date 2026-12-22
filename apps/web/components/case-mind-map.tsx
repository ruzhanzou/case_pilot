"use client";

// UI identifiers must also work on HTTP origins without crypto.randomUUID.
import { nanoid } from "nanoid/non-secure";

import type {
  CaseCollectionDto,
  ConversationTarget,
  TestCaseDto,
  TestCaseInput,
  MindMapNote,
} from "@/lib/casepilot-api";
import { getCollection, updateCollection } from "@/lib/casepilot-api";
import { CaseAutomationIcon } from "@/components/case-automation";
import { caseAutomationStatus } from "@/lib/case-automation";
import { isModuleWithin, moduleAncestors, modulePath } from "@/lib/case-module-tree";
import { caseContentRows } from "@/lib/case-content";
import { matchesCaseSearch } from "@/lib/case-search";
import { useI18n } from "@/lib/i18n";
import {
  Background,
  Handle,
  Position,
  ReactFlow,
  useReactFlow,
  useNodesState,
  useStore,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
  type ReactFlowState,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ArrowUp,
  ArrowDown,
  Search,
  Boxes,
  ClipboardCheck,
  Eye,
  EyeOff,
  FolderTree,
  Fullscreen,
  Maximize2,
  Minus,
  Minimize2,
  Plus,
  PlusCircle,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type MindMapNodeData = {
  kind: "collection" | "module" | "case" | "detail" | "draft" | "text";
  detailKind?: "setup" | "procedure" | "validation";
  title: string;
  description?: string;
  eyebrow: string;
  caseId?: string;
  revisionId?: string;
  module?: string;
  priority?: TestCaseDto["priority"];
  tags?: string[];
  automation?: ReturnType<typeof caseAutomationStatus>;
  leavesHidden?: boolean;
  isRewriteTarget?: boolean;
  showRewriteBadge?: boolean;
  rewriteStatus?: "selected" | "running" | "review" | "applied";
  onCreateCase?: (module?: string) => void;
  onCancelDraft?: () => void;
  onSaveDraft?: (input: TestCaseInput) => Promise<void>;
  onEditCase: (caseId: string) => void;
  onSaveText?: (value: string) => Promise<void>;
  onToggleLeaves?: () => void;
  onCreateText?: (text: string) => Promise<void>;
  onDeleteText?: () => Promise<void>;
};

type MindMapNode = Node<MindMapNodeData, "casePilotNode">;
const emptyRewriteTargets: ConversationTarget[] = [];
// Keep local drafts and failed saves mounted while the user edits or pans.
const RetainMapEditors = createContext<((id: string) => () => void) | null>(null);

// Graph actions keep their identity while always invoking the latest parent callback.
function useMapCallback<Args extends unknown[], Result>(callback: ((...args: Args) => Result) | undefined) {
  const latest = useRef(callback);
  useLayoutEffect(() => { latest.current = callback; }, [callback]);
  return useCallback((...args: Args) => latest.current?.(...args), []);
}

const MindMapCard = memo(function MindMapCard({
  id,
  data,
  selected,
}: NodeProps<MindMapNode>) {
  const { pick, t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const cancelingRef = useRef(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftModule, setDraftModule] = useState(data.module ?? "");
  const [draftSetup, setDraftSetup] = useState("");
  const [draftProcedure, setDraftProcedure] = useState("");
  const [draftValidation, setDraftValidation] = useState("");
  const [addMenu, setAddMenu] = useState(false);
  const [addingText, setAddingText] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [editorFocused, setEditorFocused] = useState(false);
  const retainEditors = useContext(RetainMapEditors);
  const needsRetention = editorFocused || addMenu || saving || Boolean(saveError) || data.kind === "draft";
  useLayoutEffect(() => {
    if (needsRetention) return retainEditors?.(id);
  }, [id, needsRetention, retainEditors]);
  const KindIcon =
    data.kind === "collection"
      ? FolderTree
      : data.kind === "module"
        ? Boxes
        : data.kind === "detail"
          ? ClipboardCheck
          : null;

  const cancelEditing = (editor: HTMLTextAreaElement) => {
    cancelingRef.current = true;
    editor.value = data.title;
    setSaveError("");
    editor.blur();
    window.requestAnimationFrame(() => {
      cancelingRef.current = false;
    });
  };

  const saveText = async (draft: string) => {
    if (saving || cancelingRef.current) return;
    const value = draft.trim();
    if (!value && data.detailKind !== "setup") {
      setSaveError(pick("Content cannot be empty", "内容不能为空"));
      window.requestAnimationFrame(() => editorRef.current?.focus());
      return;
    }
    if (value === data.title.trim()) {
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      await data.onSaveText?.(value);
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : pick("Save failed. Try again.", "保存失败，请重试"));
      window.requestAnimationFrame(() => editorRef.current?.focus());
    } finally {
      setSaving(false);
    }
  };

  const canQuickAdd = (data.onCreateCase || data.onCreateText) && data.kind !== "detail" && data.kind !== "draft";
  const quickAddLabel = !data.onCreateCase
    ? pick(`Add a text node under ${data.title}`, `在${data.title}下新增文本节点`)
    : data.kind === "case"
      ? pick(`Add a test case after ${data.title}`, `在${data.title}后新增同模块用例`)
      : pick(`Add a test case under ${data.title}`, `在${data.title}下新增用例`);
  const rewriteLabel =
    data.rewriteStatus === "running"
      ? pick("AI rewriting", "AI 改写中")
      : data.rewriteStatus === "review"
        ? pick("Awaiting review", "等待审阅")
        : data.rewriteStatus === "applied"
          ? pick("Updated", "已更新")
          : pick("Selected", "已选目标");

  const saveDraft = async () => {
    if (saving || !data.onSaveDraft) return;
    const title = draftTitle.trim();
    const setup = draftSetup.split("\n").map((line) => line.trim()).filter(Boolean);
    const procedure = draftProcedure.split("\n").map((line) => line.trim()).filter(Boolean);
    const validation = draftValidation.split("\n").map((line) => line.trim()).filter(Boolean);
    if (!title || !procedure.length || !validation.length) {
      setSaveError(pick("Enter a title, at least one action and one checkpoint", "请填写标题、至少一项操作和一项校验点"));
      return;
    }
    setSaving(true);
    setSaveError("");
    try {
      await data.onSaveDraft({
        title, description: draftDescription.trim(), module: draftModule.trim(), priority: "P1", case_type: t("case.defaultType"),
        tags: [], preconditions: setup,
        steps: caseContentRows(draftProcedure, draftValidation),
        source: t("case.manualSource"),
      });
    } catch (caught) {
      setSaveError(caught instanceof Error ? caught.message : pick("Save failed. Try again.", "保存失败，请重试"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <article
      onFocusCapture={(event) => {
        if (event.target.matches("input, textarea")) setEditorFocused(true);
      }}
      onBlurCapture={(event) => {
        setEditorFocused(event.currentTarget.contains(event.relatedTarget) &&
          event.relatedTarget instanceof Element && event.relatedTarget.matches("input, textarea"));
      }}
      className={[
        "case-map-node",
        `case-map-node--${data.kind}`,
        data.kind === "case" && data.leavesHidden ? "is-collapsed" : "",
        data.detailKind ? `case-map-node--${data.detailKind}` : "",
        data.kind === "case" && data.priority ? `case-map-node--priority-${data.priority.toLowerCase()}` : "",
        selected ? "is-selected" : "",
        data.isRewriteTarget ? "is-ai-target" : "",
        data.rewriteStatus ? `is-ai-${data.rewriteStatus}` : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <Handle type="target" position={Position.Left} />
      <div className="case-map-node__meta">
        <span>
          {KindIcon && <KindIcon size={13} />}
          {data.eyebrow}
          {data.showRewriteBadge && (
            <em className="case-map-node__rewrite-state">
              <Sparkles size={10} /> {rewriteLabel}
            </em>
          )}
        </span>
        {data.kind === "case" && data.caseId ? (
          <div className="case-map-node__actions">
            {data.automation && data.leavesHidden && <CaseAutomationIcon />}
            {data.onToggleLeaves && (
              <button
                type="button"
                aria-label={pick(`${data.leavesHidden ? "Expand" : "Collapse"} the structure for ${data.title}`, `${data.leavesHidden ? "展开" : "收起"}${data.title}的结构节点`)}
                title={data.leavesHidden ? pick("Expand case structure", "展开用例结构") : pick("Collapse case structure", "收起用例结构")}
                aria-expanded={!data.leavesHidden}
                onClick={(event) => {
                  event.stopPropagation();
                  data.onToggleLeaves?.();
                }}
              >
                {data.leavesHidden ? <Eye size={14} /> : <EyeOff size={14} />}
                <span>{data.leavesHidden ? pick("Expand", "展开") : pick("Collapse", "收起")}</span>
              </button>
            )}
          </div>
        ) : data.kind !== "detail" ? (
          <div className="case-map-node__actions">
            {data.onToggleLeaves && (
              <button
                type="button"
                aria-label={pick(`${data.leavesHidden ? "Show" : "Hide"} leaf cases under ${data.title}`, `${data.leavesHidden ? "显示" : "隐藏"}${data.title}下的叶子用例`)}
                title={data.leavesHidden ? pick("Show leaf cases", "显示叶子用例") : pick("Hide leaf cases", "隐藏叶子用例")}
                onClick={(event) => {
                  event.stopPropagation();
                  data.onToggleLeaves?.();
                }}
              >
                {data.leavesHidden ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
            )}
          </div>
        ) : null}
      </div>
      {data.kind === "draft" ? (
        <div className="case-map-node__draft nodrag nowheel" onPointerDown={(event) => event.stopPropagation()}>
          <textarea autoFocus aria-label={pick("New case title", "新用例标题")} placeholder={pick("Case title", "用例标题")} value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} rows={2} />
          <textarea aria-label={pick("Case description (optional)", "用例描述（选填）")} placeholder={pick("Case description (optional)", "用例描述（选填）")} maxLength={4000} value={draftDescription} onChange={(event) => setDraftDescription(event.target.value)} rows={3} />
          <input aria-label={pick("Case module", "所属模块")} placeholder={pick("Module (optional)", "所属模块（可选）")} value={draftModule} onChange={(event) => setDraftModule(event.target.value)} />
          <textarea aria-label="test_setup" placeholder={pick("Setup (optional), one item per line", "前置条件（选填），每行一条")} value={draftSetup} onChange={(event) => setDraftSetup(event.target.value)} rows={2} />
          <textarea aria-label="test_procedure" placeholder={pick("Procedure, one step per line", "操作步骤，每行一条")} value={draftProcedure} onChange={(event) => setDraftProcedure(event.target.value)} rows={2} />
          <textarea aria-label="test_validation" placeholder={pick("Checkpoints, one per line", "用例校验点，每行一条")} value={draftValidation} onChange={(event) => setDraftValidation(event.target.value)} rows={2} />
          {saveError && <span role="alert">{saveError}</span>}
          <div className="case-map-node__draft-actions">
            <button type="button" onClick={data.onCancelDraft} disabled={saving}>{pick("Cancel", "取消")}</button>
            <button type="button" onClick={() => void saveDraft()} disabled={saving}>{saving ? pick("Saving…", "保存中…") : pick("Save case", "保存用例")}</button>
          </div>
        </div>
      ) : data.onSaveText ? (
        <div className="case-map-node__inline-editor nodrag nowheel">
          <textarea
            key={`${data.caseId}-${data.eyebrow}-${data.title}`}
            ref={editorRef}
            aria-label={pick(`Edit ${data.eyebrow} inline`, `直接编辑${data.eyebrow}`)}
            defaultValue={data.title}
            rows={data.kind === "detail" || data.kind === "text"
              ? Math.max(3, data.title.split("\n").reduce(
                  (count, line) => count + Math.max(1, Math.ceil(line.length / 32)), 0,
                ))
              : 1}
            disabled={saving}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                cancelEditing(event.currentTarget);
              } else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            onBlur={(event) => void saveText(event.currentTarget.value)}
          />
          {saveError && <span role="alert">{saveError}</span>}
          <small>{saving ? pick("Saving…", "正在保存…") : pick("Type directly · Enter to save · Esc to cancel", "直接输入 · Enter 保存 · Esc 取消")}</small>
        </div>
      ) : data.caseId ? (
        <button
          type="button"
          className="case-map-node__text nodrag"
          aria-label={pick(`Open the full editor for ${data.title}`, `打开${data.title}的完整编辑器`)}
          title={pick("Open full editor", "打开完整编辑器")}
          onClick={(event) => {
            event.stopPropagation();
            data.onEditCase(data.caseId!);
          }}
        >
          {data.title}
        </button>
      ) : (
        <strong className="case-map-node__static-text" title={data.title}>
          {data.title}
        </strong>
      )}
      {data.kind === "case" && !data.leavesHidden && data.description && (
        <p className="case-map-node__description">{data.description}</p>
      )}
      {data.kind === "case" && !data.leavesHidden && (
        <footer>
          {data.priority && (
            <span className={`priority-badge priority-badge--${data.priority.toLowerCase()}`}>
              {data.priority}
            </span>
          )}
          {data.tags?.slice(0, 2).map((tag) => <span key={tag}>{tag}</span>)}
          {data.automation && (
            <span className="automation-badge">
              <CaseAutomationIcon />
              {data.automation === "bound" ? pick("Linked to automation", "已绑定自动化") : pick("Automated", "自动化用例")}
            </span>
          )}
        </footer>
      )}
      {data.onDeleteText && (
        <button type="button" className="case-map-node__delete-text nodrag" disabled={saving}
          onClick={async (event) => {
            event.stopPropagation();
            setSaving(true);
            try { await data.onDeleteText?.(); }
            catch (error) { setSaveError(error instanceof Error ? error.message : pick("Save failed", "保存失败")); }
            finally { setSaving(false); }
          }}>{pick("Delete text node", "删除文本节点")}</button>
      )}
      {addMenu && (
        <div className="case-map-node__add-menu nodrag nowheel" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
          {addingText ? (
            <form onSubmit={async (event) => {
              event.preventDefault();
              if (!noteText.trim() || saving) return;
              setSaving(true);
              setSaveError("");
              try {
                await data.onCreateText?.(noteText.trim());
                setEditorFocused(false);
                setAddMenu(false); setAddingText(false); setNoteText("");
              } catch (error) { setSaveError(error instanceof Error ? error.message : pick("Save failed", "保存失败")); }
              finally { setSaving(false); }
            }}>
              <textarea autoFocus aria-label={pick("Text node content", "文本节点内容")} maxLength={4000} value={noteText} onChange={(event) => setNoteText(event.target.value)} />
              <button type="submit" disabled={saving || !noteText.trim()}>{pick("Save text node", "保存文本节点")}</button>
              <button type="button" disabled={saving} onClick={() => { setEditorFocused(false); setAddMenu(false); setAddingText(false); }}>{pick("Cancel", "取消")}</button>
              {saveError && <span role="alert">{saveError}</span>}
            </form>
          ) : <>
            {data.onCreateCase && <button type="button" onClick={() => { setAddMenu(false); data.onCreateCase?.(data.module); }}>{pick("New test case", "新建用例")}</button>}
            <button type="button" disabled={!data.onCreateText} onClick={() => setAddingText(true)}>{pick("New text node", "新建文本节点")}</button>
          </>}
        </div>
      )}
      {canQuickAdd && (
        <button
          type="button"
          className="case-map-node__quick-add nodrag"
          aria-label={quickAddLabel}
          aria-expanded={addMenu}
          title={quickAddLabel}
          onClick={(event) => {
            event.stopPropagation();
            setAddMenu((value) => !value);
          }}
        >
          <PlusCircle size={17} />
        </button>
      )}
      <Handle type="source" position={Position.Right} />
    </article>
  );
});

const nodeTypes = { casePilotNode: MindMapCard };
const moduleNodeId = (name: string) => `module-${encodeURIComponent(name)}`;
const selectZoomPercent = (state: ReactFlowState) => Math.round(state.transform[2] * 100);

function sameNodeData(left: MindMapNodeData, right: MindMapNodeData): boolean {
  return left.kind === right.kind &&
    left.detailKind === right.detailKind &&
    left.title === right.title &&
    left.description === right.description &&
    left.eyebrow === right.eyebrow &&
    left.caseId === right.caseId &&
    left.revisionId === right.revisionId &&
    left.module === right.module &&
    left.priority === right.priority &&
    left.automation === right.automation &&
    left.leavesHidden === right.leavesHidden &&
    left.isRewriteTarget === right.isRewriteTarget &&
    left.showRewriteBadge === right.showRewriteBadge &&
    left.rewriteStatus === right.rewriteStatus &&
    Boolean(left.onSaveText) === Boolean(right.onSaveText) &&
    left.onCreateText === right.onCreateText &&
    left.onDeleteText === right.onDeleteText &&
    left.tags?.length === right.tags?.length &&
    left.tags?.every((tag, index) => tag === right.tags?.[index]) !== false;
}

function createEdge(id: string, source: string, target: string): Edge {
  return {
    id,
    source,
    target,
    style: { stroke: "#aebfd4", strokeWidth: 1.6 },
  };
}

function MapControls({
  onCollapseAll,
  onExpandAll,
  onGlobalView,
  largeMap,
  ready,
}: {
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onGlobalView: () => void;
  largeMap: boolean;
  ready: boolean;
}) {
  const { pick } = useI18n();
  const { fitView, zoomIn, zoomOut, zoomTo } = useReactFlow();
  const zoomPercent = useStore(selectZoomPercent);
  // Avoid mounting/unmounting hundreds of cards across intermediate zoom frames.
  const zoomDuration = largeMap ? 0 : 160;
  if (!ready) return null;

  return (
    <div className="case-map-controls" aria-label={pick("Mind map zoom controls", "脑图缩放工具")}>
      <button type="button" aria-label={pick("Zoom out", "缩小脑图")} onClick={() => void zoomOut({ duration: zoomDuration })}>
        <Minus size={17} />
      </button>
      <span>{zoomPercent}%</span>
      <button type="button" aria-label={pick("Zoom in", "放大脑图")} onClick={() => void zoomIn({ duration: zoomDuration })}>
        <Plus size={17} />
      </button>
      <i />
      <button type="button" aria-label={pick("Fit to canvas", "适应画布")} title={pick("Fit to canvas", "适应画布")} onClick={() => void fitView({ includeHiddenNodes: true, minZoom: 0.35, padding: 0.18, duration: largeMap ? 0 : 220 })}>
        <Maximize2 size={16} />
      </button>
      <button type="button" aria-label={pick("Reset to 100 percent", "恢复百分之百")} onClick={() => void zoomTo(1, { duration: largeMap ? 0 : 180 })}>
        <RotateCcw size={16} />
      </button>
      <i />
      <button type="button" className="case-map-controls__details"
        aria-label={pick("Show entire mind map", "全局显示脑图")}
        title={pick("Zoom out to show every node", "缩放至全部节点完整显示")}
        onClick={onGlobalView}>
        <Maximize2 size={16} /> {pick("Global view", "全局显示")}
      </button>
      <button type="button" className="case-map-controls__details" onClick={onExpandAll}
        title={pick("Show setup, test procedure and validation for every case", "展示全部用例的 setup、test procedure 和 validation")}
        aria-label={pick("Expand all case details", "展开全部用例详情")}>
        <Eye size={16} /> {pick("Expand all details", "展开全部详情")}
      </button>
      <button
        type="button"
        className="case-map-controls__details"
        aria-label={pick("Collapse all test cases", "折叠所有用例")}
        title={pick("Collapse all case details and keep case titles visible", "一键收起全部用例详情，保留用例标题")}
        onClick={onCollapseAll}
      >
        <EyeOff size={16} /> {pick("Collapse all cases", "折叠所有用例")}
      </button>
    </div>
  );
}

function FullscreenControl({
  isFullscreen,
  onToggleFullscreen,
}: {
  isFullscreen: boolean;
  onToggleFullscreen: () => Promise<void>;
}) {
  const { pick } = useI18n();
  const { fitView } = useReactFlow();

  return (
    <button
      type="button"
      className="case-map-fullscreen-button"
      aria-label={isFullscreen ? pick("Exit mind map fullscreen", "退出脑图全屏") : pick("Enter mind map fullscreen", "进入脑图全屏")}
      title={isFullscreen ? pick("Exit fullscreen", "退出全屏") : pick("View mind map fullscreen", "全屏查看脑图")}
      onClick={() => {
        void onToggleFullscreen().then(() => {
          window.requestAnimationFrame(() => {
            void fitView({ includeHiddenNodes: true, padding: 0.12, duration: 220 });
          });
        });
      }}
    >
      {isFullscreen ? <Minimize2 size={16} /> : <Fullscreen size={16} />}
      {isFullscreen ? pick("Exit fullscreen", "退出全屏") : pick("Fullscreen", "全屏查看")}
    </button>
  );
}

type CaseMindMapProps = {
  collection: CaseCollectionDto;
  cases: TestCaseDto[];
  selectedCaseId: string;
  moduleAliases?: Record<string, string>;
  focusVersion?: number;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onSelectCase: (caseId: string, source: "navigation" | "node") => void;
  onCreateCase?: (module?: string) => void;
  onCreateCaseInline?: (input: TestCaseInput) => Promise<void>;
  onEditCase: (testCase: TestCaseDto) => void;
  onSaveCase?: (testCase: TestCaseDto, input: TestCaseInput) => Promise<void>;
  onSelectTarget?: (target: ConversationTarget, label: string) => void;
  rewriteTargets?: ConversationTarget[];
  rewriteStatus?: "idle" | "selected" | "running" | "review" | "applied";
};

export function CaseMindMap({
  collection,
  cases,
  selectedCaseId,
  moduleAliases,
  focusVersion = 0,
  searchQuery,
  onSearchQueryChange,
  onSelectCase: selectCaseProp,
  onCreateCase: createCaseProp,
  onCreateCaseInline: createCaseInlineProp,
  onEditCase: editCaseProp,
  onSaveCase: saveCaseProp,
  onSelectTarget: selectTargetProp,
  rewriteTargets = emptyRewriteTargets,
  rewriteStatus = "idle",
}: CaseMindMapProps) {
  const { pick } = useI18n();
  const onSelectCase = useMapCallback(selectCaseProp);
  const onSelectTarget = useMapCallback(selectTargetProp);
  const onCreateCase = useMapCallback(createCaseProp);
  const createCaseInline = useMapCallback(createCaseInlineProp);
  const onCreateCaseInline = createCaseInlineProp ? createCaseInline : undefined;
  const onEditCase = useMapCallback(editCaseProp);
  const saveCase = useMapCallback(saveCaseProp);
  const onSaveCase = saveCaseProp ? saveCase : undefined;
  const mapRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<ReactFlowInstance<MindMapNode, Edge> | null>(null);
  const [flowReady, setFlowReady] = useState(false);
  const [localQuery, setLocalQuery] = useState("");
  const query = searchQuery ?? localQuery;
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusRequest, setFocusRequest] = useState<{ id: string; keyboard: boolean } | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [retainedEditors, setRetainedEditors] = useState<Set<string>>(() => new Set());
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!selectedCaseId || canvasSize.width <= 0 || canvasSize.height <= 0) return;
    const frame = window.requestAnimationFrame(() => {
      setFocusRequest({ id: selectedCaseId, keyboard: false });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedCaseId, focusVersion, canvasSize.width, canvasSize.height]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const observer = new ResizeObserver(([entry]) => {
      setCanvasSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(map);
    return () => observer.disconnect();
  }, []);
  const [editorViewport, setEditorViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const retainEditors = useCallback((id: string) => {
    const viewport = flowRef.current?.getViewport();
    if (viewport) setEditorViewport(viewport);
    setRetainedEditors((current) => new Set(current).add(id));
    return () => setRetainedEditors((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);
  const [notes, setNotes] = useState<MindMapNote[]>(collection.mind_map_notes ?? []);
  const notesRef = useRef(notes);
  const notesSaving = useRef(false);
  const [notesReady, setNotesReady] = useState(false);
  const [notesError, setNotesError] = useState("");
  const focusNote = useRef<string | null>(null);
  useEffect(() => {
    let active = true;
    const savedNotes = collection.mind_map_notes !== undefined
      ? Promise.resolve(collection.mind_map_notes)
      : getCollection(collection.id).then((saved) => saved.mind_map_notes ?? []);
    savedNotes.then((saved) => {
      if (!active) return;
      if (JSON.stringify(notesRef.current) !== JSON.stringify(saved)) {
        const addedModule = saved.find((note) => note.kind === "module" &&
          !notesRef.current.some((previous) => previous.id === note.id));
        if (addedModule) {
          focusNote.current = addedModule.id;
          setFocusRequest(null);
        }
        notesRef.current = saved;
        setNotes(saved);
      }
      setNotesReady(true);
    }).catch((error) => { if (active) setNotesError(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [collection.id, collection.mind_map_notes]);
  const saveNotes = useCallback(async (change: (current: MindMapNote[]) => MindMapNote[]) => {
    if (notesSaving.current) throw new Error(pick("Wait for the current save to finish", "请等待当前保存完成"));
    notesSaving.current = true;
    try {
      const next = change(notesRef.current);
      await updateCollection(collection.id, { mind_map_notes: next });
      notesRef.current = next;
      setNotes(next);
    } finally { notesSaving.current = false; }
  }, [collection.id, pick]);
  const [draft, setDraft] = useState<{ module: string; parentId: string } | null>(null);
  const handleCreateCase = useCallback((module?: string) => {
    if (!onCreateCaseInline) {
      onCreateCase(module);
      return;
    }
    const name = modulePath(module || "");
    const moduleName = name || "未分类";
    const moduleExists = cases.some((item) => isModuleWithin(item.module || "未分类", moduleName));
    setDraft({ module: name, parentId: moduleExists ? moduleNodeId(moduleName) : "collection-root" });
  }, [cases, onCreateCase, onCreateCaseInline]);
  const startCreateCase = createCaseProp || onCreateCaseInline ? handleCreateCase : undefined;
  const saveDraft = useCallback(async (input: TestCaseInput) => {
    if (!onCreateCaseInline) return;
    await onCreateCaseInline(input);
    setDraft(null);
  }, [onCreateCaseInline]);
  useEffect(() => {
    if (!draft || !flowRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      void flowRef.current?.fitView({ nodes: [{ id: "new-case-draft" }], maxZoom: 0.9, duration: 250, padding: 0.5 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [draft]);
  const [hiddenCaseDetails, setHiddenCaseDetails] = useState<Set<string>>(
    () => new Set(cases.map(item => item.id)),
  );
  const draggedPositions = useRef(new Map<string, { x: number; y: number }>());
  const centerCollapsedGraph = useRef<"collapse" | "global" | null>(null);
  const [measuringCollapse, setMeasuringCollapse] = useState(false);
  const [measuredCards, setMeasuredCards] = useState<Map<string, { title: string; height: number }>>(() => new Map());
  const collapseAllCases = useCallback(() => {
    draggedPositions.current.clear();
    centerCollapsedGraph.current = "collapse";
    setMeasuringCollapse(true);
    setHiddenCaseDetails(new Set(cases.map((item) => item.id)));
  }, [cases]);
  const showGlobalView = useCallback(() => {
    centerCollapsedGraph.current = "global";
    setMeasuringCollapse(true);
  }, []);
  const groupedCases = useMemo(() => {
    const grouped = new Map<string, TestCaseDto[]>();
    for (const testCase of cases) {
      const original = modulePath(testCase.module);
      const name = moduleAliases?.[original] ?? (original || "未分类");
      const group = grouped.get(name);
      if (group) group.push(testCase);
      else grouped.set(name, [testCase]);
    }
    return grouped;
  }, [cases, moduleAliases]);
  const hiddenLeafModules = useMemo(() => new Set(
    [...groupedCases].filter(([, items]) => items.every((item) => hiddenCaseDetails.has(item.id)))
      .map(([name]) => name),
  ), [groupedCases, hiddenCaseDetails]);
  const allLeavesHidden =
    groupedCases.size > 0 && hiddenLeafModules.size === groupedCases.size;
  const isModuleRewriteTarget = useCallback(
    (moduleName: string) =>
      rewriteTargets.some(
        (target) =>
          target.kind === "module" &&
          (target.module ?? "") === (moduleName === "未分类" ? "" : moduleName),
      ),
    [rewriteTargets],
  );
  const isCaseRewriteTarget = useCallback(
    (testCase: TestCaseDto) =>
      rewriteTargets.some(
        (target) =>
          (target.kind === "case" && target.case_ids?.includes(testCase.id)) ||
          (target.kind === "module" &&
            (target.module ?? "") === (testCase.module.trim() || "")),
      ),
    [rewriteTargets],
  );

  const toggleModuleLeaves = useCallback((moduleName: string) => {
    setHiddenCaseDetails((current) => {
      const next = new Set(current);
      const descendants = cases.filter((item) => isModuleWithin(item.module || "未分类", moduleName));
      const allHidden = descendants.every((item) => next.has(item.id));
      descendants.forEach((item) => { if (allHidden) next.delete(item.id); else next.add(item.id); });
      return next;
    });
  }, [cases]);

  const toggleCaseDetails = useCallback((caseId: string) => {
    setHiddenCaseDetails((current) => {
      const next = new Set(current);
      if (next.has(caseId)) next.delete(caseId);
      else next.add(caseId);
      return next;
    });
  }, []);

  const toggleAllLeaves = useCallback(() => {
    setHiddenCaseDetails((current) => {
      const currentlyAllHidden = cases.length > 0 && cases.every((item) => current.has(item.id));
      return currentlyAllHidden ? new Set() : new Set(cases.map((item) => item.id));
    });
  }, [cases]);

  useEffect(() => {
    const syncFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === mapRef.current);
    };
    const exitFallbackFullscreen = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.fullscreenElement) {
        setIsFullscreen(false);
      }
    };
    document.addEventListener("fullscreenchange", syncFullscreenState);
    document.addEventListener("keydown", exitFallbackFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreenState);
      document.removeEventListener("keydown", exitFallbackFullscreen);
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement === mapRef.current) {
      await document.exitFullscreen();
      return;
    }
    if (isFullscreen && !document.fullscreenElement) {
      setIsFullscreen(false);
      return;
    }
    if (mapRef.current?.requestFullscreen) {
      try {
        await mapRef.current.requestFullscreen();
        return;
      } catch {
        setIsFullscreen(true);
        return;
      }
    }
    setIsFullscreen(true);
  }, [isFullscreen]);

  const saveNodeText = useCallback(
    async (
      testCase: TestCaseDto,
      field: "title" | "setup" | "procedure" | "validation",
      value: string,
    ) => {
      if (!onSaveCase) return;
      const lines = value
        .split("\n")
        .map((line) => line.replace(/^\s*\d+[.、]\s*/, "").trim())
        .filter(Boolean);
      if ((field === "procedure" || field === "validation") && !lines.length) {
        throw new Error(pick("Keep at least one item", "至少保留一条内容"));
      }
      await onSaveCase(testCase, {
        case_key: testCase.case_key,
        title: field === "title" ? value : testCase.title,
        description: testCase.description,
        module: testCase.module,
        priority: testCase.priority,
        case_type: testCase.case_type,
        tags: testCase.tags,
        preconditions: field === "setup" ? lines : testCase.preconditions,
        steps: field === "procedure" || field === "validation"
          ? caseContentRows(
              field === "procedure" ? lines.join("\n") : testCase.steps.map(step => step.action).filter(Boolean).join("\n"),
              field === "validation" ? lines.join("\n") : testCase.steps.map(step => step.expected).filter(Boolean).join("\n"),
            )
          : testCase.steps,
        source: testCase.source,
        source_refs: testCase.source_refs,
      });
    },
    [onSaveCase, pick],
  );

  const graph = useMemo(() => {
    const nodes: MindMapNode[] = [];
    const edges: Edge[] = [];
    const moduleEntries = [...groupedCases.entries()].sort(([left], [right]) => left.localeCompare(right));
    const caseX = 290 + Math.max(1, ...moduleEntries.map(([name]) => moduleAncestors(name).length)) * 250;
    const caseTops = new Map<string, number>();
    const caseHeights = new Map<string, number>();
    let nextY = 40;
    const visualLines = (items: string[]) => items.reduce(
      (count, item) => count + Math.max(1, Math.ceil(item.length / 32)), 0,
    );
    const compactHeight = (title: string, id: string) => measuredCards.get(id)?.title === title
      ? measuredCards.get(id)!.height : 20 + 18 * title.split("\n").reduce(
      (lines, line) => lines + Math.max(1, Math.ceil(
        [...line].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 2 : 1), 0) / 48,
      )), 0,
    );
    // Reserve for the larger typography and controls in the embedded workspace too.
    const moduleHeight = (title: string) => 68 + 22 * Math.max(1, Math.ceil(
      [...title].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 2 : 1), 0) / 18,
    ));
    for (const [moduleName, moduleCases] of moduleEntries) {
      // Even a one-case branch needs enough space for its full module card.
      const moduleSpan = Math.max(...moduleName.split("/").map(moduleHeight));
      for (const testCase of moduleCases) {
        caseTops.set(testCase.id, nextY);
        const detailsHidden = hiddenLeafModules.has(moduleName) ||
          hiddenCaseDetails.has(testCase.id);
        const setupLines = visualLines(testCase.preconditions);
        const procedureLines = visualLines(testCase.steps.map((step) => step.action));
        const validationLines = visualLines(testCase.steps.map((step) => step.expected));
        const descriptionHeight = testCase.description
          ? 24 + visualLines(testCase.description.split("\n")) * 18 : 0;
        const height = detailsHidden ? Math.max(compactHeight(testCase.title, testCase.id), moduleSpan / moduleCases.length) : Math.max(140 + descriptionHeight, [setupLines, procedureLines, validationLines]
          .reduce((total, lines) => total + 80 + Math.max(3, lines) * 18, 28));
        caseHeights.set(testCase.id, height);
        nextY += height + (detailsHidden ? 16 : 28);
      }
    }
    const rootY = Math.max(40, (nextY - 28) / 2 - 50);

    nodes.push({
      id: "collection-root",
      type: "casePilotNode",
      position: { x: 40, y: rootY },
      data: {
        kind: "collection",
        title: collection.name,
        eyebrow: pick(`${cases.length} test cases`, `${cases.length} 条用例`),
        leavesHidden: allLeavesHidden,
        onCreateCase: startCreateCase,
        onEditCase: (caseId) => {
          const testCase = cases.find((item) => item.id === caseId);
          if (testCase) onEditCase(testCase);
        },
        onToggleLeaves: cases.length ? toggleAllLeaves : undefined,
      },
    });

    if (!moduleEntries.length && !notes.some((note) => note.kind === "module")) {
      nodes.push({
        id: "empty-module",
        type: "casePilotNode",
        position: { x: 290, y: 40 },
        data: {
          kind: "module",
          title: pick("Create the first module", "创建第一个模块"),
          eyebrow: pick("No test cases", "暂无用例"),
          onCreateCase: startCreateCase,
          onEditCase: () => undefined,
        },
      });
      edges.push(createEdge("root-empty", "collection-root", "empty-module"));
    }

    const branches = new Map<string, { top: number; bottom: number; count: number; leaves: string[] }>();
    moduleEntries.forEach(([moduleName, moduleCases]) => {
      const first = moduleCases[0];
      const last = moduleCases.at(-1)!;
      const top = (caseTops.get(first.id) ?? 40) + (caseHeights.get(first.id) ?? 140) / 2;
      const bottom = (caseTops.get(last.id) ?? 40) + (caseHeights.get(last.id) ?? 140) / 2;
      moduleAncestors(moduleName).forEach((path) => {
        const branch = branches.get(path);
        if (branch) {
          branch.top = Math.min(branch.top, top);
          branch.bottom = Math.max(branch.bottom, bottom);
          branch.count += moduleCases.length;
          branch.leaves.push(moduleName);
        } else {
          branches.set(path, { top, bottom, count: moduleCases.length, leaves: [moduleName] });
        }
      });
    });
    branches.forEach((branch, moduleName) => {
      const moduleId = moduleNodeId(moduleName);
      const path = moduleAncestors(moduleName);
      const parentId = path.length > 1 ? moduleNodeId(path[path.length - 2]) : "collection-root";
      const moduleTargeted = isModuleRewriteTarget(moduleName);
      nodes.push({
        id: moduleId,
        type: "casePilotNode",
        position: { x: 290 + (path.length - 1) * 250, y: (branch.top + branch.bottom) / 2 - moduleHeight(moduleName.split("/").at(-1)!) / 2 },
        data: {
          kind: "module",
          title: moduleName === "未分类" && groupedCases.get(moduleName)?.every(row => !row.module.trim())
            ? pick("Uncategorized", "未分类") : moduleName.split("/").at(-1)!,
          eyebrow: pick(`${branch.count} test cases`, `${branch.count} 条用例`),
          module: moduleName === "未分类" ? "" : moduleName,
          leavesHidden: branch.leaves.every((name) => hiddenLeafModules.has(name)),
          isRewriteTarget: moduleTargeted,
          showRewriteBadge: moduleTargeted,
          rewriteStatus:
            moduleTargeted && rewriteStatus !== "idle" ? rewriteStatus : undefined,
          onCreateCase: startCreateCase,
          onEditCase: () => undefined,
          onToggleLeaves: () => toggleModuleLeaves(moduleName),
        },
      });
      edges.push(createEdge(`${parentId}-${moduleId}`, parentId, moduleId));
    });

    moduleEntries.forEach(([moduleName, moduleCases]) => {
      const moduleId = moduleNodeId(moduleName);
      const leavesHidden = hiddenLeafModules.has(moduleName);

      const addCaseNode = (testCase: TestCaseDto) => {
        const nodeId = `case-${testCase.id}`;
        const detailsHidden = leavesHidden || hiddenCaseDetails.has(testCase.id);
        const rowTop = caseTops.get(testCase.id) ?? 40;
        const caseCardHeight = detailsHidden ? compactHeight(testCase.title, testCase.id) : 100 + (testCase.description ? 24 + visualLines(testCase.description.split("\n")) * 18 : 0);
        const caseY = rowTop + Math.max(0, ((caseHeights.get(testCase.id) ?? 140) - caseCardHeight) / 2);
        const caseTargeted = isCaseRewriteTarget(testCase);
        const directCaseTargeted = rewriteTargets.some(
          (target) =>
            target.kind === "case" && target.case_ids?.includes(testCase.id),
        );
        nodes.push({
          id: nodeId,
          type: "casePilotNode",
          position: {
            x: caseX,
            y: caseY,
          },
          data: {
            kind: "case",
            title: testCase.title,
            description: testCase.description,
            eyebrow: `title · ${testCase.case_key} · V${testCase.revision_number}`,
            caseId: testCase.id,
            revisionId: testCase.current_revision_id,
            priority: testCase.priority,
            tags: testCase.tags,
            automation: caseAutomationStatus(testCase),
            module: testCase.module,
            leavesHidden: detailsHidden,
            isRewriteTarget: caseTargeted,
            showRewriteBadge: directCaseTargeted,
            rewriteStatus:
              caseTargeted && rewriteStatus !== "idle" ? rewriteStatus : undefined,
            onCreateCase: startCreateCase,
            onEditCase: (caseId) => {
              const current = cases.find((item) => item.id === caseId);
              if (current) onEditCase(current);
            },
            onToggleLeaves: () => toggleCaseDetails(testCase.id),
            onSaveText: onSaveCase
              ? (value) => saveNodeText(testCase, "title", value)
              : undefined,
          },
        });
        edges.push(createEdge(`${moduleId}-${nodeId}`, moduleId, nodeId));

        if (detailsHidden) {
          return;
        }

        const detailItems = [
          {
            kind: "setup" as const,
            label: "test_setup",
            text: testCase.preconditions.length
              ? testCase.preconditions.map((item, index) => `${index + 1}. ${item}`).join("\n")
              : "",
            values: testCase.preconditions,
          },
          {
            kind: "procedure" as const,
            label: "test_procedure",
            text: testCase.steps.filter(step => step.action.trim()).map((step, index) => `${index + 1}. ${step.action}`).join("\n"),
            values: testCase.steps.map((step) => step.action),
          },
          {
            kind: "validation" as const,
            label: "test_validation",
            text: testCase.steps.filter(step => step.expected.trim()).map((step, index) => `${index + 1}. ${step.expected}`).join("\n"),
            values: testCase.steps.map((step) => step.expected),
          },
        ];
        const editCase = (caseId: string) => {
          const current = cases.find((item) => item.id === caseId);
          if (current) onEditCase(current);
        };
        let detailY = rowTop;
        detailItems.forEach(({ kind, label, text, values }) => {
          const detailId = `${nodeId}-${kind}`;
          nodes.push({
            id: detailId,
            type: "casePilotNode",
            position: { x: caseX + 330, y: detailY },
            data: {
              kind: "detail",
              detailKind: kind,
              title: text,
              eyebrow: label,
              caseId: testCase.id,
              revisionId: testCase.current_revision_id,
              module: testCase.module,
              isRewriteTarget: caseTargeted,
              rewriteStatus: caseTargeted && rewriteStatus !== "idle" ? rewriteStatus : undefined,
              onCreateCase: startCreateCase,
              onEditCase: editCase,
              onSaveText: onSaveCase ? (value) => saveNodeText(testCase, kind, value) : undefined,
            },
          });
          edges.push(createEdge(detailId, nodeId, detailId));
          detailY += 80 + Math.max(3, visualLines(values)) * 18 + 14;
        });
      };

      moduleCases.forEach(addCaseNode);
    });

    if (draft) {
      const parent = nodes.find((node) => node.id === draft.parentId);
      const draftId = "new-case-draft";
      nodes.push({
        id: draftId,
        type: "casePilotNode",
        position: { x: draft.parentId === "collection-root" ? 290 : caseX, y: Math.max(nextY + 80, (parent?.position.y ?? 0) + 180) },
        data: {
          kind: "draft",
          title: "",
          eyebrow: pick("New test case", "新增用例"),
          module: draft.module,
          onCreateCase: startCreateCase,
          onEditCase: () => undefined,
          onCancelDraft: () => setDraft(null),
          onSaveDraft: saveDraft,
        },
      });
      edges.push(createEdge(`draft-${draft.parentId}`, draft.parentId, draftId));
      nextY = Math.max(nextY + 80, (parent?.position.y ?? 0) + 180) + 420;
    }

    // Resolve text parents in multiple passes so persisted order does not matter.
    const mergedModules = new Map(notes
      .filter((note) => note.kind === "module" && branches.has(note.module))
      .map((note) => [note.id, moduleNodeId(note.module)]));
    const pending = notes.filter((note) => !mergedModules.has(note.id))
      .map((note) => ({ ...note, parent_id: mergedModules.get(note.parent_id) ?? note.parent_id }));
    while (pending.length) {
      const index = pending.findIndex((note) => nodes.some((node) => node.id === note.parent_id));
      const [note] = pending.splice(Math.max(0, index), 1);
      const parentId = index < 0 ? "collection-root" : note.parent_id;
      const parent = nodes.find((node) => node.id === parentId)!;
      nodes.push({
        id: note.id, type: "casePilotNode",
        position: { x: parent.position.x + 330, y: nextY + 80 },
        data: {
          kind: note.kind === "module" ? "module" : "text", title: note.text, eyebrow: note.kind === "module" ? pick("No test cases", "暂无用例") : pick("Text", "文本"), module: note.module,
          onCreateCase: startCreateCase, onEditCase: () => undefined,
        },
      });
      edges.push(createEdge(`${parentId}-${note.id}`, parentId, note.id));
      nextY += 100 + Math.max(3, visualLines(note.text.split("\n"))) * 18;
    }
    nodes.forEach((node) => {
      // React Flow force-mounts nodes without handle bounds even with viewport
      // virtualization. Seed layout estimates; ResizeObserver replaces them
      // with actual content dimensions when a card enters the viewport.
      const width = node.data.kind === "collection" || node.data.kind === "module" ? 190
        : node.data.kind === "detail" ? 340
        : node.data.kind === "case" && node.data.leavesHidden ? 420 : 260;
      const height = node.data.kind === "case" && node.data.leavesHidden ? 80 : 220;
      node.measured = { width, height };
      node.handles = [
        { type: "target", position: Position.Left, x: 0, y: height / 2 },
        { type: "source", position: Position.Right, x: width, y: height / 2 },
      ];
      if (notesReady && node.data.kind === "text") {
        node.data.onSaveText = (text) => saveNotes((current) => current.map((item) => item.id === node.id ? { ...item, text } : item));
        node.data.onDeleteText = () => saveNotes((current) => {
            const deleted = new Set([node.id]);
            let changed = true;
            while (changed) {
              changed = false;
              current.forEach((item) => {
                if (deleted.has(item.parent_id) && !deleted.has(item.id)) { deleted.add(item.id); changed = true; }
              });
            }
            return current.filter((item) => !deleted.has(item.id));
          });
      }
      if (!notesReady || node.data.kind === "detail" || node.data.kind === "draft") return;
      node.data.onCreateText = async (text) => {
        const id = `note-${nanoid()}`;
        focusNote.current = id;
        await saveNotes((current) => [...current, {
          id, parent_id: node.id, text, module: node.data.module ?? "",
        }]);
      };
    });

    return {
      nodes,
      edges,
      viewport: {
        x: 42,
        y: Math.min(180, 210 - rootY * 0.78),
        zoom: 0.78,
      },
    };
  }, [
    cases,
    groupedCases,
    notes,
    notesReady,
    saveNotes,
    collection.name,
    allLeavesHidden,
    hiddenLeafModules,
    hiddenCaseDetails,
    measuredCards,
    isCaseRewriteTarget,
    isModuleRewriteTarget,
    draft,
    onEditCase,
    onSaveCase,
    pick,
    rewriteStatus,
    rewriteTargets,
    saveNodeText,
    saveDraft,
    startCreateCase,
    toggleAllLeaves,
    toggleCaseDetails,
    toggleModuleLeaves,
  ]);
  const matchingNodes = useMemo(() => {
    const matchingIds = new Set(cases.filter((item) => matchesCaseSearch(item, query)).map((item) => item.id));
    return graph.nodes.filter((node) => node.data.kind === "case" && matchingIds.has(node.data.caseId!));
  }, [cases, graph.nodes, query]);
  const matchIndex = matchingNodes.findIndex((node) => node.data.caseId === selectedCaseId);
  const selectAndReveal = useCallback((id: string, keyboard = false) => {
    onSelectCase(id, "navigation");
    setFocusRequest({ id, keyboard });
  }, [onSelectCase]);
  const moveSelection = (direction: number, keyboard: boolean) => {
    if (!matchingNodes.length) return;
    const index = matchIndex < 0 ? (direction > 0 ? 0 : matchingNodes.length - 1) :
      Math.max(0, Math.min(matchingNodes.length - 1, matchIndex + direction));
    selectAndReveal(matchingNodes[index].data.caseId!, keyboard);
  };
  const firstMatchId = matchingNodes[0]?.data.caseId;
  const lastSearch = useRef("");
  useEffect(() => {
    const key = JSON.stringify([query, firstMatchId]);
    if (lastSearch.current === key) return;
    const frame = window.requestAnimationFrame(() => {
      lastSearch.current = key;
      if (query.trim() && firstMatchId) selectAndReveal(firstMatchId);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [query, firstMatchId, selectAndReveal]);

  const graphNodesById = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes]);
  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<MindMapNode>(graph.nodes);
  const handleNodesChange = useCallback((changes: NodeChange<MindMapNode>[]) => {
    onNodesChange(changes);
    // Real text wrapping depends on fonts, word boundaries and platform. Reflow
    // from measured cards instead of treating character counts as final heights.
    const measured = changes.flatMap((change) => {
      if (change.type !== "dimensions" || change.dimensions?.width !== 420) return [];
      const node = graphNodesById.get(change.id);
      return node?.data.kind === "case" && node.data.leavesHidden
        ? [{ id: node.data.caseId!, title: node.data.title, height: change.dimensions.height }] : [];
    });
    if (!measured.length) return;
    setMeasuredCards((current) => {
      const changed = measured.filter((node) => current.get(node.id)?.title !== node.title ||
        current.get(node.id)?.height !== node.height);
      if (!changed.length) return current;
      const next = new Map(current);
      changed.forEach((node) => next.set(node.id, { title: node.title, height: node.height }));
      return next;
    });
  }, [graphNodesById, onNodesChange]);
  useEffect(() => {
    const id = focusNote.current;
    const node = flowNodes.find((item) => item.id === id);
    if (!id || !node) return;
    const frame = window.requestAnimationFrame(() => {
      // A new off-screen node may not be measured yet when virtualization is on.
      void flowRef.current?.setCenter(node.position.x + 140, node.position.y + 40, { zoom: 0.9, duration: 250 });
      focusNote.current = null;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [flowNodes]);
  const selectionRef = useRef(selectedCaseId);
  useLayoutEffect(() => { selectionRef.current = selectedCaseId; }, [selectedCaseId]);
  useEffect(() => {
    setFlowNodes((current) => {
      const currentById = new Map(current.map((node) => [node.id, node]));
      return graph.nodes.map((node) => {
        const previous = currentById.get(node.id);
        const position = draggedPositions.current.get(node.id) ?? node.position;
        const selected = node.data.kind === "case" && node.data.caseId === selectionRef.current;
        if (previous && previous.selected === selected &&
          previous.position.x === position.x && previous.position.y === position.y &&
          sameNodeData(previous.data, node.data)) {
          return previous;
        }
        return { ...node, selected, position, measured: previous?.measured ?? node.measured };
      });
    });
  }, [graph.nodes, setFlowNodes]);
  useEffect(() => {
    setFlowNodes((current) => {
      let changed = false;
      const next = current.map((node) => {
        const selected = node.data.kind === "case" && node.data.caseId === selectedCaseId;
        if (Boolean(node.selected) === selected) return node;
        changed = true;
        return { ...node, selected };
      });
      return changed ? next : current;
    });
  }, [selectedCaseId, setFlowNodes]);

  const selectedPosition = graphNodesById.get(`case-${selectedCaseId}`)?.position;
  const selectedX = selectedPosition?.x;
  const selectedY = selectedPosition?.y;
  const selectedMeasured = flowNodes.find((node) => node.id === `case-${selectedCaseId}`)?.measured;
  const selectedWidth = selectedMeasured?.width;
  const selectedHeight = selectedMeasured?.height;
  const previousLayout = useRef<{ id: string; x?: number; y?: number; width?: number; height?: number } | null>(null);
  useEffect(() => {
    const previous = previousLayout.current;
    previousLayout.current = { id: selectedCaseId, x: selectedX, y: selectedY, width: selectedWidth, height: selectedHeight };
    if (!previous || previous.id !== selectedCaseId || selectedX === undefined || selectedY === undefined || centerCollapsedGraph.current ||
      (previous.x === selectedX && previous.y === selectedY && previous.width === selectedWidth && previous.height === selectedHeight)) return;
    const frame = window.requestAnimationFrame(() => setFocusRequest({ id: selectedCaseId, keyboard: false }));
    return () => window.cancelAnimationFrame(frame);
  }, [selectedCaseId, selectedX, selectedY, selectedWidth, selectedHeight]);
  useEffect(() => {
    if (!focusRequest) return;
    const node = flowNodes.find((item) => item.data.kind === "case" && item.data.caseId === focusRequest.id);
    const flow = flowRef.current;
    if (!node || !flow) return;
    // Offscreen nodes are virtualized and have no measured bounds for fitView.
    // Center from layout coordinates so search and report links work at any size.
    const zoom = flow.getZoom();
    const centerX = node.position.x + (node.measured?.width ?? 420) / 2;
    const centerY = node.position.y + (node.measured?.height ?? 190) / 2;
    void flow.setViewport({
      x: canvasSize.width / 2 - centerX * zoom,
      y: canvasSize.height / 2 - centerY * zoom,
      zoom,
    }, { duration: 0 });
    if (focusRequest.keyboard) mapRef.current?.focus({ preventScroll: true });
    const frame = window.requestAnimationFrame(() => {
      const element = Array.from(mapRef.current?.querySelectorAll<HTMLElement>(".react-flow__node") ?? [])
        .find((item) => item.dataset.id === node.id);
      if (focusRequest.keyboard) element?.focus({ preventScroll: true });
      setFocusRequest(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canvasSize.height, canvasSize.width, focusRequest, flowNodes, flowReady]);

  useEffect(() => {
    if (!centerCollapsedGraph.current || (centerCollapsedGraph.current === "collapse" && flowNodes.some((node) => node.data.kind === "detail"))) return;
    let secondFrame = 0;
    const frame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const flow = flowRef.current;
        const map = mapRef.current;
        if (!flow || !map) return;
        const nodes = flow.getNodes();
        if (centerCollapsedGraph.current === "global") {
          const controlsHeight = map.querySelector(".case-map-controls")?.getBoundingClientRect().height ?? 44;
          void flow.fitView({ minZoom: 0.001, maxZoom: 1,
            padding: { top: "32px", left: "32px", right: "32px", bottom: `${controlsHeight + 36}px` } });
          centerCollapsedGraph.current = null;
          setMeasuringCollapse(false);
          return;
        }
        const bounds = flow.getNodesBounds(nodes);
        const firstCase = nodes.find((node) => node.data.kind === "case");
        // An oversized deep tree has no nodes in its top-left corner. Start at
        // the first case branch so collapsing never presents an empty canvas.
        const x = bounds.width + 64 > map.clientWidth && firstCase
          ? map.clientWidth - firstCase.position.x - (firstCase.measured?.width ?? 420) - 64
          : Math.max(32, (map.clientWidth - bounds.width) / 2) - bounds.x;
        void flow.setViewport({
          x,
          y: Math.max(24, (map.clientHeight - 80 - bounds.height) / 2) - bounds.y,
          zoom: 1,
        });
        centerCollapsedGraph.current = null;
        setMeasuringCollapse(false);
      });
    });
    return () => { window.cancelAnimationFrame(frame); window.cancelAnimationFrame(secondFrame); };
  }, [flowNodes, measuringCollapse]);

  // React Flow cannot exempt an individual editor from viewport culling.
  // While editing, keep its node plus the visible nodes, hiding other cards.
  // Hidden wrappers do not mount their card, textarea, or handle DOM.
  const renderedNodes = useMemo(() => {
    if (cases.length < 100 || !retainedEditors.size || measuringCollapse) return flowNodes;
    const { x, y, zoom } = editorViewport;
    const { width, height } = canvasSize;
    const margin = 200;
    return flowNodes.map((node) => {
      if (retainedEditors.has(node.id) || node.data.kind === "draft") return node;
      const left = node.position.x * zoom + x;
      const top = node.position.y * zoom + y;
      const right = left + (node.measured?.width ?? 420) * zoom;
      const bottom = top + (node.measured?.height ?? 300) * zoom;
      const visible = right >= -margin && bottom >= -margin && left <= width + margin && top <= height + margin;
      return visible ? node : { ...node, hidden: true };
    });
  }, [canvasSize, cases.length, editorViewport, flowNodes, measuringCollapse, retainedEditors]);
  const renderedEdges = useMemo(() => {
    if (renderedNodes === flowNodes) return graph.edges;
    const hiddenIds = new Set(renderedNodes.filter((node) => node.hidden).map((node) => node.id));
    return graph.edges.map((edge) => hiddenIds.has(edge.source) || hiddenIds.has(edge.target)
      ? { ...edge, hidden: true } : edge);
  }, [flowNodes, graph.edges, renderedNodes]);
  const trackEditorViewport = useCallback((_: unknown, viewport: Viewport) => {
    if (retainedEditors.size) setEditorViewport(viewport);
  }, [retainedEditors.size]);

  const handleNodeClick = useCallback((_: unknown, node: MindMapNode) => {
    if (node.data.caseId) {
      onSelectCase(node.data.caseId, "node");
      const selectedCase = cases.find(
        (item) => item.id === node.data.caseId,
      );
      onSelectTarget?.(
        { kind: "case", case_ids: [node.data.caseId] },
        selectedCase?.title ?? node.data.title,
      );
    } else if (node.data.kind === "module") {
      onSelectTarget?.(
        { kind: "module", module: node.data.module ?? "" },
        pick(`Module: ${node.data.title}`, `模块：${node.data.title}`),
      );
    }
  }, [cases, onSelectCase, onSelectTarget, pick]);
  const handleNodeDoubleClick = useCallback((_: unknown, node: MindMapNode) => {
    if (!node.data.caseId) return;
    const testCase = cases.find((item) => item.id === node.data.caseId);
    if (testCase) onEditCase(testCase);
  }, [cases, onEditCase]);

  return (
    <div
      ref={mapRef}
      tabIndex={0}
      onKeyDownCapture={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey ||
          event.metaKey || event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        const inSearch = target === searchRef.current;
        if (!inSearch && (target?.isContentEditable || target?.closest(
          'input, textarea, select, [role="combobox"], [role="listbox"], [role="menu"], [role="slider"]',
        ))) return;
        if (document.querySelector('[aria-modal="true"], dialog[open], [role="menu"]')) return;
        if (!matchingNodes.length) return;
        event.preventDefault();
        event.stopPropagation();
        moveSelection(event.key === "ArrowDown" ? 1 : -1, !inSearch);
      }}
      className={[
        "case-mind-map",
        isFullscreen ? "is-fullscreen" : "",
        rewriteStatus === "running" ? "is-ai-rewriting" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={pick(`${collection.name} test case mind map`, `${collection.name} 用例脑图`)}
    >
      <div className="case-map-search">
        <label>
          <Search size={16} />
          <input ref={searchRef} value={query}
            aria-label={pick("Search test cases", "搜索用例资产")}
            placeholder={pick("Search cases · ↑ ↓ to navigate", "搜索用例 · ↑ ↓ 切换")}
            onChange={(event) => {
              setLocalQuery(event.target.value);
              onSearchQueryChange?.(event.target.value);
            }} />
        </label>
        <span role="status">{matchingNodes.length ? `${matchIndex + 1} / ${matchingNodes.length}` : pick("No matching cases", "无匹配用例")}</span>
        <button type="button" aria-label={pick("Previous case", "上一条用例")}
          disabled={!matchingNodes.length || matchIndex === 0} onClick={() => moveSelection(-1, false)}><ArrowUp size={16} /></button>
        <button type="button" aria-label={pick("Next case", "下一条用例")}
          disabled={!matchingNodes.length || matchIndex === matchingNodes.length - 1} onClick={() => moveSelection(1, false)}><ArrowDown size={16} /></button>
      </div>
      {notesError && <div className="case-map-notes-error" role="alert">{pick("Text nodes could not be loaded: ", "文本节点加载失败：")}{notesError}</div>}
      <RetainMapEditors.Provider value={retainEditors}>
      <ReactFlow
        onInit={(instance) => {
          flowRef.current = instance;
          setFlowReady(true);
          if (selectedCaseId && graphNodesById.has(`case-${selectedCaseId}`)) {
            setFocusRequest((current) => current ?? { id: selectedCaseId, keyboard: false });
          }
        }}
        nodes={renderedNodes}
        onMove={trackEditorViewport}
        onNodesChange={handleNodesChange}
        onNodeDragStop={(_, node) => {
          draggedPositions.current.set(node.id, node.position);
        }}
        edges={renderedEdges}
        nodeTypes={nodeTypes}
        onlyRenderVisibleElements={cases.length >= 100 && retainedEditors.size === 0 && !measuringCollapse}
        defaultViewport={graph.viewport}
        minZoom={0.001}
        maxZoom={1.8}
        nodesConnectable={false}
        nodesDraggable
        zoomOnScroll={false}
        zoomOnPinch
        panOnScroll
        panOnDrag
        proOptions={{ hideAttribution: true }}
        onNodeClick={handleNodeClick}
        onNodeDoubleClick={handleNodeDoubleClick}
      >
        <Background color="#cfdaea" gap={22} size={1} />
        <MapControls
          ready={flowReady && !focusRequest}
          largeMap={cases.length >= 100}
          onGlobalView={showGlobalView}
          onCollapseAll={collapseAllCases}
          onExpandAll={() => setHiddenCaseDetails(new Set())}
        />
        <FullscreenControl
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
        />
      </ReactFlow>
      </RetainMapEditors.Provider>
    </div>
  );
}
