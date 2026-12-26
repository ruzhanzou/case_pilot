import assert from "node:assert/strict";
import test from "node:test";

import * as XLSX from "xlsx";

import { parseTestCaseExcel, recognizeExcel } from "../lib/test-case-excel";

for (const count of [100, 101, 147, 1000]) {
  test(`imports all ${count} rows without truncation`, async () => {
    const result = await parseTestCaseExcel(excelFile([
      ["Test_Case_Name", "Test Procedure", "Test Validation"],
      ...Array.from({ length: count }, (_, i) => [`Case ${i + 1}`, "Act", "Expected"]),
    ]));
    assert.deepEqual(result.errors, []);
    assert.equal(result.totalRows, count);
    assert.equal(result.cases.length, count);
    assert.equal(result.cases.at(-1)?.title, `Case ${count}`);
  });
}

test("reports invalid rows after row 100", async () => {
  const result = await parseTestCaseExcel(excelFile([
    ["Test_Case_Name", "Test Procedure", "Test Validation"],
    ...Array.from({ length: 100 }, (_, i) => [`Case ${i}`, "Act", "Expected"]),
    ["Invalid", "Act", ""],
  ]));
  assert.deepEqual(result.errors, ["第 102 行缺少：Test Validation"]);
});

test("partial import retains worksheet row numbers and isolates incomplete or vague checks", async () => {
  const result = await parseTestCaseExcel(excelFile([
    [], ["用例标题", "测试步骤", "预期结果", "编号"],
    ["打开", "打开详情", "显示详情", "001"],
    [],
    ["退出", "点击退出", "", "002"],
    ["请求", "提交", "1. 符合预期。", "003"],
    ["状态", "查看状态", "状态显示为正常", "004"],
    ["保存", "点击保存", "Works as expected!", "005"],
  ]));
  assert.deepEqual(result.cases.map(row => row.title), ["打开", "状态"]);
  assert.equal(result.totalRows, 5);
  assert.equal(result.blocked, false);
  assert.deepEqual(result.issues.map(issue => issue.row), [5, 6, 8]);
  assert.match(result.errors[0], /第 5 行缺少/);
  assert.deepEqual(result.issues[0].values, ["退出", "点击退出", "", "002"]);
  assert.deepEqual(result.headers, ["用例标题", "测试步骤", "预期结果", "编号"]);
});

test("all invalid rows and missing headers never enable import", async () => {
  for (const rows of [
    [["用例标题", "测试步骤", "预期结果"], ["退出", "", "返回登录页"]],
    [["用例标题", "测试步骤", "预期结果"], ["退出", "1.\n2.", "返回登录页"]],
    [["用例标题", "测试步骤", "预期结果"], ["退出", "点击退出", "1、"]],
    [["用例标题", "测试步骤"], ["退出", "点击退出"]],
    [["用例标题", "测试步骤", "预期结果"]],
  ]) {
    const preview = await parseTestCaseExcel(excelFile(rows));
    assert.equal(preview.blocked, true);
    assert.equal(preview.cases.length, 0);
  }
});

test("reports the limit when a workbook exceeds 1000 rows", async () => {
  const result = await parseTestCaseExcel(excelFile([
    ["Test_Case_Name", "Test Procedure", "Test Validation"],
    ...Array.from({ length: 1001 }, (_, i) => [`Case ${i}`, "Act", "Expected"]),
  ]));
  assert.equal(result.totalRows, 1001);
  assert.equal(result.blocked, true);
  assert.equal(result.cases.length, 0);
  assert.deepEqual(result.errors, ["单次最多导入 1000 条用例，当前有 1001 条"]);
});

function excelFile(rows: unknown[][], name = "cases.xlsx") {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Cases");
  const bytes = XLSX.write(workbook, { type: "array", bookType: name.endsWith(".xls") ? "xls" : "xlsx" });
  return new File([bytes], name);
}

