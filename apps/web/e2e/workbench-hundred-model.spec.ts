import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { ConversationDto, ConversationTurnDto } from "../lib/casepilot-api";
import { openCaseView } from "./open-case-view";

test.skip(process.env.CASEPILOT_LIVE_CODEX_HUNDRED !== "1", "Opt-in live Codex acceptance on an isolated stack");
const size = { width: 1600, height: 960 };
test.use({ viewport: size, video: { mode: "on", size }, trace: "off" });

const rules = [
  "账号登录：密码8至20字符，大小写敏感，连续错5次锁定30分钟，到期解锁，成功清零，空密码不能提交。注册账号：用户名4至12位，限字母数字，首位字母，忽略大小写去重，需勾选协议，两次密码一致才可注册。",
  "商品检索：去首尾空格后1至50字符，空词禁搜，按名称包含匹配，英文不分大小写，无结果显示空态，关键词高亮。价格筛选：上下限均包含，范围0至9999元，最多两位小数，空值表示无限制，反向区间或非数字报错，清除恢复全部。",
  "购物车：单品数量为整数1至99且不能超库存，同款合并，超限保持原值，下架禁选，删除需确认。优惠券：商品满100减10元，满200减25元，运费不参与，最多一张，过期、已用、未生效均不可用，取消订单退券。",
  "收货地址：最多5条，首条自动默认，切换默认只保留1条，收件人2至12字，电话11位纯数字，必填，取消编辑不保存。订单提交：需登录且有地址，库存不足禁止，商品优惠后满99元免运费，否则10元，提交扣库存，重复提交同一请求只创建一次。",
  "订单取消：买家仅能取消本人未付款订单，30分钟到期自动取消，取消前二次确认，可返回，取消后释放库存且只释放一次，记录时间原因。订单列表：仅本人可见，按创建时间倒序，每页10条，可按状态筛选、订单号精确查询，支持组合，切换条件回首页，无结果展示空态。",
];

