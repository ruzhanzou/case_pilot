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
    title={enabled
      ? pick("Clarify requirements before generating", "生成前梳理需求，有疑问时再追问")
      : pick("Use the current request without a separate requirements review", "关闭时直接使用本轮需求")}
    disabled={disabled} onClick={onToggle}><i />{pick("Clarify first", "先梳理需求")}</button>;
}

export function WorkspaceContext({ history = [], designs = [], onPublish, onDesign, pack, enabled, used, mode, disabled, canStart, mcp, codex, selected, excelCount, directGeneration,
  internalProjectBound, correcting, depth, onDepth, onReuse, onMode, onToggle, onStart, onRestart, onSearch, onUpload, onAnswer, children }: {
  internalProjectBound?: boolean; directGeneration?: boolean;
  correcting: boolean; depth: ContextDepth; onDepth: (depth: ContextDepth) => void; onReuse: (row: ContextPack) => void;
  history?: ContextPack[]; designs?: Design[]; onPublish?: () => void; onDesign?: (version: number, point: string) => void;
  pack?: ContextPack; enabled: boolean; used: boolean; mode: ContextMode; disabled: boolean; canStart: boolean;
  mcp: boolean; codex: boolean; selected: number; excelCount: number;
  onMode: (mode: ContextMode) => void; onToggle: () => void; onStart: () => void;
  onRestart: () => void; onSearch: () => void; onUpload: () => void; onAnswer: () => void; children: React.ReactNode;
}) {
  const { pick } = useI18n();
  const current = history[0];
  const here = mode === pack?.mode ? pack : undefined;
  const depthChanged = !!here && here.status !== "stale" && depth !== (here.depth ?? "standard");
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
    <div className={styles.row}>
      <h3>{pick("Shared requirements","共享需求")} · {current ? "V" + current.version : pick("Not published","尚未发布")}</h3>
      {codex && enabled && here?.status === "ready" && !here.published && !depthChanged && !correcting &&
        <button type="button" className={styles.publish} disabled={disabled} onClick={onPublish}
          title={pick("Save for reuse without creating test points", "只保存版本供其他会话沿用，不生成测试点")}>
          {pick("Confirm shared version","确认共享版本")} V{here.version}</button>}
    </div>
    <p className={styles.hint}>{enabled ? pick("New chats start independently. Select a confirmed version to reuse it.","新会话独立梳理。可手动沿用同一项目和集合中的已确认版本。")
      : pick("Context Build is off. New designs use the current request only.","需求梳理已关闭，新设计仅使用本轮需求。")}</p>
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
            {p.id} · {p.objective} <small>{pick("Context V", "需求 V")}{p.context_source}</small>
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
  const status = {
    blocked: pick("Missing evidence", "待补充依据"),
    waiting: pick("Needs input", "等待补充"), limited: pick("Limit reached", "已达上限"),
    ready: used ? pick("Used for generation", "已用于生成") : pick("Ready for review", "待核对"),
    stale: pick("Refresh needed", "需重新构建"),
  };
  const review = here?.review;
  const waiting = enabled && (here?.status === "waiting" || here?.status === "blocked");
  const partialLabel = directGeneration ? pick("Draft only the confirmed scope", "仅按已明确范围生成候选") :
    pick("Design confirmed scope only", "仅设计已明确范围");
  const confirmLabel = directGeneration ? pick("Confirm requirements and draft cases", "确认需求并生成候选") :
    pick("Confirm requirements and generate test points", "确认需求并生成测试点");
  const againLabel = directGeneration ? pick("Regenerate drafts", "重新生成候选") : pick("Regenerate test points", "重新生成测试点");
  const label = correcting ? pick("Update requirements", "更新需求") : here?.partial ? partialLabel :
    here?.status === "ready" ? used ? againLabel : confirmLabel :
    waiting ? pick("Submit answer", "提交补充") : pick("Review requirements", "梳理需求");
  const missingInput = mode === "assets" && !selected || mode === "excel" && !excelCount;

  const settings = <>
      <div className={styles.depth}>
        <DepthPicker value={depth} change={onDepth} disabled={disabled} />
        <div className={styles.counters}>
          {here?.user_rounds != null && <span>{pick("Clarification rounds", "追问轮次")} {here.user_rounds}
            {here.max_user_rounds != null && " / " + here.max_user_rounds}</span>}
          <span aria-label={pick("Model calls used", "已用模型调用次数")}>{pick("Model calls", "模型调用")} {here?.rounds ?? 0} / 15</span>
        </div>
      </div>
      <div className={styles.modes}>
        {modes.map(item => <button key={item.id} type="button" aria-pressed={item.id === mode} disabled={disabled}
          onClick={() => onMode(item.id)}><item.icon size={15} />{item.title}</button>)}
      </div>
  </>;
  const depthName = {
    quick: pick("Quick", "快速"), standard: pick("Standard", "标准"), deep: pick("Deep", "深入"),
  }[depth];

  return <section className={styles.panel} aria-label="Context Pack">
    <header className={styles.row}>
      <h2>{pick("Requirements review", "需求梳理")}</h2>
      {here && <span className={styles.badge} data-status={here.status}>v{here.version} · {status[here.status]}</span>}
      {codex && <ContextSwitch enabled={enabled} disabled={disabled} onToggle={onToggle} />}
    </header>
    {codex && enabled && <>
      {review && !depthChanged ? <details className={styles.settings}>
        <summary>{pick("Review settings", "梳理设置")} · {modes.find(item => item.id === mode)?.title} · {depthName}</summary>
        {settings}
      </details> : settings}
      {depthChanged && <p className={styles.hint} role="status">{pick(
        "Rebuild at the new depth to include the original request, previous answers and your current draft.",
        "按新深度重新梳理时，会保留原需求、已提交的补充和当前输入。")}</p>}
      {!review && <p className={styles.hint}>{internalProjectBound
        ? pick("Start with what the internal project does and who uses it. You can include your test goal in the same message.",
          "已绑定内部项目。请先说明项目用途和目标用户，也可以在同一条消息中写下测试目标。")
        : mcp
          ? pick("Check the available sources and clarify missing rules in chat.", "先核对已有资料，缺少的规则可在对话中补充。")
          : pick("Describe your testing goal in chat.", "请在对话中说明测试目标。")}</p>}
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
    {review && here ? <ContextSummary pack={here} directGeneration={directGeneration} /> : enabled && here?.status === "stale" ? <p className={styles.question} role="status">
      {pick("References changed. Rebuild before generating.", "参考资料或选择范围已变化，请重新构建。")}
    </p> : null}
    {versions}
    {codex && enabled && <div className={styles.actions}>
      {here?.status === "ready" && !used && !here.partial && !depthChanged && !correcting && <small>
        {directGeneration ? pick("Only accepted drafts are saved.", "候选用例采纳后才会入库。") :
          pick("Confirm to select test points before drafting.", "确认后先生成测试点，再勾选生成用例。")}
      </small>}
      {enabled && here?.status === "limited" ? <small>{pick("Start over or switch Context off.", "请重新构建或关闭需求梳理。")}</small>
        : !canStart && !missingInput && !waiting && !depthChanged ? <small>{pick("Enter a requirement in chat.", "在对话框填写需求。")}</small> : null}
      {enabled && here && (here.status !== "stale" || !!here.rebuild_input) && <button type="button"
        className={depthChanged ? styles.primary : undefined} disabled={disabled || missingInput} onClick={onRestart}>
        {depthChanged ? pick("Rebuild at new depth", "按新深度重新梳理") : pick("Start over", "重新构建")}</button>}
      {here?.status === "waiting" && !!review?.verified_rule_ids?.length && !canStart && !missingInput && !depthChanged &&
        <button type="button" disabled={disabled} onClick={onStart}
          title={pick("Stop clarifying and use only verified rules", "结束追问，只使用已确认的规则")}>
          {partialLabel}</button>}
      {depthChanged ? null : waiting && !canStart && !missingInput ?
        <button type="button" className={styles.primary} disabled={disabled} onClick={onAnswer}>{pick("Reply in chat", "去对话补充")}</button>
        : here?.status !== "limited" && <button type="button" className={styles.primary} disabled={disabled || !canStart} onClick={onStart}>
          <Sparkles size={15} />{label}
        </button>}
    </div>}
    <footer>{children}</footer>
  </section>;
}