for (const name of ["cases.xls", "cases.xlsx"]) {
  test(`${name} preserves original populated cells alongside structured steps`, async () => {
    const fields = {
      title: "  登录成功 ",
      description: "  第一行\n第二行  ",
      test_procedure: " 1) 输入账号\n2) 提交 ",
      validation: "1、显示账号\n2、登录成功",
      automation_info: '  {"suite":"smoke",\n"enabled":false}  ',
    };
    const result = await parseTestCaseExcel(excelFile([
      ["title", "description", "test procedure", "vaildtion", "automation_info"],
      Object.values(fields),
      ["Logout", " ", "Exit", "Home", ""],
    ], name));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.cases[0].import_fields, fields);
    assert.equal(result.cases[0].title, "登录成功");
    assert.equal(result.cases[0].description, "第一行\n第二行");
    assert.deepEqual(result.cases[0].steps, [
      { action: "输入账号", expected: "显示账号" },
      { action: "提交", expected: "登录成功" },
    ]);
    assert.deepEqual(result.cases[1].import_fields, {
      title: "Logout", test_procedure: "Exit", validation: "Home",
    });
  });
}

test("uses the first nonblank alias per row and retains formatted values in configured columns", async () => {
  const file = excelFile([
    ["Test_Case_Name", "TITLE", "Test_Procedure", "Test Validation", "validation", "Automation Info", "Ticket No.", "Ticket"],
    ["", "First", "Start", " ", "Running", 0, "", { t: "n", v: 27, z: "00000" }],
    ["Second", "", "Stop", "Stopped", "", "text", 0, "ignore"],
  ]);
  const result = await parseTestCaseExcel(file, [{ key: "ticket", headers: ["Ticket", "ticket_no"] }]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.cases.map((item) => item.import_fields), [
    { title: "First", test_procedure: "Start", validation: "Running", automation_info: "0", ticket: "00027" },
    { title: "Second", test_procedure: "Stop", validation: "Stopped", automation_info: "text", ticket: "0" },
  ]);
  assert.equal((await parseTestCaseExcel(file)).cases[0].import_fields?.ticket, undefined);
});

test("reports invalid original values before submission", async () => {
  const result = await parseTestCaseExcel(excelFile([
    ["title", "Test Procedure", "Validation", "automation_info"],
    ["Start", "Click", "Started", "invalid\0text"],
  ]));
  assert.equal(result.cases.length, 0);
  assert.match(result.errors[0], /第 2 行 automation_info/);
});

test("imports optional case descriptions with English and Chinese headers", async () => {
  for (const header of ["Case Description", "case_description", "Test Case Description", "用例描述"]) {
    const result = await parseTestCaseExcel(excelFile([
      ["Test_Case_Name", "Test Procedure", "Test Validation", header],
      ["Login", "Submit", "Success", "  Covers normal login\nwith an active account.  "],
      ["Logout", "Exit", "Home", ""],
    ]));
    assert.deepEqual(result.errors, []);
    assert.equal(result.cases[0].description, "Covers normal login\nwith an active account.");
    assert.equal(result.cases[1].description, "");
  }
});

test("description is optional and limited to 4000 characters", async () => {
  const missing = await parseTestCaseExcel(excelFile([
    ["Test_Case_Name", "Test Procedure", "Test Validation"], ["Login", "Submit", "Success"],
  ]));
  assert.deepEqual(missing.errors, []);
  assert.equal(missing.cases[0].description, "");
  const oversized = await parseTestCaseExcel(excelFile([
    ["Test_Case_Name", "Test Procedure", "Test Validation", "Case Description"],
    ["Login", "Submit", "Success", "x".repeat(4001)],
  ]));
  assert.deepEqual(oversized.errors, ["第 2 行 Case Description 超过 4000 个字符"]);
});

