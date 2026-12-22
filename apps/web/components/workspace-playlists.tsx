"use client";

import { useEffect, useState } from "react";
import { CaseIdentifier } from "@/components/case-automation";
import { listPlaylists, type PlaylistDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

type Props = {
  spaceId: string;
  collectionId: string;
  selectedCount: number;
  busy: boolean;
  draftOpen: boolean;
  onCompose: () => void;
  onChoose: () => void;
};

export function WorkspacePlaylists({ spaceId, collectionId, selectedCount, busy, draftOpen, onCompose, onChoose }: Props) {
  const { pick } = useI18n();
  return <section className="workspace-playlists" aria-label={pick("Collection playlists", "本集合的 Playlist")}>
    <header>
      <strong>{pick("Collection playlists", "本集合的 Playlist")}</strong>
      <button type="button" disabled={busy} onClick={onChoose}>{pick("Choose cases", "选择正式用例")}</button>
      {(draftOpen || selectedCount > 0) && <button type="button" className="is-primary" disabled={busy} onClick={onCompose}>
        {draftOpen ? pick("View draft", "查看草稿") : pick(`Preview playlist (${selectedCount})`, `预览 Playlist（${selectedCount}）`)}
      </button>}
    </header>
    <CollectionPlaylists key={`${spaceId}:${collectionId}`} spaceId={spaceId} collectionId={collectionId} />
  </section>;
}

function CollectionPlaylists({ spaceId, collectionId }: Pick<Props, "spaceId" | "collectionId">) {
  const { pick } = useI18n();
  const [items, setItems] = useState<PlaylistDto[] | "error">();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    listPlaylists(spaceId).then(rows => {
      if (!cancelled) setItems(rows.filter(row => row.space_id === spaceId && row.source_collection_ids.includes(collectionId)));
    }).catch(() => {
      if (!cancelled) setItems("error");
    });
    return () => { cancelled = true; };
  }, [spaceId, collectionId, attempt]);

  if (!items) return <p role="status">{pick("Loading playlists…", "正在加载 Playlist…")}</p>;
  if (items === "error") return <p role="alert">
    {pick("Could not load playlists.", "无法加载 Playlist。")}
    <button type="button" onClick={() => { setItems(undefined); setAttempt(n => n + 1); }}>{pick("Retry", "重试")}</button>
  </p>;
  if (!items.length) return <p role="status">{pick("No playlists for this collection yet.", "本集合暂无 Playlist。")}</p>;
  return items.map(item => <PlaylistRow key={item.id} item={item} />);
}

function PlaylistRow({ item }: { item: PlaylistDto }) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <strong>{item.name}</strong>
      <span>{pick(item.case_count === 1 ? "1 case" : `${item.case_count} cases`, `${item.case_count} 条用例`)}</span>
    </summary>
    {expanded && <ol>{item.cases.map(({ case_id, available, test_case: row }) =>
      <li key={case_id}>{available && row
        ? <><span><CaseIdentifier item={row} /> · V{row.revision_number}</span> {row.title}</>
        : pick("Unavailable case", "用例已不可用")}</li>
    )}</ol>}
  </details>;
}
