"use client";

import { MessageCircleQuestion } from "lucide-react";
import type { ContextDepth, ContextDetailField, ContextPack } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./workspace-context.module.css";

const labels = {
  product: ["Product", "产品"], feature: ["Feature", "功能"], fr: ["FR", "FR"],
  platform: ["Platform", "平台"], version: ["Version", "版本"], initial_state: ["Initial state", "初始状态"],
  speaker: ["Sound source", "声源"], input_role: ["Role of the sound", "声音用途"],
  input_method: ["Input method", "输入方式"], input_sample: ["Input sample", "输入样本"],
  utterance: ["Utterance", "输入话术"],
  timing: ["Timing", "触发时机"], acoustics: ["Acoustics", "声学环境"], dialogue: ["Dialogue", "对话上下文"],
  trigger: ["Trigger", "触发条件"], output_artifact: ["Output", "输出产物"],
  reference: ["Reference for comparison", "对照基准"], measurement: ["Measurement", "判定口径"],
  expected: ["Expected", "预期行为"], included: ["In scope", "包含"], impact: ["Impact", "关联影响"],
} satisfies Record<ContextDetailField, [string, string]>;

const levels = ["quick", "standard", "deep"] as const;
export function DepthPicker({ value, change, disabled, compact }: {
  value: ContextDepth; change: (depth: ContextDepth) => void; disabled: boolean; compact?: boolean;
}) {
  const { pick } = useI18n();
  const names = {quick: pick("Quick", "快速"), standard: pick("Standard", "标准"), deep: pick("Deep", "深入")};
  const hints = {
    quick: pick("Resolve blockers to testing the input and result", "只追问影响输入与结果判断的关键信息"),
    standard: pick("Clarify inputs, outputs, comparison rules and key branches", "明确输入、输出、判定依据与关键分支"),
    deep: pick("Check edge cases, interactions and recovery", "进一步核实判定边界、组合风险与恢复规则"),
  };
  const title = pick("Context depth", "梳理深度");
  if (compact) return <select aria-label={title} title={hints[value]} className={styles.compact}
    value={value} disabled={disabled} onChange={e => change(e.target.value as ContextDepth)}>
    {levels.map(key => <option key={key} value={key}>{names[key]}</option>)}
  </select>;
  return <div>
    <div className={styles.levels} role="group" aria-label={title}>{levels.map(key =>
      <button key={key} type="button" title={hints[key]} disabled={disabled}
        aria-pressed={value === key} onClick={() => change(key)}>{names[key]}</button>)}</div>
    <p className={styles.hint}>{hints[value]}</p>
  </div>;
}

export function ContextQuestion({ pack, disabled, answer }: {
  pack: ContextPack; disabled: boolean; answer: (text: string) => void;
}) {
  const { pick } = useI18n();
  const review = pack.review;
  if (!review?.question || pack.status !== "waiting") return null;
  return <section className={styles.reply} aria-label={pick("Clarification", "补充信息")}>
    <div>{[...(review.options ?? []), pick("Not sure", "暂不确定")].map(item =>
      <button key={item} type="button" disabled={disabled} onClick={() => answer(item)}>{item}</button>)}</div>
    <small>{pick("Choose to edit, or reply in your own words.", "点选后可编辑，也可以直接输入或口述。")}</small>
  </section>;
}

