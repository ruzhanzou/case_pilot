"use client";

import { useState } from "react";
import { PlaylistPicker } from "@/components/playlist-picker";
import type { CaseCollectionDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export function PlaylistManager({ spaceId, collections, playlistId, onChoose, onDirtyChange }: {
  spaceId: string;
  collections: CaseCollectionDto[];
  playlistId?: string;
  onChoose: (id?: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { pick } = useI18n();
  const [error, setError] = useState("");
  return <section className="playlist-manager" aria-label={pick("Playlist management", "Playlist 管理")}>
    {error && <p role="alert">{error}</p>}
    <PlaylistPicker management spaceId={spaceId} collections={collections} seedCollectionId="" requestId={0}
      selectedPlaylistId={playlistId ?? ""} onSelect={item => onChoose(item?.id)} onError={setError}
      onDirtyChange={onDirtyChange} />
  </section>;
}
