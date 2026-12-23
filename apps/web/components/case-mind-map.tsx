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
import { FullscreenControl, MindMapControls } from "@/components/mind-map-controls";
import { CaseAutomationIcon } from "@/components/case-automation";
import { caseAutomationStatus } from "@/lib/case-automation";
import { isModuleWithin, moduleAncestors, modulePath } from "@/lib/case-module-tree";
import { caseMapBranches, type caseMapHints } from "@/lib/case-map-branches";
import styles from "./case-map-branch.module.css";
import { caseContentRows } from "@/lib/case-content";
import { splitCaseTitle } from "@/lib/case-display";
import { matchesCaseSearch } from "@/lib/case-search";
import { useI18n } from "@/lib/i18n";
import {
  ReactFlowProvider,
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
  Pencil,
  PlusCircle,
  Sparkles,
} from "lucide-react";
import {
  type CSSProperties,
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
  kind: "collection" | "module" | "group" | "case" | "detail" | "draft" | "text";
  detailKind?: "setup" | "procedure" | "validation";
  groupDepth?: number;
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
  onPreviewCase?: (id: string) => void;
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
  if (data.kind === "group") {
    return <article className={`case-map-node--group ${styles.branch}`} data-depth={data.groupDepth}
      title={pick("Display group · Does not change modules", "展示分组 · 不影响实际模块")}>
      <Handle type="target" position={Position.Left} />
      <strong>{data.title}</strong>
      <span>{data.eyebrow}</span>
      <Handle type="source" position={Position.Right} />
    </article>;
  }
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

  const title = data.kind === "case" ? splitCaseTitle(data.title) : { code: "", text: data.title };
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
      {data.kind === "case" && data.leavesHidden && data.priority && (
        <span className="case-map-priority" data-priority={data.priority}>{data.priority}</span>
      )}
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
            {data.onPreviewCase && (
              <button type="button" className="nodrag"
                aria-label={pick(`Open the full editor for ${data.title}`, `打开${data.title}的完整编辑器`)}
                title={pick("Open full editor", "打开完整编辑器")}
                onClick={(event) => { event.stopPropagation(); data.onEditCase(data.caseId!); }}>
                <Pencil size={14} />
              </button>
            )}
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
          <textarea aria-label={pick("Preconditions", "前置条件")} placeholder={pick("Setup (optional), one item per line", "前置条件（选填），每行一条")} value={draftSetup} onChange={(event) => setDraftSetup(event.target.value)} rows={2} />
          <textarea aria-label={pick("Steps", "操作步骤")} placeholder={pick("Procedure, one step per line", "操作步骤，每行一条")} value={draftProcedure} onChange={(event) => setDraftProcedure(event.target.value)} rows={2} />
          <textarea aria-label={pick("Expected results", "预期结果")} placeholder={pick("Checkpoints, one per line", "用例校验点，每行一条")} value={draftValidation} onChange={(event) => setDraftValidation(event.target.value)} rows={2} />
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
          aria-label={data.onPreviewCase
            ? pick(`View details for ${data.title}`, `查看${data.title}详情`)
            : pick(`Open the full editor for ${data.title}`, `打开${data.title}的完整编辑器`)}
          title={data.onPreviewCase ? pick("View details", "查看详情") : pick("Open full editor", "打开完整编辑器")}
          onClick={(event) => {
            event.stopPropagation();
            (data.onPreviewCase ?? data.onEditCase)(data.caseId!);
          }}
        >
          {title.code && <span className="case-title-code">{title.code} </span>}{title.text || pick("Not specified", "未填写")}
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
// Keep geometry and CSS widths together, including virtualized/offscreen nodes.
const groupWidth = 152;
const groupSpacing = groupWidth + 36;
const moduleWidth = 164;
const moduleSpacing = moduleWidth + 44;
const moduleX = (depth: number) => 290 + (depth - 1) * 250;
const moduleNodeId = (name: string) => `module-${encodeURIComponent(name)}`;
type CardSize = { width: number; height: number };
const sizeKey = (node: MindMapNode) =>
  node.data.kind === "case" && node.data.leavesHidden ? `collapsed:${node.id}` : node.id;

// Virtualized nodes need bounds before the browser can measure them. Estimate
// only until a card of this width has been rendered, preserving explicit lines.
function estimateHeight(data: MindMapNodeData, width: number) {
  const lines = (text: string, units: number) => text.split("\n").reduce((count, line) => {
    const length = [...line].reduce((sum, char) => sum + (char.charCodeAt(0) > 255 ? 2 : 1), 0);
    return count + Math.max(1, Math.ceil(length / units));
  }, 0);
  if (data.kind === "collection" || data.kind === "module") return 68 + 22 * lines(data.title, 21);
  if (data.kind === "group") return 20 + 18 * lines(data.title, 17);
  if (data.kind === "detail") return 56 + 18 * lines(data.title, 46);
  if (data.kind === "draft") return 420;
  if (data.kind === "case" && data.leavesHidden) {
    return 12 + 21 * lines(data.title, (width - (data.automation ? 144 : 120)) / 7.5);
  }
  return 98 + 18 * lines(data.title, 32) + (data.description ? 16 + 18 * lines(data.description, 34) : 0);
}

// Lay out each subtree as a single block. A tall shared parent reserves space
// once, and a tall case or its details can independently determine the row.
function layoutCaseTree(nodes: MindMapNode[], edges: Edge[], seedDimensions: (node: MindMapNode) => number) {
  type Row = {
    node: MindMapNode;
    cardHeight: number;
    height: number;
    children: Row[];
    childSpan: number;
    gap: number;
  };
  const rows: Row[] = nodes.map(node => {
    const cardHeight = seedDimensions(node);
    return { node, cardHeight, height: cardHeight, children: [], childSpan: 0, gap: node.data.kind === "case" ? 10 : 12 };
  });
  const byId = new Map(rows.map(row => [row.node.id, row]));
  for (const edge of edges) byId.get(edge.source)!.children.push(byId.get(edge.target)!);

  // The graph is built parent first. Compute spans bottom-up, then place the
  // cards top-down, centering the shorter side of each branch.
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row.children.length) continue;
    // A module's own cases come before its submodules, as in keyboard navigation.
    if (row.node.data.kind === "module") {
      row.children.sort((a, b) => Number(a.node.data.kind === "module") - Number(b.node.data.kind === "module"));
    }
    row.childSpan = row.children.reduce((sum, child) => sum + child.height, 0)
      + (row.children.length - 1) * row.gap;
    row.height = Math.max(row.height, row.childSpan);
  }
  const top = 40;
  rows[0].node.position.y = top;
  for (const row of rows) {
    let childY = row.node.position.y + (row.height - row.childSpan) / 2;
    row.node.position.y += (row.height - row.cardHeight) / 2;
    for (const child of row.children) {
      child.node.position.y = childY;
      childY += child.height + row.gap;
    }
  }
  return top + rows[0].height;
}