test("parses required fields and pairs multiline procedures with validations", async () => {
  const result = await parseTestCaseExcel(
    excelFile([
      [
        "Test_Case_Name",
        "Test Setup",
        "Test Procedure",
        "Test Validation",
        "Level",
      ],
      [
        "账号密码登录成功",
        "1. 打开登录页\n2. 已有可用账号",
        "1. 输入账号密码\n2. 点击登录",
        "1. 表单接受输入\n2. 进入首页",
        "High",
      ],
    ]),
  );

  assert.deepEqual(result.errors, []);
  assert.equal(result.sheetName, "Cases");
  assert.equal(result.cases.length, 1);
  assert.equal(result.cases[0].title, "账号密码登录成功");
  assert.equal(result.cases[0].priority, "P0");
  assert.deepEqual(result.cases[0].preconditions, ["打开登录页", "已有可用账号"]);
  assert.deepEqual(result.cases[0].steps, [
    { action: "输入账号密码", expected: "表单接受输入" },
    { action: "点击登录", expected: "进入首页" },
  ]);
});

test("reports missing required columns", async () => {
  const result = await parseTestCaseExcel(
    excelFile([["Test_Case_Name", "Test Procedure"], ["登录", "点击登录"]]),
  );

  assert.equal(result.cases.length, 0);
  assert.equal(result.hasCaseHeaders, true);
  assert.deepEqual(result.errors, ["缺少必填列：Test Validation"]);
});

test("does not offer chat import for ordinary reference spreadsheets", async () => {
  const result = await parseTestCaseExcel(excelFile([["Title", "Description"], ["Login", "Some notes"]]));
  assert.equal(result.hasCaseHeaders, false);
});

test("recognizes Chinese reference case headers and keeps each expected result with its action", async () => {
  const result = await parseTestCaseExcel(excelFile([
    ["用例标题", "前置条件", "操作步骤", "预期结果", "优先级"],
    ["恢复草稿", "已有草稿", "1. 打开草稿\n2. 恢复", "1. 显示草稿\n2. 正文恢复", "P0"],
  ]));
  assert.equal(result.hasCaseHeaders, true);
  assert.deepEqual(result.errors, []);
  const [item] = result.cases;
  assert.equal(item.title, "恢复草稿");
  assert.equal(item.priority, "P0");
  assert.deepEqual(item.preconditions, ["已有草稿"]);
  assert.deepEqual(item.steps, [
    { action: "打开草稿", expected: "显示草稿" },
    { action: "恢复", expected: "正文恢复" },
  ]);
  assert.equal(item.import_fields?.validation, "1. 显示草稿\n2. 正文恢复");
});

test("imports optional module columns with English and Chinese headers", async () => {
  for (const header of ["Module", "Feature Module", "模块", "功能模块"]) {
    const result = await parseTestCaseExcel(
      excelFile([
        ["Test_Case_Name", "Test Procedure", "Test Validation", header],
        ["登录", "点击登录", "显示首页", " 账号 / 登录 "],
      ]),
    );
    assert.deepEqual(result.errors, []);
    assert.equal(result.cases[0].module, "账号 / 登录");
  }
});

test("rejects modules longer than the case schema limit", async () => {
  const result = await parseTestCaseExcel(
    excelFile([
      ["Test_Case_Name", "Test Procedure", "Test Validation", "模块"],
      ["登录", "点击登录", "显示首页", "模".repeat(161)],
    ]),
  );
  assert.equal(result.cases.length, 0);
  assert.deepEqual(result.errors, ["第 2 行 Module 超过 160 个字符"]);
});

test("imports Priority and Tag columns with aliases, falling back to Level", async () => {
  for (const [priorityHeader, tagHeader] of [
    ["Priority", "Tag"],
    ["优先级", "Tags"],
    ["Priority", "标签"],
  ]) {
    const result = await parseTestCaseExcel(
      excelFile([
        ["Test_Case_Name", "Test Procedure", "Test Validation", "Level", priorityHeader, tagHeader],
        ["登录", "点击登录", "显示首页", "P2", "High", "冒烟, 登录；冒烟\n 核心"],
        ["退出", "点击退出", "返回首页", "Low", "", ""],
      ]),
    );
    assert.deepEqual(result.errors, []);
    assert.equal(result.cases[0].priority, "P0");
    assert.deepEqual(result.cases[0].tags, ["冒烟", "登录", "核心"]);
    assert.equal(result.cases[1].priority, "P2");
    assert.deepEqual(result.cases[1].tags, []);
  }
});