test("真实 Codex 对话分五批生成百条用例并连续修改部分候选", async ({page}, info) => {
  test.setTimeout(2_400_000);
  const api = process.env.CASEPILOT_E2E_API_URL + "/api/v1";
  const post = async (path: string, data: object) => {
    const res = await page.request.post(api + path, {data});
    expect(res.ok(), path + " " + res.status()).toBe(true);
    return res.json();
  };
  const resume = process.env.CASEPILOT_LIVE_RESUME_ID;
  const email = process.env.CASEPILOT_LIVE_EMAIL ?? crypto.randomUUID() + "@casepilot.test";
  const password = process.env.CASEPILOT_LIVE_PASSWORD ?? crypto.randomUUID() + "Ab2!";
  expect(email.endsWith("@casepilot.test")).toBe(true);
  const start = async () => {
    if (resume) {
      await post("/auth/login", { email, password });
      return resume;
    }
    const user = await post("/auth/register", { email, password, display_name: "模型验收" });
    const collection = await post("/spaces/" + user.spaces[0].id + "/collections", { name: "电商订单回归" });
    return (await post("/conversations", { collection_id: collection.id })).id;
  };
  const id = await start();
  const path = "/conversations/" + id;
  const read = async (): Promise<ConversationDto> => (await page.request.get(api + path)).json();
  await page.addInitScript(() => localStorage.setItem("casepilot.locale.v1","zh-CN"));
  await page.goto("/workbench" + path);
  const input = page.getByRole("textbox", {name:"对话消息", exact:true});
  const log: object[] = [];
  const started = Date.now();
  const record = (file: string, value: unknown) => writeFileSync(info.outputPath(file + ".json"), JSON.stringify(value, null, 2));
  const send = async (text: string) => {
    await expect(input).toBeEnabled();
    await input.fill(text);
    await page.waitForTimeout(900);
    const result = page.waitForResponse(r => r.url().endsWith(path + "/messages") &&
      r.request().method() === "POST", {timeout: 360000});
    await input.press("Enter");
    const response = await result;
    expect(response.ok(), "HTTP " + response.status()).toBe(true);
    expect(response.request().postDataJSON()).not.toHaveProperty("workbench_action");
    const turn: ConversationTurnDto = await response.json();
    const activity = turn.assistant_message?.metadata.workbench_agent as {events?: {type:string;tool?:string}[]} | undefined;
    const tools = activity?.events?.filter(e => e.type === "tool_completed").map(e => e.tool);
    const state = await read();
    const candidates = state.candidates;
    const step = {end: Math.round((Date.now()-started)/1000), text, tools, action: turn.action.type,
      message: turn.assistant_message?.content, count: candidates.length};
    log.push(step);
    record("journey",log);
    record("cases-" + log.length,candidates.map(({snapshot,version}) => ({
      title: snapshot.title, module: snapshot.module, priority: snapshot.priority, version,
      tags: snapshot.tags, preconditions: snapshot.preconditions,
      steps: snapshot.steps.map(({action,expected}) => ({action,expected})),
    })));
    console.log(step.action, step.end, tools, candidates.length, step.message?.slice(0,120));
    await page.waitForTimeout(1200);
    await page.screenshot({path:info.outputPath("step-" + log.length + ".png")});
    return candidates;
  };
  const initial = await read();
  let drafts = initial.candidates;
  if (resume) {
    const response = await page.request.get(api + "/collections/" + initial.collection_id);
    expect((await response.json()).name).toBe("电商订单回归");
    expect(drafts.length % 20).toBe(0);
    expect(drafts.length).toBeLessThanOrEqual(100);
    expect(drafts.every(c => c.version === 1 && /^S[1-5]-/.test(c.snapshot.title))).toBe(true);
    await openCaseView(page, "list");
    await expect(page.locator(".principle-case-row")).toHaveCount(drafts.length);
    await page.screenshot({ path: info.outputPath("resume.png") });
  } else expect(drafts).toHaveLength(0);
  const completedBatches = drafts.length / 20;
  const active = (name: string) => expect(page.getByRole("tab",{name,exact:true})).toHaveAttribute("aria-selected","true");
  for (const [index, rule] of rules.entries()) {
    if (index < completedBatches) continue;
    const text = (index ? "继续电商回归。保留前" + (index * 20) + "条。本批需求独立，不参考已有用例，不做覆盖分析。" : "电商回归计划分5批共100条。") +
      "本次只新增第" + (index + 1) + "批，恰好20条中文候选，下面两个模块各10条，直接生成供审阅。每条单独验证一个不同的正常、异常或边界点，前置数据明确，一步操作和可观察预期，文字精简。标题依次用 S" +
      (index+1) + "-01 至 S" + (index+1) + "-20 开头。需求如下。" + rule;
    const before = drafts;
    drafts = await send(text);
    expect(drafts).toHaveLength((index+1)*20);
    await active("用例审阅");
    await expect(page.getByRole("region",{ name:"候选结果" }).locator("summary[data-review-item]")).toHaveCount(20);
    for (const old of before) expect(drafts.find(d => d.id === old.id)).toEqual(old);
  }
  expect(new Set(drafts.map(d => d.snapshot.title)).size).toBe(100);
  for (const {snapshot} of drafts) {
    expect(snapshot.steps.length).toBeGreaterThan(0);
    for (const s of snapshot.steps) {
      expect(s.action.trim()).toBeTruthy();
      expect(s.expected.trim()).toBeTruthy();
    }
  }
  await openCaseView(page,"list");
  const list = page.locator(".principle-case-list .principle-case-row");
  await expect(list).toHaveCount(100);
  await page.screenshot({path:info.outputPath("list.png")});
  const targets = [drafts[0],drafts[23],drafts[84]];
  const priorities = (["P0","P1","P2"] as const).map(p => targets.filter(d => d.snapshot.priority !== p));
  const selected = priorities.sort((a,b) => b.length-a.length)[0];
  const priority = ["P0","P1","P2"].find(p => selected.every(d => d.snapshot.priority !== p))!;
  const who = selected.map(d => "「" + d.snapshot.title + "」").join("、");
  for (const [i, instruction] of [
    "只把候选" + who + "的优先级改为" + priority + "，原位改写，保留其他字段。",
    "继续原位修改刚才的这" + selected.length + "条候选，给每条的标签追加「核心回归」，保留其他内容和已有标签。",
  ].entries()) {
    const next = await send(instruction);
    expect(next).toHaveLength(100);
    for (const d of drafts) {
      const after = next.find(n => n.id === d.id)!;
      if (!selected.some(s => s.id === d.id)) expect(after).toEqual(d);
      else {
        expect(after.version).toBe(d.version+1);
        expect(after.snapshot.priority).toBe(priority);
        expect(after.snapshot.steps).toEqual(d.snapshot.steps);
        expect(after.snapshot.title).toBe(d.snapshot.title);
        if (i) expect(after.snapshot.tags).toEqual(expect.arrayContaining([...d.snapshot.tags,"核心回归"]));
      }
    }
    drafts = next;
    await active("用例列表");
    await expect(list).toHaveCount(100);
  }
  await page.reload();
  await expect(list).toHaveCount(100);
  expect((await read()).candidates).toEqual(drafts);
  await page.screenshot({path:info.outputPath("reload.png")});
  const video = page.video();
  await page.close();
  await video?.path();
});
