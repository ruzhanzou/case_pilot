"use client";
import { useRef, useState } from "react";
import { resolveCodexExecutionProposal } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export function parseExecutionProposal(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const proposal = raw as Record<string, unknown>;
  if (typeof proposal.id !== "string" ||
      !/^[\da-f-]{36}$/i.test(proposal.id) ||
      !Number.isSafeInteger(proposal.version) || Number(proposal.version) < 1 ||
      !["playlist", "execute_task"].includes(String(proposal.kind)) ||
      !["pending", "confirmed", "cancelled", "expired"].includes(String(proposal.status)) ||
      proposal.execution_started !== false ||
      !proposal.payload || typeof proposal.payload !== "object") return null;
  const payload = proposal.payload as Record<string, unknown>;
  if (!Array.isArray(payload.cases) || payload.cases.length < 1 || payload.cases.length > 200) return null;
  const name = proposal.kind === "playlist" ? payload.name : payload.description;
  if (typeof name !== "string") return null;
  return { id: proposal.id, version: Number(proposal.version),
    kind: proposal.kind, status: proposal.status, name: name.slice(0, 1000),
    count: payload.cases.length };
}

export function ExecutionProposalConfirmation({ value, conversationId, busy, onResolved }: {
  value: unknown; conversationId: string; busy: boolean; onResolved: () => Promise<unknown>;
}) {
  const { pick } = useI18n();
  const proposal = parseExecutionProposal(value);
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<"confirmed" | "cancelled" | null>(null);
  const [error, setError] = useState("");
  if (!proposal) return null;
  const {preview, result: receipt} = value as {
    preview?: { title: string; version: number; case_id: string }[];
    result?: { resource_id?: string };
  };
  const resolve = async (choice: "confirm" | "cancel") => {
    if (busy || lock.current || result || proposal.status !== "pending") return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const receipt = await resolveCodexExecutionProposal(conversationId, proposal.id, proposal.version, choice);
      if (receipt.proposal_id !== proposal.id || receipt.execution_started !== false ||
          receipt.status !== (choice === "confirm" ? "created" : "cancelled") ||
          (choice === "confirm" && (receipt.kind !== proposal.kind ||
            receipt.proposal_version !== proposal.version || receipt.case_count !== proposal.count ||
            typeof receipt.resource_id !== "string"))) throw new Error("unverified");
      setResult(choice === "confirm" ? "confirmed" : "cancelled");
      await onResolved();
    } catch {
      await onResolved().catch(() => undefined);
      setError(pick("Could not verify the latest state. Refresh before retrying.", "暂未核实最新状态，请刷新后再试。"));
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  const state = result ?? proposal.status;
  const heading = proposal.kind === "playlist" ? pick("Create playlist", "创建 Playlist")
    : pick("Create execution task", "创建执行任务");
  return <section className="conversation-plan-approval" aria-label={heading}>
    <strong>{heading}</strong>
    <p>{proposal.name} · {pick(`${proposal.count} pinned cases`, `${proposal.count} 条用例（锁定版本）`)}</p>
    {Array.isArray(preview) && state === "pending" && <ol>
      {preview.map(row => <li key={row.case_id}>{row.title} · v{row.version}</li>)}
    </ol>}
    <small>{pick("Confirmation creates this item only. It does not start execution.", "确认只创建该项，不启动执行。")}</small>
    {state === "pending" && <div>
      <button type="button" disabled={busy || pending} onClick={() => void resolve("cancel")}>{pick("Reject", "拒绝")}</button>
      <button type="button" disabled={busy || pending} onClick={() => void resolve("confirm")}>{pick("Confirm creation", "确认创建")}</button>
    </div>}
    {state === "confirmed" && <p role="status">{pick("Created. Execution has not started.", "已创建，未启动执行。")}
      {receipt?.resource_id && <a href={`${proposal.kind === "playlist" ? "/playlists" : "/executions/tasks"}/${encodeURIComponent(receipt.resource_id)}`}>
        {pick("Open", "查看详情")} ↗</a>}</p>}
    {state === "cancelled" && <p role="status">{pick("Proposal rejected.", "已拒绝方案。")}</p>}
    {state === "expired" && <p role="status">{pick("This proposal is no longer valid. Prepare a new one.", "此方案已失效，请重新生成方案。")}</p>}
    {error && state === "pending" && <p role="alert">{error}</p>}
  </section>;
}