test("rejects invalid Priority and oversized Tag values", async () => {
  const result = await parseTestCaseExcel(
    excelFile([
      ["Test_Case_Name", "Test Procedure", "Test Validation", "Priority", "Tag"],
      ["登录", "点击登录", "显示首页", "P3", "冒烟"],
      ["退出", "点击退出", "返回首页", "P1", "标签".repeat(17)],
      ["搜索", "输入关键词", "显示结果", "P2", Array.from({ length: 21 }, (_, i) => `tag${i}`).join(",")],
    ]),
  );
  assert.equal(result.cases.length, 0);
  assert.deepEqual(result.errors, [
    "第 2 行 Priority 无法识别：P3",
    "第 3 行 Tag 单项超过 32 个字符",
    "第 4 行 Tag 超过 20 项",
  ]);
});

test("reports row-level required values and unsupported levels", async () => {
  const result = await parseTestCaseExcel(
    excelFile([
      ["Test_Case_Name", "Test Procedure", "Test Validation", "Level"],
      ["缺少校验", "点击提交", "", "P1"],
      ["非法级别", "点击提交", "显示成功", "P3"],
    ]),
  );

  assert.equal(result.cases.length, 0);
  assert.deepEqual(result.errors, [
    "第 2 行缺少：Test Validation",
    "第 3 行 Level 无法识别：P3",
  ]);
});

test("list markers do not consume decimals, version numbers or negative measurements", async () => {
  const result = await parseTestCaseExcel(excelFile([
    ["title", "Test Setup", "test procedure", "validation"],
    ["Voltage", "1.2.3 firmware\n-10 °C", "1.打开\n2) 关闭", "1.5 V\n-0.5 V"],
  ]));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.cases[0].preconditions, ["1.2.3 firmware", "-10 °C"]);
  assert.deepEqual(result.cases[0].steps, [
    { action: "打开", expected: "1.5 V" }, { action: "关闭", expected: "-0.5 V" },
  ]);
});

test("AI maps unfamiliar columns without replacing known cells or exposing extension data", async () => {
  const preview = await parseTestCaseExcel(excelFile([
    ["用例标题", "怎么操作", "检查点", "业务域", "模块", "Ticket", "automation_info"],
    ["原名", " 1. 点击登录 ", "显示首页", "登录", "已有模块", "0007", "script"],
    [], ["退出", "点击退出", "显示登录页", "账号/退出", "", "0008", ""],
  ]), [{ key: "ticket", headers: ["Ticket"] }]);
  assert.ok(preview.sheet, "unrecognized headers must be available for review");
  const result = await recognizeExcel(preview, {
    columns: async columns => {
      assert.deepEqual(columns.map(c => c.column), [1, 2, 3]);
      return { matches: [
        { column: 1, field: "test_procedure" }, { column: 2, field: "validation" },
        { column: 3, field: "module" },
      ] };
    },
    suggestions: async () => assert.fail("no blanks to infer"),
  });
  assert.deepEqual(result.cases.map(c => c.module), ["已有模块", "账号/退出"]);
  assert.deepEqual(result.caseRows, [2, 4]);
  assert.deepEqual(result.cases[0].import_fields, {
    title: "原名", test_procedure: " 1. 点击登录 ", validation: "显示首页",
    ticket: "0007", automation_info: "script",
  });
  assert.equal(preview.blocked, true);
});

