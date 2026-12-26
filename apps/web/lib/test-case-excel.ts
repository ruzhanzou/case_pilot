import type { TestCaseInput } from "@/lib/casepilot-api";

export const MAX_EXCEL_IMPORT_ROWS = 1000;
export const MAX_EXCEL_IMPORT_BYTES = 10 * 1024 * 1024;

export type ExcelCaseColumn = {
  key: string;
  /** The first header is also used for exports. */
  headers: readonly string[];
};

const ORIGINAL_COLUMNS = [
  { key: "title", headers: ["Test_Case_Name", "Title", "用例标题", "用例名称", "测试用例名称", "测试标题", "Test Case Title"], required: true },
  { key: "description", headers: ["Case Description", "Test Case Description", "Description", "用例描述"], required: false },
  { key: "test_procedure", headers: ["Test Procedure", "操作步骤", "测试步骤", "步骤", "测试过程", "Steps", "Test Steps"], required: true },
  { key: "validation", headers: ["Test Validation", "Validation", "Vaildtion", "Test Vaildtion", "预期结果", "预期", "Expected Result", "Expected Results", "Expected"], required: true },
  { key: "automation_info", headers: ["automation_info"], required: false },
] as const;

const ADDITIONAL_COLUMNS = [
  { key: "setup", headers: ["Test Setup", "前置条件", "前提条件", "测试准备", "Precondition", "Preconditions"] },
  { key: "level", headers: ["Level"] },
  { key: "priority", headers: ["Priority", "优先级"] },
  { key: "tags", headers: ["Tag", "Tags", "标签"] },
  { key: "module", headers: ["Module", "Feature Module", "模块", "功能模块", "所属模块"] },
  { key: "case_type", headers: ["Case Type", "用例类型", "测试类型"] },
] as const;

type Field = Exclude<(typeof ORIGINAL_COLUMNS | typeof ADDITIONAL_COLUMNS)[number]["key"], "automation_info" | "level">;
export type ExcelMatch = { column: number; field: Field };
export type ExcelSample = { column: number; header: string; samples: string[] };
export type ExcelEvidence = {
  row: number;
  title: string;
  description: string;
  test_procedure: string;
  validation: string;
  setup: string;
  module: string;
};
export type ExcelSuggestion = { row: number } & Partial<Omit<ExcelEvidence, "row" | "description">>;
export type ExcelRecognition = {
  columns: (columns: ExcelSample[]) => Promise<{ matches: ExcelMatch[] }>;
  suggestions: (rows: ExcelEvidence[], modules: string[]) => Promise<{ suggestions: ExcelSuggestion[] }>;
};

type Sheet = {
  rows: { row: number; values: string[] }[];
  originalColumns: (ExcelCaseColumn & { indexKey: string })[];
  indexes: Map<string, number[]>;
};

type RecognitionResult = {
  matches: ExcelMatch[];
  inferred: Map<number, ExcelSuggestion>;
  incomplete: boolean;
};

export type ExcelCaseImportPreview = {
  fileName: string;
  sheetName: string;
  hasCaseHeaders: boolean;
  totalRows: number;
  cases: TestCaseInput[];
  caseRows: number[];
  sheet?: Sheet;
  ai?: RecognitionResult;
  blocked: boolean;
  headers: string[];
  issues: { row: number; values: string[]; reason: string }[];
  errors: string[];
};

export function withImportDefaults(item: TestCaseInput, defaults: Record<string, string>): TestCaseInput {
  const fields = { ...item.import_fields };
  for (const [key, value] of Object.entries(defaults)) {
    if (value.trim() && !fields[key]?.trim()) fields[key] = value.trim();
  }
  return { ...item, import_fields: fields };
}

function normalizeHeader(value: unknown) {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]/g, "");
}

function textValue(value: unknown) {
  return String(value ?? "").trim();
}

function splitStructuredLines(value: string) {
  return value
    .split(/\r?\n+/)
    .map((item) =>
      item
        .trim()
        .replace(/^(?:\d+(?:\.(?!\d)|[)、])|-(?!\.?\d)|[*•])\s*/, "")
        .trim(),
    )
    .filter(Boolean);
}

// Match casepilot_agent.contracts.is_vague_test_validation. A longer,
// observable assertion can legitimately contain these words.
const placeholderChecks = new Set([
  "正常", "正确", "结果正常", "结果正确", "功能正常", "一切正常", "符合预期",
  "结果符合预期", "符合要求", "验证通过", "测试通过", "asexpected", "worksasexpected", "workscorrectly",
]);

