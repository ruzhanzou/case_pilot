"use client";

import { type RefObject, useState } from "react";
import { PlaylistPicker } from "@/components/playlist-picker";
import type { CaseCollectionDto } from "@/lib/casepilot-api";
import type { QuickScope } from "@/lib/quick-chat";
import { useI18n } from "@/lib/i18n";

export function PlaylistManager({
  spaceId, collections, playlistId, onChoose, onDirtyChange, onQuickScope, quickFiltersRef, initialQuickFilters,
}: {
  spaceId: string;
  collections: CaseCollectionDto[];
  playlistId?: string;
  onChoose: (id?: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onQuickScope?: (scope: Partial<QuickScope> | undefined) => void;
  quickFiltersRef?: RefObject<string | undefined>;
  initialQuickFilters?: string;
}) {
  const { pick } = useI18n();
  const [error, setError] = useState("");
  return <section className="playlist-manager" aria-label={pick("Playlist management", "Playlist 管理")}>
    {error && <p role="alert">{error}</p>}
    <PlaylistPicker management spaceId={spaceId} collections={collections} seedCollectionId="" requestId={0}
      selectedPlaylistId={playlistId ?? ""} onSelect={item => onChoose(item?.id)} onError={setError}
      onDirtyChange={onDirtyChange} onQuickScope={onQuickScope}
      quickFiltersRef={quickFiltersRef} initialQuickFilters={initialQuickFilters} />
  </section>;
}
