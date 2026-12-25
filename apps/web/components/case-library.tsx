"use client";

import { ExcelExportButton } from "@/components/excel-export-button";
import { extensions } from "@/extensions/installed";
import { createCaseWorkbook, downloadExcel, resolveExportCases } from "@/lib/excel-export";
import { accountLabel, listTestCases } from "@/lib/casepilot-api";
import { CaseMindMap } from "@/components/case-mind-map";
import type { PlaylistSeed } from "@/components/playlist-picker";
import {
  CollectionStatusBadge,
} from "@/components/collection-status-badge";
import type {
  CaseCollectionDto,
  TestCaseDto,
  TestCaseInput,
} from "@/lib/casepilot-api";
import { CaseDrawerControls, ReviewCaseContent } from "@/components/case-review-drawer";
import { CaseIdentifier } from "@/components/case-automation";
import { CaseFilterBar } from "@/components/case-filter-bar";
import { emptyCaseFilters, matchesCaseFilters, type CaseFilters } from "@/lib/case-filters";
import type { QuickScope } from "@/lib/quick-chat";
import { adjacentIndex, useCaseNavigation } from "@/lib/use-case-navigation";
import { matchesCaseSearch, matchesCollectionSearch } from "@/lib/case-search";
import { useI18n } from "@/lib/i18n";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Edit3,
  FolderPlus,
  GitFork,
  List,
  Maximize2,
  Minimize2,
  Plus,
  Play,
  Search,
  Sparkles,
  Tags,
  Trash2,
  Upload,
} from "lucide-react";
import { type CSSProperties, type RefObject, useEffect, useMemo, useRef, useState } from "react";

const CASES_PER_PAGE = 20;

export type CaseQuickFilters = {
  collectionId: string;
  query: string;
  filters: CaseFilters;
  collectionQuery: string;
  viewMode: "list" | "mind-map";
  currentPage: number;
};

type CaseLibraryProps = {
  collections: CaseCollectionDto[];
  selectedCollection: CaseCollectionDto | null;
  cases: TestCaseDto[];
  selectedCase: TestCaseDto | null;
  initialCaseId?: string;
  initialSearch?: string;
  onQuickScope?: (scope: Partial<QuickScope> | undefined) => void;
  quickFiltersRef?: RefObject<CaseQuickFilters | undefined>;
  initialQuickFilters?: CaseQuickFilters;
  loading: boolean;
  importingCollectionId?: string;
  onSelectCollection: (collectionId: string) => void;
  onCreateCollection: () => void;
  onImportExcel: (onImported: () => void) => void;
  onEditCollection: () => void;
  onDeleteCollection: () => void;
  onCreateCase: (module?: string) => void;
  onCreateCaseInline: (input: TestCaseInput) => Promise<void>;
  onOpenWorkbench: () => void;
  onStartExecution: (seed?: PlaylistSeed) => void;
  onSelectCase: (caseId: string) => void;
  onEditCase: (testCase: TestCaseDto) => void;
  onSaveCase: (testCase: TestCaseDto, input: TestCaseInput) => Promise<void>;
  onDeleteCase: (testCase: TestCaseDto) => void;
};

