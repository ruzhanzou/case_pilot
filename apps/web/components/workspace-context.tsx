"use client";

import { BookOpen, CheckCircle2, FileSpreadsheet, Layers3, ListChecks, MessageCircleQuestion, Search, Sparkles } from "lucide-react";
import type { ContextMode, ContextPack } from "@/lib/casepilot-api";
import { useI18n } from "@/lib/i18n";
import styles from "./workspace-context.module.css";

export function WorkspaceContext({ pack, enabled, mode, disabled, canStart, mcp, codex, selected, excelCount,
  onMode, onToggle, onStart, onRestart, onSearch, onUpload, children }: {
  pack?: ContextPack; enabled: boolean; mode: ContextMode; disabled: boolean; canStart: boolean;
  mcp: boolean; codex: boolean; selected: number; excelCount: number;
  onMode: (mode: ContextMode) => void; onToggle: () => void; onStart: () => void;
  onRestart: () => void; onSearch: () => void; onUpload: () => void; children: React.ReactNode;
}) {
  const { pick } = useI18n();
  const modes = [
    { id: "requirement", title: pick("Requirements", "需求生成"), icon: BookOpen,
      hint: pick("Use your message and files", "依据对话需求与附件") },
    { id: "excel", title: pick("Excel examples", "参考 Excel"), icon: FileSpreadsheet,
      hint: pick(`${excelCount} spreadsheets`, `已引用 ${excelCount} 份表格`) },
    { id: "assets", title: pick("Case library", "参考已有资产"), icon: Layers3,
      hint: pick(`${selected} selected cases`, `已选 ${selected} 条用例`) },
  ] as const;
  const here = mode === pack?.mode ? pack : undefined;
  const status = {
    waiting: pick("Needs input", "等待补充"), limited: pick("Limit reached", "已达上限"),
    ready: pick("Ready for review", "待核对"), stale: pick("Refresh needed", "需重新构建"),
  };
  const review = pack?.review;
  const label = !enabled ? pick("Generate drafts", "直接生成候选") :
    here?.status === "ready" ? pick("Generate from Context", "按 Context 生成") :
    here?.status === "waiting" ? pick("Submit answer", "提交补充") : pick("Build context", "构建上下文");
  return <section className={styles.panel} aria-label="Context Pack">
    <header className={styles.row}>
      <h2>Context Pack</h2>
      {pack && <span className={styles.badge}>v{pack.version} · {status[pack.status]}</span>}
      {codex && <button className={styles.toggle} type="button" role="switch" aria-checked={enabled} disabled={disabled} onClick={onToggle}>
        <i />Context Build
      </button>}
    </header>
    {codex && <>
      <p className={styles.hint}>{enabled
        ? mcp ? pick("Search the connected knowledge base for missing information, up to 15 rounds.", "通过知识库 MCP 逐项补齐缺口，最多 15 轮。")
          : pick("Answer one question at a time in chat, up to 15 rounds.", "在对话中逐项补充缺失信息，最多 15 轮。")
        : pick("Generate directly from your instructions and references.", "直接使用输入框中的需求和参考资料，跳过上下文构建。")}</p>
      <div className={styles.modes}>
        {modes.map(item => <button key={item.id} type="button" aria-pressed={item.id === mode} disabled={disabled}
          onClick={() => onMode(item.id)}><item.icon size={17} /><strong>{item.title}</strong><small>{item.hint}</small></button>)}
      </div>
      <div className={styles.row}>
        {mode === "assets" && <button type="button" disabled={disabled} onClick={onSearch}><Search size={15} />{pick("Find cases", "查询已有资产")}</button>}
        {mode === "excel" && <button type="button" disabled={disabled} onClick={onUpload}>{pick("Add Excel", "上传 Excel")}</button>}
        {enabled && here && here.status !== "stale" && <button type="button" disabled={disabled} onClick={onRestart}>{pick("Start over", "重新构建")}</button>}
        {(!enabled || here?.status !== "limited") && <button type="button" className={styles.primary} disabled={disabled || !canStart} onClick={onStart}>
          <Sparkles size={15} />{label}
        </button>}
      </div>
      {!canStart && <p className={styles.hint}>{mode === "assets" && !selected
        ? pick("Search or select examples in the list.", "先查询，或在用例列表勾选参考用例。")
        : mode === "excel" && !excelCount ? pick("Upload an Excel file first.", "请先上传参考用例表格。")
        : enabled && here?.status === "limited" ? pick("Start over or disable Context Build.", "本次构建已停止，可重新构建或关闭 Context Build。")
        : pick("Write your request in chat.", "请在对话输入框填写需求或回答问题。")}</p>}
    </>}
    {review && pack ? <article className={styles.pack}>
      <div className={styles.row}>
        <strong>{modes.find(item => item.id === pack.mode)?.title}</strong>
        <small>{pick(`${pack.rounds} of 15 rounds`, `已用 ${pack.rounds} / 15 轮`)}</small>
      </div>
      <h3>{review.scope}</h3>
      <p>{pack.goal}</p>
      {review.question && <div className={styles.question}><MessageCircleQuestion size={16} />
        <span>{review.question}</span></div>}
      <div className={styles.sections}>
        {[
          { title: pick("Facts to check", "需求与约束"), rows: review.facts, icon: CheckCircle2 },
          { title: pick("Test points", "测试点"), rows: review.test_points, icon: ListChecks },
          { title: pick("Assumptions", "待核对假设"), rows: review.assumptions, icon: MessageCircleQuestion },
          { title: pick("Sources", "参考依据"), rows: [
            ...pack.sources.map(source => source.label + " · " + source.locator),
            ...pack.pins.map(pin => pin.label + " · " + pin.version),
          ], icon: BookOpen },
        ].map(section => <section key={section.title}>
          <h4><section.icon size={15} />{section.title}</h4>
          {section.rows.length ? <ol>{section.rows.map((item, index) => <li key={index}>{item}</li>)}</ol>
            : <small>{pick("None", "暂无")}</small>}
        </section>)}
      </div>
      {pack.answers.length > 0 && <details open>
        <summary>{pick("Your clarifications", "人工补充")} · {pack.answers.length}</summary>
        {pack.answers.map((row, i) => <p key={i}>{row.question}<br /><strong>{row.answer}</strong></p>)}
      </details>}
      {pack.lookups.length > 0 && <details open>
        <summary>{pick("Knowledge leads", "知识库检索线索")} · {pack.lookups.length}</summary>
        {pack.lookups.map(row => <p key={row.round}>{row.round}. {row.query} · {row.failed ? pick("Unavailable", "检索失败") : row.titles.join(" / ") || pick("No results", "无匹配")}</p>)}
      </details>}
    </article> : <p className={styles.empty}>{pack?.status === "stale"
      ? pick("References changed. Rebuild before using this context.", "参考资料或选择范围已变化。请重新构建后再使用。")
      : pick("Build a context to review scope, constraints, test points and sources.", "构建后可在这里核对测试范围、需求与约束、测试点和参考依据。")}</p>}
    <footer>{children}</footer>
  </section>;
}
