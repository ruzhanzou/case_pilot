"use client";

import { useState } from "react";
import { PlaylistPicker } from "@/components/playlist-picker";
import type { CaseCollectionDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export function PlaylistManager({ spaceId, collections, playlistId, onChoose }: {
  spaceId: string;
  collections: CaseCollectionDto[];
  playlistId?: string;
  onChoose: (id?: string) => void;
}) {
  const { pick } = useI18n();
  const [error, setError] = useState("");
  return <section className="playlist-manager">
    <h1>Playlist</h1>
    <p>{pick("Organize reusable cases in execution order. Changes apply to future tasks only.",
      "跨集合编排用例，按顺序创建执行任务。修改清单只影响后续任务。")}</p>
    {error && <p role="alert">{error}</p>}
    <PlaylistPicker management spaceId={spaceId} collections={collections} seedCollectionId="" requestId={0}
      selectedPlaylistId={playlistId ?? ""} onSelect={item => onChoose(item?.id)} onError={setError} />
  </section>;
}