function parsePriority(value: string): TestCaseInput["priority"] | null {
  if (!value) return "P1";
  const normalized = value.toLowerCase().replace(/[\s_-]/g, "");
  if (["p0", "0", "l0", "level0", "critical", "highest", "high", "紧急", "最高", "高", "严重"].includes(normalized)) {
    return "P0";
  }
  if (["p1", "1", "l1", "level1", "medium", "normal", "中", "普通"].includes(normalized)) {
    return "P1";
  }
  if (["p2", "2", "l2", "level2", "low", "低"].includes(normalized)) {
    return "P2";
  }
  return null;
}

function parseTags(value: string): string[] {
  return [...new Set(value.split(/[,，;；\r\n]+/).map((tag) => tag.trim()).filter(Boolean))];
}

export function buildExcelSteps(procedure: string, validation: string) {
  const actions = splitStructuredLines(procedure);
  const expectedResults = splitStructuredLines(validation);
  if (
    actions.length > 1 &&
    actions.length === expectedResults.length
  ) {
    return actions.map((action, index) => ({
      action,
      expected: expectedResults[index],
    }));
  }
  return [{ action: procedure, expected: validation }];
}

export async function parseTestCaseExcel(
  file: File,
  extraColumns: readonly ExcelCaseColumn[] = [],
): Promise<ExcelCaseImportPreview> {
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheetName = workbook.SheetNames[0];
  const blocked = (message: string, totalRows = 0, hasCaseHeaders = false): ExcelCaseImportPreview => ({
    fileName: file.name, sheetName: sheetName ?? "", hasCaseHeaders, totalRows,
    cases: [], caseRows: [], headers: [], issues: [], errors: [message], blocked: true,
  });
  if (!sheetName) {
    return blocked("工作簿中没有可读取的工作表");
  }

  // SheetJS exposes the real, zero-based worksheet row on object rows, even
  // after skipping blank lines. Column letters keep duplicate headers intact.
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown> & { __rowNum__: number }>(workbook.Sheets[sheetName], {
    header: "A",
    defval: "",
    raw: false,
    blankrows: false,
  });
  const columns = Object.keys(rows[0] ?? {});
  const originalHeaders = columns.map(key => String(rows[0][key] ?? ""));
  const headers = originalHeaders.map(normalizeHeader);
  const indexesFor = (...names: string[]) => {
    const aliases = new Set(names.map(normalizeHeader));
    return headers.flatMap((header, i) => aliases.has(header) ? [i] : []);
  };
  const originalColumns = [
    ...ORIGINAL_COLUMNS.map(column => ({ ...column, indexKey: column.key })),
    ...extraColumns.map(column => ({ ...column, indexKey: `extra:${column.key}` })),
  ];
  const indexes = new Map(originalColumns.map(column => [column.indexKey, indexesFor(...column.headers)]));
  for (const column of ADDITIONAL_COLUMNS) indexes.set(column.key, indexesFor(...column.headers));
  const dataRows = rows.slice(1).filter(row => columns.some(key => textValue(row[key])));
  if (!dataRows.length) return blocked("工作表中没有可导入的数据行", 0, true);
  if (dataRows.length > MAX_EXCEL_IMPORT_ROWS) {
    return blocked(`单次最多导入 ${MAX_EXCEL_IMPORT_ROWS} 条用例，当前有 ${dataRows.length} 条`, dataRows.length, true);
  }
  const sheet: Sheet = {
    originalColumns, indexes,
    rows: dataRows.map(record => ({
      row: record.__rowNum__ + 1, values: columns.map(key => String(record[key] ?? "")),
    })),
  };
  return buildPreview({ fileName: file.name, sheetName, headers: originalHeaders }, sheet);
}

function mappedIndexes(sheet: Sheet, matches: ExcelMatch[]) {
  const indexes = new Map(sheet.indexes);
  for (const { column, field } of matches) {
    // A recognized alias can only fill an empty cell after all named aliases.
    const key = field === "priority" ? "level" : field;
    indexes.set(key, [...(indexes.get(key) ?? []), column]);
  }
  return indexes;
}

function readField(indexes: Map<string, number[]>, row: string[], key: string) {
  const column = indexes.get(key)?.find(i => textValue(row[i]));
  return column === undefined ? "" : row[column];
}

