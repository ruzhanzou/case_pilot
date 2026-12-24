"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { CircleAlert, CircleCheck, MessagesSquare, Minimize2, Paperclip, Plus, Users } from "lucide-react";
import type { CodexThreadAction, ConversationDto } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

type SharedThread = { shared: true; version: number; active: boolean };

export function sharedThread(
  workspace: Pick<ConversationDto, "collection_id" | "context"> | null,
  collectionId: string,
  codexEnabled: boolean,
): SharedThread | undefined {
  if (!codexEnabled || !collectionId || workspace?.collection_id !== collectionId) return;
  const thread = workspace.context.codex_thread as Partial<SharedThread> | undefined;
  if (thread?.shared !== true || typeof thread.active !== "boolean" ||
      typeof thread.version !== "number" || !Number.isSafeInteger(thread.version) || thread.version < 0) return;
  return { shared: true, version: thread.version, active: thread.active };
}

export type ThreadFeedback = { text: string; error: boolean };

type ControlProps = {
  thread: SharedThread;
  disabled: boolean;
  onAction: (action: CodexThreadAction) => void;
  feedback?: ThreadFeedback;
};

export function CodexThreadControl({ thread, disabled, onAction, feedback }: ControlProps) {
  const { pick } = useI18n();
  const number = thread.version + 1;
  return (
    <div className="workbench-thread" title="">
      <div className="workbench-thread-bar">
        <strong><Users size={15} aria-hidden />{pick(`Shared Thread #${number}`, `共享 Thread #${number}`)}</strong>
        {/* Changing the binding invalidates an open confirmation. */}
        <ThreadActions key={thread.version} thread={thread} disabled={disabled} onAction={onAction} />
      </div>
      <small>
        {thread.active ? pick("Active", "使用中") : pick("Pending", "待启用")}
        {pick(" · Members may see shared data.", " · 集合成员可能看到共享内容。")}
      </small>
      {feedback && <small role={feedback.error ? "alert" : "status"}>
        {feedback.error ? <CircleAlert size={14} aria-hidden /> : <CircleCheck size={14} aria-hidden />}
        {feedback.text}
      </small>}
    </div>
  );
}

function ThreadActions({ thread, disabled, onAction }: ControlProps) {
  const { pick } = useI18n();
  const [action, setAction] = useState<CodexThreadAction>();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const description = useId();
  const compact = action === "compact";
  const number = thread.version + 1;
  const compactDisabled = disabled || !thread.active;
  const open = (button: HTMLButtonElement, next: CodexThreadAction) => {
    trigger.current = button;
    setAction(next);
  };
  const dismiss = () => {
    dialog.current?.close();
    setAction(undefined);
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, [action]);

  return (
    <>
      <div className="workbench-thread-actions">
        <button type="button" disabled={compactDisabled} aria-haspopup="dialog"
          title={thread.active ? pick("Compact Thread", "压缩 Thread") : pick("Send a message first", "发消息启用后可压缩")}
          aria-label={pick("Compact Thread", "压缩 Thread")} onClick={event => open(event.currentTarget, "compact")}>
          <Minimize2 size={14} aria-hidden />{pick("Compact", "压缩")}
        </button>
        <button type="button" disabled={disabled} aria-haspopup="dialog"
          title={pick("New Thread", "新建 Thread")} aria-label={pick("New Thread", "新建 Thread")}
          onClick={event => open(event.currentTarget, "reset")}>
          <Plus size={15} aria-hidden />{pick("New", "新建")}
        </button>
      </div>
      {action && <dialog ref={dialog} className="workbench-thread-dialog"
        aria-labelledby={title} aria-describedby={description} onCancel={event => { event.preventDefault(); dismiss(); }}>
        <h2 id={title}>{compact
          ? pick(`Compact Thread #${number}?`, `压缩 Thread #${number}？`)
          : pick("Switch to a new Thread?", "切换到新 Thread？")}</h2>
        <div id={description}>
          {compact ? <p>{pick(
            "This affects everyone in the collection. Codex will replace older context with a summary that may omit some details.",
            "压缩会影响集合所有成员。Codex 会用摘要替代较早的上下文，部分细节可能丢失。",
          )}</p> : <>
            <p>{pick(
              `Everyone in this collection will leave Thread #${number}.`,
              `本集合的所有成员将从 Thread #${number} 切换到新 Thread。`,
            )}</p>
            <p>{pick("Your next message includes workspace context.", "下次发送消息时，Codex 会参考当前工作台的以下内容。")}</p>
            <ul>
              <li><MessagesSquare size={16} aria-hidden />{pick(
                "Excerpts from up to 20 recent turns.",
                "最近 20 轮对话片段。",
              )}</li>
              <li><Paperclip size={16} aria-hidden />{pick(
                "An index of up to 5 recent attachments. Codex reads files as needed.",
                "近期上传的最多 5 个可用附件的索引，按需读取原文。",
              )}</li>
            </ul>
            <p>{pick("Members may see this information in later replies.", "其他成员可能从后续回复中看到这些内容。")}</p>
          </>}
          <p>{pick("CasePilot keeps your history, test designs and cases.", "CasePilot 会保留对话记录、测试设计和用例。")}</p>
        </div>
        <footer>
          <button type="button" onClick={dismiss}>{pick("Cancel", "取消")}</button>
          <button type="button" disabled={compact ? compactDisabled : disabled}
            onClick={() => { dismiss(); onAction(action); }}>
            {compact ? pick("Confirm compaction", "确认压缩") : pick("Create and switch", "新建并切换")}
          </button>
        </footer>
      </dialog>}
    </>
  );
}
