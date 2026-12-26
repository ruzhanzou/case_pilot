"use client";

import { useEffect, useRef, useState } from "react";
import { isImageAttachment, isVideoAttachment } from "@/lib/image-attachments";
import { FileText, Film, FileSpreadsheet, ImageOff, CircleAlert, LoaderCircle, X } from "lucide-react";
import { mediaPreviewUrl, publicErrorMessage } from "@/lib/casepilot-api";
import { ExcelAttachmentImport, type AttachmentImport } from "@/components/excel-attachment-import";
import { MAX_EXCEL_IMPORT_BYTES } from "@/lib/test-case-excel";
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

export type UploadAttachment = ConversationAttachment & {
  documentId?: string;
  localFile: File;
  percent: number;
  status: "uploading" | "processing" | "failed";
};

// The upload response follows multipart order. Names alone are not unique.
export function bindStoredFiles(current: UploadAttachment[], entries: { id: string }[], documentIds: string[]) {
  if (entries.length !== documentIds.length) return current;
  const stored = new Map(entries.map(({ id }, index) => [id, documentIds[index]]));
  return current.map(item => stored.has(item.id) ? { ...item, documentId: stored.get(item.id) } : item);
}

function Thumbnail({ file, localFile }: { file: ConversationAttachment; localFile?: File }) {
  const ref = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!localFile || !ref.current) return;
    const url = URL.createObjectURL(localFile);
    ref.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [localFile]);
  if (failed) return <ImageOff size={20} aria-hidden="true" />;
  // eslint-disable-next-line @next/next/no-img-element -- Authenticated media requires browser cookies.
  return <img ref={ref} loading="lazy" src={localFile ? undefined : mediaPreviewUrl(file.id)}
    alt="" onError={() => setFailed(true)} />;
}

