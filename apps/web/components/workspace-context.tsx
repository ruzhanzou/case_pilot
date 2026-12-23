"use client";

import { BookOpen, FileSpreadsheet, Layers3, MessageCircleQuestion, Search, Sparkles } from "lucide-react";
import type { Design } from "@/components/design-review";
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
      : pick("Design from this request", "关闭时直接设计测试点")}
    disabled={disabled} onClick={onToggle}><i />{pick("Context Build", "先梳理需求")}</button>;
}

export function WorkspaceContext({ history = [], designs = [], onPublish, onDesign, pack, enabled, used, mode, disabled, canStart, mcp, codex, selected, excelCount,
  onMode, onToggle, onStart, onRestart, onSearch, onUpload, onAnswer, children }: {
  history?: ContextPack[]; designs?: Design[]; onPublish?: () => void; onDesign?: (version: number, point: string) => void;
  pack?: ContextPack; enabled: boolean; used: boolean; mode: ContextMode; disabled: boolean; canStart: boolean;
  mcp: boolean; codex: boolean; selected: number; excelCount: number;
  onMode: (mode: ContextMode) => void; onToggle: () => void; onStart: () => void;
  onRestart: () => void; onSearch: () => void; onUpload: () => void; onAnswer: () => void; children: React.ReactNode;
}) {
  const { pick } = useI18n();
  const current = history[0];
  // A partial redesign may still contain points pinned to several older editions.
  const affected = designs.toReversed().flatMap(d => {
    const points = d.points.filter(p => {
      const version = "context_source" in p ? p.context_source : d.context_version;
      return current && version && version < current.version;
    });
    return points.length ? [{ version: d.version, points }] : [];
  });
  const versions = <div className={styles.pack}>
    <h3>{pick("Shared requirements","共享需求")} · {current ? "V" + current.version : pick("Not published","尚未发布")}</h3>
    <p className={styles.hint}>{enabled ? pick("Shared with your other chats in this collection and project.","同账号、同集合、同项目的其他会话可读取已确认版本。")
      : pick("Context Build is off. New designs use the current request only.","Context Build 已关闭，新设计仅使用本轮需求。")}</p>
    {history.length > 0 && <details><summary>{pick("Version history and differences","历史版本与差异")} · {history.length}</summary>
      {history.map((row, i) => {
        const lines = (item?: ContextPack) => item?.review ? [...new Set([item.review.scope, ...item.review.facts,
          ...(item.review.constraints ?? []), ...(item.review.exclusions ?? []), ...item.review.assumptions,
          item.review.question, ...(item.sources ?? []).map(s => [s.label, s.locator].filter(Boolean).join(" · "))].filter(Boolean))] : [];
        const before = lines(history[i+1]), after = lines(row);
        return <section key={row.version}><h4>V{row.version} · {new Date(row.updated_at).toLocaleString()}</h4>
          {row.status === "stale" ? <p>{pick("Evidence unavailable","依据已失效")}</p> : <>
            {after.map((line,j) => <p key={j}>{before.includes(line) ? line : <ins>+ {line}</ins>}</p>)}
            {before.filter(line => !after.includes(line)).map((line,j) => <p key={j}><del>− {line}</del></p>)}
          </>}
        </section>;
      })}
    </details>}
    {affected.length > 0 && <><h4>{pick("Potentially affected designs","可能受影响的设计与用例")}</h4>
      <p className={styles.hint}>{pick("Points based on earlier versions. Check the changes before redesigning.",
        "以下测试点沿用旧版依据。请对照差异，按需重新设计。")}</p>
      {affected.map(d => <details key={d.version} className={styles.impact}>
        <summary>{pick("Design","测试设计")} V{d.version} · {d.points.length} {pick("points","个测试点")} · {
          new Set(d.points.flatMap(p => p.candidates.filter(c => c.status === "candidate").map(c => c.id))).size
        } {pick("pending","条待采纳")} · {
          new Set(d.points.flatMap(p => p.formal.map(c => c.test_case_id))).size
        } {pick("formal cases","条正式用例")}</summary>
        {d.points.map(p => <div key={p.id}>
          <button type="button" onClick={() => onDesign?.(d.version, p.id)}>
            {p.id} · {p.objective} <small>Context V{p.context_source}</small>
          </button>
          {p.candidates.filter(c => c.status === "candidate").map(c =>
            <p key={c.id}>{pick("Pending","待采纳")} · {c.title} · V{c.version}</p>)}
          {p.formal.map(c => <p key={c.test_case_id}>{c.stale ? pick("Review","待复核") : pick("Formal","正式用例")} · {c.title}</p>)}
        </div>)}
      </details>)}</>}
  </div>;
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
  const label = here?.status === "ready" && used ? pick("Generate again", "再次生成") :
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
    {versions}
    {enabled && here?.status === "ready" && !here.published && <button type="button" disabled={disabled} onClick={onPublish}>
      {pick("Confirm shared version","确认共享版本")} V{here.version}</button>}
    {codex && enabled && <>
      {!review && <p className={styles.hint}>{mcp
        ? pick("Check the available sources and clarify missing rules in chat.", "先核对已有资料，缺少的规则可在对话中补充。")
        : pick("Describe your testing goal in chat.", "请在对话中说明测试目标。")}</p>}
      {here?.status === "ready" && !used && <p className={styles.hint}>{pick(
        "Review these rules before generating test points and cases.", "请核对下方规则。点击「按 Context 生成」将确认版本并进入测试设计。"
      )}</p>}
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
      <h3>{pick("Scope", "测试范围")}</h3>
      <p className={styles.scope}>{review.scope}</p>
      {!!here.unread_images?.length && <p className={styles.question} role="status">{pick(
        "Screenshots not read: " + here.unread_images.join(", ") + ". Retry by rebuilding or describe the missing details in chat.",
        "未能读取「" + here.unread_images.join("」「") + "」。可重新构建，或在对话中补充图中信息。"
      )}</p>}
      {review.question && <div className={styles.question}><MessageCircleQuestion size={17} />
        <div><strong>{pick("Open question", "待补充")}</strong><p>{review.question}</p></div></div>}
      <div className={styles.sections}>{[
        { title: pick("Known rules", "已知规则"), rows: review.facts },
        { title: pick("Constraints", "限制条件"), rows: review.constraints },
        { title: pick("Out of scope", "暂不测试"), rows: review.exclusions },
        { title: pick("Assumptions to check", "待核对假设"), rows: review.assumptions },
      ].map(section => section.rows?.length ? <section key={section.title}>
        <h4>{section.title}</h4>
        <ul>{section.rows.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </section> : null)}</div>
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
    {codex && enabled && <div className={styles.actions}>
      {enabled && here?.status === "limited" ? <small>{pick("Start over or switch Context off.", "请重新构建或关闭 Context。")}</small>
        : !canStart && !missingInput && !waiting ? <small>{pick("Enter a requirement in chat.", "在对话框填写需求。")}</small> : null}
      {enabled && here && here.status !== "stale" && <button type="button" disabled={disabled || missingInput} onClick={onRestart}>{pick("Start over", "重新构建")}</button>}
      {waiting && !canStart && !missingInput ?
        <button type="button" className={styles.primary} disabled={disabled} onClick={onAnswer}>{pick("Reply in chat", "去对话补充")}</button>
        : here?.status !== "limited" && <button type="button" className={styles.primary} disabled={disabled || !canStart} onClick={onStart}>
          <Sparkles size={15} />{label}
        </button>}
    </div>}
    <footer>{children}</footer>
  </section>;
}
