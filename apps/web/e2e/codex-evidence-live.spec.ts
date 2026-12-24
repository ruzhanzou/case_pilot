import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { AgentReceipt } from "../lib/workbench-agent-activity";

test.skip(
  process.env.CASEPILOT_CODEX_REAL_ACCEPTANCE !== "1",
  "Requires an isolated workspace with a live Codex model and an attachment worker",
);
test.use({ viewport: { width: 1480, height: 960 }, video: "off", trace: "off" });

type Rule = { name: string; text: string; code: string };

function randomCode() {
  return `LOT-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
}

async function openChat(page: Page, name: string) {
  const api = process.env.CASEPILOT_E2E_API_URL;
  if (!api || !process.env.CASEPILOT_E2E_BASE_URL) {
    throw new Error("Set both CASEPILOT_E2E_API_URL and CASEPILOT_E2E_BASE_URL for live acceptance.");
  }
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/api/v1${path}`, { data });
    expect(response.ok(), `${path} returned HTTP ${response.status()}`).toBe(true);
    return response.json();
  };
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1", "zh-CN"));
  const account = await post("/auth/register", {
    email: `evidence-${randomUUID()}@casepilot.test`,
    password: `Qa!${randomUUID()}`,
    display_name: "附件验收",
  });
  const collection = await post(`/spaces/${account.spaces[0].id}/collections`, { name });
  const conversation = await post("/conversations", { collection_id: collection.id });
  const chat = `/conversations/${conversation.id}`;
  const state = async () => {
    const response = await page.request.get(`${api}/api/v1${chat}`);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  let uploads = 0;
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith(chat + "/attachments")) uploads++;
  });
  await page.goto("/workbench" + chat);
  const composer = page.locator(".principle-composer");
  const input = page.getByRole("textbox", { name: "对话消息", exact: true });
  const thread = page.locator(".workbench-thread");
  await expect(thread).toContainText("共享 Thread #1");
  const documents: string[] = [];
  const upload = async (files: Pick<Rule, "name" | "text">[]) => {
    const uploaded = page.waitForResponse(r =>
      r.request().method() === "POST" && r.url().endsWith(chat + "/attachments"));
    await composer.locator('input[type="file"]').setInputFiles(files.map(({ name, text }) => ({
      name, mimeType: "text/plain", buffer: Buffer.from(text),
    })));
    const response = await uploaded;
    expect(response.status()).toBe(202);
    const { document_ids: ids } = await response.json();
    expect(ids).toHaveLength(files.length);
    documents.push(...ids);
    await expect(composer.locator('[data-status="ready"]')).toHaveCount(documents.length, { timeout: 90_000 });
  };

  const receipts = new Set<string>();
  let turns = 0;
  const ask = async (question: string, code: string, codes: string[], version: number) => {
    // Do not allow the request or a previous answer to supply the code we're looking for.
    await expect(input).toBeEnabled();
    await input.fill(question);
    const pending = page.waitForResponse(r =>
      r.request().method() === "POST" && r.url().endsWith(chat + "/messages"), { timeout: 150_000 });
    await input.press("Enter");
    const response = await pending;
    expect(response.status()).toBe(202);
    const request = response.request().postDataJSON();
    expect(request).toMatchObject({ content: question, codex_thread_version: version });
    expect(request).not.toHaveProperty("workbench_action");
    for (const candidate of codes) expect(JSON.stringify(request)).not.toContain(candidate);
    const { assistant_message: answer, user_message: user } = await response.json();
    const agent = answer.metadata.workbench_agent;
    expect(agent.agent_turn_status, agent.error_code).toBe("completed");
    const read = agent.receipts.find((receipt: AgentReceipt) =>
      receipt.tool === "read_attachment_evidence" && receipt.effect === "read");
    expect(read).toBeDefined();
    expect(receipts.has(read.id)).toBe(false);
    receipts.add(read.id);
    expect(answer.content).toContain(code);
    for (const other of codes) if (other !== code) expect(answer.content).not.toContain(other);
    await expect(page.locator(".principle-message.is-assistant").last()).toContainText(code);
    const current = await state();
    expect(current.context.codex_thread).toMatchObject({ active: true, version });
    expect(current.context.document_ids).toEqual(documents);
    turns++;
    expect(current.messages).toHaveLength(2 * turns);
    expect(current.candidates).toHaveLength(0);
    if (version === 1) {
      expect(user.metadata.codex_thread_switch).toEqual({ reason: "manual", number: 2 });
    } else {
      expect(user.metadata.codex_thread_switch).toBeUndefined();
    }
    await expect(thread).toContainText("使用中");
  };

  const reset = async () => {
    await page.getByRole("button", { name: "新建 Thread" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "新建并切换" }).click();
    await expect(thread).toContainText("共享 Thread #2");
    await expect(thread).toContainText("待启用");
  };
  return { ask, upload, reset, state, thread, uploads: () => uploads, documents, id: conversation.id };
}