function AttachmentCard({ file, upload, onPreview, onRemove, stopReferencing, disabled }: {
  file: ConversationAttachment;
  upload?: UploadAttachment;
  onPreview?: () => void;
  onRemove?: (id: string) => void;
  stopReferencing: boolean;
  disabled: boolean;
}) {
  const { pick } = useI18n();
  const ready = file.status === "ready";
  const expired = file.status === "expired";
  const invalid = expired || file.status === "failed";
  const video = isVideoAttachment(file);
  const sheet = /\.(xlsx?|csv)$/i.test(file.name);
  const thumbnail = isImageAttachment(file) && !invalid;
  const Icon = video ? Film : sheet ? FileSpreadsheet : FileText;
  const extension = file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase();
  const size = file.size >= 1024 * 1024
    ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.ceil(file.size / 1024))} KB`;
  const status = ready ? (video ? pick("Preview only", "仅供预览") : pick("Ready", "已就绪"))
    : expired ? pick("Expired · upload again to use in new requests", "已过期，新任务使用前请重新上传")
    : file.status === "failed" ? (upload ? pick("Upload failed. Try again.", "上传失败，请重试")
      : file.error_code ? publicErrorMessage(file.error_code) : pick("Processing failed. Please upload again.", "解析失败，请重新上传"))
    : upload?.status === "uploading" ? pick(`Uploading ${upload.percent}%`, `上传中 ${upload.percent}%`)
    : /\.xlsx?$/i.test(file.name) ? pick("Organizing Excel cases…", "正在识别整理 Excel 用例…")
    : pick("Uploaded · Preparing…", "已上传 · 正在解析…");
  const removeLabel = stopReferencing
    ? pick(`Stop referencing ${file.name}`, `停止引用 ${file.name}`)
    : pick(`Remove ${file.name}`, `移除 ${file.name}`);
  const label = [file.name, size, status].join(" · ");
  return <div className="principle-attachment" data-status={file.status}
    data-kind={thumbnail ? "image" : video ? "video" : sheet ? "sheet" : "document"}>
    <button type="button" className="attachment-open" title={label} disabled={expired || !onPreview}
      aria-label={pick(`Preview ${file.name}`, `预览 ${file.name}`)} onClick={onPreview}>
      {thumbnail ? <Thumbnail file={file} localFile={upload?.localFile} /> :
        <span className="principle-attachment__icon" aria-hidden="true">
          {invalid ? <CircleAlert size={18} /> : ready ? <Icon size={18} /> : <LoaderCircle size={18} className="auth-spinner" />}
        </span>}
      {thumbnail && !ready && <LoaderCircle size={18} className="auth-spinner" aria-hidden="true" />}
      <span className="principle-attachment__body">
        <strong>{file.name}</strong>
        <span role={ready ? undefined : "status"}>
          {ready && !video ? <>{extension && `${extension} · `}{size}<span className="sr-only"> · {status}</span></> : status}
        </span>
      </span>
    </button>
    {upload?.status === "uploading" && <progress aria-label={pick(`Upload progress for ${file.name}`, `${file.name} 上传进度`)} value={upload.percent} max={100} />}
    {onRemove && <button className="principle-attachment__remove" type="button" disabled={disabled}
      onClick={() => onRemove(file.id)} aria-label={removeLabel} title={removeLabel}>
      <X size={13} strokeWidth={2.3} aria-hidden="true" />
    </button>}
  </div>;
}

export function ConversationAttachments({
  metadata, onOpenFile, removableIds, pending = false, active = false, onRemove, disabled = false,
  uploads = [], onDismissUpload, onImportExcel, excelReference,
}: {
  metadata: Record<string, unknown>;
  onOpenFile: (id: string) => void;
  removableIds?: string[];
  pending?: boolean;
  active?: boolean;
  onRemove?: (id: string) => void;
  disabled?: boolean;
  uploads?: UploadAttachment[];
  onImportExcel?: (request: AttachmentImport) => void;
  excelReference?: { build: boolean; disabled: boolean; onStart: () => void };
  onDismissUpload?: (id: string) => void;
}) {
  const { pick } = useI18n();
  const files: ConversationAttachment[] = Array.isArray(metadata.attachments) ? metadata.attachments : [];
  const [image, setImage] = useState<ConversationAttachment>();
  const [failed, setFailed] = useState(false);
  if (!files.length && !uploads.length) return null;
  const sheets = pending ? files.filter(file => /\.xlsx?$/i.test(file.name)) : [];
  const stored = new Map(uploads.filter(item => item.documentId && item.status === "processing")
    .map(item => [item.documentId, item.localFile]));
  return <div className="principle-attachments" data-variant={pending ? "pending" : active ? "active" : "sent"}
    aria-label={pending ? pick("Pending attachments", "待发送附件") : active ? pick("Active reference attachments", "当前引用附件") : pick("Conversation attachments", "对话附件")}>
    {active && <p className="principle-attachments__hint">{pick("These files remain available to later messages. Remove a file to stop using it as evidence.", "后续消息仍会使用这些附件作为依据。移除后将停止引用。")}</p>}
    {sheets.some(file => file.status === "ready") && excelReference && <div className="excel-suggestion excel-reference">
      <span>{excelReference.build
        ? pick("Review requirements before drafting. No import.", "仅作参考，核对需求后再生成候选。")
        : pick("Draft new cases without importing the originals.", "按需求生成新候选，不导入表中原用例。")}</span>
      <button type="button" disabled={disabled || excelReference.disabled} onClick={excelReference.onStart}>
        {excelReference.build ? pick("Build context from Excel", "用 Excel 构建上下文") : pick("Draft from Excel", "参考 Excel 生成")}
      </button>
    </div>}
    {files.filter(file => !uploads.some(upload => upload.name === file.name && upload.status !== "failed")).map(file =>
      <AttachmentCard key={file.id} file={file} disabled={disabled} stopReferencing={!!removableIds}
        onRemove={!removableIds || removableIds.includes(file.id) ? onRemove : undefined}
        onPreview={() => {
          if (!isImageAttachment(file)) return onOpenFile(file.id);
          setFailed(false);
          setImage(file);
        }} />)}
    {uploads.map(upload => <AttachmentCard key={upload.id} file={upload} upload={upload} disabled={disabled}
      stopReferencing={false} onRemove={upload.status === "failed" ? onDismissUpload : undefined} />)}
    {onImportExcel && sheets.map(file => {
      const localFile = stored.get(file.id);
      if (file.size > MAX_EXCEL_IMPORT_BYTES || (!localFile && file.status !== "ready")) return null;
      return <ExcelAttachmentImport key={file.id} id={file.id} name={file.name} localFile={localFile}
        disabled={disabled && !localFile} onReview={onImportExcel} showReferenceHint={!excelReference} />;
    })}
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
