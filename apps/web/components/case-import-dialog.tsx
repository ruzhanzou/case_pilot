"use client";

import { CollectionFields, useCollectionFields } from "@/components/collection-fields";
import { ImportQuestions, type AttachmentImport } from "@/components/excel-attachment-import";
import { extensions } from "@/extensions/installed";
import { excelRecognitionApi, type CaseCollectionDto, type TestCaseInput } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import {
  MAX_EXCEL_IMPORT_BYTES,
  MAX_EXCEL_IMPORT_ROWS,
  parseTestCaseExcel,
  recognizeExcel,
  withImportDefaults,
  type ExcelCaseImportPreview,
} from "@/lib/test-case-excel";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  LoaderCircle,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

type CaseImportDialogProps = {
  spaceId: string;
  collection?: CaseCollectionDto;
  collections: CaseCollectionDto[];
  attachment?: AttachmentImport;
  saving: boolean;
  onClose: () => void;
  onImport: (preview: ExcelCaseImportPreview, collectionId: string, newName: string, customFields?: Record<string, string>) => Promise<unknown>;
};

const EXCEL_ACCEPT =
  ".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel";

export function CaseImportDialog({
  spaceId,
  collection,
  collections,
  attachment,
  saving,
  onClose,
  onImport,
}: CaseImportDialogProps) {
  const { pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ExcelCaseImportPreview | null>(attachment?.preview ?? null);
  const [original, setOriginal] = useState<ExcelCaseImportPreview | null>(null);
  const [progress, setProgress] = useState("");
  const [page, setPage] = useState(0);
  const request = useRef<AbortController | null>(null);
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [target, setTarget] = useState(collections.length ? "" : "new");
  const [newName, setNewName] = useState("");
  const collectionFields = useCollectionFields();
  const targetId = collection?.id ?? target;
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => {
      request.current?.abort();
      dialog.close();
    };
  }, []);

  const readFile = async (file?: File) => {
    if (!file || parsing || saving || progress) return;
    setOriginal(null);
    setPage(0);
    setParsing(true);
    setError("");
    setPreview(null);
    try {
      if (!/\.xlsx?$/i.test(file.name)) {
        throw new Error(pick("Choose an .xlsx or .xls file", "请选择 .xlsx 或 .xls 文件"));
      }
      if (file.size > MAX_EXCEL_IMPORT_BYTES) {
        throw new Error(pick("Excel files cannot exceed 10 MB", "Excel 文件不能超过 10 MB"));
      }
      setPreview(await parseTestCaseExcel(file, extensions.caseImportFields));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : pick("Failed to parse the Excel file", "Excel 文件解析失败"));
    } finally {
      setParsing(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const recognize = async () => {
    if (!preview?.sheet || request.current || saving) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setProgress(pick("Identifying columns…", "正在识别列…"));
    try {
      const result = await recognizeExcel(preview, excelRecognitionApi(spaceId, controller.signal),
        (batch, total) => setProgress(pick(`Reviewing batch ${batch}/${total}…`, `正在整理用例 ${batch}/${total}…`)));
      if (controller.signal.aborted) return;
      setOriginal(preview);
      setPreview(result);
      setPage(0);
    } catch {
      if (!controller.signal.aborted) setError(pick(
        "AI recognition is unavailable. The original preview is unchanged. Check the model configuration or try again.",
        "AI 识别暂不可用，已保留原表预览。请检查模型配置或稍后重试。",
      ));
    } finally {
      request.current = null;
      setProgress("");
    }
  };

  const fieldLabels = {
    title: pick("Title", "用例名称"), module: pick("Module", "模块"), setup: pick("Preconditions", "前置条件"),
    test_procedure: pick("Procedure", "操作步骤"), validation: pick("Validation", "预期结果"),
    description: pick("Description", "用例描述"), tags: pick("Tags", "标签"),
    case_type: pick("Type", "用例类型"), priority: pick("Priority", "优先级"),
  };
  const pageSize = 10;
  const canImport = Boolean(
    preview && preview.cases.length && !preview.blocked && !saving && !parsing && !progress &&
    (targetId === "new" ? newName.trim() : collections.some(item => item.id === targetId)),
  );
  const withDefaults = (item: TestCaseInput) => withImportDefaults(item, defaults);
  const downloadIssues = async (data: ExcelCaseImportPreview) => {
    try {
      const XLSX = await import("xlsx");
      const workbook = XLSX.utils.book_new();
      // Export displayed text only. Never copy formulas or include already valid cases.
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        data.headers, ...data.issues.map(issue => issue.values),
      ]), pick("To complete", "待补齐"));
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        [pick("Original row", "原表行号"), pick("Issue", "待处理问题")],
        ...data.issues.map(issue => [issue.row, issue.reason]),
      ]), pick("Issues", "问题清单"));
      XLSX.writeFile(workbook, data.fileName.replace(/\.xlsx?$/i, "") + pick("-pending.xlsx", "-待补齐.xlsx"));
    } catch {
      setError(pick("Could not export pending rows. Keep the original file.", "导出失败，请保留原表并核对待补齐行。"));
    }
  };
  const prepareRepair = (data: ExcelCaseImportPreview) => {
    const rows = data.issues.map(issue => issue.row);
    const file = JSON.stringify(data.fileName);
    onClose();
    attachment?.onPrepareRepair?.(pick(
      `Review only rows ${rows.join(", ")} of the first sheet of ${file}. Preserve existing facts. Use the supplied requirements to propose complete drafts for review. List unresolved questions by original row. Do not invent results, repeat complete rows or import anything.`,
      `请只核对附件 ${file} 首个工作表的第 ${rows.join("、")} 行。保留原有事实，依据已提供的需求补齐为待审候选。缺少依据时按原行号列出待确认问题，不编造预期，不重复生成完整行，不直接入库。`,
    ));
  };

  return (
      <dialog
        ref={dialogRef}
        className="management-modal case-import"
        aria-labelledby="case-import-title"
        onCancel={event => {
          event.preventDefault();
          if (!saving) onClose();
        }}
      >
        <header className="management-modal__header">
          <div>
            <span className="management-kicker">{collection?.name ?? pick("From conversation", "来自对话附件")}</span>
            <h2 id="case-import-title">{pick("Import test cases from Excel", "从 Excel 导入用例")}</h2>
          </div>
          <button
            type="button"
            className="management-icon-button"
            onClick={onClose}
            disabled={saving}
            aria-label={pick("Close import dialog", "关闭导入窗口")}
          >
            <X size={19} />
          </button>
        </header>

        <div className="case-import__body">
          {!collection && <div className="case-import__target">
            <label>{pick("Target collection", "目标用例集合")}
              <select value={target} disabled={saving} onChange={event => setTarget(event.target.value)}>
                <option value="" disabled>{pick("Choose a collection", "请选择用例集合")}</option>
                {collections.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                <option value="new">{pick("Create a collection", "新建用例集合")}</option>
              </select>
            </label>
            {target === "new" && <label>{pick("Collection name", "集合名称")}
              <input value={newName} disabled={saving} maxLength={160} onChange={event => setNewName(event.target.value)} />
            </label>}
            {target === "new" && (
              <CollectionFields {...collectionFields.inputs} disabled={saving} />
            )}
          </div>}
          {!preview && <button
            type="button"
            className="case-import__dropzone"
            onClick={() => inputRef.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              void readFile(event.dataTransfer.files[0]);
            }}
            disabled={parsing || saving}
          >
            {parsing ? (
              <LoaderCircle className="auth-spinner" size={28} />
            ) : (
              <FileSpreadsheet size={30} />
            )}
            <strong>{parsing ? pick("Parsing workbook…", "正在解析工作簿…") : pick("Choose or drop an Excel file", "选择或拖入 Excel 文件")}</strong>
            <span>{pick("Supports .xlsx and .xls up to 10 MB; reads the first worksheet", "支持 .xlsx、.xls，文件不超过 10 MB；读取第一个工作表")}</span>
          </button>}
          <input
            ref={inputRef}
            className="case-import__file-input"
            type="file"
            accept={EXCEL_ACCEPT}
            onChange={(event) => void readFile(event.target.files?.[0])}
          />

          {!preview && <div className="case-import__columns">
            <strong>{pick("Standard headers", "标准表头")}</strong>
            <div>
              <span className="is-required">Title / Test_Case_Name / 用例标题 / 用例名称 {pick("required", "必填")}</span>
              <span>Description / Case Description / 用例描述 {pick("optional", "选填")}</span>
              <span>Test Setup / 前置条件</span>
              <span className="is-required">Test Procedure / 操作步骤 / 测试步骤 {pick("required", "必填")}</span>
              <span className="is-required">Validation / Vaildtion / Test Validation / 预期结果 {pick("required", "必填")}</span>
              <span>automation_info</span>
              {extensions.caseImportFields.map(({ key, headers }) => <span key={key}>{headers[0]}</span>)}
              <span>Priority / Level / 优先级</span>
              <span>Tag / Tags / 标签</span>
              <span>Module / 模块</span>
              <span>Case Type / 用例类型</span>
            </div>
            <p>{pick(
              "For other headers or missing modules, choose AI recognition after selecting a file.",
              "表头不同或缺少模块时，选择文件后可用 AI 识别与补齐。",
            )}</p>
            <p>
              {pick(
                `Priority or Level accepts P0/P1/P2, 0/1/2, High/Medium/Low, or 高/中/低. Priority takes precedence; blank values default to P1. Separate tags with commas, semicolons, or newlines. Up to ${MAX_EXCEL_IMPORT_ROWS} rows per import.`,
                `Priority 或 Level 支持 P0/P1/P2、0/1/2、High/Medium/Low 或高/中/低；优先读取 Priority，留空按 P1 导入。标签可用逗号、分号或换行分隔。单次最多 ${MAX_EXCEL_IMPORT_ROWS} 条。`,
              )}
            </p>
          </div>}
          <ImportQuestions preview={preview} values={defaults} onChange={setDefaults} disabled={saving} />

          {error && (
            <div className="case-import__message is-error">
              <AlertCircle size={17} />
              <span>{error}</span>
            </div>
          )}

          {preview && (
            <div className="case-import__preview">
              <div className="case-import__preview-head">
                <div>
                  {preview.errors.length ? (
                    <AlertCircle size={18} />
                  ) : (
                    <CheckCircle2 size={18} />
                  )}
                  <span>
                    <strong>{preview.fileName}</strong>
                    <small>
                      {pick(
                        `Worksheet “${preview.sheetName}” · ${preview.totalRows} rows · ${preview.cases.length} ready`,
                        `工作表“${preview.sheetName}” · ${preview.totalRows} 行 · 可导入 ${preview.cases.length} 条`,
                      )}
                    </small>
                  </span>
                </div>
                {!attachment && <button type="button" disabled={saving || parsing || !!progress} onClick={() => inputRef.current?.click()}>
                  {pick("Choose another", "重新选择")}
                </button>}
              </div>

              {preview.sheet && <div className="case-import__ai">
                <div aria-live="polite">
                  {preview.ai ? <>
                    <strong>{pick(
                      `${preview.ai.matches.length} columns matched · ${preview.ai.inferred.size} rows with suggestions`,
                      `识别 ${preview.ai.matches.length} 列 · ${preview.ai.inferred.size} 行有补齐建议`,
                    )}</strong>
                    {preview.ai.matches.map(({ column, field }) =>
                      <span key={column}>{preview.headers[column] || `#${column + 1}`} → {fieldLabels[field]}</span>)}
                    {preview.ai.incomplete && <span role="alert">{pick(
                      "Recognition stopped early. Check the remaining rows or restore the original and retry.",
                      "部分数据未完成识别，请核对其余行，或恢复原表后重试。",
                    )}</span>}
                  </> : <span>{progress || pick(
                    "Send unfamiliar columns with sample values and rows needing completion to the model. Keep original values and group cases with blank modules for the mind map.",
                    "将未识别列的样本和待补齐行发给模型，保留原表已有值，为缺少模块的用例归纳脑图分组。",
                  )}</span>}
                </div>
                {original ? <button className="management-button" type="button" disabled={saving}
                  onClick={() => { setPreview(original); setOriginal(null); setPage(0); }}>
                  {pick("Restore original", "恢复原表")}
                </button> : <button className="management-button" type="button" disabled={saving || !!progress}
                  onClick={() => void recognize()}>
                  {progress ? <LoaderCircle className="auth-spinner" size={15} /> : <Sparkles size={15} />}
                  {pick("Recognize and fill with AI", "AI 识别与补齐")}
                </button>}
              </div>}

              {preview.issues.length > 0 && <div className="case-import__pending">
                <strong>{pick(`${preview.issues.length} rows need review`, `${preview.issues.length} 条待补齐`)}</strong>
                <span>{pick(
                  "These rows will be skipped. Correct the first sheet of the download and import it separately.",
                  "本次跳过以下行。下载后补齐第一张表，单独导入即可。",
                )}</span>
                <button type="button" disabled={saving} onClick={() => void downloadIssues(preview)}>
                  {pick("Download pending rows", "下载待补齐用例")}
                </button>
                {attachment?.onPrepareRepair && <button type="button" disabled={saving} onClick={() => prepareRepair(preview)}>
                  {pick("Draft AI repair request", "填写 AI 补齐指令")}
                </button>}
              </div>}
              {!!preview.errors.length && (
                <div className="case-import__errors">
                  {preview.errors.map((item) => (
                    <p key={item}>{item}</p>
                  ))}
                </div>
              )}

              {!preview.blocked && (
                <>
                  <div className="case-import__table-wrap">
                    <table className="case-import__table">
                      <thead>
                        <tr>
                          <th>{pick("Row", "原行")}</th>
                          <th>{fieldLabels.title}</th>
                          <th>{fieldLabels.module}</th>
                          <th>{fieldLabels.test_procedure}</th>
                          <th>{fieldLabels.validation}</th>
                          <th>{fieldLabels.setup}</th>
                          <th>{fieldLabels.description}</th>
                          {extensions.caseImportFields.map(({ key, headers }) => <th key={key}>{headers[0]}</th>)}
                          <th>{fieldLabels.priority}</th>
                          <th>{fieldLabels.case_type}</th>
                          <th>{fieldLabels.tags}</th>
                          <th>automation_info</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.cases.slice(page * pageSize, (page + 1) * pageSize).map(withDefaults).map((testCase, i) => {
                          const index = page * pageSize + i;
                          const row = preview.caseRows[index];
                          const patch = preview.ai?.inferred.get(row);
                          const mark = <small className="case-import__mark">AI</small>;
                          return <tr key={row}>
                            <td>{row}</td>
                            <td>{patch?.title && mark}{testCase.title}</td>
                            <td>{patch?.module && mark}{patch?.module
                              ? <input aria-label={pick(`Module for row ${row}`, `第 ${row} 行模块`)}
                                  placeholder={pick("Uncategorized", "未分类")}
                                  maxLength={160} disabled={saving} value={testCase.module}
                                  onChange={event => {
                                    const cases = preview.cases.slice();
                                    cases[index] = { ...cases[index], module: event.target.value };
                                    setPreview({ ...preview, cases });
                                  }} />
                              : testCase.module || "—"}</td>
                            <td>{patch?.test_procedure && mark}{testCase.import_fields?.test_procedure ?? patch?.test_procedure}</td>
                            <td>{patch?.validation && mark}{testCase.import_fields?.validation ?? patch?.validation}</td>
                            <td>{patch?.setup && mark}{testCase.preconditions.join("\n") || "—"}</td>
                            <td>{testCase.description || "—"}</td>
                            {extensions.caseImportFields.map(({ key }) => <td key={key}>{testCase.import_fields?.[key] || "—"}</td>)}
                            <td>{testCase.priority}</td>
                            <td>{testCase.case_type}</td>
                            <td>{testCase.tags.join("、") || "—"}</td>
                            <td>{testCase.import_fields?.automation_info || "—"}</td>
                          </tr>;
                        })}
                      </tbody>
                    </table>
                  </div>
                  {preview.cases.length > pageSize && <div className="case-import__pages">
                    <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>{pick("Previous", "上一页")}</button>
                    <span>{page + 1} / {Math.ceil(preview.cases.length / pageSize)}</span>
                    <button type="button" disabled={(page + 1) * pageSize >= preview.cases.length}
                      onClick={() => setPage(page + 1)}>{pick("Next", "下一页")}</button>
                  </div>}
                </>
              )}
            </div>
          )}
        </div>

        <footer className="management-modal__footer">
          <button
            type="button"
            className="management-button"
            onClick={onClose}
            disabled={saving}
          >
            {pick("Cancel", "取消")}
          </button>
          <button
            type="button"
            className="management-button management-button--primary"
            disabled={!canImport}
            onClick={async () => {
              if (!preview || !canImport) return;
              setError("");
              try {
                await onImport({ ...preview, cases: preview.cases.map(withDefaults) }, targetId, newName.trim(),
                  targetId === "new" ? collectionFields.changes : undefined);
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : pick("Failed to import test cases", "用例导入失败"));
              }
            }}
          >
            {saving ? (
              <LoaderCircle className="auth-spinner" size={16} />
            ) : (
              <Upload size={16} />
            )}
            {preview && !preview.blocked && preview.issues.length
              ? pick(`Import only ${preview.cases.length} complete cases`, `仅导入 ${preview.cases.length} 条完整用例`)
              : pick(`Import ${preview?.cases.length || 0} test cases`, `导入 ${preview?.cases.length || 0} 条用例`)}
          </button>
        </footer>
      </dialog>
  );
}
