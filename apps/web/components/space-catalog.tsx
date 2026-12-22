"use client";

import { ArrowUpRight, ChevronLeft, ChevronRight, ListFilter, RefreshCw, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getCatalogPage, type CatalogPage } from "@/lib/casepilot-api";
import { casePilotPath } from "@/lib/casepilot-route";
import { useI18n } from "@/lib/i18n";
import styles from "./space-catalog.module.css";

function CatalogRows({ page }: { page: CatalogPage }) {
  const { pick } = useI18n();
  const link = (href: string, title: string, detail: string) => (
    <li key={href}>
      <a href={href} target="_blank" rel="noopener noreferrer" title={`${title} · ${detail}`}>
        <span><strong>{title}</strong><small>{detail}</small></span>
        <ArrowUpRight size={16} aria-label={pick("Open in a new tab", "在新标签页打开")} />
      </a>
    </li>
  );
  if (page.kind === "cases") return page.items.map(item => link(
    casePilotPath({ page: "library", collectionId: item.collection_id, caseId: item.id }),
    item.title, [item.case_key, item.priority, item.collection_name, item.collection_name === item.module ? "" : item.module, "V" + item.revision_number].filter(Boolean).join(" · "),
  ));
  if (page.kind === "tasks") return page.items.map(item => {
    const state = item.status === "active" ? pick("Active", "进行中")
      : item.status === "completed" ? pick("Completed", "已完成") : pick("Aborted", "已终止");
    const { passed = 0, failed = 0, blocked = 0, not_run = 0, skipped = 0, running = 0 } = item.counts;
    return link(casePilotPath({ page: "execution", runId: item.id }), item.title || item.source_name,
      [state, item.source_name, pick(
        `${item.case_count} cases · ${passed} passed · ${failed} failed · ${blocked} blocked · ${not_run} pending`,
        `共 ${item.case_count} 条 · 通过 ${passed} · 失败 ${failed} · 阻塞 ${blocked} · 未执行 ${not_run}`,
      ),
      running ? pick(`${running} running`, `执行中 ${running}`) : "",
      skipped ? pick(`${skipped} skipped`, `跳过 ${skipped}`) : ""].filter(Boolean).join(" · "));
  });
  return page.items.map(item => link(casePilotPath(page.kind === "collections"
    ? { page: "library", collectionId: item.id } : { page: "playlists", playlistId: item.id }),
  item.title, pick(`${item.case_count} cases`, `${item.case_count} 条用例`)));
}

export function SpaceCatalog({ conversationId, pages }: { conversationId: string; pages: CatalogPage[] }) {
  const { pick } = useI18n();
  const [results, setResults] = useState(pages);
  const [index, setIndex] = useState(0);
  const [search, setSearch] = useState(pages[0]?.search ?? "");
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<{ search: string; offset: number }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const page = results[index];
  if (!page) return null;

  const labels = {
    cases: pick("Test cases", "正式用例"), collections: pick("Collections", "用例集"),
    playlists: "Playlist", tasks: pick("Execution tasks", "执行任务"),
  };
  const load = async (term: string, offset: number) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setFailure(undefined);
    setLoading(true);
    try {
      const response = await getCatalogPage(conversationId, page.kind, term, offset, page.limit, controller.signal);
      if (controller.signal.aborted) return;
      setResults(current => current.map((row, i) => index === i ? response : row));
      setSearch(response.search);
    } catch {
      if (!controller.signal.aborted) setFailure({ search: term, offset });
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };
  const refresh = pick("Refresh results", "刷新结果");
  const placeholder = pick(`Filter ${labels[page.kind]}`, `筛选${labels[page.kind]}`);
  return <section className={styles.catalog} aria-label={pick("Workspace results", "空间查询结果")} aria-busy={loading}>
    <header>
      <span>{pick("Current workspace · Read only", "当前空间 · 只读查询")}</span>
      <button type="button" disabled={loading} onClick={() => void load(page.search, 0)} aria-label={refresh} title={refresh}><RefreshCw size={14} /></button>
    </header>
    <div className={styles.kinds}>
      {results.map((row, i) => <button key={row.kind} type="button" disabled={loading}
        aria-pressed={index === i} onClick={() => { setFailure(undefined); setIndex(i); setSearch(row.search); }}>
        {labels[row.kind]} <b>{row.total}</b>
        {row.search && <ListFilter size={13} aria-label={pick(`Filtered by ${row.search}`, `已筛选 ${row.search}`)} />}
      </button>)}
    </div>
    <form onSubmit={event => { event.preventDefault(); void load(search.trim(), 0); }}>
      <input type="search" value={search} maxLength={200} aria-label={placeholder} placeholder={placeholder}
        onChange={event => setSearch(event.target.value)} disabled={loading} />
      <button type="submit" aria-label={pick("Search", "搜索")} disabled={loading}><Search size={15} /></button>
      {(page.search || search) && <button type="button" disabled={loading}
        onClick={() => void load("", 0)}>{pick("Clear", "清空筛选")}</button>}
    </form>
    {failure && <div role="alert">{pick("Could not refresh. Showing previous results.", "查询失败，下方保留上次结果。")}
      <button type="button" onClick={() => void load(failure.search, failure.offset)}>{pick("Retry", "重试")}</button>
    </div>}
    <ul><CatalogRows page={page} /></ul>
    {!page.items.length && <p role="status">{page.search
      ? pick("No matches. Try another keyword.", "没有匹配结果，请更换关键词。")
      : pick("No results in this workspace.", "当前空间暂无结果。")}</p>}
    {(page.offset > 0 || page.has_more) && <footer>
      <span aria-live="polite">{page.items.length ? `${page.offset + 1}–${page.offset + page.items.length} / ` : ""}{page.total}</span>
      <button type="button" disabled={loading || page.offset === 0} onClick={() => void load(page.search, Math.max(0, page.offset - page.limit))}><ChevronLeft size={15} />{pick("Previous", "上一页")}</button>
      <button type="button" disabled={loading || !page.has_more} onClick={() => void load(page.search, page.offset + page.limit)}>{pick("Next", "下一页")}<ChevronRight size={15} /></button>
    </footer>}
  </section>;
}
