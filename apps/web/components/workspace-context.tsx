"use client";

import { BookOpen, FileSpreadsheet, Layers3, Search, Sparkles } from "lucide-react";
import type { Design } from "@/components/design-review";
import { ContextSummary, DepthPicker } from "./context-summary";
import type { ContextMode, ContextDepth, ContextPack } from "@/lib/casepilot-api";
import { contextHistoryLines } from "@/lib/context-review";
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
  internalProjectBound, correcting, depth, onDepth, onReuse, onMode, onToggle, onStart, onRestart, onSearch, onUpload, onAnswer, children }: {
  internalProjectBound?: boolean;
  correcting: boolean; depth: ContextDepth; onDepth: (depth: ContextDepth) => void; onReuse: (row: ContextPack) => void;
  history?: ContextPack[]; designs?: Design[]; onPublish?: () => void; onDesign?: (version: number, point: string) => void;
  pack?: ContextPack; enabled: boolean; used: boolean; mode: ContextMode; disabled: boolean; canStart: boolean;
  mcp: boolean; codex: boolean; selected: number; excelCount: number;
  onMode: (mode: ContextMode) => void; onToggle: () => void; onStart: () => void;
  onRestart: () => void; onSearch: () => void; onUpload: () => void; onAnswer: () => void; children: React.ReactNode;
}) {
  const { pick } = useI18n();
  const current = history[0];
  const editions = history.map(row => contextHistoryLines(row, pick));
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
    <p className={styles.hint}>{enabled ? pick("New chats start independently. Select a confirmed version to reuse it.","新会话独立梳理。可手动沿用同一项目和集合中的已确认版本。")
      : pick("Context Build is off. New designs use the current request only.","Context Build 已关闭，新设计仅使用本轮需求。")}</p>
    {history.length > 0 && <details><summary>{pick("Version history and differences","历史版本与差异")} · {history.length}</summary>
      {history.map((row, i) => {
        const before = editions[i + 1] ?? new Set<string>(), after = editions[i];
        return <section key={row.version}><h4>V{row.version} · {new Date(row.updated_at).toLocaleString()}</h4>
          {row.status === "stale" ? <p>{pick("Evidence unavailable","依据已失效")}</p> : <>
            {enabled && pack?.version !== row.version && <button type="button" disabled={disabled}
              onClick={() => onReuse(row)}>{pick("Reuse", "沿用")} V{row.version} {row.review?.details?.find(d => d.field === "platform")?.text}</button>}
            {[...after].map((line,j) => <p key={j}>{before.has(line) ? line : <ins>+ {line}</ins>}</p>)}
            {[...before].filter(line => !after.has(line)).map((line,j) => <p key={j}><del>− {line}</del></p>)}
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
    blocked: pick("Missing evidence", "待补充依据"),
    waiting: pick("Needs input", "等待补充"), limited: pick("Limit reached", "已达上限"),
    ready: used ? pick("Used for generation", "已用于生成") : pick("Ready for review", "待核对"),
    stale: pick("Refresh needed", "需重新构建"),
  };
  const review = here?.review;
  const waiting = enabled && (here?.status === "waiting" || here?.status === "blocked");
  const depthChanged = !!here && here.status !== "stale" && depth !== (here.depth ?? "standard");
  const label = correcting ? pick("Update Context", "更新当前 Context") : here?.partial ? pick("Design confirmed scope only", "仅设计已明确范围") :
    here?.status === "ready" && used ? pick("Generate again", "再次生成") :
    here?.status === "ready" ? pick("Generate from Context", "按 Context 生成") :
    waiting ? pick("Submit answer", "提交补充") : pick("Build context", "构建上下文");
  const missingInput = mode === "assets" && !selected || mode === "excel" && !excelCount;

  return <section className={styles.panel} aria-label="Context Pack">
    <header className={styles.row}>
      <h2>{pick("Context Pack", "生成依据")}</h2>
      {here && <span className={styles.badge} data-status={here.status}>v{here.version} · {status[here.status]}</span>}
      {codex && <ContextSwitch enabled={enabled} disabled={disabled} onToggle={onToggle} />}
    </header>
    {codex && enabled && <>
      <div className={styles.depth}>
        <DepthPicker value={depth} change={onDepth} disabled={disabled} />
        <div className={styles.counters}>
          {here?.user_rounds != null && <span>{pick("Clarification rounds", "追问轮次")} {here.user_rounds}
            {here.max_user_rounds != null && " / " + here.max_user_rounds}</span>}
          <span aria-label={pick("Model calls used", "已用模型调用次数")}>{pick("Model calls", "模型调用")} {here?.rounds ?? 0} / 15</span>
        </div>
      </div>
      {depthChanged && <p className={styles.hint}>{pick("Rebuild to apply this depth.", "重新构建后应用新深度，当前版本保持不变。")}</p>}
      {!review && <p className={styles.hint}>{internalProjectBound
        ? pick("Start with what the internal project does and who uses it. You can include your test goal in the same message.",
          "已绑定内部项目。请先说明项目用途和目标用户，也可以在同一条消息中写下测试目标。")
        : mcp
          ? pick("Check the available sources and clarify missing rules in chat.", "先核对已有资料，缺少的规则可在对话中补充。")
          : pick("Describe your testing goal in chat.", "请在对话中说明测试目标。")}</p>}
      {here?.status === "ready" && !used && !here.partial && !depthChanged && !correcting && <p className={styles.hint}>{pick(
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
    {review && here ? <ContextSummary pack={here} /> : enabled && here?.status === "stale" ? <p className={styles.question} role="status">
      {pick("References changed. Rebuild before generating.", "参考资料或选择范围已变化，请重新构建。")}
    </p> : null}
    {versions}
    {codex && enabled && <div className={styles.actions}>
      {here?.status === "ready" && !here.published && !depthChanged && !correcting &&
        <button type="button" disabled={disabled} onClick={onPublish}>
          {pick("Confirm shared version","确认共享版本")} V{here.version}</button>}
      {enabled && here?.status === "limited" ? <small>{pick("Start over or switch Context off.", "请重新构建或关闭 Context。")}</small>
        : !canStart && !missingInput && !waiting && !depthChanged ? <small>{pick("Enter a requirement in chat.", "在对话框填写需求。")}</small> : null}
      {enabled && here && (here.status !== "stale" || !!here.rebuild_input) && <button type="button" disabled={disabled || missingInput} onClick={onRestart}>{pick("Start over", "重新构建")}</button>}
      {here?.status === "waiting" && !!review?.verified_rule_ids?.length && !canStart && !missingInput && !depthChanged &&
        <button type="button" disabled={disabled} onClick={onStart}
          title={pick("Stop clarifying and design only verified rules", "结束追问，只按可确认的规则设计测试点")}>
          {pick("Design confirmed scope only", "仅设计已明确范围")}</button>}
      {depthChanged ? null : waiting && !canStart && !missingInput ?
        <button type="button" className={styles.primary} disabled={disabled} onClick={onAnswer}>{pick("Reply in chat", "去对话补充")}</button>
        : here?.status !== "limited" && <button type="button" className={styles.primary} disabled={disabled || !canStart} onClick={onStart}>
          <Sparkles size={15} />{label}
        </button>}
    </div>}
    <footer>{children}</footer>
  </section>;
}
