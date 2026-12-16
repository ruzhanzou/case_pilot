"use client";

import { BookOpen, FileSpreadsheet, Layers3, MessageCircleQuestion, Search, Sparkles } from "lucide-react";
import type { ContextMode, ContextPack } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./workspace-context.module.css";

export function ContextSwitch({ enabled, disabled, onToggle }: {
  enabled: boolean; disabled: boolean; onToggle: () => void;
}) {
  const { pick } = useI18n();
  return <button type="button" className={styles.toggle} role="switch" aria-checked={enabled}
    aria-label={pick("Context Build", "Context Build · 先梳理需求")} title={enabled
      ? pick("Clarify requirements before generating", "生成前梳理需求，有疑问时再追问")
      : pick("Generate directly with Codex", "关闭时由 Codex 直接生成")}
    disabled={disabled} onClick={onToggle}><i />{pick("Context Build", "先梳理需求")}</button>;
}

export function WorkspaceContext({ pack, enabled, used, mode, disabled, canStart, mcp, codex, selected, excelCount,
  onMode, onToggle, onStart, onRestart, onSearch, onUpload, onAnswer, children }: {
  pack?: ContextPack; enabled: boolean; used: boolean; mode: ContextMode; disabled: boolean; canStart: boolean;
  mcp: boolean; codex: boolean; selected: number; excelCount: number;
  onMode: (mode: ContextMode) => void; onToggle: () => void; onStart: () => void;
  onRestart: () => void; onSearch: () => void; onUpload: () => void; onAnswer: () => void; children: React.ReactNode;
}) {
  const { pick } = useI18n();
  const modes = [
    { id: "requirement", title: pick("Requirements", "需求生成"), icon: BookOpen },
    { id: "excel", title: pick("Excel examples", "参考 Excel"), icon: FileSpreadsheet },
    { id: "assets", title: pick("Case library", "参考已有资产"), icon: Layers3 },
  ] as const;
  const here = mode === pack?.mode ? pack : undefined;
  const status = {
    waiting: pick("Needs input", "等待补充"), limited: pick("Limit reached", "已达上限"),
    ready: used ? pick("Used for generation", "已用于生成") : pick("Ready for review", "待核对"),
    stale: pick("Refresh needed", "需重新构建"),
  };
  const review = here?.review;
  const waiting = enabled && here?.status === "waiting";
  const label = !enabled ? pick("Generate drafts", "直接生成候选") :
    here?.status === "ready" && used ? pick("Generate again", "再次生成") :
    here?.status === "ready" ? pick("Generate from Context", "按 Context 生成") :
    waiting ? pick("Submit answer", "提交补充") : pick("Build context", "构建上下文");
  const sources = here?.sources?.map(source => [source.label,
    source.locator === "screenshot" ? pick("Screenshot", "截图识别") : source.locator].filter(Boolean).join(" · ")) ?? [];
  const examples = here?.pins?.map(pin => [pin.label, pin.version].join(" · ")) ?? [];
  const missingInput = mode === "assets" && !selected || mode === "excel" && !excelCount;

  return <section className={styles.panel} aria-label="Context Pack">
    <header className={styles.row}>
      <h2>{pick("Context Pack", "生成依据")}</h2>
      {here && <span className={styles.badge} data-status={here.status}>v{here.version} · {status[here.status]}</span>}
      {codex && <ContextSwitch enabled={enabled} disabled={disabled} onToggle={onToggle} />}
    </header>
    {codex && <>
      <p className={styles.hint}>{enabled
        ? here?.status === "ready" ? used
          ? pick("Drafts generated. You can revise them in the case list.", "已生成候选。在用例列表勾选「改写或参考」后，可继续调整。")
          : pick("Check the rules below. Generating drafts will also create test points.", "请核对下方规则。点击「按 Context 生成」后才会生成测试点和候选用例。")
          : mcp ? pick("Check available sources first. Only unresolved requirements need your input.", "先查已有资料和知识库，仍有疑问时再请你补充。")
          : pick("Clarify missing rules in chat before generating.", "先梳理需求。缺少关键规则时，会在对话中请你补充。")
        : pick("Generate directly from your message and references. Saved context is not used.", "按本次需求和引用资料直接生成候选，不使用已保存的 Context Pack。")}</p>
      <div className={styles.modes}>
        {modes.map(item => <button key={item.id} type="button" aria-pressed={item.id === mode} disabled={disabled}
          onClick={() => onMode(item.id)}><item.icon size={15} />{item.title}</button>)}
      </div>
      {mode === "requirement" && !review && <div className={styles.row}>
        <button type="button" disabled={disabled} onClick={onUpload}>{pick("Attach requirements or screenshots", "上传需求或截图")}</button>
      </div>}
      {mode !== "requirement" && <div className={styles.row}>
        {mode === "assets" ? <><span>{pick(selected + " selected cases", "已选 " + selected + " 条用例")}</span>
          <button type="button" disabled={disabled} onClick={onSearch}><Search size={15} />{pick("Find cases", "查询已有资产")}</button></>
        : <><span>{pick(excelCount + " spreadsheets", "已引用 " + excelCount + " 份表格")}</span>
          <button type="button" disabled={disabled} onClick={onUpload}>{pick("Add Excel", "上传 Excel")}</button></>}
      </div>}
    </>}
    {review && here ? <article className={styles.pack}>
      <h3>{review.scope}</h3>
      {!!here.unread_images?.length && <p className={styles.question} role="status">{pick(
        "Screenshots not read: " + here.unread_images.join(", ") + ". Retry by rebuilding or describe the missing details in chat.",
        "未能读取「" + here.unread_images.join("」「") + "」。可重新构建，或在对话中补充图中信息。"
      )}</p>}
      {review.question && <div className={styles.question}><MessageCircleQuestion size={17} />
        <div><strong>{pick("Open question", "待补充")}</strong><p>{review.question}</p></div></div>}
      {[
        { title: pick("Known rules", "已知规则"), rows: review.facts },
        { title: pick("Constraints", "限制条件"), rows: review.constraints },
        { title: pick("Out of scope", "暂不测试"), rows: review.exclusions },
        { title: pick("Assumptions to check", "待核对假设"), rows: review.assumptions },
      ].map(section => section.rows?.length ? <section key={section.title}>
        <h4>{section.title}</h4>
        <ul>{section.rows.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </section> : null)}
      <details>
        <summary>{pick("Sources and clarifications", "需求与依据")}{!!sources.length &&
          " · " + [...new Set(here.sources.map(source => source.label))].join("、")}</summary>
        <p>{here.goal}</p>
        {here.answers.map((row, i) => <p key={i}>{row.question}<br /><strong>{row.answer}</strong></p>)}
        {[...sources, ...examples].map((row, i) => <p key={i}>{row}</p>)}
        {here.lookups.map(row => <p key={row.round}>{row.query} · {row.failed ? pick("Lookup failed", "检索失败") : row.titles.join(" / ") || pick("No results", "无匹配")}</p>)}
      </details>
      {!!review.test_points?.length && <details>
        <summary>{pick("Previous test points", "已有测试点")} · {review.test_points.length}</summary>
        <ul>{review.test_points.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </details>}
    </article> : enabled && here?.status === "stale" ? <p className={styles.question} role="status">
      {pick("References changed. Rebuild before generating.", "参考资料或选择范围已变化，请重新构建。")}
    </p> : null}
    {codex && <div className={styles.actions}>
      {enabled && here?.status === "limited" ? <small>{pick("Start over or switch Context off.", "请重新构建或关闭 Context。")}</small>
        : !canStart && !missingInput && !waiting ? <small>{pick("Enter a requirement in chat.", "在对话框填写需求。")}</small> : null}
      {enabled && here && here.status !== "stale" && <button type="button" disabled={disabled || missingInput} onClick={onRestart}>{pick("Start over", "重新构建")}</button>}
      {waiting && !canStart && !missingInput ?
        <button type="button" className={styles.primary} disabled={disabled} onClick={onAnswer}>{pick("Reply in chat", "去对话补充")}</button>
        : (!enabled || here?.status !== "limited") && <button type="button" className={styles.primary} disabled={disabled || !canStart} onClick={onStart}>
          <Sparkles size={15} />{label}
        </button>}
    </div>}
    <footer>{children}</footer>
  </section>;
}
