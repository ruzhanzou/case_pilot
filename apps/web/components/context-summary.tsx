"use client";

import { ChevronDown, MessageCircleQuestion } from "lucide-react";
import type { ContextDepth, ContextDetailField, ContextPack } from "@/lib/casepilot-api";
import { contextQuestions, contextRows, contextSource } from "@/lib/context-review";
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
    quick: pick("Use available evidence without follow-up questions", "按现有依据梳理，不再追问"),
    standard: pick("Clarify key rules in up to 3 rounds of 3 questions each", "核实关键规则，最多 3 轮，每轮最多 3 问"),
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

export function ContextQuestion({ pack, draft, disabled, answer }: {
  pack: ContextPack; draft: string; disabled: boolean; answer: (text: string) => void;
}) {
  const { pick } = useI18n();
  const review = pack.review;
  if (!review || pack.status !== "waiting") return null;
  const questions = contextQuestions(review);
  if (!questions.length) return null;
  const multiple = questions.length > 1;
  const unsure = pick("Not sure", "暂不确定");
  // The assistant message already lists the questions. Only copy user selections into
  // the draft, since the next message is treated as evidence for the test rules.
  const options = questions.map((q, i) => [...q.options, unsure].map(value => ({
    label: multiple && value === unsure ? pick("Not sure about this one", "本题暂不确定") : value,
    text: multiple ? (i + 1) + ". " + value.replace(/\s*\n\s*/g, " ") : value,
  })));
  const chosen: string[] = [];
  const edited = new Set<number>();
  const notes = ["暂不确定", "Not sure"].includes(draft.trim()) ? "" : draft.split("\n").filter(line => {
    const index = options.findIndex(group => group.some(option => option.text === line));
    if (index < 0) {
      // Respect the numbered formats accepted by the server, including handwritten replies.
      const number = multiple && /^([1-3])(?:\.(?!\d)|[、:：)）])/.exec(line.trim());
      if (number) edited.add(Number(number[1]) - 1);
      return true;
    }
    chosen[index] = line;
    return false;
  }).join("\n").trim();
  const choose = (index: number, choice: string) => {
    const next = [...chosen];
    next[index] = choice;
    answer([notes, ...next].filter(Boolean).join("\n"));
  };
  return <section className={styles.reply} aria-label={pick("Clarification", "补充信息")}>
    {questions.map((question, i) => <div key={question.key} role="group" aria-label={question.question}>
      {multiple && <strong>{i + 1}.</strong>}
      {multiple && !question.options.length && <span>{pick("Type your answer in chat", "在对话框填写答案")}</span>}
      {options[i].map(({label, text}) => <button key={text} type="button" disabled={disabled || edited.has(i)}
        aria-pressed={chosen[i] === text} onClick={() => choose(i, text)}>{label}</button>)}
    </div>)}
    {multiple && <div><button type="button" disabled={disabled || !!notes} onClick={() => answer(unsure)}>
      {pick("Not sure about this group", "整组暂不确定")}</button></div>}
    <small>{multiple ? notes
      ? pick("Edit the numbered reply in chat. Clear typed notes to defer all questions.", "可按编号编辑后一起发送。清空手写内容后可整组暂不确定。")
      : pick("Choose or type answers by number, then edit and send one reply.", "点选或按编号填写答案，可在对话框编辑后一起发送。")
      : pick("Choose to edit, or reply in your own words.", "点选后可编辑，也可以直接输入或口述。")}</small>
  </section>;
}