function buildPreview(
  { fileName, sheetName, headers }: Pick<ExcelCaseImportPreview, "fileName" | "sheetName" | "headers">,
  sheet: Sheet, ai?: RecognitionResult,
): ExcelCaseImportPreview {
  const indexes = mappedIndexes(sheet, ai?.matches ?? []);
  const requiredColumns = ORIGINAL_COLUMNS.filter(column => column.required);
  const missingColumns = requiredColumns
    .filter(({ key }) => !indexes.get(key)?.length)
    .map(({ headers }) => headers[0]);
  const base = { fileName, sheetName, headers, sheet, ai, totalRows: sheet.rows.length };
  if (missingColumns.length && !ai) {
    return {
      ...base, blocked: true, hasCaseHeaders: missingColumns.length === 1,
      cases: [], caseRows: [], issues: [], errors: [`缺少必填列：${missingColumns.join("、")}`],
    };
  }
  const caseRows: number[] = [];
  const issues: ExcelCaseImportPreview["issues"] = [];
  const cases: TestCaseInput[] = [];

  sheet.rows.forEach(({ row: excelRow, values: row }) => {
    const invalid = (reason: string) => issues.push({ row: excelRow, values: row, reason });
    const raw = (key: string) => readField(indexes, row, key);
    const patch = ai?.inferred.get(excelRow);
    // Only literal workbook values belong in the original import snapshot.
    const importFields: Record<string, string> = {};
    for (const { key, headers, indexKey } of sheet.originalColumns) {
      const value = raw(indexKey);
      if (value.includes("\0") || value.length > 32767) {
        invalid(`第 ${excelRow} 行 ${headers[0]} 含非法空字符或超过 32767 个字符`);
        return;
      }
      if (value) importFields[key] = value;
    }
    const title = raw("title").trim() || patch?.title || "";
    const description = raw("description").trim();
    const procedure = raw("test_procedure").trim() || patch?.test_procedure || "";
    const validation = raw("validation").trim() || patch?.validation || "";
    const resolved = { title, test_procedure: procedure, validation };
    const missingValues = requiredColumns
      .filter(({ key }) => !resolved[key])
      .map(({ headers }) => headers[0]);
    if (missingValues.length) {
      invalid(`第 ${excelRow} 行缺少：${missingValues.join("、")}`);
      return;
    }
    const checks = splitStructuredLines(validation);
    if (!splitStructuredLines(procedure).length) {
      invalid(`第 ${excelRow} 行缺少操作步骤，请在编号后填写具体操作`);
      return;
    }
    if (!checks.length || checks.some(line =>
      placeholderChecks.has(line.replace(/\s/g, "").toLowerCase().replace(/[。.!！]+$/, ""))
    )) {
      invalid(`第 ${excelRow} 行预期结果不具体，请填写可观察的结果`);
      return;
    }
    const setup = raw("setup").trim() || patch?.setup || "";
    const level = raw("level").trim();
    const explicitPriority = raw("priority").trim();
    const tagValue = raw("tags").trim();
    const caseModule = raw("module").trim() || patch?.module || "";
    const caseType = raw("case_type").trim() || "功能";
    if (caseType.length > 40) {
      invalid(`第 ${excelRow} 行 Case Type 超过 40 个字符`);
      return;
    }
    if (title.length > 300) {
      invalid(`第 ${excelRow} 行 Test_Case_Name 超过 300 个字符`);
      return;
    }
    if (description.length > 4000) {
      invalid(`第 ${excelRow} 行 Case Description 超过 4000 个字符`);
      return;
    }
    if (caseModule.length > 160) {
      invalid(`第 ${excelRow} 行 Module 超过 160 个字符`);
      return;
    }
    if (procedure.length > 4000 || validation.length > 4000) {
      invalid(`第 ${excelRow} 行步骤或校验内容超过 4000 个字符`);
      return;
    }
    const priorityValue = explicitPriority || level;
    const priority = parsePriority(priorityValue);
    if (!priority) {
      invalid(`第 ${excelRow} 行 ${explicitPriority ? "Priority" : "Level"} 无法识别：${priorityValue}`);
      return;
    }
    const tags = parseTags(tagValue);
    if (tags.length > 20) {
      invalid(`第 ${excelRow} 行 Tag 超过 20 项`);
      return;
    }
    if (tags.some((tag) => tag.length > 32)) {
      invalid(`第 ${excelRow} 行 Tag 单项超过 32 个字符`);
      return;
    }
    const preconditions = splitStructuredLines(setup);
    if (preconditions.length > 50) {
      invalid(`第 ${excelRow} 行 Test Setup 超过 50 项`);
      return;
    }
    const steps = buildExcelSteps(procedure, validation);
    if (steps.length > 100) {
      invalid(`第 ${excelRow} 行步骤超过 100 项`);
      return;
    }
    caseRows.push(excelRow);
    cases.push({
      import_fields: importFields,
      title,
      description,
      module: caseModule,
      priority,
      case_type: caseType,
      tags,
      preconditions,
      steps,
      source: `Excel 导入：${fileName}`.slice(0, 500),
    });
  });

  return {
    ...base,
    hasCaseHeaders: true,
    cases,
    caseRows,
    blocked: cases.length === 0,
    issues,
    errors: issues.map(issue => issue.reason),
  };
}