const selectZoomPercent = (state: ReactFlowState) => {
  const percent = state.transform[2] * 100;
  return percent < 1 ? "<1" : Math.round(percent);
};

function sameNodeData(left: MindMapNodeData, right: MindMapNodeData): boolean {
  return left.kind === right.kind &&
    left.detailKind === right.detailKind &&
    left.groupDepth === right.groupDepth &&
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

function MapControls({ onReset, largeMap, ...actions }: {
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onGlobalView: () => void;
  onReset?: () => void;
  onToggleModules?: () => void;
  modulesOnly: boolean;
  lockModules: boolean;
  largeMap: boolean;
}) {
  const { fitView, zoomIn, zoomOut, zoomTo } = useReactFlow();
  const percent = useStore(selectZoomPercent);
  // Avoid mounting hundreds of cards across intermediate zoom frames.
  const duration = largeMap || typeof window === "undefined" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 160;
  return <MindMapControls {...actions} percent={percent}
    onZoomOut={() => void zoomOut({ duration })}
    onZoomIn={() => void zoomIn({ duration })}
    onFit={() => void fitView({ includeHiddenNodes: true, minZoom: 0.35, padding: 0.18, duration })}
    onReset={onReset ?? (() => void zoomTo(1, { duration }))} />;
}

type CaseMindMapProps = {
  collection: CaseCollectionDto;
  cases: TestCaseDto[];
  selectedCaseId: string;
  moduleAliases?: Record<string, string>;
  caseHints?: ReturnType<typeof caseMapHints>;
  focusVersion?: number;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onSelectCase: (caseId: string, source: "navigation" | "node" | "preview") => void;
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
  caseHints,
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
  const viewportRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<ReactFlowInstance<MindMapNode, Edge> | null>(null);
  const [flowReady, setFlowReady] = useState(false);
  const [localQuery, setLocalQuery] = useState("");
  const query = searchQuery ?? localQuery;
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusRequest, setFocusRequest] = useState<{ id: string; keyboard: boolean; reset?: boolean } | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [modulesOnly, setModulesOnly] = useState(false);
  const previousViewport = useRef<Viewport | null>(null);
  const [retainedEditors, setRetainedEditors] = useState<Set<string>>(() => new Set());
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  // At reading scale, show the full tree if it fits, otherwise reveal the current branch.
  const centerCollapsedGraph = useRef<"initial" | "collapse" | "global" | null>(
    caseHints && !focusVersion && !query.trim() && cases.length > 0 && cases.length < 100 ? "initial" : null,
  );
  useEffect(() => {
    if (centerCollapsedGraph.current === "initial") {
      if (!focusVersion) return;
      centerCollapsedGraph.current = null;
    }
    if (!selectedCaseId || canvasSize.width <= 0 || canvasSize.height <= 0) return;
    const frame = window.requestAnimationFrame(() => {
      setFocusRequest({ id: selectedCaseId, keyboard: false });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedCaseId, focusVersion, canvasSize.width, canvasSize.height]);
  useEffect(() => {
    const map = viewportRef.current;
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
  // Newly loaded or appended cases start in the same compact view as initial cases.
  const [expandedCaseDetails, setExpandedCaseDetails] = useState<Set<string>>(() => new Set());
  const draggedPositions = useRef(new Map<string, { x: number; y: number }>());
  const [measuringCollapse, setMeasuringCollapse] = useState(false);
  const [measuredCards, setMeasuredCards] = useState<Map<string, CardSize>>(() => new Map());
  const collapseAllCases = useCallback(() => {
    draggedPositions.current.clear();
    centerCollapsedGraph.current = "collapse";
    setMeasuringCollapse(true);
    setExpandedCaseDetails(new Set());
  }, []);
  const showGlobalView = useCallback(() => {
    centerCollapsedGraph.current = "global";
    setMeasuringCollapse(true);
  }, []);
  const toggleOverview = () => {
    setFocusRequest(null);
    if (modulesOnly) {
      centerCollapsedGraph.current = null;
      setMeasuringCollapse(false);
      const viewport = previousViewport.current;
      if (viewport) void flowRef.current?.setViewport(viewport);
    } else {
      previousViewport.current = flowRef.current?.getViewport() ?? null;
      showGlobalView();
    }
    setModulesOnly(!modulesOnly);
  };
  const groupedCases = useMemo(() => {
    const grouped = new Map<string, TestCaseDto[]>();
    for (const testCase of cases) {
      const original = modulePath(testCase.module);
      const alias = moduleAliases?.[original];
      const name = (typeof alias === "string" ? modulePath(alias) : original) || "未分类";
      const group = grouped.get(name);
      if (group) group.push(testCase);
      else grouped.set(name, [testCase]);
    }
    return grouped;
  }, [cases, moduleAliases]);
  const hiddenLeafModules = useMemo(() => new Set(
    [...groupedCases].filter(([, items]) => items.every((item) => !expandedCaseDetails.has(item.id)))
      .map(([name]) => name),
  ), [groupedCases, expandedCaseDetails]);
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
    setExpandedCaseDetails((current) => {
      const next = new Set(current);
      const descendants = [...groupedCases].flatMap(([name, items]) => isModuleWithin(name, moduleName) ? items : []);
      const allHidden = descendants.every((item) => !next.has(item.id));
      descendants.forEach((item) => { if (allHidden) next.add(item.id); else next.delete(item.id); });
      return next;
    });
  }, [groupedCases]);

  const toggleCaseDetails = useCallback((caseId: string) => {
    onSelectCase(caseId, "navigation");
    setExpandedCaseDetails((current) => {
      const next = new Set(current);
      if (next.has(caseId)) next.delete(caseId);
      else next.add(caseId);
      return next;
    });
  }, [onSelectCase]);

  const toggleAllLeaves = useCallback(() => {
    setExpandedCaseDetails((current) => {
      const currentlyAllHidden = cases.every((item) => !current.has(item.id));
      return currentlyAllHidden ? new Set(cases.map((item) => item.id)) : new Set();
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

  const displayBranches = useMemo(() => {
    const entries = [...groupedCases.entries()].sort(([left], [right]) => left.localeCompare(right));
    return entries.map(([name, rows]) => {
      const x = moduleX(moduleAncestors(name).length) + moduleSpacing;
      const { branches, leaves } = caseMapBranches(name, rows, caseHints, pick);
      return { name, x, branches, leaves };
    });
  }, [caseHints, groupedCases, pick]);

  const maxGroups = displayBranches.reduce((max, item) =>
    item.branches.reduce((depth, branch) => Math.max(depth, branch.depth), max), 0);
  // Reserve a complete module → groups → title path on laptop screens.
  const available = canvasSize.width - moduleSpacing - groupSpacing * maxGroups - 58;
  const compactWidth = canvasSize.width
    ? Math.round(Math.min(360, available >= 286 ? available : Math.max(240, canvasSize.width - 76))) : 360;
  const graph = useMemo(() => {
    const nodes: MindMapNode[] = [];
    const edges: Edge[] = [];
    const searchLabels = new Map<string, string[]>();
    const caseX = displayBranches.reduce((left, { x, branches }) =>
      branches.reduce((edge, branch) => Math.max(edge, x + branch.depth * groupSpacing), Math.max(left, x)), moduleX(1) + moduleSpacing);
    const seedDimensions = (node: MindMapNode) => {
      const width = node.data.kind === "collection" ? 190 : node.data.kind === "module" ? moduleWidth
        : node.data.kind === "group" ? groupWidth
        : node.data.kind === "detail" || node.data.kind === "draft" ? 340
        : node.data.kind === "case" && node.data.leavesHidden ? compactWidth : 260;
      const measured = measuredCards.get(sizeKey(node));
      const height = measured?.width === width ? measured.height : estimateHeight(node.data, width);
      node.measured = { width, height };
      node.handles = [
        { type: "target", position: Position.Left, x: 0, y: height / 2 },
        { type: "source", position: Position.Right, x: width, y: height / 2 },
      ];
      return height;
    };

    nodes.push({
      id: "collection-root",
      type: "casePilotNode",
      position: { x: 40, y: 0 },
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

    if (!displayBranches.length && !notes.some((note) => note.kind === "module")) {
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

    const branches = new Map<string, { count: number; leaves: string[] }>();
    displayBranches.forEach(({ name: moduleName, leaves }) => {
      moduleAncestors(moduleName).forEach((path) => {
        const branch = branches.get(path) ?? { count: 0, leaves: [] };
        branch.count += leaves.length;
        branch.leaves.push(moduleName);
        branches.set(path, branch);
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
        position: { x: moduleX(path.length), y: 0 },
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

    displayBranches.forEach(({ name, x, branches: groups, leaves }) => {
      const moduleId = moduleNodeId(name);
      for (const group of groups) {
        nodes.push({
          id: group.id,
          type: "casePilotNode",
          selectable: false,
          position: { x: x + (group.depth - 1) * groupSpacing, y: 0 },
          data: {
            kind: "group", groupDepth: group.depth, title: group.title,
            eyebrow: String(group.count), onEditCase: () => undefined,
          },
        });
        edges.push(createEdge(`branch-${group.id}`, group.parent ?? moduleId, group.id));
      }

      leaves.forEach(({ row: testCase, parent, labels }) => {
        const hint = caseHints?.get(testCase.id);
        searchLabels.set(testCase.id, [...labels, hint?.feature ?? "", hint?.point ?? ""]);
        const nodeId = `case-${testCase.id}`;
        const detailsHidden = !expandedCaseDetails.has(testCase.id);
        const caseTargeted = isCaseRewriteTarget(testCase);
        const directCaseTargeted = rewriteTargets.some(
          (target) =>
            target.kind === "case" && target.case_ids?.includes(testCase.id),
        );
        nodes.push({
          id: nodeId,
          type: "casePilotNode",
          position: { x: caseX, y: 0 },
          data: {
            kind: "case",
            title: testCase.title,
            description: testCase.description,
            eyebrow: caseHints?.has(testCase.id) && /^codex-/i.test(testCase.case_key)
              ? pick(`Draft · V${testCase.revision_number}`, `草案 · V${testCase.revision_number}`)
              : `${testCase.case_key} · V${testCase.revision_number}`,
            onPreviewCase: onSaveCase ? undefined : id => onSelectCase(id, "preview"),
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
        edges.push(createEdge(`${moduleId}-${nodeId}`, parent ?? moduleId, nodeId));

        if (detailsHidden) {
          return;
        }

        const detailItems = [
          {
            kind: "setup" as const,
            label: pick("Preconditions", "前置条件"),
            text: testCase.preconditions.length
              ? testCase.preconditions.map((item, index) => `${index + 1}. ${item}`).join("\n")
              : "",
          },
          {
            kind: "procedure" as const,
            label: pick("Steps", "操作步骤"),
            text: testCase.steps.filter(step => step.action.trim()).map((step, index) => `${index + 1}. ${step.action}`).join("\n"),
          },
          {
            kind: "validation" as const,
            label: pick("Expected results", "预期结果"),
            text: testCase.steps.filter(step => step.expected.trim()).map((step, index) => `${index + 1}. ${step.expected}`).join("\n"),
          },
        ];
        const editCase = (caseId: string) => {
          const current = cases.find((item) => item.id === caseId);
          if (current) onEditCase(current);
        };
        detailItems.forEach(({ kind, label, text }) => {
          const detailId = `${nodeId}-${kind}`;
          nodes.push({
            id: detailId,
            type: "casePilotNode",
            position: { x: caseX + 330, y: 0 },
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
        });
      });
    });

    let nextY = layoutCaseTree(nodes, edges, seedDimensions);
    const rootY = nodes[0].position.y;

    if (draft) {
      const parent = nodes.find((node) => node.id === draft.parentId);
      const draftId = "new-case-draft";
      const draftNode: MindMapNode = {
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
      };
      nodes.push(draftNode);
      edges.push(createEdge(`draft-${draft.parentId}`, draft.parentId, draftId));
      nextY = draftNode.position.y + seedDimensions(draftNode);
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
      const noteNode: MindMapNode = {
        id: note.id, type: "casePilotNode",
        position: { x: parent.position.x + 330, y: nextY + 24 },
        data: {
          kind: note.kind === "module" ? "module" : "text", title: note.text, eyebrow: note.kind === "module" ? pick("No test cases", "暂无用例") : pick("Text", "文本"), module: note.module,
          onCreateCase: startCreateCase, onEditCase: () => undefined,
        },
      };
      nodes.push(noteNode);
      edges.push(createEdge(`${parentId}-${note.id}`, parentId, note.id));
      nextY = noteNode.position.y + seedDimensions(noteNode);
    }
    nodes.forEach((node) => {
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
      if (!notesReady || node.data.kind === "detail" || node.data.kind === "draft" || node.data.kind === "group") return;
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
      searchLabels,
      viewport: {
        x: 42,
        y: Math.min(180, 210 - rootY),
        zoom: 1,
      },
    };
  }, [
    cases,
    caseHints,
    displayBranches,
    groupedCases,
    notes,
    notesReady,
    saveNotes,
    collection.name,
    allLeavesHidden,
    hiddenLeafModules,
    expandedCaseDetails,
    compactWidth,
    measuredCards,
    isCaseRewriteTarget,
    isModuleRewriteTarget,
    draft,
    onEditCase,
    onSelectCase,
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
    const matchingIds = new Set(cases.filter((item) => matchesCaseSearch(item, query, graph.searchLabels.get(item.id))).map((item) => item.id));
    return graph.nodes.filter((node) => node.data.kind === "case" && matchingIds.has(node.data.caseId!));
  }, [cases, graph.nodes, graph.searchLabels, query]);
  const matchIndex = matchingNodes.findIndex((node) => node.data.caseId === selectedCaseId);
  const selectAndReveal = useCallback((id: string, keyboard = false) => {
    setModulesOnly(false);
    centerCollapsedGraph.current = null;
    setMeasuringCollapse(false);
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
      if (change.type !== "dimensions" || !change.dimensions?.height) return [];
      const node = graphNodesById.get(change.id);
      if (!node || (node.measured?.width === change.dimensions.width &&
        node.measured.height === change.dimensions.height)) return [];
      return [{ key: sizeKey(node), size: change.dimensions }];
    });
    if (!measured.length) return;
    setMeasuredCards((current) => {
      const changed = measured.filter(({ key, size }) => current.get(key)?.width !== size.width ||
        current.get(key)?.height !== size.height);
      if (!changed.length) return current;
      const next = new Map(current);
      changed.forEach(({ key, size }) => next.set(key, size));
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
    if (!focusRequest || modulesOnly) return;
    const node = flowNodes.find((item) => item.data.kind === "case" && item.data.caseId === focusRequest.id);
    const flow = flowRef.current;
    if (!node || !flow) return;
    // Offscreen nodes are virtualized and have no measured bounds for fitView.
    // Center from layout coordinates so search and report links work at any size.
    const zoom = focusRequest.reset ? 1 : Math.max(1, flow.getZoom());
    const width = node.measured?.width ?? 360;
    const centerX = node.position.x + width / 2;
    // Keep the parent branch in view, or leave room for the expanded steps.
    const freeWidth = (canvasSize.width - width * zoom) / 2;
    const offset = Math.max(0, freeWidth - 42);
    let left = Infinity;
    let start = Infinity;
    let end = -Infinity;
    for (const item of flowNodes) {
      left = Math.min(left, item.position.x);
      start = Math.min(start, item.position.y * zoom);
      end = Math.max(end, (item.position.y + (item.measured?.height ?? 0)) * zoom);
    }
    const branchWidth = (node.position.x - left + width) * zoom;
    const collapsedX = branchWidth + 72 <= canvasSize.width
      ? (canvasSize.width - branchWidth) / 2 - left * zoom
      : canvasSize.width / 2 - centerX * zoom + offset;
    const centerY = node.position.y + (node.measured?.height ?? 190) / 2;
    const centeredY = canvasSize.height / 2 - centerY * zoom;
    void flow.setViewport({
      x: node.data.leavesHidden ? collapsedX : canvasSize.width / 2 - centerX * zoom - Math.min(offset, 180),
      y: end - start <= canvasSize.height - 32
        ? (canvasSize.height - start - end) / 2
        : Math.min(16 - start, Math.max(canvasSize.height - 16 - end, centeredY)),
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
  }, [canvasSize.height, canvasSize.width, focusRequest, flowNodes, flowReady, modulesOnly]);

  useEffect(() => {
    if (!flowReady || !canvasSize.width || !canvasSize.height || !centerCollapsedGraph.current) return;
    if (centerCollapsedGraph.current === "collapse" && flowNodes.some((node) => node.data.kind === "detail")) return;
    if (centerCollapsedGraph.current === "initial" && !allLeavesHidden) {
      centerCollapsedGraph.current = null;
      return;
    }
    let secondFrame = 0;
    const frame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const flow = flowRef.current;
        const map = viewportRef.current;
        if (!flow || !map || !centerCollapsedGraph.current) return;
        const nodes = flow.getNodes();
        const bounds = flow.getNodesBounds(nodes);
        const firstCase = nodes.find((node) => node.data.kind === "case");
        const top = 16;
        const bottom = 28;
        if (centerCollapsedGraph.current !== "collapse") {
          const zoom = Math.min(1, (map.clientWidth - 64) / bounds.width, (map.clientHeight - top - bottom) / bounds.height);
          // Keep large trees readable on entry. Only Global view explicitly
          // requests fitting a whole tree at a very small scale.
          if (centerCollapsedGraph.current === "global" || zoom >= 1) {
            void flow.fitView({ minZoom: 0.001, maxZoom: 1,
              padding: { top: `${top}px`, left: "32px", right: "32px", bottom: `${bottom}px` } });
          } else if (nodes.some(node => node.data.kind === "case" && node.data.caseId === selectedCaseId)) {
            setFocusRequest({ id: selectedCaseId, keyboard: false });
          } else if (firstCase) {
            void flow.setViewport({
              x: map.clientWidth - 42 - firstCase.position.x - (firstCase.measured?.width ?? 360),
              y: top - firstCase.position.y,
              zoom: 1,
            });
          }
          centerCollapsedGraph.current = null;
          setMeasuringCollapse(false);
          return;
        }
        // An oversized deep tree has no nodes in its top-left corner. Start at
        // the first case branch so collapsing never presents an empty canvas.
        const x = bounds.width + 64 > map.clientWidth && firstCase
          ? map.clientWidth - firstCase.position.x - (firstCase.measured?.width ?? 420) - 64
          : Math.max(32, (map.clientWidth - bounds.width) / 2) - bounds.x;
        void flow.setViewport({
          x,
          y: Math.max(16, (map.clientHeight - bounds.height) / 2) - bounds.y,
          zoom: 1,
        });
        centerCollapsedGraph.current = null;
        setMeasuringCollapse(false);
      });
    });
    return () => { window.cancelAnimationFrame(frame); window.cancelAnimationFrame(secondFrame); };
  }, [allLeavesHidden, canvasSize, flowNodes, flowReady, measuringCollapse, selectedCaseId]);

  // Lay out a separate, read-only projection. Keep the original nodes, cases,
  // expanded detail IDs, dragged positions and viewport intact for restoration.
  const overview = useMemo(() => {
    if (!modulesOnly) return null;
    const nodes = graph.nodes.filter(node => ["collection", "module", "group"].includes(node.data.kind))
      .map(node => ({ ...node, position: { ...node.position }, draggable: false,
        data: { ...node.data, onToggleLeaves: undefined, onCreateCase: undefined, onCreateText: undefined } }));
    const ids = new Set(nodes.map(node => node.id));
    const edges = graph.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target));
    layoutCaseTree(nodes, edges, node => node.measured?.height ?? 60);
    return { nodes, edges };
  }, [modulesOnly, graph]);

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
    const incoming = new Map(graph.edges.map(edge => [edge.target, edge]));
    const path = new Set<Edge>();
    let edge = incoming.get(`case-${selectedCaseId}`);
    while (edge && !path.has(edge)) {
      path.add(edge);
      edge = incoming.get(edge.source);
    }
    const hiddenIds = renderedNodes === flowNodes ? null
      : new Set(renderedNodes.filter(node => node.hidden).map(node => node.id));
    return graph.edges.map(edge => {
      if (hiddenIds?.has(edge.source) || hiddenIds?.has(edge.target)) return { ...edge, hidden: true };
      return path.has(edge) ? { ...edge, style: { stroke: "var(--cp-blue)", strokeWidth: 2 } } : edge;
    });
  }, [flowNodes, graph.edges, renderedNodes, selectedCaseId]);
  const trackEditorViewport = useCallback((_: unknown, viewport: Viewport) => {
    if (retainedEditors.size) setEditorViewport(viewport);
  }, [retainedEditors.size]);

  const handleNodeClick = useCallback((_: unknown, node: MindMapNode) => {
    if (modulesOnly) return;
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
  }, [cases, modulesOnly, onSelectCase, onSelectTarget, pick]);
  const handleNodeDoubleClick = useCallback((_: unknown, node: MindMapNode) => {
    if (!node.data.caseId) return;
    const testCase = cases.find((item) => item.id === node.data.caseId);
    if (testCase) onEditCase(testCase);
  }, [cases, onEditCase]);

  return (
    <div
      ref={mapRef}
      style={{
        "--map-module": moduleWidth + "px",
        "--map-group": groupWidth + "px",
        "--map-case": compactWidth + "px",
      } as CSSProperties}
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
      <ReactFlowProvider>
        <div className="case-map-toolbar">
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
          <FullscreenControl isFullscreen={isFullscreen} onToggleFullscreen={toggleFullscreen} />
        </div>
        {notesError && <div className="case-map-notes-error" role="alert">{pick("Text nodes could not be loaded: ", "文本节点加载失败：")}{notesError}</div>}
        <div className="case-map-viewport" ref={viewportRef}>
          <RetainMapEditors.Provider value={retainEditors}>
            <ReactFlow
              onInit={(instance) => {
                flowRef.current = instance;
                setFlowReady(true);
                if (!centerCollapsedGraph.current && selectedCaseId && graphNodesById.has(`case-${selectedCaseId}`)) {
                  setFocusRequest((current) => current ?? { id: selectedCaseId, keyboard: false });
                }
              }}
              nodes={overview?.nodes ?? renderedNodes}
              onMove={trackEditorViewport}
              onNodesChange={modulesOnly ? undefined : handleNodesChange}
              onNodeDragStop={(_, node) => {
                draggedPositions.current.set(node.id, node.position);
              }}
              edges={overview?.edges ?? renderedEdges}
              nodeTypes={nodeTypes}
              onlyRenderVisibleElements={!modulesOnly && cases.length >= 100 && retainedEditors.size === 0 && !measuringCollapse}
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
            />
          </RetainMapEditors.Provider>
        </div>
        {flowReady && <MapControls
          modulesOnly={modulesOnly}
          onToggleModules={cases.length ? toggleOverview : undefined}
          lockModules={!!draft || retainedEditors.size > 0}
          largeMap={cases.length >= 100}
          onGlobalView={showGlobalView}
          onReset={!modulesOnly && selectedCaseId ? () => setFocusRequest({ id: selectedCaseId, keyboard: false, reset: true }) : undefined}
          onCollapseAll={() => { setModulesOnly(false); collapseAllCases(); }}
          onExpandAll={() => {
            if (modulesOnly) toggleOverview();
            setExpandedCaseDetails(new Set(cases.map(item => item.id)));
          }}
        />}
      </ReactFlowProvider>
    </div>
  );
}