export function ContextSummary({ pack }: { pack: ContextPack }) {
  const {pick} = useI18n();
  const review = pack.review;
  if (!review) return null;
  const details = review.details ?? [];
  const identity = ["platform", "product", "feature", "fr", "version"];
  const content = (Object.keys(labels) as ContextDetailField[]).filter(field =>
    !identity.includes(field) && !["included", "impact"].includes(field));
  const updated = (...keys: string[]) => keys.some(k => pack.changed?.includes(k)) &&
    <small className={styles.updated}>{pick("Updated", "已更新")}</small>;
  function source(id?: string) {
    if (!id) return null;
    const index = id.startsWith("answer:") ? Number(id.slice(7)) : 0;
    const ref = pack.sources?.find(s => s.id === id);
    const label = id === "goal" ? pick("Request", "原始需求") : index
      ? pick("Reply ", "用户补充 ") + index : ref?.label;
    const detail = id === "goal" ? pack.goal : index ? pack.answers?.[index - 1]?.answer : ref?.locator;
    return label ? <details className={styles.source}><summary>{label}</summary>{detail}</details> : null;
  }
  const lines = (fields: ContextDetailField[]) => fields.flatMap(field => details.filter(d => d.field === field)
    .map((d, i) => <div key={field + i}><dt>{pick(...labels[field])}</dt><dd>{d.text}{source(d.source)}</dd></div>));
  const gaps = review.gaps ?? [];
  const priorities = {blocking: pick("Blocking", "阻塞"), important: pick("Important", "重要"), optional: pick("Optional", "可选")};
  return <article className={styles.summary}>
    <div className={styles.identity}>{details.filter(d => identity.includes(d.field)).map((d, i) =>
      <span key={i} title={pick(...labels[d.field])}>{d.text}</span>)}</div>
    <section>
      <h3>01　{pick("Test objective", "测试目标")}{updated("scope")}</h3>
      <p className={styles.scope}>{review.scope}</p>
      {pack.partial && <p className={styles.question}>{pick("Design only the confirmed scope", "仅设计已明确范围")} · {review.verified_scope}</p>}
    </section>
    {details.some(d => content.includes(d.field)) && <section>
      <h3>02　{pick("What to test", "测试内容")}{updated("details")}</h3>
      <dl>{lines(content)}</dl>
    </section>}
    <section>
      <h3>03　{pick("Rules and constraints", "业务规则与限制")}{updated("facts", "constraints")}</h3>
      <ul>{review.facts.map((row, i) => <li key={i}>{row}{source(review.fact_sources?.[i])}</li>)}
        {review.constraints?.map((row, i) => <li key={"c"+i}>{row}{source(review.constraint_sources?.[i])}</li>)}</ul>
      {!review.facts.length && !review.constraints?.length && <p className={styles.hint}>{pick("No additional rules", "暂无补充规则")}</p>}
    </section>
    <section>
      <h3>04　{pick("Scope", "测试范围")}{updated("exclusions")}</h3>
      <dl>{lines(["included", "impact"])}
        {!details.some(d => d.field === "included") && <div><dt>{pick("In scope", "包含")}</dt><dd>{review.verified_scope || review.scope}</dd></div>}
        <div><dt>{pick("Excluded", "暂不包含")}</dt><dd>{review.exclusions?.join(" · ") || pick("Unspecified", "未指定")}</dd></div>
      </dl>
    </section>
    <section>
      <h3>05　{pick("Open items", "待补充")} · {gaps.length + review.assumptions.length}{updated("gaps", "assumptions")}</h3>
      {review.question && <div className={styles.question}><MessageCircleQuestion size={16} />{review.question}</div>}
      {gaps.map(g => <p key={g.key} className={styles.gap}>
        <span data-rank={g.priority}>{priorities[g.priority]}</span>
        {g.conflict && pick("Conflicting sources · ", "依据冲突 · ")}
        {g.description}{pack.deferred?.includes(g.key) && pick(" (deferred)", "（暂不确定）")}</p>)}
      {review.assumptions.map((item, i) => <p className={styles.gap} key={i}><span>{pick("Unverified", "待核实")}</span>{item}</p>)}
      {!!pack.unread_images?.length && <p className={styles.question} role="status">
        {pick("Screenshots not read", "未能读取截图")} · {pack.unread_images.join("、")}</p>}
    </section>
    <details><summary>{pick("Request and evidence", "原始需求与参考依据")}</summary>
      <p>{pack.goal}</p>
      {pack.sources?.map((s, i) => <p key={i}>{s.label} · {s.locator}</p>)}
      {pack.pins?.map(pin => <p key={pin.ref}>{pin.label} · {pin.version}</p>)}
    </details>
    {!!pack.answers?.length && <details><summary>{pick("Clarifications", "补充问答记录")} · {pack.answers.length}</summary>
      {pack.answers.map((row, i) => <p key={i}>{row.question}<br /><strong>{row.answer}</strong></p>)}</details>}
    {!!pack.lookups?.length && <details><summary>{pick("Lookups", "工具检索记录")} · {pack.lookups.length}</summary>
      {pack.lookups.map(row => <p key={row.round}>
        {row.kind === "knowledge" ? pick("Knowledge leads", "知识库线索") : row.kind === "document" ? pick("Documents", "引用资料") : null}
        {" "}{row.query} · {row.failed ? pick("Lookup failed", "检索失败") : row.references?.length
          ? row.references.map(r => [r.title, r.revision, r.locator].filter(Boolean).join(" · ")).join("\n")
          : row.titles.join(" / ") || pick("No results", "无匹配")}
      </p>)}</details>}
    {!!review.test_points?.length && <details><summary>{pick("Previous test points", "已有测试点")}</summary>
      <ul>{review.test_points.map((item, i) => <li key={i}>{item}</li>)}</ul></details>}
  </article>;
}
