"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ArrowUp, ArrowUpRight, History, LockKeyhole, Maximize2, Minimize2, Sparkles, SquarePen, X } from "lucide-react";
import { nanoid } from "nanoid";
import { useI18n } from "@/lib/i18n";
import { queryQuickChat, quickAction, quickDraftItems, type QuickItem, type QuickHandoff, type QuickScope } from "@/lib/quick-chat";
import styles from "./quick-chat.module.css";

type Answer = {
  text: string;
  items: QuickItem[];
  partial?: boolean;
  note?: string;
  card?: QuickHandoff;
  dismissed?: boolean;
  retry?: boolean;
};

const empty = () => ({ draft: "", turns: [] as Answer[] });
type Thread = ReturnType<typeof empty>;

// Each page keeps its own history in memory. The parent remounts on space changes.
export function QuickChat({ scope, visible, onClose, onEnter, draftId, submitted }: {
  scope: QuickScope;
  visible: boolean;
  onClose: () => void;
  onEnter: (draft: QuickHandoff) => void;
  draftId?: string;
  submitted: Record<string, string>;
}) {
  const { pick } = useI18n();
  const [threads, setThreads] = useState([empty()]);
  const [showHistory, setShowHistory] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  const current = threads[0];
  const { turns, draft } = current;
  const kind = scope.kind;
  const source = kind === "cases" ? pick("Case assets", "用例资产")
    : kind === "tasks" ? pick("Execution tasks", "执行任务") : "Playlist";
  const examples = kind === "cases" ? [pick("Show P1 cases", "有哪些 P1 用例？"), pick("Find login cases", "查询登录相关用例"), pick("List all cases", "列出全部用例")]
    : kind === "tasks" ? [pick("Show blocked tasks", "哪些进行中的任务有阻塞？"), pick("Show completed tasks", "查看已完成的任务"), pick("List all tasks", "列出全部任务")]
    : [pick("List all playlists", "列出所有 Playlist"), pick("Find login playlists", "有哪些登录相关的 Playlist？")];

  useEffect(() => {
    if (visible && !showHistory) input.current?.focus({ preventScroll: true });
  }, [visible, showHistory]);
  useEffect(() => {
    if (flow.current) flow.current.scrollTop = flow.current.scrollHeight;
  }, [turns, visible, showHistory, pending]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!visible) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
      if (showHistory) setShowHistory(false);
      else onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [visible, showHistory, onClose]);

  if (!visible) return null;
  const change = (patch: Partial<Thread>) => setThreads(([head, ...rest]) => [{ ...head, ...patch }, ...rest]);
  const selectThread = (index: number) => {
    if (pending) return;
    if (index < 0) {
      if (draft || turns.length) setThreads([empty(), ...threads]);
    } else setThreads([threads[index], ...threads.filter((_, i) => i !== index)]);
    setShowHistory(false);
    input.current?.focus();
  };
  const revisions = new Map(scope.cases?.map(row => [row.id, row.current_revision_id]));
  const outsideScope = (items: QuickItem[]) => {
    if (kind === "cases" && scope.cases) {
      return items.some(item => !revisions.has(item.id) || revisions.get(item.id) !== item.revisionId);
    }
    if (kind === "tasks" && scope.tasks) return items.some(item => !scope.tasks?.some(row => row.id === item.id));
    if (kind === "playlists" && scope.playlists) return items.some(item => !scope.playlists?.some(row =>
      row.id === item.id && (!scope.playlistId || scope.playlistId === row.id)));
    return false;
  };
  const submit = async (raw: string) => {
    const text = raw.trim();
    if (!text || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    const action = quickAction(text);
    const last = [...turns].reverse().find(turn => !turn.card && !turn.note);
    const answer: Answer = { text, items: [] };
    const explicitFilter = /当前筛选|筛选结果|current filter/i.test(text);
    try {
      if (!action) {
        Object.assign(answer, await queryQuickChat(scope, text, controller.signal));
      } else {
        let result = last;
        const key = kind === "cases" ? text.match(/\b(?:TC|CASE)[-_][\w-]+/i) : null;
        if (explicitFilter || !last || key) {
          const query = explicitFilter ? "" : key?.[0] ?? "";
          const resolved = await queryQuickChat(scope, query, controller.signal);
          result = { text: "", ...resolved };
        }
        const matched = kind === "cases" ? quickDraftItems(text, result?.items ?? []) : result?.items;
        if (matched && outsideScope(matched)) {
          answer.note = pick("The results no longer match this list. Search again.", "查询结果与当前列表不一致，请重新查询。");
        } else if (!matched?.length || result?.partial || (!last && !key && !explicitFilter && matched.length > 1)) {
          answer.note = pick("Search for the exact items first, then retry with the matching count.", "请先查出要处理的对象，再按查询结果的数量发起操作。");
        } else if (action === "task" && kind === "playlists" && matched.length > 1) {
          answer.note = pick("Find a single playlist first.", "请先按名称查出一份 Playlist，再创建执行任务。");
        } else {
          answer.card = { id: nanoid(), spaceId: scope.spaceId, kind, source, message: text,
            items: matched, question: result?.text, collectionId: scope.collectionId };
        }
      }
    } catch {
      answer.note = pick("Could not load results. Check access and try again.", "无法读取查询结果，请检查访问权限后重试。");
      answer.retry = true;
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setPending(false);
        change({ draft: "", turns: [...turns, answer] });
        input.current?.focus({ preventScroll: true });
      }
    }
  };
  const toggle = (row: Answer) => {
    change({ turns: turns.map(turn => row === turn ? { ...row, dismissed: !row.dismissed } : turn) });
    input.current?.focus();
  };
  const suggestions = (items: QuickItem[]) => {
    const n = items.length;
    if (kind === "cases") return [pick(`Change these ${n} cases to P0`, `把这 ${n} 条改为 P0`),
      pick(`Create a playlist from these ${n} cases`, `用这 ${n} 条创建 Playlist`)];
    if (kind === "tasks" && items.some(item => scope.tasks?.some(run => run.id === item.id && run.blocked_count > 0))) {
      return [pick("Create a playlist from blocked cases", "用阻塞用例创建 Playlist")];
    }
    if (kind === "playlists" && n === 1) return [pick("Create an execution task from this playlist", "用这份 Playlist 创建执行任务")];
    return [];
  };
  const chips = (questions: string[]) => questions.length > 0 && <div className={styles.choices}>{questions.map(q =>
    <button type="button" key={q} disabled={pending || !!draft.trim()} onClick={() => void submit(q)}><ArrowUpRight size={14}/>{q}</button>)}</div>;
  const count = scope.cases?.length ?? scope.tasks?.length ?? scope.playlists?.length;
  const scopeLabel = scope.runId ? pick("Current task", "当前任务") : scope.playlistId ? pick("Current playlist", "当前清单")
    : count !== undefined ? pick(`Current list · ${count}`, `当前列表 · ${count} 项`) : pick("Current space", "当前空间");
  const home = pick("Read-only search", "只读查询");
  return <aside aria-label={home} className={styles.drawer} data-expanded={expanded}>
    <header>
      <Sparkles size={20}/><strong>CasePilot</strong>
      <small><LockKeyhole size={13}/>{home}</small>
      <button type="button" title={pick("New conversation", "新建对话")} disabled={pending} onClick={() => selectThread(-1)}><SquarePen size={17}/></button>
      <button type="button" title={pick("Page history", "当前页面的对话记录")} aria-pressed={showHistory} onClick={() => setShowHistory(v => !v)}><History size={18}/></button>
      <button type="button" className={styles.expand} title={expanded ? pick("Collapse", "收起") : pick("Expand", "展开")} onClick={() => setExpanded(v => !v)}>{expanded ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}</button>
      <button type="button" title={pick("Close chat", "关闭对话")} onClick={onClose}><X size={19}/></button>
    </header>
    {showHistory ? <div className={styles.flow}>
      <h3>{source} · {pick("History", "对话记录")}</h3>
      {threads.map((item, i) => <button type="button" key={i} disabled={pending} className={styles.result} onClick={() => selectThread(i)}>
        {item.turns[0]?.text || item.draft || pick("New conversation", "新对话")}{item.draft && <small>{pick("Draft", "草稿")}</small>}
      </button>)}
    </div> : <>
      <div className={styles.flow} ref={flow} aria-live="polite">
        {!turns.length && <><h3>{pick(`Search ${source}`, `查询${source}`)}</h3>
          <p>{pick("View results here. To make changes, take a draft to the workbench.", "可以在这里查看结果。需要创建或修改时，带着草稿进入工作台。")}</p>{chips(examples)}</>}
        {turns.map((row, i) => {
          const { card, items } = row;
          const operation = quickAction(row.text);
          const alreadySent = card && submitted[card.id];
          const stale = card && !alreadySent && draftId !== card.id && outsideScope(card.items);
          const create = operation === "playlist" || operation === "task";
          const title = operation === "playlist" ? pick("Create playlist", "创建 Playlist") : operation === "task" ? pick("Create task", "创建执行任务")
            : operation === "priority" || operation === "edit" ? pick("Edit cases", "修改用例") : pick("Continue in workbench", "在工作台继续");
          return <div key={i} className={styles.turn}>
            <div className={styles.question}>{row.text}</div>
            {stale ? <p>{pick("These items are outside the current list. Search again.", "这些引用与当前列表不一致，请重新查询。")}</p>
              : card ? row.dismissed ? <button type="button" onClick={() => toggle(row)}>{title} · {pick("Show card", "展开卡片")}</button>
              : <section className={styles.card}>
                <div><strong>{title}</strong><small>{alreadySent ? pick("Sent", "已发送") : create ? pick("Not created", "尚未创建") : pick("No changes", "尚未修改")}</small></div>
                <p>{alreadySent ? pick("Open the original conversation to review the result.", "回到原对话查看处理结果。") : pick(`Take ${card.items.length} references and your editable draft to the workbench. Send to prepare a proposal.`,
                  `带入 ${card.items.length} 项引用和可编辑草稿，发送后再生成方案。`)}</p>
                <div><button type="button" onClick={() => toggle(row)}>{pick("Keep searching", "继续查询")}</button>
                  <button type="button" className={styles.primary} onClick={() => onEnter(card)}>
                    {alreadySent || draftId === card.id ? pick("Return to workbench", "返回工作台") : pick("Open workbench", "进入工作台")}<ArrowRight size={15}/>
                  </button></div>
              </section> : row.note ? <p>{row.note}{row.retry && <button type="button" onClick={() => void submit(row.text)}>{pick("Retry", "重试")}</button>}</p>
              : !items.length ? <p>{pick("No matches. Try a different keyword.", "当前范围没有匹配结果，请换个关键词。")}</p> : <>
                <p>{row.partial ? pick(`First ${items.length} matches. Refine your search before continuing.`, `仅显示前 ${items.length} 项，请缩小查询范围后再操作。`)
                  : pick(`${items.length} matches`, `找到 ${items.length} 项结果`)}</p>
                {items.map(item => <a className={styles.result} key={item.id} href={item.href} target="_blank" rel="noopener noreferrer">
                  <span>{item.title}<small>{item.detail}</small></span><ArrowUpRight size={15}/>
                </a>)}
                {outsideScope(items) ? <p>{pick("Scope or version changed.", "列表范围或版本已变化。")}
                  <button type="button" onClick={() => void submit(row.text)} disabled={pending || !!draft.trim()}>{pick("Search again", "重新查询")}</button>
                </p> : !row.partial && i === turns.length - 1 && chips(suggestions(items))}
              </>}
          </div>;
        })}
        {pending && <p role="status">{pick("Searching…", "正在查询…")}</p>}
      </div>
      <form className={styles.composer} onSubmit={event => { event.preventDefault(); void submit(draft); }}>
        <textarea aria-label={pick("Search prompt", "查询输入框")} rows={2} maxLength={2000} value={draft} readOnly={pending}
          placeholder={pick("Ask about cases, playlists or tasks…", "输入问题，或描述想做的修改…")} onChange={e => change({ draft: e.target.value })}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && !event.shiftKey) {
              event.preventDefault(); void submit(draft);
            }
          }}/>
        <div><small>{source} · {scopeLabel}</small>
          <button type="submit" aria-label={pick("Send", "发送")} disabled={!draft.trim() || pending}><ArrowUp size={19}/></button>
        </div>
      </form>
    </>}
  </aside>;
}