function columnSamples(preview: ExcelCaseImportPreview, sheet: Sheet) {
  const known = new Set([...sheet.indexes.values()].flat());
  return preview.headers.flatMap((header, column) => {
    if (known.has(column)) return [];
    const samples: string[] = [];
    for (const { values } of sheet.rows) {
      const value = textValue(values[column]);
      if (value) samples.push(value.slice(0, 160));
      if (samples.length === 3) break;
    }
    return samples.length ? [{ column, header: header.slice(0, 120), samples }] : [];
  });
}

function evidenceBatches(sheet: Sheet, indexes: Map<string, number[]>, modules: Set<string>) {
  const batches: ExcelEvidence[][] = [];
  let batch: ExcelEvidence[] = [];
  let size = 0;
  for (const { row, values } of sheet.rows) {
    const get = (key: string, limit = 4000) => readField(indexes, values, key).trim().slice(0, limit);
    const evidence = {
      row, title: get("title", 300), description: get("description"), module: get("module", 160),
      test_procedure: get("test_procedure"), validation: get("validation"), setup: get("setup"),
    };
    if (evidence.module) modules.add(evidence.module);
    if (!evidence.description && !evidence.test_procedure) continue;
    if (evidence.title && evidence.module && evidence.test_procedure && evidence.validation &&
        (!evidence.description || evidence.setup)) continue;
    const length = JSON.stringify(evidence).length;
    if (batch.length && (batch.length === 40 || size + length > 38_000)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(evidence);
    size += length + 1;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

// Fit columns once for the whole sheet. Suggestions always use physical row numbers.
export async function recognizeExcel(
  preview: ExcelCaseImportPreview, api: ExcelRecognition, progress?: (current: number, total: number) => void,
): Promise<ExcelCaseImportPreview> {
  const { sheet } = preview;
  if (!sheet) return preview;
  const samples = columnSamples(preview, sheet);
  const ai: RecognitionResult = { matches: [], inferred: new Map(), incomplete: samples.length > 64 };
  if (samples.length) {
    const columns = samples.slice(0, 64);
    const { matches } = await api.columns(columns);
    ai.matches = matches.filter(({ column }) => columns.some(c => c.column === column));
  }
  const modules = new Set<string>();
  const batches = evidenceBatches(sheet, mappedIndexes(sheet, ai.matches), modules);
  for (const [index, rows] of batches.entries()) {
    progress?.(index + 1, batches.length);
    try {
      const { suggestions } = await api.suggestions(rows, [...modules].slice(0, 40));
      for (const item of suggestions) {
        const source = rows.find(r => r.row === item.row);
        if (!source) continue;
        const patch: ExcelSuggestion = { row: item.row };
        if (!source.title && item.title) patch.title = item.title;
        if (!source.module && item.module) {
          patch.module = item.module;
          modules.add(item.module);
        }
        for (const key of ["test_procedure", "validation", "setup"] as const) {
          const quote = item[key];
          if (!source[key] && quote && source.description.includes(quote)) patch[key] = quote;
        }
        if (Object.keys(patch).length > 1) ai.inferred.set(item.row, patch);
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      // Keep successful mappings and batches, without retrying every row during an outage.
      if (!ai.inferred.size && !ai.matches.length) throw error;
      ai.incomplete = true;
      break;
    }
  }
  return buildPreview(preview, sheet, ai);
}