test("Codex rereads one upload across turns, a page reload and a manual Thread reset", async ({ page }, info) => {
  test.setTimeout(600_000);
  const chat = await openChat(page, "合成分拨规则");
  const name = "分拨规则.txt";
  const rules = ["北区", "南区", "西区"].map(region => ({ region, code: randomCode() }));
  const text = rules.map(({ region, code }) => `${region}的调拨批次编号为 ${code}。`).join("\n");
  await chat.upload([{ name, text }]);
  const ask = (index: number, version: number) => {
    const { region, code } = rules[index];
    const question = `请在本轮重新读取已上传的《${name}》原文，核对${region}的调拨批次编号。只回复该编号，不列出其他区域，不修改任何内容。`;
    return chat.ask(question, code, rules.map(item => item.code), version);
  };
  await ask(0, 0);
  await page.reload();
  await expect(chat.thread).toContainText("共享 Thread #1");
  await ask(1, 0);
  await chat.reset();
  await ask(2, 1);
  expect(chat.uploads()).toBe(1);
  await page.getByRole("button", { name: "上传文件", exact: true }).click();
  const files = page.getByRole("navigation", { name: "上传文件", exact: true });
  await expect(files.getByRole("button")).toHaveCount(1);
  await files.getByRole("button", { name: /^分拨规则\.txt / }).click();
  const preview = page.getByRole("region", { name: "文件预览" }).locator("pre");
  for (const { code } of rules) await expect(preview).toContainText(code);
  await page.screenshot({ path: info.outputPath("retained-attachment.png") });
});

test("Codex finds an older rule outside the five recent files after a Thread reset", async ({ page }, info) => {
  test.setTimeout(480_000);
  const chat = await openChat(page, "合成工单规则");
  const operations = ["冷藏品转运", "破损品报废", "保税商品入库", "托盘回收", "周转箱消毒", "临期品退货"];
  const rules: Rule[] = operations.map((operation, index) => {
    const code = randomCode();
    return { name: `业务细则-${index + 1}.txt`, code, text: `${operation}需要填写的工单编号为 ${code}。` };
  });
  // A separate earlier upload transaction puts document 1 strictly before the other five.
  await chat.upload(rules.slice(0, 1));
  await chat.upload(rules.slice(1));
  const ready = await chat.state();
  expect(ready.context.document_ids).toEqual(chat.documents);
  expect(new Set(chat.documents).size).toBe(6);
  expect(ready.context.pending_attachments).toHaveLength(6);
  for (const [i, rule] of rules.entries()) {
    expect(ready.context.pending_attachments).toContainEqual(
      expect.objectContaining({ name: rule.name, status: "ready", id: chat.documents[i] }),
    );
  }
  // Keep only this disposable scope for comparing against the server's prompt index.
  await writeFile(info.outputPath("scope.json"), JSON.stringify({
    conversation: chat.id, oldest: chat.documents[0], recent: chat.documents.slice(1),
  }));
  const ask = (i: number, version: number) => chat.ask(
    `${operations[i]}需要填写哪个工单编号？只回答编号。`, rules[i].code, rules.map(item => item.code), version,
  );
  await ask(5, 0);
  await chat.reset();
  await ask(0, 1);
  expect(chat.uploads()).toBe(2);
  await page.screenshot({ path: info.outputPath("older-rule.png") });
});
