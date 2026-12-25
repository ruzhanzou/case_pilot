"use client";

import { MessagesSquare, X } from "lucide-react";
import type { ConversationTarget, TestCaseDto, WorkspaceCandidateDto } from "@/lib/casepilot-api";
import type { WorkbenchSelection } from "@/lib/workbench-selection";
import type { RewriteSelection } from "@/lib/rewrite-selection";
import { useI18n } from "@/lib/i18n";
import styles from "./chat-references.module.css";

type Reference = { key: string; code: string; title: string; target: ConversationTarget };

export function ChatReferences({ targets, selection, cases, candidates, draftNumbers, disabled, pending, onRemove, onClear, onKeepDrafts }: {
  targets: RewriteSelection[];
  selection: WorkbenchSelection | null;
  cases: TestCaseDto[];
  candidates: WorkspaceCandidateDto[];
  draftNumbers: Map<string, number>;
  disabled: boolean;
  pending: boolean;
  onRemove: (target: ConversationTarget, label: string) => void;
  onClear: () => void;
  onKeepDrafts?: () => void;
}) {
  const { pick } = useI18n();
  if (!targets.length) return null;

  // The server may group many IDs in one target. Keep its versioned selection
  // authoritative, but let the user remove a single member, even outside a filter.
  // Cross-collection references have no row in the destination collection.
  const labels = new Map(selection?.items.map(item => [item.ref, item.label]));
  const formal = new Map(cases.map(row => [row.id, row]));
  const drafts = new Map(candidates.map(row => [row.ref, row]));
  const refs = new Map<string, Reference>();
  for (const { key, label, target } of targets) {
    const { case_ids: ids = [], candidate_refs: aliases = [] } = target;
    // Empty canonical groups explicitly mean no scope. Keep them on the wire only.
    if (target.kind === "case" && !ids.length && !aliases.length) continue;
    if (target.kind !== "case" || target.collection_id) {
      refs.set(key, { key, code: "", title: label, target });
      continue;
    }
    const fallback = ids.length + aliases.length === 1 ? label : pick("Unavailable", "暂不可用");
    for (const id of ids) {
      const row = formal.get(id);
      const key = "asset:" + id;
      refs.set(key, { key, code: row?.case_key ?? pick("Case", "正式用例"),
        title: row?.title ?? labels.get(key) ?? fallback, target: { kind: "case", case_ids: [id] } });
    }
    for (const ref of aliases) {
      const row = drafts.get(ref);
      const key = "candidate:" + ref;
      const number = row ? draftNumbers.get(row.id) ?? row.position + 1 : null;
      const code = ref.startsWith("codex-") ? pick("Draft", "候选") + (number ? " " + number : "") : ref;
      refs.set(key, { key, code, title: row?.snapshot.title ?? fallback,
        target: { kind: "case", candidate_refs: [ref] } });
    }
  }
  if (!refs.size) return null;
  const name = pick("Chat references", "对话引用");
  return <section aria-label={name} className={styles.references}>
    <div className={styles.heading}>
      <MessagesSquare size={14} aria-hidden="true" />
      <span aria-live="polite">{name} · {refs.size}</span>
      {pending && <small>{pick("Saving…", "保存中…")}</small>}
      {refs.size > 1 && <button type="button" disabled={disabled} onClick={onClear}
        aria-label={pick("Clear chat references", "清空对话引用")}>{pick("Clear", "清空")}</button>}
    </div>
    <ul className={styles.items}>
      {Array.from(refs.values(), ({ key, code, title, target }) => {
        const label = [code, title].filter(Boolean).join(" ");
        const remove = pick("Remove from chat · ", "移除引用 · ") + label;
        return <li key={key} title={label}>
          {code && <b>{code}</b>}
          <span>{title}</span>
          <button type="button" disabled={disabled} title={remove} aria-label={remove}
            onClick={() => onRemove(target, title)}><X size={14} aria-hidden="true" /></button>
        </li>;
      })}
    </ul>
    {onKeepDrafts && <div className={styles.mixed}>
      <span>{pick("To edit drafts, remove the saved cases first.", "修改候选前，请先移除正式用例引用。")}</span>
      <button type="button" disabled={disabled || pending} onClick={onKeepDrafts}>
        {pick("Keep drafts only", "仅引用候选")}
      </button>
    </div>}
  </section>;
}
