"use client";

import { useEffect, useRef, useState } from "react";
import { isImageAttachment, isVideoAttachment } from "@/lib/image-attachments";
import { FileText, Film, CheckCircle2, CircleAlert, LoaderCircle, X } from "lucide-react";
import { mediaPreviewUrl, publicErrorMessage } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";

export type ConversationAttachment = {
  id: string;
  name: string;
  size: number;
  status: string;
  error_code?: string | null;
};

export function activeConversationAttachments(conversation: {
  context: Record<string, unknown>;
  messages: Array<{ metadata: Record<string, unknown> }>;
} | null): ConversationAttachment[] {
  if (!conversation) return [];
  const activeIds = new Set(
    (Array.isArray(conversation.context.document_ids)
      ? conversation.context.document_ids : []).map(String),
  );
  const pendingIds = new Set(
    (Array.isArray(conversation.context.pending_attachments)
      ? conversation.context.pending_attachments : [])
      .map((file: { id?: unknown }) => String(file.id ?? "")),
  );
  const active = new Map<string, ConversationAttachment>();
  for (const message of conversation.messages) {
    const files = Array.isArray(message.metadata.attachments)
      ? message.metadata.attachments as ConversationAttachment[] : [];
    for (const file of files) {
      if (activeIds.has(file.id) && !pendingIds.has(file.id)) active.set(file.id, file);
    }
  }
  return [...active.values()];
}

export function ConversationAttachments({
  metadata, onOpenFile, removableIds, pending = false, active = false, onRemove, disabled = false,
}: {
  metadata: Record<string, unknown>;
  onOpenFile: (id: string) => void;
  removableIds?: string[];
  pending?: boolean;
  active?: boolean;
  onRemove?: (id: string) => void;
  disabled?: boolean;
}) {
  const { pick } = useI18n();
  const files = Array.isArray(metadata.attachments) ? metadata.attachments : [];
  const [image, setImage] = useState<ConversationAttachment>();
  const [failed, setFailed] = useState(false);
  if (!files.length) return null;
  return <div className="principle-attachments" aria-label={pending ? pick("Pending attachments", "待发送附件") : active ? pick("Active reference attachments", "当前引用附件") : pick("Conversation attachments", "对话附件")}>
    {active && <p className="principle-attachments__hint">{pick("These files remain available to later messages. Remove a file to stop using it as evidence.", "后续消息仍会使用这些附件作为依据；移除后将停止引用。")}</p>}
    {files.map((file: ConversationAttachment) => (
      <div key={file.id} className="principle-attachment" data-status={file.status}>
        <button type="button" className="attachment-open" disabled={file.status === "expired"}
          aria-label={pick(`Preview ${file.name}`, `预览 ${file.name}`)}
          onClick={() => {
            if (!isImageAttachment(file)) return onOpenFile(file.id);
            setFailed(false);
            setImage(file);
          }}>
          {isImageAttachment(file) && file.status !== "expired"
            // eslint-disable-next-line @next/next/no-img-element -- Authenticated media requires browser cookies.
            ? <img loading="lazy" src={mediaPreviewUrl(file.id)} width={46} height={46} alt="" />
            : isVideoAttachment(file) ? <Film size={20} /> : <FileText size={20} />}
          <span className="principle-attachment__body">
            <strong>{file.name}</strong>
            <span>{Math.max(1, Math.ceil(file.size / 1024))} KB · {file.status === "ready"
              ? isVideoAttachment(file) ? pick("Preview only", "仅供预览") : pick("Ready", "已就绪") : file.status === "expired"
                ? pick("Expired · upload again to use in new requests", "已过期，新任务使用前请重新上传") : file.status === "failed"
                ? file.error_code ? publicErrorMessage(file.error_code) : pick("Processing failed. Please upload again.", "解析失败，请重新上传")
                : /\.xlsx?$/i.test(file.name) ? pick("Organizing Excel cases…", "正在识别整理 Excel 用例…") : pick("Uploaded · Preparing…", "已上传 · 正在解析…")}</span>
          </span>
        </button>
        {file.status === "ready" ? <CheckCircle2 size={17} aria-hidden="true" />
          : ["failed", "expired"].includes(file.status) ? <CircleAlert size={17} aria-hidden="true" />
            : <LoaderCircle size={17} className="auth-spinner" aria-hidden="true" />}
        {onRemove && (!removableIds || removableIds.includes(file.id)) && <button className="principle-attachment__remove" type="button" disabled={disabled} onClick={() => onRemove(file.id)} aria-label={removableIds ? pick(`Stop referencing ${file.name}`, `停止引用 ${file.name}`) : pick(`Remove ${file.name}`, `移除 ${file.name}`)}><X size={16} aria-hidden="true" /></button>}
      </div>
    ))}
    {image && <PreviewDialog title={image.name} onClose={() => setImage(undefined)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- Authenticated media requires browser cookies. */}
      <img hidden={failed} className="chat-full-image" src={mediaPreviewUrl(image.id)} alt={image.name} onError={() => setFailed(true)} />
      {failed && <p role="alert">{pick("Image unavailable. Refresh or upload it again.", "图片加载失败，请刷新或重新上传。")}</p>}
    </PreviewDialog>}
  </div>;
}

export function PreviewDialog({ title, children, onClose }: {
  title: string; children: React.ReactNode; onClose: () => void;
}) {
  const { pick } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="chat-preview" ref={ref} aria-label={title}
    onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section>
      <header><strong>{title}</strong>
        <button type="button" aria-label={pick("Close preview", "关闭预览")} onClick={onClose}><X size={18} /></button>
      </header>
      {children}
    </section>
  </dialog>;
}