export function ContextSummary({ pack, directGeneration }: { pack: ContextPack; directGeneration?: boolean }) {
  const {pick} = useI18n();
  const review = pack.review;
  if (!review) return null;
  const { project, targets, details, exclusions, facts, otherGaps, questions } = contextRows(review, pick);
  const structured = targets.length > 0;
  const rules = targets.flatMap(target => target.rules);
  const ready = rules.filter(rule => rule.ready).length;
  if (rules.length > 1) {
    // Order only these display rows. Keep the supplied rule IDs and question numbering intact.
    const asked = new Set(questions.flatMap(q => q.gap?.blocks ?? []));
    const rank = (rule: typeof rules[number]) => asked.has(rule.id) ? 0 : rule.ready ? 2 : 1;
    const priority = (target: typeof targets[number]) => Math.min(2, ...target.rules.map(rank));
    targets.sort((a, b) => priority(a) - priority(b));
    for (const target of targets) target.rules.sort((a, b) => rank(a) - rank(b));
  }
  const identity = ["platform", "product", "feature", "version"];
  // FR can contain a whole requirements list, rather than a single short identifier.
  const requirements = details.filter(d => d.field === "fr");
  const groupRequirements = requirements.length > 1 || (requirements[0]?.text.length ?? 0) > 24;
  if (!groupRequirements) identity.push("fr");
  const content = (Object.keys(labels) as ContextDetailField[]).filter(field =>
    !identity.includes(field) && !["fr", "included", "impact"].includes(field));
  const updated = (...keys: string[]) => keys.some(k => pack.changed?.includes(k)) &&
    <small className={styles.updated}>{pick("Updated", "已更新")}</small>;
  function source(id?: string) {
    if (!id) return null;
    const { label, detail } = contextSource(pack, id, pick);
    return label ? <details className={styles.source}><summary>{label}</summary>{detail}</details> : null;
  }
  const lines = (fields: ContextDetailField[]) => fields.flatMap(field => details.filter(d => d.field === field)
    .map((d, i) => <div key={field + i}><dt>{pick(...labels[field])}</dt><dd>{d.text}{source(d.source)}</dd></div>));
  const fields = (rows: typeof targets[number]["fields"]) => rows.map((row, i) =>
    <div key={i}><dt>{row.label}</dt><dd>{row.text}{source(row.source)}</dd></div>);
  const showScope = !structured || exclusions.length > 0 || details.some(d => d.field === "included" || d.field === "impact");
  const priorities = {blocking: pick("Blocking", "阻塞"), important: pick("Important", "重要"), optional: pick("Optional", "可选")};
  const gapInfo = (gap: typeof otherGaps[number], question?: string) => <div key={gap.key} className={styles.gap}>
    <span data-rank={gap.priority}>{priorities[gap.priority]}{gap.affected && " · " + gap.affected}</span>
    {gap.conflict && pick("Conflicting sources", "依据冲突")}
    {pack.deferred?.includes(gap.key) && pick(" (deferred)", "（暂不确定）")}
    {gap.description !== question && (question && !gap.conflict ?
      <details><summary>{pick("Why this matters", "查看原因")}</summary><p>{gap.description}</p></details> :
      <p>{gap.description}</p>)}
  </div>;
  const remaining = otherGaps.length + review.assumptions.length;
  const unreadImages = !!pack.unread_images?.length && <p className={styles.question} role="status">
    {pick("Screenshots not read", "未能读取截图")} · {pack.unread_images.join("、")}</p>;
  const otherItems = <>
    {otherGaps.map(g => gapInfo(g))}
    {review.assumptions.map((item, i) => <p className={styles.gap} key={i}><span>{pick("Unverified", "待核实")}</span>{item}</p>)}
  </>;
  const openItems = (questions.length + remaining > 0 || !!pack.unread_images?.length) && <section>
    <h3>{pick("Open items", "待补充")} · {questions.length + remaining}{updated("gaps", "assumptions")}</h3>
    {questions.map(({key, question, gap}, i) => <div key={key} className={styles.question}>
      <MessageCircleQuestion size={16} />
      <div><strong>{questions.length > 1 && (i + 1) + ". "}{question}</strong>
        {gap && gapInfo(gap, question)}</div>
    </div>)}
    {remaining > 3 ? <details>
      <summary>{pick("Other open items", "其他待核实项")} · {remaining}</summary>
      {otherItems}
    </details> : otherItems}
    {unreadImages}
  </section>;
  if (project.pending) {
    const description = review.gaps?.find(g => g.key === "project_background")?.description;
    const prompt = questions.find(q => q.key === "project_background")?.question
      || (description !== review.scope && description)
      || pick("You can continue after describing the project's purpose and its users.", "说明项目用途和目标用户后，即可继续梳理需求。");
    return <article className={styles.summary}>
      <section>
        <h3>{project.label} · {pick("Start with the project background", "先补充项目背景")}</h3>
        <p className={styles.question}><MessageCircleQuestion size={16} />
          {prompt}{pack.deferred?.includes("project_background") && pick(" (deferred)", "（暂不确定）")}</p>
        {unreadImages}
      </section>
      <ContextEvidence pack={pack} />
    </article>;
  }
  const pending = rules.length - ready;
  return <article className={styles.summary}>
    <div className={styles.identity}>
      {project.label && !project.background && !project.notes.length && <span>{project.label}</span>}
      {details.filter(d => identity.includes(d.field)).map((d, i) =>
      <span key={i} title={pick(...labels[d.field])}>{d.text}</span>)}</div>
    {project.background && <section>
      <h3>{[project.label, pick("Project background", "项目背景")].filter(Boolean).join(" · ")}
        {updated("project_kind", "project_background", "knowledge_notes")}</h3>
      <div>{project.background.text}{source(project.background.source)}</div>
    </section>}
    <section>
      <h3>{pick("Test objective", "测试目标")}{updated("scope", "targets", "rules")}</h3>
      <p className={styles.scope}>{review.scope}</p>
      {structured && <p className={styles.totals}>{pick(
        `${targets.length} test ${targets.length === 1 ? "target" : "targets"} · ${ready} ${ready === 1 ? "rule" : "rules"} ready` + (pending ? ` · ${pending} pending` : ""),
        `${targets.length} 项待测能力 · ${ready} 条规则可确认` + (pending ? ` · ${pending} 条待补充` : ""),
      )}</p>}
      {pack.partial && <p className={styles.question}>{directGeneration
        ? pick("Draft only the confirmed scope", "仅按已明确范围生成候选") : pick("Design only the confirmed scope", "仅设计已明确范围")}
        {review.verified_scope && " · " + review.verified_scope}</p>}
    </section>
    {openItems}
    {targets.map(target => <section key={target.id}>
      <h3>{target.rules.length > 0 && pick("Pass criteria", "通过标准")}
        <span className={styles.capability}>{target.id} · {target.capability.text}</span>
        {source(target.capability.source)}
      </h3>
      {target.rules.map(rule => <details key={pack.version + rule.id} className={styles.fold}>
        <summary>
          <span className={styles.ruleId}>{rule.id}
            <span className={styles.badge} data-status={rule.ready ? "ready" : "waiting"}>{rule.status}</span>
          </span>
          <span className={styles.verdict}>
            <strong>{rule.criterion?.text ?? pick("Pass criterion needed", "通过标准待补充")}</strong>
            {rule.trigger && rule.trigger !== rule.criterion?.text && <span>{rule.trigger}</span>}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <dl>
          {fields(rule.fields)}
          {rule.criterion?.source && <div>
            <dt>{pick("Criterion source", "标准来源")}</dt>
            <dd>{source(rule.criterion.source) ?? rule.criterion.source}</dd>
          </div>}
        </dl>
        <small>{rule.materials}</small>
      </details>)}
      {target.exclusions.length > 0 && <dl>{fields(target.exclusions)}</dl>}
      {target.fields.length > 0 && <details className={styles.materials}>
        <summary>{pick("Test materials", "测试资料与依赖")} · {target.fields.length}</summary>
        <dl>{fields(target.fields)}</dl>
      </details>}
    </section>)}
    {groupRequirements && <details>
      <summary>{pick("Feature requirements", "功能需求")} · {requirements.length}</summary>
      <ul>{requirements.map((row, i) => <li key={i}>{row.text}{source(row.source)}</li>)}</ul>
    </details>}
    {details.some(d => content.includes(d.field)) && <section>
      <h3>{structured ? pick("Additional details", "补充信息") : pick("What to test", "测试内容")}{updated("details")}</h3>
      <dl>{lines(content)}</dl>
    </section>}
    {(!structured || facts.length > 0) && <section>
      <h3>{pick("Rules and constraints", "业务规则与限制")}{updated("facts", "constraints")}</h3>
      <ul>{facts.map((row, i) => <li key={i}>{row.text}{source(row.source)}</li>)}</ul>
      {!facts.length && <p className={styles.hint}>{pick("No additional rules", "暂无补充规则")}</p>}
    </section>}
    {showScope && <section>
      <h3>{pick("Scope", "测试范围")}{updated("exclusions")}</h3>
      <dl>{lines(["included", "impact"])}
        {!structured && !details.some(d => d.field === "included") && <div><dt>{pick("In scope", "包含")}</dt><dd>{review.verified_scope || review.scope}</dd></div>}
        {(!structured || exclusions.length > 0) && <div><dt>{pick("Excluded", "暂不包含")}</dt><dd>{exclusions.join(" · ") || pick("Unspecified", "未指定")}</dd></div>}
      </dl>
    </section>}
    {!!project.notes.length && <section>
      <details>
        <summary>{project.label} · {project.noteLabel}{updated("knowledge_notes")}</summary>
        <aside className={styles.knowledge}>
          <ul>{project.notes.map(note => <li key={note}>{note}</li>)}</ul>
        </aside>
      </details>
    </section>}
    <ContextEvidence pack={pack} />
  </article>;
}

function ContextEvidence({ pack }: { pack: ContextPack }) {
  const { pick } = useI18n();
  const review = pack.review;
  return <>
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
    {!!review?.test_points?.length && <details><summary>{pick("Previous test points", "已有测试点")}</summary>
      <ul>{review.test_points.map((item, i) => <li key={i}>{item}</li>)}</ul></details>}
  </>;
}
