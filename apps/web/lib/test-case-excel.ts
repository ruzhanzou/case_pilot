import type { TestCaseInput } from "@/lib/casepilot-api";

export const MAX_EXCEL_IMPORT_ROWS = 1000;
export const MAX_EXCEL_IMPORT_BYTES = 10 * 1024 * 1024;

export type ExcelCaseColumn = {
  key: string;
  /** The first header is also used for exports. */
  headers: readonly string[];
};

const ORIGINAL_COLUMNS = [
  { key: "title", headers: ["Test_Case_Name", "Title", "用例标题", "用例名称"], required: true },
  { key: "description", headers: ["Case Description", "Test Case Description", "Description", "用例描述"], required: false },
  { key: "test_procedure", headers: ["Test Procedure", "操作步骤", "测试步骤"], required: true },
  { key: "validation", headers: ["Test Validation", "Validation", "Vaildtion", "Test Vaildtion", "预期结果"], required: true },
  { key: "automation_info", headers: ["automation_info"], required: false },
] as const;

export type ExcelCaseImportPreview = {
  fileName: string;
  sheetName: string;
  hasCaseHeaders: boolean;
  totalRows: number;
  cases: TestCaseInput[];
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
  if (!sheetName) {
    return {
      fileName: file.name,
      sheetName: "",
      hasCaseHeaders: false,
      totalRows: 0,
      cases: [],
      errors: ["工作簿中没有可读取的工作表"],
    };
  }

  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
    header: 1,
    defval: "",
    raw: false,
    blankrows: false,
  });
  const headers = (rows[0] ?? []).map(normalizeHeader);
  const indexesFor = (...names: string[]) => {
    const aliases = new Set(names.map(normalizeHeader));
    return headers.flatMap((header, i) => aliases.has(header) ? [i] : []);
  };
  const originalColumns = [...ORIGINAL_COLUMNS, ...extraColumns].map(column => ({
    ...column, indexes: indexesFor(...column.headers),
  }));
  const setupIndexes = indexesFor("Test Setup", "前置条件");
  const levelIndexes = indexesFor("Level");
  const priorityIndexes = indexesFor("Priority", "优先级");
  const tagIndexes = indexesFor("Tag", "Tags", "标签");
  const moduleIndexes = indexesFor("Module", "Feature Module", "模块", "功能模块");

  const requiredColumns = originalColumns.filter(column => "required" in column && column.required);
  const missingColumns = requiredColumns
    .filter(({ indexes }) => !indexes.length)
    .map(({ headers }) => headers[0]);
  if (missingColumns.length) {
    return {
      fileName: file.name,
      sheetName,
      hasCaseHeaders: missingColumns.length === 1,
      totalRows: Math.max(rows.length - 1, 0),
      cases: [],
      errors: [`缺少必填列：${missingColumns.join("、")}`],
    };
  }

  const dataRows = rows
    .slice(1)
    .map((row, index) => ({ row, excelRow: index + 2 }))
    .filter(({ row }) => row.some((value) => textValue(value)));
  const errors: string[] = [];
  const cases: TestCaseInput[] = [];
  if (!dataRows.length) errors.push("工作表中没有可导入的数据行");
  if (dataRows.length > MAX_EXCEL_IMPORT_ROWS) {
    errors.push(`单次最多导入 ${MAX_EXCEL_IMPORT_ROWS} 条用例，当前有 ${dataRows.length} 条`);
  }

  dataRows.slice(0, MAX_EXCEL_IMPORT_ROWS).forEach(({ row, excelRow }) => {
    // Keep the first populated alias per row, including its original whitespace and numbering.
    const raw = (indexes: number[]) => {
      const index = indexes.find((i) => textValue(row[i]));
      return index === undefined ? "" : String(row[index]);
    };
    const importFields: Record<string, string> = {};
    for (const { key, headers, indexes } of originalColumns) {
      const value = raw(indexes);
      if (value.includes("\0") || value.length > 32767) {
        errors.push(`第 ${excelRow} 行 ${headers[0]} 含非法空字符或超过 32767 个字符`);
        return;
      }
      if (value) importFields[key] = value;
    }
    const missingValues = requiredColumns
      .filter(({ key }) => !importFields[key])
      .map(({ headers }) => headers[0]);
    if (missingValues.length) {
      errors.push(`第 ${excelRow} 行缺少：${missingValues.join("、")}`);
      return;
    }
    const title = importFields.title.trim();
    const description = importFields.description?.trim() ?? "";
    const procedure = importFields.test_procedure.trim();
    const validation = importFields.validation.trim();
    const setup = raw(setupIndexes).trim();
    const level = raw(levelIndexes).trim();
    const explicitPriority = raw(priorityIndexes).trim();
    const tagValue = raw(tagIndexes).trim();
    const caseModule = raw(moduleIndexes).trim();
    if (title.length > 300) {
      errors.push(`第 ${excelRow} 行 Test_Case_Name 超过 300 个字符`);
      return;
    }
    if (description.length > 4000) {
      errors.push(`第 ${excelRow} 行 Case Description 超过 4000 个字符`);
      return;
    }
    if (caseModule.length > 160) {
      errors.push(`第 ${excelRow} 行 Module 超过 160 个字符`);
      return;
    }
    if (procedure.length > 4000 || validation.length > 4000) {
      errors.push(`第 ${excelRow} 行步骤或校验内容超过 4000 个字符`);
      return;
    }
    const priorityValue = explicitPriority || level;
    const priority = parsePriority(priorityValue);
    if (!priority) {
      errors.push(`第 ${excelRow} 行 ${explicitPriority ? "Priority" : "Level"} 无法识别：${priorityValue}`);
      return;
    }
    const tags = parseTags(tagValue);
    if (tags.length > 20) {
      errors.push(`第 ${excelRow} 行 Tag 超过 20 项`);
      return;
    }
    if (tags.some((tag) => tag.length > 32)) {
      errors.push(`第 ${excelRow} 行 Tag 单项超过 32 个字符`);
      return;
    }
    const preconditions = splitStructuredLines(setup);
    if (preconditions.length > 50) {
      errors.push(`第 ${excelRow} 行 Test Setup 超过 50 项`);
      return;
    }
    const steps = buildExcelSteps(procedure, validation);
    if (steps.length > 100) {
      errors.push(`第 ${excelRow} 行步骤超过 100 项`);
      return;
    }
    cases.push({
      import_fields: importFields,
      title,
      description,
      module: caseModule,
      priority,
      case_type: "功能",
      tags,
      preconditions,
      steps,
      source: `Excel 导入：${file.name}`.slice(0, 500),
    });
  });

  return {
    fileName: file.name,
    sheetName,
    hasCaseHeaders: true,
    totalRows: dataRows.length,
    cases,
    errors,
  };
}
