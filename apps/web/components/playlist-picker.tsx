"use client";

import {
  completePlaylistCreation,
  createPlaylist,
  deletePlaylist,
  getPlaylistCreationSession,
  listPlaylists,
  listTestCases,
  publicErrorMessage,
  updatePlaylist,
  type CaseCollectionDto,
  type PlaylistDto,
  type TestCaseDto,
} from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { resolveExportCases } from "@/lib/excel-export";
import { emptyCaseSearch } from "@/lib/case-search";
import type { QuickScope } from "@/lib/quick-chat";
import { PlaylistCaseEditor, playlistLimit, type PlaylistSelection } from "./playlist-case-editor";
import { PlaylistDetails } from "./playlist-case-browser";
import { Check, ListChecks, LoaderCircle, PencilLine, Plus, Search, Trash2 } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

export type PlaylistSeed = {
  collectionId: string;
  scope: "filtered" | "all";
  cases: readonly Pick<TestCaseDto, "id" | "current_revision_id">[];
};

type PlaylistPickerProps = {
  spaceId: string;
  collections: CaseCollectionDto[];
  seedCollectionId: string;
  seed?: PlaylistSeed;
  requestId: number;
  creationSessionId?: string;
  initialId?: string;
  management?: boolean;
  selectedPlaylistId: string;
  onSelect: (playlist: PlaylistDto | null) => void;
  onError: (message: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onQuickScope?: (scope: Partial<QuickScope> | undefined) => void;
  quickFiltersRef?: RefObject<string | undefined>;
  initialQuickFilters?: string;
};

function messageFromError(caught: unknown, fallback: string) {
  return caught instanceof Error ? publicErrorMessage(caught.message) : fallback;
}

export function PlaylistPicker(props: PlaylistPickerProps) {
  const sessionKey = JSON.stringify([props.spaceId, props.requestId, props.creationSessionId, props.seedCollectionId]);
  return <PlaylistPickerSession key={sessionKey} {...props} />;
}

function PlaylistPickerSession({
  spaceId,
  collections,
  seedCollectionId,
  seed,
  requestId,
  creationSessionId,
  initialId,
  management,
  selectedPlaylistId,
  onSelect,
  onError,
  onDirtyChange,
  onQuickScope,
  quickFiltersRef,
  initialQuickFilters,
}: PlaylistPickerProps) {
  const { pick } = useI18n();
  const [playlists, setPlaylists] = useState<PlaylistDto[]>([]);
  const [filter, setFilter] = useState(initialQuickFilters ?? "");
  const visible = useMemo(() => {
    const term = filter.trim().toLocaleLowerCase();
    return term ? playlists.filter(item => item.name.toLocaleLowerCase().includes(term)) : playlists;
  }, [filter, playlists]);
  useEffect(() => {
    if (quickFiltersRef) quickFiltersRef.current = filter;
  }, [quickFiltersRef, filter]);
  useEffect(() => {
    if (!management || !onQuickScope) return;
    const playlistId = filter.trim() ? undefined : selectedPlaylistId || undefined;
    onQuickScope({ kind: "playlists", spaceId, playlistId, playlists: visible });
    return () => onQuickScope(undefined);
  }, [management, onQuickScope, filter, spaceId, selectedPlaylistId, visible]);
  const current = selectedPlaylistId ? playlists.find(item => item.id === selectedPlaylistId) : playlists[0];
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [awaitingSeedChoice, setAwaitingSeedChoice] = useState(false);
  const [name, setName] = useState("");
  const [selection, setSelection] = useState<PlaylistSelection>(new Map());
  const [baseline, setBaseline] = useState({ name: "", ids: [] as string[] });
  const loadDraft = (name: string, items: PlaylistSelection) => {
    setName(name);
    setSelection(items);
    setBaseline({ name, ids: [...items.keys()] });
  };
  const dirty = editing && (name !== baseline.name || selection.size !== baseline.ids.length ||
    [...selection.keys()].some((id, index) => id !== baseline.ids[index]));
  const canReplaceDraft = () => !dirty || window.confirm(pick(
    "Discard your unsaved Playlist changes?", "放弃尚未保存的 Playlist 修改吗？",
  ));
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (!management || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [management, dirty]);
  const [criteria, setCriteria] = useState(emptyCaseSearch);
  const [editorKey, setEditorKey] = useState(0);
  const [draftError, setDraftError] = useState("");
  const unavailableCount = [...selection.values()].filter(item => !item).length;
  const mounted = useRef(false);
  const editorEpoch = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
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

  const collectionNames = useMemo(() => new Map(collections.map(item => [item.id, item.name])), [collections]);

  const resetDraft = () => {
    editorEpoch.current += 1;
    setEditorKey(editorEpoch.current);
    setSaving(false);
    setEditing(false);
    setEditingId(null);
    loadDraft("", new Map());
    setCriteria(emptyCaseSearch);
    setDeduplicatedCount(0);
    setDraftError("");
  };

  const beginNewFromCollection = async (collectionId: string, requested?: PlaylistSeed) => {
    const collection = collections.find((item) => item.id === collectionId);
    if (!collection || requested && requested.collectionId !== collectionId) {
      onError(pick("Collection unavailable. Open it again to check the scope.", "集合不可用，请返回集合核对执行范围。"));
      return;
    }
    const epoch = ++editorEpoch.current;
    setSaving(true);
    onError("");
    try {
      const collectionCases = await listTestCases(collectionId);
      if (!mounted.current || editorEpoch.current !== epoch) return;
      const items = requested
        ? resolveExportCases(requested.cases, collectionCases, requested.scope)
        : collectionCases;
      if (!items || new Set(items.map(item => item.id)).size !== items.length) {
        onError(pick("Cases changed. Return to the collection and check the scope.",
          "用例已变动，请返回集合重新核对执行范围。"));
        return;
      }
      setEditing(true);
      setEditingId(null);
      const suffix = requested?.scope === "filtered" ? pick(` - Matches (${items.length})`, ` - 筛选结果（${items.length}）`) : "";
      loadDraft(collection.name.slice(0, 160 - suffix.length) + suffix, new Map(items.map(item => [item.id, item])));
      setCriteria({ ...emptyCaseSearch, collectionId });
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
        resetDraft();
        if (management) return;
        if (seed) {
          // A filtered launch is an explicit selection, never a suggestion to
          // reuse an existing Playlist or fall back to the full collection.
          onSelect(null);
          await beginNewFromCollection(seedCollectionId, seed);
          return;
        }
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
          loadDraft(creationSession.playlist.name ?? "", new Map(caseItems
            .filter(item => requestedCaseIds.has(item.id) || requestedCaseIds.has(item.case_key))
            .map(item => [item.id, item])));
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

  const selectPlaylist = (playlist: PlaylistDto) => {
    if (!canReplaceDraft()) return;
    onError("");
    editorEpoch.current += 1;
    setSaving(false);
    setEditing(false);
    setAwaitingSeedChoice(false);
    onSelect(playlist);
  };

  const editPlaylist = (playlist: PlaylistDto) => {
    if (!canReplaceDraft()) return;
    editorEpoch.current += 1;
    setEditorKey(editorEpoch.current);
    setSaving(false);
    setDraftError("");
    onError("");
    setEditing(true);
    setEditingId(playlist.id);
    loadDraft(playlist.name, new Map(playlist.cases.map(entry =>
      [entry.case_id, entry.available ? entry.test_case : null])));
    setAwaitingSeedChoice(false);
    setDeduplicatedCount(0);
    onSelect(playlist);
  };

  const changeSelection = (next: PlaylistSelection, duplicates = 0) => {
    if (next.size > playlistLimit && next.size >= selection.size) {
      setDraftError(pick("This would exceed 500 cases. Narrow the filters and try again.",
        "加入后将超过 500 条，请缩小筛选范围后重试。"));
      return;
    }
    setDraftError("");
    setDeduplicatedCount(duplicates);
    setSelection(next);
  };

  const addCases = async (load: () => Promise<TestCaseDto[]>) => {
    const epoch = editorEpoch.current;
    setSaving(true);
    setDraftError("");
    try {
      const items = await load();
      if (!mounted.current || editorEpoch.current !== epoch) return;
      const next = new Map(selection);
      for (const item of items) {
        if (!next.has(item.id)) next.set(item.id, item);
      }
      changeSelection(next, items.length - (next.size - selection.size));
    } catch (caught) {
      if (!mounted.current || editorEpoch.current !== epoch) return;
      setDraftError(messageFromError(caught, pick("Failed to add cases", "用例加入失败")));
    } finally {
      if (mounted.current && editorEpoch.current === epoch) setSaving(false);
    }
  };

  const save = async () => {
    const epoch = editorEpoch.current;
    const selectedCaseIds = [...selection.keys()];
    if (!name.trim()) {
      setDraftError(pick("Enter a Playlist name.", "请填写 Playlist 名称。"));
      return;
    }
    if (!selection.size || selection.size > playlistLimit || unavailableCount) return;
    const resolvedSourceCollectionIds = [...new Set([...selection.values()]
      .flatMap(item => item?.collection_ids ?? []).filter(id => collectionNames.has(id)))];
    if ((!creationSessionId || editingId) && (!resolvedSourceCollectionIds.length || resolvedSourceCollectionIds.length > 100)) {
      setDraftError(pick("Choose cases from 1 to 100 available collections.", "请选择来自 1 至 100 个可用集合的用例。"));
      return;
    }
    setSaving(true);
    setDraftError("");
    onError("");
    try {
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
      setFilter("");
      setCriteria(emptyCaseSearch);
      onSelect(saved);
    } catch (caught) {
      if (!mounted.current || editorEpoch.current !== epoch) return;
      setDraftError(messageFromError(caught, pick("Failed to save Playlist", "Playlist 保存失败")));
    } finally {
      if (mounted.current && editorEpoch.current === epoch) setSaving(false);
    }
  };

  const remove = async (playlist: PlaylistDto) => {
    if (editingId === playlist.id && !canReplaceDraft()) return;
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
      if (selectedPlaylistId === playlist.id) onSelect(seed ? null : next[0] ?? null);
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
            <Plus size={15} /> {pick("Create from current collection", "按当前集合重新创建")}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className={`playlist-picker${editing ? " playlist-picker--editing" : ""}`}>
      <div className="playlist-picker__saved">
        <div className="playlist-picker__title">
          <strong>{management ? pick("Playlists", "全部清单") : pick("Execution Playlist *", "执行 Playlist *")} · {playlists.length}</strong>
          <button className="management-button management-button--primary" type="button"
            onClick={() => { if (!canReplaceDraft()) return; resetDraft(); onError(""); setEditing(true); onSelect(null); }}>
            <Plus size={15} /> {pick("New Playlist", "新建 Playlist")}
          </button>
        </div>
        {(management || playlists.length > 1) && <div className="playlist-search">
          <Search size={16} aria-hidden />
          <input type="search" value={filter} onChange={event => setFilter(event.target.value)}
            placeholder={pick("Search by name", "搜索 Playlist 名称")} aria-label={pick("Find Playlist", "查找 Playlist")} />
        </div>}
        {!visible.length ? (
          <p className="playlist-empty playlist-placeholder">{playlists.length ? pick("No matches", "没有匹配的清单") : pick("No Playlists yet.", "暂无 Playlist")}</p>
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

      {management && !editing && (current ?
        <PlaylistDetails key={current.id} playlist={current} collectionNames={collectionNames} onEdit={() => editPlaylist(current)} /> :
        <section className="playlist-details playlist-placeholder">
          <ListChecks size={32} />
          <h2>{selectedPlaylistId ? pick("Playlist unavailable in this space.", "当前空间中该 Playlist 不可用。") :
            pick("Create your first Playlist", "创建第一份 Playlist")}</h2>
          <p>{pick("Filter cases across collections and arrange them in execution order.", "跨集合筛选用例，按执行顺序编排清单。")}</p>
        </section>)}
      {editing && (
        <section className="playlist-editor">
          <header className="playlist-heading">
            <label>
              {pick("Playlist name *", "Playlist 名称 *")}
              <input value={name} maxLength={160} disabled={saving} onChange={event => { setName(event.target.value); setDraftError(""); }}
                placeholder={pick("e.g. Account login regression", "例如：账号登录回归")} />
            </label>
            <div className="playlist-actions">
              <button className="management-button" type="button" onClick={resetDraft}>{pick("Cancel", "取消")}</button>
              <button type="button" className="management-button management-button--primary"
                disabled={saving || !selection.size || selection.size > playlistLimit || !!unavailableCount} onClick={() => void save()}>
                {saving ? <LoaderCircle className="auth-spinner" size={15} /> : <Check size={15} />}{pick("Save Playlist", "保存 Playlist")}
              </button>
            </div>
          </header>
          {draftError && <p className="playlist-warning" role="alert">{draftError}</p>}
          {unavailableCount > 0 && <p className="playlist-warning" role="alert">
            {pick(`Remove ${unavailableCount} unavailable cases before saving.`, `请先移除 ${unavailableCount} 条不可用用例再保存。`)}
            <button type="button" className="playlist-text-button" disabled={saving}
              onClick={() => changeSelection(new Map([...selection].filter(([, item]) => item)))}>
              {pick("Remove unavailable", "移除不可用用例")}
            </button>
          </p>}
          {selection.size > playlistLimit && <p className="playlist-warning" role="alert">
            {pick("Reduce the selection to 500 cases or fewer.", "请将已选用例减少到 500 条以内。")}
          </p>}
          <PlaylistCaseEditor key={editorKey} spaceId={spaceId} collectionNames={collectionNames} selection={selection}
            onSelect={changeSelection} onAdd={addCases} criteria={criteria} onFilter={setCriteria} busy={saving} />
          <footer role="status">
            {pick(`${selection.size} selected`, `已选 ${selection.size} 条`)} / 500
            {deduplicatedCount > 0 && pick(` · ${deduplicatedCount} duplicates removed`, ` · 已自动去重 ${deduplicatedCount} 条`)}
          </footer>
        </section>
      )}
    </div>
  );
}
