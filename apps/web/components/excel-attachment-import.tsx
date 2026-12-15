"use client";

import { useEffect, useState } from "react";
import { extensions } from "@/extensions/installed";
import { downloadKnowledgeDocument } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { MAX_EXCEL_IMPORT_BYTES, parseTestCaseExcel, type ExcelCaseImportPreview } from "@/lib/test-case-excel";

export type AttachmentImport = {
  preview: ExcelCaseImportPreview;
  defaults: Record<string, string>;
  onImported: (collectionName: string) => void;
};

export function ImportQuestions({ preview, values, onChange, disabled, compact = false }: {
  preview: ExcelCaseImportPreview | null;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  const { locale, pick } = useI18n();
  return extensions.caseImportFields.map(({ key, headers, question, hint }) => {
    if (preview && (preview.errors.length || !preview.cases.some(row => !row.import_fields?.[key]?.trim()))) return null;
    return <label className="case-import__question" key={key}>
      <span>{question[locale]}</span>
      <input type="text" maxLength={120} disabled={disabled}
        placeholder={headers[0] + pick(" (optional)", "（选填）")}
        value={values[key] ?? ""}
        onChange={event => onChange({ ...values, [key]: event.target.value })}
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
      {!compact && <small>{hint[locale]}</small>}
    </label>;
  });
}

// Read the authenticated attachment by ID, including after a refresh. Unrelated
// spreadsheets remain normal chat references and never trigger an import.
export function ExcelAttachmentImport({ id, name, disabled, onReview }: {
  id: string;
  name: string;
  disabled: boolean;
  onReview: (request: AttachmentImport) => void;
}) {
  const { pick } = useI18n();
  const [preview, setPreview] = useState<ExcelCaseImportPreview>();
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [imported, setImported] = useState("");
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const blob = await downloadKnowledgeDocument(id, controller.signal);
      if (controller.signal.aborted || blob.size > MAX_EXCEL_IMPORT_BYTES) return;
      const result = await parseTestCaseExcel(new File([blob], name), extensions.caseImportFields);
      if (!controller.signal.aborted && result.hasCaseHeaders) setPreview(result);
    })().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [id, name, retry]);

  if (failed) return <button className="excel-suggestion-retry" type="button" disabled={disabled}
    onClick={() => { setFailed(false); setRetry(value => value + 1); }}>
    {pick(`Retry reading cases from ${name}`, `重试读取 ${name} 中的用例`)}
  </button>;
  if (!preview) return null;
  const count = preview.cases.length;
  return <div className="excel-suggestion">
    <strong>{name}</strong>
    {imported ? <span role="status">{pick(`Imported ${count} cases into ${imported}`, `已导入 ${count} 条用例到「${imported}」`)}</span> : <>
      <span>{pick(`${count} cases detected`, `已识别 ${count} 条用例`)}</span>
      <ImportQuestions preview={preview} values={defaults} onChange={setDefaults} disabled={disabled} compact />
      <button type="button" disabled={disabled} onClick={() => onReview({ preview, defaults, onImported: setImported })}>
        {preview.errors.length ? pick("Check errors", "查看导入错误") : pick("Review import", "预览导入")}
      </button>
    </>}
  </div>;
}