test("AI fills missing titles and module paths, keeps invented assertions out of the import", async () => {
  const preview = await parseTestCaseExcel(excelFile([
    ["操作步骤", "预期结果", "用例描述", "模块"],
    ["点击登录", "显示首页", "", "账号/登录"], [],
    ["点击退出", "", "显示登录页", ""], ["点击重试", "", "", ""],
  ]));
  assert.ok(preview.sheet);
  const result = await recognizeExcel(preview, {
    columns: async () => assert.fail("all headers recognized"),
    suggestions: async (rows, modules) => {
      assert.deepEqual(rows.map(r => r.row), [2, 4, 5]);
      assert.deepEqual(modules, ["账号/登录"]);
      return { suggestions: [
        { row: 4, title: "退出", module: "账号/退出", validation: "显示登录页" },
        { row: 2, title: "登录", module: "替换", validation: "错误" },
        { row: 5, title: "重试", validation: "显示首页" },
      ] };
    },
  });
  assert.deepEqual(result.cases.map(c => c.title), ["登录", "退出"]);
  assert.deepEqual(result.cases.map(c => c.module), ["账号/登录", "账号/退出"]);
  assert.deepEqual(result.cases[1].steps, [{ action: "点击退出", expected: "显示登录页" }]);
  assert.deepEqual(result.cases[0].import_fields, { test_procedure: "点击登录", validation: "显示首页" });
  assert.equal(result.cases[1].import_fields?.validation, undefined);
  assert.deepEqual(result.issues.map(r => r.row), [5]);
});

test("AI classification shares prior module names across batches, and partial failure keeps valid rows", async () => {
  const preview = await parseTestCaseExcel(excelFile([
    ["用例标题", "测试步骤", "预期结果"],
    ...Array.from({ length: 41 }, (_, i) => [`登录 ${i}`, "点击登录", "打开首页"]),
  ]));
  assert.ok(preview.sheet);
  const result = await recognizeExcel(preview, {
    columns: async () => assert.fail("no unknown headers"),
    suggestions: async (rows, modules) => {
      if (rows[0].row === 2) return { suggestions: rows.map(r => ({ row: r.row, module: "账号/登录" })) };
      assert.deepEqual(modules, ["账号/登录"]);
      throw new Error("unavailable");
    },
  });
  assert.equal(result.cases.length, 41);
  assert.equal(result.cases[39].module, "账号/登录");
  assert.equal(result.cases[40].module, "");
  assert.equal(result.ai?.incomplete, true);
});

test("an AI priority mapping never outranks an explicit Level and a missing type stays optional", async () => {
  const preview = await parseTestCaseExcel(excelFile([
    ["用例标题", "测试步骤", "预期结果", "功能模块", "Level", "紧迫程度", "用例类型"],
    ["登录", "点击登录", "打开首页", "账号", "高", "低", "安全"],
    ["退出", "点击退出", "打开登录页", "账号", "", "低", ""],
  ]));
  const result = await recognizeExcel(preview, {
    columns: async () => ({ matches: [{ column: 5, field: "priority" }] }),
    suggestions: async () => assert.fail("all fields present"),
  });
  assert.deepEqual(result.cases.map(c => [c.priority, c.case_type]), [["P0", "安全"], ["P2", "功能"]]);
});

test("extension keys cannot shadow built-in module values or enter model input", async () => {
  const preview = await parseTestCaseExcel(excelFile([
    ["用例标题", "测试步骤", "预期结果", "模块", "External group"],
    ["登录", "点击登录", "打开首页", "账号", "0017"],
  ]), [{ key: "module", headers: ["External group"] }]);
  assert.equal(preview.cases[0].import_fields?.module, "0017");
  const result = await recognizeExcel(preview, {
    columns: async () => assert.fail("extension values must stay local"),
    suggestions: async () => assert.fail("all fields present"),
  });
  assert.equal(result.cases[0].module, "账号");
});

test("common reference headers work offline in a direct import", async () => {
  const preview = await parseTestCaseExcel(excelFile([
    ["测试用例名称", "步骤", "Expected Result", "测试准备", "所属模块"],
    ["登录", "点击登录", "打开首页", "账号可用", "账号"],
  ]));
  assert.deepEqual(preview.errors, []);
  assert.deepEqual(preview.cases[0].preconditions, ["账号可用"]);
  assert.equal(preview.cases[0].module, "账号");
});
