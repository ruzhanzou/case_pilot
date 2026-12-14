"use client";

import { useId, useRef, useState } from "react";
import { nanoid } from "nanoid/non-secure";
import { ExecutionProposalConfirmation, parseExecutionProposal } from "@/components/execution-proposal-confirmation";
import { prepareWorkspacePlaylist, type TestCaseDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export function WorkbenchPlaylistComposer({
  conversationId, collectionId, selectionVersion, rows, visibleProposal, busy, beforeStage, onRefresh,
}: {
  conversationId: string; collectionId: string; selectionVersion: number; rows: TestCaseDto[];
  visibleProposal: unknown; busy: boolean; beforeStage: () => Promise<boolean>;
  onRefresh: () => Promise<unknown>;
}) {
  const { pick } = useI18n();
  const fieldId = useId();
  const [name, setName] = useState("");
  const [ordered, setOrdered] = useState(rows);
  const [localProposal, setLocalProposal] = useState<unknown>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const request = useRef({ key: "", id: "" });
  const distinct = new Set(rows.map(row => row.id));
  const orderIsCurrent = ordered.length === rows.length && ordered.every(row =>
    distinct.has(row.id) && rows.some(latest => latest.id === row.id && latest.current_revision_id === row.current_revision_id));
  const canonical = parseExecutionProposal(visibleProposal);
  const raw = visibleProposal as { source?: string } | null;
  const manual = canonical?.kind === "playlist" && raw?.source === "workbench";
  const proposal = manual ? visibleProposal : (canonical ? null : localProposal);
  const proposalStatus = parseExecutionProposal(proposal)?.status;
  const proposalItems = (proposal as { payload?: { cases?: unknown } } | null)?.payload?.cases;
  const pins = Array.isArray(proposalItems) ? proposalItems.flatMap((item: unknown) => {
    const pin = item as { case_id?: unknown; revision_id?: unknown } | null;
    return typeof pin?.case_id === "string" && typeof pin.revision_id === "string"
      ? [{ id: pin.case_id, revision: pin.revision_id }] : [];
  }) : [];
  const updateOrder = (from: number, to: number) => {
    setOrdered(items => items.map((item, index) => index === from ? items[to] : index === to ? items[from] : item));
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (preparing || lock.current || busy || !orderIsCurrent || !ordered.length ||
        !name.trim() || canonical?.status === "pending") return;
    lock.current = true;
    setPreparing(true);
    setError("");
    try {
      if (!(await beforeStage())) throw new Error(pick("Selection changed. Reopen the draft.", "选择已改变，请重新打开草稿。"));
      const input = {
        collection_id: collectionId, selection_version: selectionVersion, name: name.trim(),
        cases: ordered.map(row => ({ case_id: row.id, revision_id: row.current_revision_id })),
      };
      const key = JSON.stringify(input);
      if (request.current.key !== key) request.current = { key, id: nanoid() };
      const result = await prepareWorkspacePlaylist(conversationId, { ...input, request_id: request.current.id });
      if (!parseExecutionProposal(result)) throw new Error(pick("No valid proposal was returned.", "没有收到有效的 Playlist 提案。"));
      setLocalProposal(result);
      await onRefresh().catch(() => undefined);
    } catch (caught) {
      await onRefresh().catch(() => undefined);
      setError(caught instanceof Error ? caught.message : pick("Could not prepare the playlist.", "无法准备 Playlist。"));
    } finally {
      lock.current = false;
      setPreparing(false);
    }
  };

  return <section className="workbench-playlist-composer" aria-label={pick("Playlist workspace", "Playlist 工作区")}>
    {Boolean(proposalStatus) && !Array.isArray((proposal as {preview?: unknown}).preview) && <ol aria-label={pick("Proposed pinned case order", "待确认用例版本及顺序")}>
      {pins.map(pin => {
        const row = rows.find(item => item.id === pin.id && item.current_revision_id === pin.revision);
        return <li key={pin.id}>{row ? `${row.title} · ${row.case_key} · V${row.revision_number}` : `${pin.id} · ${pin.revision}`}</li>;
      })}
    </ol>}
    {Boolean(proposalStatus) && <ExecutionProposalConfirmation value={proposal} conversationId={conversationId}
      busy={busy || preparing} onResolved={async () => {
        await onRefresh();
        request.current = { key: "", id: "" };
        setLocalProposal(null);
      }} key={parseExecutionProposal(proposal)?.id} />}
    {canonical?.status === "pending" && !manual && <p role="status">{pick(
      "Resolve the pending approval in chat before preparing another playlist.",
      "请先处理对话区的待确认事项，再创建新的 Playlist。",
    )}</p>}
    {rows.length > 0 && proposalStatus !== "pending" && canonical?.status !== "pending" && <form onSubmit={submit}>
      <label htmlFor={fieldId}>{pick("Playlist name", "Playlist 名称")}</label>
      <input id={fieldId} value={name} onChange={event => setName(event.target.value)} maxLength={160} required />
      <ol aria-label={pick("Pinned case order", "用例版本及顺序")}>
        {ordered.map((row, i) => <li key={row.id}><span>{row.title} · {row.case_key} · V{row.revision_number}</span>
          <div>
            <button type="button" aria-label={pick(`Move ${row.case_key} up`, `上移 ${row.case_key}`)}
              disabled={busy || preparing || i === 0} onClick={() => updateOrder(i, i - 1)}>↑</button>
            <button type="button" aria-label={pick(`Move ${row.case_key} down`, `下移 ${row.case_key}`)}
              disabled={busy || preparing || i === ordered.length - 1} onClick={() => updateOrder(i, i + 1)}>↓</button>
          </div></li>)}
      </ol>
      <button type="submit" className="is-primary" disabled={busy || preparing || !orderIsCurrent || !name.trim()}>
        {pick("Preview playlist", "预览 Playlist")}
      </button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
