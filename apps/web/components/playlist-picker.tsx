"use client";

import {
  completePlaylistCreation,
  createPlaylist,
  deletePlaylist,
  getPlaylistCreationSession,
  listPlaylists,
  listTestCases,
  publicErrorMessage,
  searchSpaceTestCases,
  updatePlaylist,
  type CaseCollectionDto,
  type PlaylistDto,
  type TestCaseDto,
} from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { CaseAutomationDetails, CaseIdentifier } from "@/components/case-automation";
import {
  ArrowUp,
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  Layers3,
  ListPlus,
  LoaderCircle,
  PencilLine,
  Search,
  Trash2,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

type PlaylistPickerProps = {
  spaceId: string;
  collections: CaseCollectionDto[];
  seedCollectionId: string;
  requestId: number;
  creationSessionId?: string;
  initialId?: string;
  management?: boolean;
  selectedPlaylistId: string;
  onSelect: (playlist: PlaylistDto | null) => void;
  onError: (message: string) => void;
};

function messageFromError(caught: unknown, fallback: string) {
  return caught instanceof Error ? publicErrorMessage(caught.message) : fallback;
}

type CaseSelectionRowsProps = {
  cases: TestCaseDto[];
  selectedCaseIds: Set<string>;
  onToggle: (testCase: TestCaseDto) => void;
};

type CaseGroup = {
  collectionId: string;
  collectionName: string;
  cases: TestCaseDto[];
};

function groupCasesByCollection(
  cases: TestCaseDto[],
  collectionMap: Map<string, CaseCollectionDto>,
  unassignedName: string,
): CaseGroup[] {
  const groups = new Map<string, TestCaseDto[]>();
  for (const testCase of cases) {
    const collectionId =
      testCase.collection_ids.find((id) => collectionMap.has(id)) ?? "unassigned";
    const items = groups.get(collectionId) ?? [];
    items.push(testCase);
    groups.set(collectionId, items);
  }
  return [...groups.entries()].map(([collectionId, groupedCases]) => ({
    collectionId,
    collectionName: collectionMap.get(collectionId)?.name ?? unassignedName,
    cases: groupedCases,
  }));
}

function CaseSelectionRows({
  cases,
  selectedCaseIds,
  onToggle,
}: CaseSelectionRowsProps) {
  const { pick } = useI18n();
  return (
    <div className="playlist-tree__cases">
      {cases.map((testCase) => (
        <label key={testCase.id}>
          <input
            type="checkbox"
            checked={selectedCaseIds.has(testCase.id)}
            onChange={() => onToggle(testCase)}
          />
          <span>
            <code><CaseIdentifier item={testCase} /></code>
            <strong>{testCase.title}</strong>
            <small>
              {testCase.module || pick("Uncategorized", "未分类")} · {testCase.tags.join("、") || pick("No tags", "无标签")}
            </small>
          </span>
        </label>
      ))}
      {!cases.length && <p>{pick("No executable cases in this collection", "该集合暂无可执行用例")}</p>}
    </div>
  );
}

export function PlaylistPicker(props: PlaylistPickerProps) {
  const sessionKey = JSON.stringify([props.spaceId, props.requestId, props.creationSessionId, props.seedCollectionId]);
  return <PlaylistPickerSession key={sessionKey} {...props} />;
}

function PlaylistPickerSession({
  spaceId,
  collections,
  seedCollectionId,
  requestId,
  creationSessionId,
  initialId,
  management,
  selectedPlaylistId,
  onSelect,
  onError,
}: PlaylistPickerProps) {
  const { pick } = useI18n();
  const [playlists, setPlaylists] = useState<PlaylistDto[]>([]);
  const [filter, setFilter] = useState("");
  const visible = playlists.filter(item => item.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const current = selectedPlaylistId ? playlists.find(item => item.id === selectedPlaylistId) : playlists[0];
  const [allCases, setAllCases] = useState<TestCaseDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [awaitingSeedChoice, setAwaitingSeedChoice] = useState(false);
  const [name, setName] = useState("");
  const [selectedCaseIds, setSelectedCaseIds] = useState<string[]>([]);
  function moveCase(index: number, offset: number) {
    setSelectedCaseIds(ids => {
      const next = [...ids];
      next.splice(index + offset, 0, ...next.splice(index, 1));
      return next;
    });
  }
  const [sourceCollectionIds, setSourceCollectionIds] = useState<string[]>([]);
  const [collapsedSelectedCollectionIds, setCollapsedSelectedCollectionIds] = useState<string[]>([]);
  const [collapsedSearchCollectionIds, setCollapsedSearchCollectionIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [searchCases, setSearchCases] = useState<TestCaseDto[]>([]);
  const [searchOffset, setSearchOffset] = useState(0);
  const [searchResult, setSearchResult] = useState<{ key: string; error: string } | null>(null);
  const [searchRetry, setSearchRetry] = useState(0);
  const [hasMoreCases, setHasMoreCases] = useState(false);
  const searchKey = JSON.stringify([query, searchOffset, searchRetry]);
  const searchLoading = editing && !loading && searchResult?.key !== searchKey;
  const searchError = searchResult?.key === searchKey ? searchResult.error : "";
  const searchFailed = Boolean(searchError);
  const mounted = useRef(false);
  const editorEpoch = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const rememberCases = (items: TestCaseDto[]) => setAllCases((current) =>
    [...new Map([...current, ...items].map((item) => [item.id, item])).values()],
  );
  const [deduplicatedCount, setDeduplicatedCount] = useState(0);
  const [creationDraft, setCreationDraft] = useState<{
    description: string;
    executionNotes: string;
  }>({ description: "", executionNotes: "" });

  const matchingPlaylists = useMemo(
    () =>
      seedCollectionId
        ? playlists.filter((item) =>
            item.source_collection_ids.includes(seedCollectionId),
          )
        : [],
    [playlists, seedCollectionId],
  );

  const collectionMap = useMemo(
    () => new Map(collections.map((collection) => [collection.id, collection])),
    [collections],
  );
  const allCaseMap = useMemo(
    () => new Map(allCases.map((testCase) => [testCase.id, testCase])),
    [allCases],
  );
  const casesByCollectionId = useMemo(() => {
    const result = new Map<string, TestCaseDto[]>();
    for (const testCase of allCases) {
      for (const collectionId of testCase.collection_ids) {
        if (!collectionMap.has(collectionId)) continue;
        const items = result.get(collectionId) ?? [];
        items.push(testCase);
        result.set(collectionId, items);
      }
    }
    return result;
  }, [allCases, collectionMap]);
  const selectedCaseIdSet = useMemo(() => new Set(selectedCaseIds), [selectedCaseIds]);
  const selectedCases = useMemo(
    () => selectedCaseIds.flatMap((id) => {
      const testCase = allCaseMap.get(id);
      return testCase ? [testCase] : [];
    }),
    [allCaseMap, selectedCaseIds],
  );
  const selectedCaseGroups = useMemo(
    () => groupCasesByCollection(selectedCases, collectionMap, pick("Unassigned", "未归属集合")),
    [collectionMap, pick, selectedCases],
  );
  const caseGroups = useMemo(
    () => groupCasesByCollection(searchCases, collectionMap, pick("Unassigned", "未归属集合")),
    [collectionMap, pick, searchCases],
  );
  const unavailableSelectedCaseIds = useMemo(() => {
    const availableIds = new Set(allCases.map((item) => item.id));
    return selectedCaseIds.filter((id) => !availableIds.has(id));
  }, [allCases, selectedCaseIds]);

  const resetDraft = () => {
    editorEpoch.current += 1;
    setSaving(false);
    setEditing(false);
    setEditingId(null);
    setName("");
    setSelectedCaseIds([]);
    setSourceCollectionIds([]);
    setCollapsedSelectedCollectionIds([]);
    setCollapsedSearchCollectionIds([]);
    setQuery("");
    setSearchOffset(0);
    setSearchCases([]);
    setSearchResult(null);
    setSearchRetry((value) => value + 1);
    setHasMoreCases(false);
    setDeduplicatedCount(0);
  };

  const beginNewFromCollection = async (collectionId: string) => {
    const collection = collections.find((item) => item.id === collectionId);
    if (!collection) return;
    const epoch = ++editorEpoch.current;
    setSaving(true);
    onError("");
    try {
      const collectionCases = await listTestCases(collectionId);
      if (!mounted.current || editorEpoch.current !== epoch) return;
      rememberCases(collectionCases);
      setEditing(true);
      setEditingId(null);
      setName(collection.name);
      setSelectedCaseIds(collectionCases.map((item) => item.id));
      setSourceCollectionIds([collectionId]);
      setAwaitingSeedChoice(false);
      onSelect(null);
    } catch (caught) {
      if (!mounted.current || editorEpoch.current !== epoch) return;
      onError(messageFromError(caught, pick("Failed to load collection", "用例集合加载失败")));
    } finally {
      if (mounted.current && editorEpoch.current === epoch) setSaving(false);
    }
  };

  useEffect(() => {
    let ignored = false;
    Promise.all([
      listPlaylists(spaceId),
      creationSessionId
        ? getPlaylistCreationSession(creationSessionId)
        : Promise.resolve(null),
    ])
      .then(async ([playlistItems, creationSession]) => {
        const caseItems = creationSession ? (await Promise.all(
          creationSession.case_collections.map((item) => listTestCases(item.collection_id)),
        )).flat() : [];
        if (ignored) return;
        setPlaylists(playlistItems);
        rememberCases([...caseItems, ...playlistItems.flatMap((item) =>
          item.cases.flatMap((entry) => entry.test_case ? [entry.test_case] : []),
        )]);
        resetDraft();
        if (management) return;
        if (initialId) {
          const item = playlistItems.find(p => p.id === initialId);
          onSelect(item ?? null);
          if (!item) onError(pick("Playlist unavailable in this space.", "当前空间中该 Playlist 不可用。"));
          return;
        }
        if (creationSession) {
          if (creationSession.space_id !== spaceId) {
            onError(pick("This Playlist creation session belongs to another space.", "Playlist 创建会话不属于当前空间。"));
            return;
          }
          const requestedCaseIds = new Set(creationSession.playlist.case_ids ?? []);
          setName(creationSession.playlist.name ?? "");
          setSelectedCaseIds(
            caseItems
              .filter(
                (item) => requestedCaseIds.has(item.id) || requestedCaseIds.has(item.case_key),
              )
              .map((item) => item.id),
          );
          setSourceCollectionIds(
            creationSession.case_collections.map((item) => item.collection_id),
          );
          setCreationDraft({
            description: creationSession.playlist.description ?? "",
            executionNotes: creationSession.playlist.execution_notes ?? "",
          });
          setEditing(true);
          setEditingId(null);
          setAwaitingSeedChoice(false);
          onSelect(null);
          return;
        }
        const matching = seedCollectionId
          ? playlistItems.filter((item) =>
              item.source_collection_ids.includes(seedCollectionId),
            )
          : [];
        if (matching.length) {
          setAwaitingSeedChoice(true);
          onSelect(null);
        } else if (seedCollectionId) {
          void beginNewFromCollection(seedCollectionId);
        } else {
          setAwaitingSeedChoice(false);
          onSelect(playlistItems[0] ?? null);
        }
      })
      .catch((caught) => {
        if (!ignored) onError(messageFromError(caught, pick("Failed to load Playlists", "Playlist 加载失败")));
      })
      .finally(() => {
        if (!ignored) setLoading(false);
      });
    return () => {
      ignored = true;
    };
    // requestId intentionally resets the picker for each navigation request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creationSessionId, requestId, spaceId]);

  useEffect(() => {
    if (!editing || loading) return;
    let ignored = false;
    const timer = window.setTimeout(() => {
      searchSpaceTestCases(spaceId, query, searchOffset)
        .then((items) => {
          if (ignored) return;
          setSearchCases((current) => searchOffset === 0 ? items :
            [...new Map([...current, ...items].map((item) => [item.id, item])).values()]);
          rememberCases(items);
          setHasMoreCases(items.length === 100);
          setSearchResult({ key: searchKey, error: "" });
        })
        .catch((caught) => {
          if (ignored) return;
          setSearchResult({ key: searchKey, error: messageFromError(caught, pick("Search failed", "用例搜索失败")) });
        });
    }, 250);
    return () => { ignored = true; window.clearTimeout(timer); };
    // Ignore responses from an older query, page, space or navigation request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, loading, spaceId, requestId, query, searchOffset, searchRetry]);

  const selectPlaylist = (playlist: PlaylistDto) => {
    onError("");
    editorEpoch.current += 1;
    setSaving(false);
    setEditing(false);
    setAwaitingSeedChoice(false);
    onSelect(playlist);
  };

  const editPlaylist = (playlist: PlaylistDto) => {
    editorEpoch.current += 1;
    setSaving(false);
    rememberCases(playlist.cases.flatMap((item) => item.test_case ? [item.test_case] : []));
    setSearchResult(null);
    setSearchRetry((value) => value + 1);
    setEditing(true);
    setEditingId(playlist.id);
    setName(playlist.name);
    setSelectedCaseIds(playlist.cases.map((item) => item.case_id));
    setSourceCollectionIds(playlist.source_collection_ids);
    setAwaitingSeedChoice(false);
    setDeduplicatedCount(0);
    onSelect(playlist);
  };

  const addCollection = async (collectionId: string) => {
    const epoch = editorEpoch.current;
    setSaving(true);
    onError("");
    try {
      const collectionCases = await listTestCases(collectionId);
      if (!mounted.current || editorEpoch.current !== epoch) return;
      rememberCases(collectionCases);
      const existing = new Set(selectedCaseIds);
      const duplicates = collectionCases.filter((item) => existing.has(item.id)).length;
      setDeduplicatedCount((count) => count + duplicates);
      setSelectedCaseIds((current) => [...new Set([
        ...current, ...collectionCases.map((item) => item.id),
      ])]);
      setSourceCollectionIds((current) =>
        current.includes(collectionId) ? current : [...current, collectionId],
      );
    } catch (caught) {
      if (!mounted.current || editorEpoch.current !== epoch) return;
      onError(messageFromError(caught, pick("Failed to load collection", "用例集合加载失败")));
    } finally {
      if (mounted.current && editorEpoch.current === epoch) setSaving(false);
    }
  };

  const toggleCase = (testCase: TestCaseDto) => {
    if (selectedCaseIds.includes(testCase.id)) {
      setSelectedCaseIds((current) => current.filter((id) => id !== testCase.id));
    } else {
      setSourceCollectionIds((sourceIds) => [
        ...sourceIds,
        ...testCase.collection_ids.filter((id) => !sourceIds.includes(id)),
      ]);
      setSelectedCaseIds((current) => [...current, testCase.id]);
    }
  };

  const toggleCollapsed = (
    collectionId: string,
    setCollapsedIds: Dispatch<SetStateAction<string[]>>,
  ) => {
    setCollapsedIds((current) =>
      current.includes(collectionId)
        ? current.filter((id) => id !== collectionId)
        : [...current, collectionId],
    );
  };

  const save = async () => {
    const epoch = editorEpoch.current;
    if (!name.trim()) {
      onError(pick("Enter a Playlist name.", "请填写 Playlist 名称。"));
      return;
    }
    if (!selectedCaseIds.length) {
      onError(pick("Select at least one runnable test case.", "请至少选择一条可执行用例。"));
      return;
    }
    setSaving(true);
    onError("");
    try {
      const selectedCases = allCases.filter((item) => selectedCaseIds.includes(item.id));
      const resolvedSourceCollectionIds = [
        ...new Set([
          ...sourceCollectionIds.filter((id) =>
            collections.some((collection) => collection.id === id),
          ),
          ...selectedCases.flatMap((item) => item.collection_ids),
        ]),
      ];
      const payload = {
        name: name.trim(),
        case_ids: selectedCaseIds,
        source_collection_ids: resolvedSourceCollectionIds,
      };
      let saved: PlaylistDto;
      if (creationSessionId && !editingId) {
        const completed = await completePlaylistCreation(creationSessionId, {
          name: name.trim(),
          description: creationDraft.description,
          execution_notes: creationDraft.executionNotes,
          case_ids: selectedCaseIds,
        });
        const refreshed = await listPlaylists(spaceId);
        const created = refreshed.find(
          (item) => item.id === completed.playlist.playlist_id,
        );
        if (!created) throw new Error("playlist_not_found");
        saved = created;
      } else {
        saved = editingId
          ? await updatePlaylist(editingId, payload)
          : await createPlaylist(spaceId, payload);
      }
      if (!mounted.current) return;
      setPlaylists((current) => current.some((item) => item.id === saved.id)
        ? current.map((item) => item.id === saved.id ? saved : item)
        : [saved, ...current]);
      if (editorEpoch.current !== epoch) return;
      setEditing(false);
      setEditingId(null);
      onSelect(saved);
    } catch (caught) {
      if (!mounted.current || editorEpoch.current !== epoch) return;
      onError(messageFromError(caught, pick("Failed to save Playlist", "Playlist 保存失败")));
    } finally {
      if (mounted.current && editorEpoch.current === epoch) setSaving(false);
    }
  };

  const remove = async (playlist: PlaylistDto) => {
    const epoch = editorEpoch.current;
    if (!window.confirm(pick(`Delete Playlist “${playlist.name}”? Previous runs will not be affected.`, `确定删除 Playlist“${playlist.name}”吗？历史任务不会受影响。`))) {
      return;
    }
    setSaving(true);
    onError("");
    try {
      await deletePlaylist(playlist.id);
      if (!mounted.current) return;
      setPlaylists((current) => current.filter((item) => item.id !== playlist.id));
      if (editorEpoch.current !== epoch) return;
      const next = playlists.filter((item) => item.id !== playlist.id);
      if (current?.id === playlist.id) onSelect(next[0] ?? null);
      if (editingId === playlist.id) resetDraft();
    } catch (caught) {
      if (!mounted.current || editorEpoch.current !== epoch) return;
      onError(messageFromError(caught, pick("Failed to delete Playlist", "Playlist 删除失败")));
    } finally {
      if (mounted.current && editorEpoch.current === epoch) setSaving(false);
    }
  };

  if (loading) {
    return <div className="playlist-loading"><LoaderCircle className="auth-spinner" size={18} />{pick("Loading Playlists…", "正在加载 Playlist…")}</div>;
  }

  if (awaitingSeedChoice) {
    return (
      <section className="playlist-seed-choice">
        <strong>{pick("Reusable Playlists are available", "当前集合已有可复用 Playlist")}</strong>
        <p>{pick("Choose an existing Playlist or create one from the current collection.", "选择已有 Playlist，或按集合当前内容重新创建。")}</p>
        <div>
          {matchingPlaylists.map((playlist) => (
            <button key={playlist.id} type="button" onClick={() => selectPlaylist(playlist)}>
              <Check size={15} /> {pick("Reuse", "复用")} {playlist.name} · {pick(`${playlist.case_count} cases`, `${playlist.case_count} 条`)}
            </button>
          ))}
          <button type="button" onClick={() => void beginNewFromCollection(seedCollectionId)}>
            <ListPlus size={15} /> {pick("Create from current collection", "按当前集合重新创建")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="playlist-picker">
      <div className="playlist-picker__saved">
        <div className="playlist-picker__title">
          {management ? <strong>{pick("All", "全部清单")} · {playlists.length}</strong> :
            <div><strong>{pick("Execution Playlist *", "执行 Playlist *")}</strong><span>{pick("Save an explicit case list for reuse", "保存明确用例清单，可反复创建任务")}</span></div>}
          <button type="button" onClick={() => { resetDraft(); setEditing(true); onSelect(null); }}>
            <ListPlus size={15} /> {pick("New Playlist", "新建 Playlist")}
          </button>
        </div>
        {management && <input type="search" value={filter} onChange={event => setFilter(event.target.value)}
          placeholder={pick("Search by name", "搜索 Playlist 名称")} aria-label={pick("Find Playlist", "查找 Playlist")} />}
        {playlists.length && !visible.length ? <p>{pick("No matches", "没有匹配的清单")}</p> : !playlists.length ? (
          <p className="playlist-empty">{pick("No Playlists yet. Create one first.", "暂无 Playlist，请先创建。")}</p>
        ) : (
          <div className="playlist-saved-list">
            {visible.map((playlist) => (
              <div key={playlist.id} className={playlist.id === (management && !editing ? current?.id : selectedPlaylistId) ? "is-active" : ""}>
                <button type="button" onClick={() => selectPlaylist(playlist)}>
                  <strong>{playlist.name}</strong>
                  <span>{pick(`From ${playlist.source_collection_ids.length} collections · ${playlist.case_count} cases`, `来自 ${playlist.source_collection_ids.length} 个集合 · ${playlist.case_count} 条用例`)}</span>
                  {playlist.unavailable_case_ids.length > 0 && <em>{pick(`${playlist.unavailable_case_ids.length} unavailable`, `${playlist.unavailable_case_ids.length} 条不可用`)}</em>}
                </button>
                <button type="button" title={pick("Edit Playlist", "编辑 Playlist")} aria-label={pick(`Edit ${playlist.name}`, `编辑 ${playlist.name}`)} onClick={() => editPlaylist(playlist)}><PencilLine size={15} /></button>
                <button type="button" title={pick("Delete Playlist", "删除 Playlist")} aria-label={pick(`Delete ${playlist.name}`, `删除 ${playlist.name}`)} onClick={() => void remove(playlist)}><Trash2 size={15} /></button>
              </div>
            ))}
          </div>
        )}
      </div>

      {management && !editing && <section className="playlist-details">
        {!current ? <p>{selectedPlaylistId ? pick("Playlist unavailable in this space.", "当前空间中该 Playlist 不可用。") :
          pick("Create a Playlist to organize cases in execution order.", "新建 Playlist，按执行顺序整理跨集合用例。")}</p> : <>
          <header><div><h2>{current.name}</h2><span>{current.source_collection_names.join(" · ")} · {current.case_count} {pick("cases", "条用例")}</span></div>
            {!current.unavailable_case_ids.length && current.case_count > 0 ?
              <a className="management-button management-button--primary" href={`/executions/new/${encodeURIComponent(current.id)}`}>{pick("Create task", "创建执行任务")}</a>
              : <button className="management-button" type="button" onClick={() => editPlaylist(current)}>{pick("Fix unavailable cases", "处理不可用用例")}</button>}
          </header>
          <ol>{current.cases.map(({case_id, test_case: item, available}) =>
            <li key={case_id}>{item && available ? <details>
              <summary>{item.title} <small><CaseIdentifier item={item} /> · v{item.revision_number} · {item.priority}</small></summary>
              {item.preconditions.length > 0 && <p>{item.preconditions.join(" / ")}</p>}
              {item.steps.map((step, index) => <p key={index}>{index + 1}. {step.action} → {step.expected}</p>)}
              <CaseAutomationDetails item={item} />
            </details> : <strong>{pick("Unavailable", "用例不可用")} · {case_id}</strong>}</li>)}</ol>
        </>}
      </section>}
      {editing && (
        <section className="playlist-editor">
          <label>
            {pick("Playlist name *", "Playlist 名称 *")}
            <input value={name} maxLength={160} onChange={(event) => setName(event.target.value)} placeholder={pick("e.g. Account login regression", "例如：账号登录回归")} />
          </label>
          {management && selectedCaseIds.length > 1 && <details className="playlist-order">
            <summary>{pick("Adjust execution order", "调整执行顺序")} · {selectedCaseIds.length}</summary>
            {selectedCaseIds.map((id, index) => <div key={id}><span>{index + 1}. {allCaseMap.get(id)?.title ?? id}</span>
              <button type="button" disabled={index === 0 || saving} aria-label={pick(`Move #${index + 1} up`, `上移第 ${index + 1} 条`)} onClick={() => moveCase(index, -1)}><ArrowUp size={14} /></button>
              <button type="button" disabled={index === selectedCaseIds.length - 1 || saving} aria-label={pick(`Move #${index + 1} down`, `下移第 ${index + 1} 条`)} onClick={() => moveCase(index, 1)}><ArrowDown size={14} /></button>
            </div>)}
          </details>}
          <section className="playlist-selected-picker">
            <header>
              <div>
                <strong>{pick("Selected cases", "已选择的用例")}</strong>
                <span>{pick("Grouped by collection and case", "按一级用例集合、二级用例展示")}</span>
              </div>
              <span>{pick(`${selectedCaseIds.length} selected`, `${selectedCaseIds.length} 条已选`)}</span>
            </header>
            <div className="playlist-selected-tree">
              {unavailableSelectedCaseIds.length > 0 && (
                <article className="is-unavailable">
                  <div className="playlist-tree__collection playlist-tree__collection--static">
                    <span><Layers3 size={16} /><strong>{pick("Unavailable cases", "不可用用例")}</strong></span>
                  </div>
                  <div className="playlist-tree__cases">
                    {unavailableSelectedCaseIds.map((caseId) => (
                      <label key={caseId}>
                        <input
                          type="checkbox"
                          checked
                          onChange={() =>
                            setSelectedCaseIds((current) => current.filter((id) => id !== caseId))
                          }
                        />
                        <span><code>{caseId}</code><strong>{pick("Case deleted or not executable", "用例已删除或不可执行")}</strong><small>{pick("Deselect it before saving the Playlist", "取消选择后才能保存 Playlist")}</small></span>
                      </label>
                    ))}
                  </div>
                </article>
              )}
              {selectedCaseGroups.map((group) => {
                const expanded = !collapsedSelectedCollectionIds.includes(group.collectionId);
                return (
                  <article key={group.collectionId}>
                    <div className="playlist-tree__collection playlist-tree__collection--selected">
                      <button
                        className="playlist-tree__toggle"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleCollapsed(group.collectionId, setCollapsedSelectedCollectionIds)}
                      >
                        {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        <Layers3 size={16} />
                        <span><strong>{group.collectionName}</strong><small>{pick(`${group.cases.length} selected`, `${group.cases.length} 条已选`)}</small></span>
                      </button>
                    </div>
                    {expanded ? (
                      <CaseSelectionRows
                        cases={group.cases}
                        selectedCaseIds={selectedCaseIdSet}
                        onToggle={toggleCase}
                      />
                    ) : null}
                  </article>
                );
              })}
              {!selectedCaseGroups.length && !unavailableSelectedCaseIds.length ? (
                <p>{pick("No cases selected. Add cases from the search results below.", "尚未选择用例，请从下方搜索结果中加入")}</p>
              ) : null}
            </div>
          </section>

          <section className="playlist-case-picker">
            <header>
              <div>
                <strong>{pick("Search and select cases", "搜索并选择用例")}</strong>
                <span>{pick("Grouped by collection and case", "按一级用例集合、二级用例展示")}</span>
              </div>
              <label>
                <Search size={16} />
                <input
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setSearchOffset(0);
                    setSearchCases([]);
                    setHasMoreCases(false);
                  }}
                  placeholder={pick("Search collection, name, ID, module, or tag", "搜索用例集合、名称、编号、模块或标签")}
                  aria-label={pick("Search cases", "搜索用例")}
                />
              </label>
            </header>
            <div className="playlist-case-tree">
              {caseGroups.map((group) => {
                const expanded = !collapsedSearchCollectionIds.includes(group.collectionId);
                const collectionCases = casesByCollectionId.get(group.collectionId) ?? [];
                const selectedCount = collectionCases.filter((testCase) =>
                  selectedCaseIdSet.has(testCase.id),
                ).length;
                return (
                  <article key={group.collectionId}>
                    <div className="playlist-tree__collection">
                      <button
                        className="playlist-tree__toggle"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleCollapsed(group.collectionId, setCollapsedSearchCollectionIds)}
                      >
                        {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        <Layers3 size={16} />
                        <span>
                          <strong>{group.collectionName}</strong>
                          <small>{pick(`${group.cases.length} shown`, `已显示 ${group.cases.length} 条`)}{collectionCases.length ? pick(` · ${selectedCount} selected`, ` · 已选 ${selectedCount} 条`) : ""}</small>
                        </span>
                      </button>
                      {group.collectionId !== "unassigned" ? (
                        <button
                          className="playlist-tree__add"
                          type="button"
                          disabled={saving || !collectionCases.length}
                          onClick={() => void addCollection(group.collectionId)}
                        >
                          <ListPlus size={14} /> {pick("Add all", "完整加入")}
                        </button>
                      ) : null}
                    </div>
                    {expanded ? (
                      <CaseSelectionRows
                        cases={group.cases}
                        selectedCaseIds={selectedCaseIdSet}
                        onToggle={toggleCase}
                      />
                    ) : null}
                  </article>
                );
              })}
              {searchLoading && <p role="status">{pick("Searching cases…", "正在搜索用例…")}</p>}
              {!searchLoading && !searchFailed && !caseGroups.length && <p>{pick("No matching cases", "没有匹配的用例")}</p>}
              {searchError && <p role="alert">{searchError}</p>}
              {searchFailed && <button type="button" onClick={() => setSearchRetry((value) => value + 1)}>{pick("Retry search", "重试搜索")}</button>}
              {hasMoreCases && !searchFailed && <button type="button" disabled={searchLoading} onClick={() => setSearchOffset((value) => value + 100)}>{pick("Load more cases", "加载更多用例")}</button>}
            </div>
          </section>
          <footer>
            <span>{pick(`${selectedCaseIds.length} selected`, `已选 ${selectedCaseIds.length} 条`)}{deduplicatedCount ? pick(` · ${deduplicatedCount} duplicates removed`, ` · 已自动去重 ${deduplicatedCount} 条`) : ""}</span>
            <div>
              <button type="button" onClick={resetDraft}>{pick("Cancel", "取消")}</button>
              <button type="button" className="management-button management-button--primary" disabled={saving} onClick={() => void save()}>
                {saving && <LoaderCircle className="auth-spinner" size={15} />} {pick("Save Playlist", "保存 Playlist")}
              </button>
            </div>
          </footer>
        </section>
      )}
    </div>
  );
}
