"use client";

import { useEffect, useState } from "react";
import { extensions } from "@/extensions/installed";
import { downloadKnowledgeDocument } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import { MAX_EXCEL_IMPORT_BYTES, parseTestCaseExcel, type ExcelCaseImportPreview } from "@/lib/test-case-excel";

export type AttachmentImport = {
  preview: ExcelCaseImportPreview;
  onImported: (collectionName: string, result: ExcelCaseImportPreview) => void;
  onPrepareRepair?: (instruction: string) => void;
};

export function ImportQuestions({ preview, values, onChange, disabled }: {
  preview: ExcelCaseImportPreview | null;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled: boolean;
}) {
  const { locale, pick } = useI18n();
  return extensions.caseImportFields.map(({ key, headers, question, hint }) => {
    if (preview && (preview.blocked || !preview.cases.some(row => !row.import_fields?.[key]?.trim()))) return null;
    return <label className="case-import__question" key={key}>
      <span>{question[locale]}</span>
      <input type="text" maxLength={120} disabled={disabled}
        placeholder={headers[0] + pick(" (optional)", "（选填）")}
        value={values[key] ?? ""}
        onChange={event => onChange({ ...values, [key]: event.target.value })}
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
      <small>{hint[locale]}</small>
    </label>;
  });
}

// Keep the initial source while the upload card transitions to ready. After a
// page reload there is no selected File, so read the authenticated document.
export function ExcelAttachmentImport({ id, name, localFile, disabled, onReview, showReferenceHint }: {
  localFile?: File;
  id: string;
  name: string;
  disabled: boolean;
  onReview: (request: AttachmentImport) => void;
  showReferenceHint: boolean;
}) {
  const { pick } = useI18n();
  const [selectedFile] = useState(localFile);
  const [preview, setPreview] = useState<ExcelCaseImportPreview>();
  const [imported, setImported] = useState("");
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const blob = selectedFile ?? await downloadKnowledgeDocument(id, controller.signal);
      if (controller.signal.aborted || blob.size > MAX_EXCEL_IMPORT_BYTES) return;
      const result = await parseTestCaseExcel(selectedFile ?? new File([blob], name), extensions.caseImportFields);
      if (!controller.signal.aborted && (result.hasCaseHeaders || result.sheet)) setPreview(result);
    })().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [id, name, retry, selectedFile]);

  if (failed) return <button className="excel-suggestion-retry" type="button" disabled={disabled}
    onClick={() => { setFailed(false); setRetry(value => value + 1); }}>
    {pick(`Retry reading cases from ${name}`, `重试读取 ${name} 中的用例`)}
  </button>;
  if (!preview) return null;
  const onImported = (name: string, result: ExcelCaseImportPreview) => {
    setImported(name);
    setPreview(result);
  };
  if (!preview.hasCaseHeaders && !imported) {
    return <button type="button" className="excel-suggestion-retry" disabled={disabled}
      onClick={() => onReview({ preview, onImported })}>
      {pick(`Identify test cases in ${name}`, `识别「${name}」中的用例`)}
    </button>;
  }
  const count = preview.cases.length;
  const pending = preview.issues.length;
  return <div className="excel-suggestion">
    <strong>{name}</strong>
    {imported ? <span role="status">{pick(`Imported ${count} cases into ${imported}`, `已导入 ${count} 条用例到「${imported}」`)}</span> : <>
      <span>{pending
        ? pick(`${count} ready · ${pending} need review`, `可导入 ${count} 条，待补齐 ${pending} 条`)
        : pick(`${count} cases on the first sheet`, `首张表识别到 ${count} 条用例`)}</span>
      {showReferenceHint && <span>{pick("To use as examples, send with your requirement. Import is optional.", "仅作参考时，随需求发送即可，无需导入。")}</span>}
      <button type="button" disabled={disabled} onClick={() => onReview({ preview, onImported })}>
        {preview.blocked ? pick("Check errors", "查看导入错误") : pick("Review import", "预览导入")}
      </button>
    </>}
    {imported && pending > 0 && <button type="button" disabled={disabled} onClick={() => onReview({
      preview: { ...preview, sheet: undefined, ai: undefined, caseRows: [], cases: [], blocked: true, totalRows: pending },
      onImported,
    })}>
      {pick(`Review ${pending} pending rows`, `查看 ${pending} 条待补齐用例`)}
    </button>}
  </div>;
}