export function CaseLibrary({
  collections,
  selectedCollection,
  cases,
  selectedCase,
  initialCaseId,
  initialSearch,
  onQuickScope,
  quickFiltersRef,
  initialQuickFilters,
  loading,
  importingCollectionId,
  onSelectCollection,
  onCreateCollection,
  onImportExcel,
  onEditCollection,
  onDeleteCollection,
  onCreateCase,
  onCreateCaseInline,
  onOpenWorkbench,
  onStartExecution,
  onSelectCase,
  onEditCase,
  onSaveCase,
  onDeleteCase,
}: CaseLibraryProps) {
  const { locale, pick } = useI18n();
  const collectionFields = extensions.collectionFields.flatMap(({ key, label }) => {
    const value = selectedCollection?.custom_fields?.[key];
    return typeof value === "string" && value ? [{ key, label: label[locale], value }] : [];
  });
  const restored = initialQuickFilters?.collectionId === selectedCollection?.id ? initialQuickFilters : undefined;
  const [enteredQuery, setQuery] = useState(restored?.query);
  // The collection index also matches collection metadata. Only carry a case hit
  // into the list, after its permission-checked cases have arrived.
  const initialTerm = initialSearch?.trim() ?? "";
  const term = initialTerm.toLocaleLowerCase();
  const query = enteredQuery ?? (term && cases.some(item =>
    item.case_key.toLocaleLowerCase().includes(term) || item.title.toLocaleLowerCase().includes(term))
    ? initialTerm : "");
  const [filters, setFilters] = useState(restored?.filters ?? emptyCaseFilters);
  const [filterCollection, setFilterCollection] = useState(selectedCollection?.id);
  const [collectionQuery, setCollectionQuery] = useState(restored?.collectionQuery ?? "");
  const [viewMode, setViewMode] = useState<"list" | "mind-map">(restored?.viewMode ?? "list");
  const [currentPage, setCurrentPage] = useState(restored?.currentPage ?? 1);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(240);
  const [detailWidth, setDetailWidth] = useState(30);
  const [detailOpen, setDetailOpen] = useState(Boolean(initialCaseId));
  const detailRef = useRef<HTMLElement>(null);
  const libraryRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const selectCase = (id: string) => {
    setDetailOpen(viewMode === "list");
    if (viewMode === "list") requestAnimationFrame(() => detailRef.current?.focus({ preventScroll: true }));
    onSelectCase(id);
  };
  const tableRef = useRef<HTMLDivElement>(null);
  const keyboardSelection = useRef<string | null>(null);
  if (filterCollection !== selectedCollection?.id) {
    setFilterCollection(selectedCollection?.id);
    if (filterCollection) setDetailOpen(false);
    setFilters(emptyCaseFilters);
    if (filterCollection) setQuery("");
    setCurrentPage(1);
  }
  const filteredCases = useMemo(() => {
    return cases.filter(item => matchesCaseSearch(item, query) &&
      (viewMode !== "list" || matchesCaseFilters(item, filters)));
  }, [cases, query, filters, viewMode]);
  const collectionId = selectedCollection?.id;
  const spaceId = selectedCollection?.space_id;
  useEffect(() => {
    if (quickFiltersRef && collectionId && !loading) {
      quickFiltersRef.current = { collectionId, query, filters, collectionQuery, viewMode, currentPage };
    }
  }, [quickFiltersRef, collectionId, loading, query, filters, collectionQuery, viewMode, currentPage]);
  useEffect(() => {
    onQuickScope?.({ kind: "cases", spaceId, collectionId, cases: collectionId && !loading ? filteredCases : [] });
    return () => onQuickScope?.(undefined);
  }, [onQuickScope, spaceId, collectionId, filteredCases, loading]);
  const hasFilters = Boolean(query.trim()) || (viewMode === "list" && filters.conditions.some(row => row.value.trim()));
  const startExecution = (scope: PlaylistSeed["scope"]) => {
    const displayed = scope === "filtered" ? filteredCases : cases;
    if (!selectedCollection || !displayed.length || loading) return;
    onStartExecution({
      collectionId: selectedCollection.id,
      scope,
      cases: displayed.map(({ id, current_revision_id }) => ({ id, current_revision_id })),
    });
  };
  const exportCases = async (scope: "all" | "filtered") => {
    if (!selectedCollection) return;
    const displayed = scope === "filtered" ? filteredCases : cases;
    const items = resolveExportCases(displayed, await listTestCases(selectedCollection.id), scope);
    if (!items) return pick("Cases changed. Refresh before exporting.", "用例有变动，请刷新后重新导出。");
    const suffix = scope === "filtered" ? pick(" - filtered", " - 筛选结果") : "";
    await downloadExcel(await createCaseWorkbook(items, extensions.caseImportFields), selectedCollection.name + suffix);
  };
  const filteredCollections = useMemo(
    () =>
      collections.filter((collection) =>
        matchesCollectionSearch(collection, collectionQuery),
      ),
    [collectionQuery, collections],
  );
  const pageCount = Math.max(
    1,
    Math.ceil(filteredCases.length / CASES_PER_PAGE),
  );
  const effectivePage = Math.min(currentPage, pageCount);
  const paginatedCases = useMemo(
    () =>
      filteredCases.slice(
        (effectivePage - 1) * CASES_PER_PAGE,
        effectivePage * CASES_PER_PAGE,
      ),
    [effectivePage, filteredCases],
  );

  useEffect(() => {
    detailRef.current?.scrollTo({ top: 0 });
    if (keyboardSelection.current !== selectedCase?.id) return;
    const button = tableRef.current?.querySelector<HTMLButtonElement>("tr.is-selected .case-table__title");
    if (button?.getClientRects().length) {
      button.focus({ preventScroll: true });
      button.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else detailRef.current?.focus({ preventScroll: true });
    keyboardSelection.current = null;
  }, [selectedCase?.id, effectivePage, detailOpen]);

  const detailIndex = filteredCases.findIndex(item => item.id === selectedCase?.id);
  const closeDetail = () => {
    setDetailOpen(false);
    requestAnimationFrame(() => {
      const target = tableRef.current?.querySelector<HTMLElement>("tr.is-selected .case-table__title") ?? tableRef.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    });
  };
  const moveCase = (direction: -1 | 1, keyboard = false) => {
    const next = adjacentIndex(filteredCases.length, detailIndex, direction, (effectivePage - 1) * CASES_PER_PAGE);
    const item = filteredCases[next];
    if (!item) return;
    if (keyboard) keyboardSelection.current = item.id;
    setCurrentPage(Math.floor(next / CASES_PER_PAGE) + 1);
    setDetailOpen(true);
    onSelectCase(item.id);
  };
  useCaseNavigation(viewMode === "list" && !loading && !!selectedCollection, (direction, target) => {
    if (!filteredCases.length || target.closest(".collection-sidebar")) return false;
    moveCase(direction, true);
    return true;
  });

  return (
    <div className="case-library" ref={libraryRef} style={{ "--collection-width": `${sidebarWidth}px`, "--detail-width": `${detailExpanded ? 60 : detailWidth}%` } as CSSProperties}>
      <aside className="collection-sidebar">
        <div className="collection-sidebar__head">
          <div>
            <span className="management-kicker">{pick("Current space", "当前空间")}</span>
            <h2>{pick("Collections", "用例集合")}</h2>
          </div>
          <div className="collection-sidebar__actions">
            <button
              className="management-icon-button"
              type="button"
              onClick={() => onImportExcel(() => setDetailOpen(true))}
              disabled={!selectedCollection}
              aria-label={pick("Import cases from Excel", "从 Excel 导入用例")}
              title={pick("Import cases from Excel", "从 Excel 导入用例")}
            >
              <Upload size={18} />
            </button>
            <button
              className="management-icon-button"
              type="button"
              onClick={onCreateCollection}
              aria-label={pick("Create collection", "创建用例集合")}
              title={pick("Create collection", "创建用例集合")}
            >
              <FolderPlus size={18} />
            </button>
          </div>
        </div>
        <label className="collection-search">
          <Search size={15} />
          <input
            value={collectionQuery}
            onChange={(event) => setCollectionQuery(event.target.value)}
            placeholder={pick("Search collections", "搜索集合")}
            aria-label={pick("Search case collections", "搜索用例集合")}
          />
        </label>
        <div className="collection-sidebar__list">
          {filteredCollections.map((collection) => (
            <button
              type="button"
              key={collection.id}
              className={
                collection.id === selectedCollection?.id
                  ? "collection-item is-active"
                  : "collection-item"
              }
              title={collection.name}
              onClick={() => {
                setCurrentPage(1);
                onSelectCollection(collection.id);
              }}
            >
              <span className="collection-item__icon">
                <Archive size={17} />
              </span>
              <span className="collection-item__content">
                <strong>{collection.name}</strong>
                <small>
                  <span className="collection-item__count">
                    {pick(`${collection.case_count} cases`, `${collection.case_count} 条用例`)}
                  </span>
                  <CollectionStatusBadge
                    compact
                    status={
                      collection.id === importingCollectionId
                        ? "importing"
                        : collection.lifecycle_status
                    }
                  />
                </small>
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
          {!filteredCollections.length && (
            <div className="collection-sidebar__empty">
              <Search size={18} />
              <span>{pick("No matching collections", "没有匹配的用例集合")}</span>
            </div>
          )}
        </div>
      </aside>

      <LibraryDivider
        label={pick("Resize collections", "调整集合栏宽度")}
        value={sidebarWidth} min={180} max={360}
        onChange={setSidebarWidth}
        onDrag={(x) => Math.max(180, Math.min(360, (libraryRef.current?.clientWidth ?? 900) - 480, x - (libraryRef.current?.getBoundingClientRect().left ?? 0)))}
      />
      <section
        className={
          viewMode === "list"
            ? "case-library__main case-library__main--list"
            : "case-library__main"
        }
      >
        <header className="case-library__header">
          <div>
            <div className="case-library__title-row">
              <h1 title={selectedCollection?.name}>{selectedCollection?.name ?? pick("Choose a collection", "请选择用例集合")}</h1>
              {selectedCollection && (
                <CollectionStatusBadge
                  status={
                    selectedCollection.id === importingCollectionId
                      ? "importing"
                      : selectedCollection.lifecycle_status
                  }
                />
              )}
            </div>
            <p title={selectedCollection?.description}>{selectedCollection?.description || pick("Manage structured test cases in this space", "管理当前空间中的结构化测试用例")}</p>
            {collectionFields.length > 0 && (
              <div className="case-library__summary">
                {collectionFields.map(({ key, label, value }) => (
                  <span key={key}>{label} <b title={value}>{value}</b></span>
                ))}
              </div>
            )}
          </div>
          {selectedCollection && <div className={hasFilters
            ? "grid max-w-full grid-cols-2 gap-1.5 @3xl:flex [&_button]:w-full [&_button]:px-1! [&_button]:text-xs! @3xl:[&_button]:w-auto @3xl:[&_button]:px-2!"
            : "contents"}>
            {hasFilters && <>
              <button type="button" className="management-button management-button--execution"
                disabled={loading || !filteredCases.length || importingCollectionId === selectedCollection.id}
                onClick={() => startExecution("filtered")}>
                <Play size={16} />{pick(`Run matches (${filteredCases.length})`, `执行筛选结果（${filteredCases.length}）`)}
              </button>
              <button type="button" className="management-button"
                disabled={loading || !cases.length || importingCollectionId === selectedCollection.id}
                onClick={() => startExecution("all")}>
                {pick(`Run all (${cases.length})`, `执行全部（${cases.length}）`)}
              </button>
            </>}
            {hasFilters && <ExcelExportButton
              key={selectedCollection.id + "-filtered"}
              disabled={loading || !filteredCases.length || importingCollectionId === selectedCollection.id}
              title={pick("Export matching cases across all pages", "导出所有分页中符合筛选条件的用例")}
              label={pick(`Export matches (${filteredCases.length})`, `导出筛选结果（${filteredCases.length}）`)}
              onExport={() => exportCases("filtered")}
            />}
            <ExcelExportButton
              key={selectedCollection.id + "-all"}
              disabled={loading || !cases.length || importingCollectionId === selectedCollection.id}
              title={pick("Export all cases in this collection, across all pages", "导出当前集合的全部用例（包含所有分页）")}
              label={pick(`Export all to Excel (${cases.length})`, `导出全部 Excel（${cases.length}）`)}
              onExport={() => exportCases("all")}
            />
          </div>}
          <div className="case-library__header-actions">
            {selectedCollection && (
              <>
                <button
                  className="management-button management-button--ai"
                  type="button"
                  onClick={onOpenWorkbench}
                  title={pick("Open workspace", "进入/继续工作区")}
                >
                  <Sparkles size={16} /> {pick("Open workspace", "进入/继续工作区")}
                </button>
                {!hasFilters && <button
                  className="management-button management-button--execution"
                  type="button"
                  onClick={() => onStartExecution()}
                  title={pick("Run a Playlist", "创建 Playlist 执行")}
                >
                  <Play size={16} /> {pick("Run a Playlist", "创建 Playlist 执行")}
                </button>}
                <button
                  className="management-button"
                  type="button"
                  onClick={onEditCollection}
                  title={pick("Edit collection", "编辑集合")}
                >
                  <Edit3 size={16} /> {pick("Edit collection", "编辑集合")}
                </button>
                <button
                  className="management-button management-button--danger-quiet"
                  type="button"
                  onClick={onDeleteCollection}
                  title={pick("Delete collection", "删除集合")}
                >
                  <Trash2 size={16} /> {pick("Delete collection", "删除集合")}
                </button>
                <button
                  className="management-button management-button--primary"
                  type="button"
                  onClick={() => onCreateCase()}
                >
                  <Plus size={17} /> {pick("New case", "新建用例")}
                </button>
              </>
            )}
          </div>
        </header>

        <div className="case-library__toolbar">
          {viewMode === "list" && <CaseFilterBar value={filters}
            onChange={next => { setFilters(next); setCurrentPage(1); }}
            onClearExtra={query ? () => setQuery("") : undefined}>
            <label className="case-search">
              <Search size={17} />
              <input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setCurrentPage(1);
                }}
                placeholder={pick("Search ID, title, target, or creator", "搜索编号、标题、测试目标或创建人")}
                aria-label={pick("Search test cases", "搜索用例资产")}
              />
            </label>
          </CaseFilterBar>}
          <div className="case-library__view-controls">
            <span>{loading ? pick("Loading…", "正在读取…") : pick(`${filteredCases.length} cases`, `${filteredCases.length} 条用例`)}</span>
            <div className="view-segment" aria-label={pick("Case view", "用例视图")}>
              <button
                type="button"
                className={viewMode === "list" ? "is-active" : ""}
                onClick={() => setViewMode("list")}
                aria-label={pick("Case list", "用例列表")}
              >
                <List size={15} /> {pick("List", "列表")}
              </button>
              <button
                type="button"
                className={viewMode === "mind-map" ? "is-active" : ""}
                onClick={() => setViewMode("mind-map")}
                aria-label={pick("Case mind map", "用例脑图")}
              >
                <GitFork size={15} /> {pick("Map", "脑图")}
              </button>
            </div>
          </div>
        </div>

        <div
          ref={bodyRef}
          data-detail-open={!!selectedCase && detailOpen && viewMode === "list"}
          onKeyDown={event => {
            if (event.key === "Escape" && detailOpen && viewMode === "list" && !event.defaultPrevented) closeDetail();
          }}
          className={
            viewMode === "mind-map"
              ? "case-library__body case-library__body--mind-map"
              : `case-library__body case-library__body--list${detailExpanded ? " is-detail-expanded" : ""}`
          }
        >
          <div
            ref={tableRef}
            className={viewMode === "mind-map" ? "case-map-wrap" : "case-table-wrap"}
            tabIndex={viewMode === "list" ? 0 : undefined}
            aria-label={pick("Test case list", "用例列表")}
          >
            {viewMode === "mind-map" && selectedCollection ? (
              <CaseMindMap
                key={selectedCollection.id}
                collection={selectedCollection}
                cases={cases}
                searchQuery={query}
                onSearchQueryChange={setQuery}
                selectedCaseId={selectedCase?.id ?? ""}
                onSelectCase={selectCase}
                onCreateCase={onCreateCase}
                onCreateCaseInline={onCreateCaseInline}
                onEditCase={onEditCase}
                onSaveCase={onSaveCase}
              />
            ) : (
              <>
                <table className="case-table">
              <thead>
                <tr>
                  <th>{pick("Case", "用例")}</th>
                  <th>{pick("Module", "模块")}</th>
                  <th>{pick("Creator", "创建人")}</th>
                  <th>{pick("Priority", "优先级")}</th>
                  <th>{pick("Tags", "标签")}</th>
                  <th>{pick("Version", "版本")}</th>
                </tr>
              </thead>
              <tbody>
                {paginatedCases.map((testCase) => (
                  <tr
                    key={testCase.id}
                    className={selectedCase?.id === testCase.id ? "is-selected" : ""}
                  >
                    <td>
                      <button
                        type="button"
                        className="case-table__title"
                        aria-expanded={detailOpen && selectedCase?.id === testCase.id}
                        aria-keyshortcuts="ArrowUp ArrowDown"
                        onClick={() => selectCase(testCase.id)}
                      >
                        <code><CaseIdentifier item={testCase} /></code>
                        <strong>{testCase.title}</strong>
                      </button>
                    </td>
                    <td>{testCase.module || pick("Uncategorized", "未分类")}</td>
                    <td title={testCase.creator ? accountLabel(testCase.creator.email) : undefined}>
                      {testCase.creator?.display_name ?? "—"}
                    </td>
                    <td>
                      <span className={`priority-badge priority-badge--${testCase.priority.toLowerCase()}`}>
                        {testCase.priority}
                      </span>
                    </td>
                    <td>
                      <div className="case-tag-list">
                        {testCase.tags.slice(0, 3).map((tag) => (
                          <span key={tag}>{tag}</span>
                        ))}
                      </div>
                    </td>
                    <td>V{testCase.revision_number}</td>
                  </tr>
                ))}
              </tbody>
                </table>
                {!!filteredCases.length && (
                  <nav className="case-pagination" aria-label={pick("Case list pagination", "用例列表分页")}>
                    <span>
                      {pick(`Page ${effectivePage} of ${pageCount} · ${CASES_PER_PAGE} per page`, `第 ${effectivePage} / ${pageCount} 页 · 每页 ${CASES_PER_PAGE} 条`)}
                    </span>
                    <div>
                      <button
                        type="button"
                        disabled={effectivePage === 1}
                        onClick={() => setCurrentPage(effectivePage - 1)}
                        aria-label={pick("Previous page", "上一页")}
                      >
                        <ChevronLeft size={15} /> {pick("Previous", "上一页")}
                      </button>
                      <button
                        type="button"
                        disabled={effectivePage === pageCount}
                        onClick={() => setCurrentPage(effectivePage + 1)}
                        aria-label={pick("Next page", "下一页")}
                      >
                        {pick("Next", "下一页")} <ChevronRight size={15} />
                      </button>
                    </div>
                  </nav>
                )}
                {!loading && !filteredCases.length && (
                  <div className="management-empty">
                    <ClipboardList size={28} />
                    <strong>{pick("No matching cases in this collection", "当前集合还没有匹配的用例")}</strong>
                    <p>{pick("Create the first structured case or change your search.", "创建第一条结构化测试用例，或调整搜索条件。")}</p>
                    <button
                      type="button"
                      className="management-button management-button--primary"
                      onClick={() => onCreateCase()}
                    >
                      <Plus size={16} /> {pick("New case", "新建用例")}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {detailOpen && viewMode === "list" && selectedCase && <>
            <LibraryDivider
              label={pick("Resize case details", "调整用例详情宽度")}
              value={detailExpanded ? 60 : detailWidth} min={25} max={65} reverse
              onChange={(value) => { setDetailExpanded(false); setDetailWidth(value); }}
              onDrag={(x) => {
                const bounds = bodyRef.current?.getBoundingClientRect();
                return bounds ? Math.max(25, Math.min(65, (bounds.right - x) / bounds.width * 100)) : detailWidth;
              }}
            />
            <aside className="case-detail case-panel-drawer" ref={detailRef} tabIndex={-1} aria-label={pick("Case details", "用例详情")}>
              <div className="case-drawer-bar">
                <strong title={selectedCase.case_key}>{selectedCase.case_key} · V{selectedCase.revision_number}</strong>
                <CaseDrawerControls index={detailIndex} count={filteredCases.length} move={moveCase} close={closeDetail} />
              </div>
              {detailIndex < 0 && (
                <p role="status" className="case-filter-note">{pick(
                  "This case is outside the results and is read-only. Adjust the filters to edit or delete it.",
                  "这条用例不在筛选结果中，当前只读。调整筛选条件后可编辑或删除。",
                )}</p>
              )}
              <header className="case-detail__header">
                <div>
                  <h2>{selectedCase.title}</h2>
                </div>
                <div>
                  <button
                    className="management-icon-button"
                    type="button"
                    onClick={() => setDetailExpanded((value) => !value)}
                    aria-label={detailExpanded ? pick("Restore detail width", "恢复详情宽度") : pick("Expand case details", "扩大用例详情")}
                    aria-pressed={detailExpanded}
                  >
                    {detailExpanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
                  </button>
                  <button
                    className="management-icon-button"
                    type="button"
                    onClick={() => onEditCase(selectedCase)}
                    disabled={detailIndex < 0}
                    aria-label={pick("Edit current case", "编辑当前用例")}
                    title={pick("Edit case", "编辑用例")}
                  >
                    <Edit3 size={17} />
                  </button>
                  <button
                    className="management-icon-button management-icon-button--danger"
                    type="button"
                    onClick={() => onDeleteCase(selectedCase)}
                    disabled={detailIndex < 0}
                    aria-label={pick("Delete current case", "删除当前用例")}
                    title={pick("Delete case", "删除用例")}
                  >
                    <Trash2 size={17} />
                  </button>
                </div>
              </header>

              <ReviewCaseContent item={selectedCase} />
              {selectedCase.import_fields && Object.keys(selectedCase.import_fields).length > 0 && (
                <details className="case-import-original">
                  <summary>{pick("Original Excel values", "Excel 导入原文")}</summary>
                  {Object.entries(selectedCase.import_fields).map(([key, value]) => (
                    <div key={key}>
                      <strong>{extensions.caseImportFields.find(field => field.key === key)?.headers[0] ?? key}</strong>
                      <p className="case-detail__description">{value}</p>
                    </div>
                  ))}
                </details>
              )}
              {selectedCase.source && <section className="case-detail__source">
                <Tags size={15} />
                <span>{pick("Source", "来源")} · {selectedCase.source}</span>
              </section>}
            </aside>
          </>}
        </div>
      </section>
    </div>
  );
}

/** Pointer capture keeps resizing active even when the pointer leaves the divider. */
function LibraryDivider({ label, value, min, max, onChange, onDrag, reverse = false }: {
  label: string; value: number; min: number; max: number; reverse?: boolean;
  onChange: (value: number) => void; onDrag: (x: number) => number;
}) {
  const dragging = useRef(false);
  return <div
    className="case-library__divider"
    role="separator" tabIndex={0} aria-label={label} title={label}
    aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value)}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();
    }}
    onPointerMove={(event) => { if (dragging.current) onChange(onDrag(event.clientX)); }}
    onPointerUp={(event) => {
      dragging.current = false;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onLostPointerCapture={() => { dragging.current = false; }}
    onPointerCancel={() => { dragging.current = false; }}
    onKeyDown={(event) => {
      const step = (max > 100 ? 16 : 2) * (reverse ? -1 : 1);
      const next = event.key === "ArrowLeft" ? value - step : event.key === "ArrowRight" ? value + step : event.key === "Home" ? min : event.key === "End" ? max : null;
      if (next === null) return;
      event.preventDefault();
      onChange(Math.max(min, Math.min(max, next)));
    }}
  ><span /></div>;
}
