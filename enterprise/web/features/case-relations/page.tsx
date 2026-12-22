import {
  ArrowDown, ChevronLeft, ChevronRight, Folder, FolderOpen, FolderPlus, Link2, LoaderCircle, Search,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { ExtensionPageProps } from "@/extensions/sdk";
import { loadCollectionRelations, pageSize, type RelationPage, type RelationTab } from "./client";
import { collectionPath, slug } from "./navigation";
import styles from "./page.module.css";

export function CaseRelationsPage({
  spaceId, segments, locale, openPage, openCollection, onCreateCollection,
}: ExtensionPageProps) {
  const zh = locale === "zh-CN";
  const tab = segments[0] === "other" ? "other" : "fr";
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const placeholder = tab === "fr"
    ? (zh ? "搜索用例集名称或 FR 编号" : "Search collection name or FR number")
    : (zh ? "搜索用例集名称" : "Search collection name");

  return (
    <section className={styles.page} aria-label={zh ? "用例集列表" : "Case collections"}>
      <header className={styles.toolbar}>
        <div role="tablist" aria-label={zh ? "用例集分类" : "Collection groups"} className={styles.tabs}>
          {(["fr", "other"] as const).map(value => (
            <button key={value} type="button" role="tab" id={`assets-${value}`}
              aria-selected={value === tab} aria-controls="assets-panel" tabIndex={value === tab ? 0 : -1}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const first = event.key === "Home" || (event.key !== "End" && value === "other");
                document.getElementById(first ? "assets-fr" : "assets-other")?.focus();
              }}
              onClick={() => value === "fr" ? openPage(slug) : openPage(slug, "other")}>
              {value === "fr" ? <><Link2 size={16} />FR</> : <><Folder size={16} />Other</>}
            </button>
          ))}
        </div>
        <label className="case-search">
          <Search size={16} />
          <input type="search" placeholder={placeholder} aria-label={placeholder} maxLength={200}
            value={search} onChange={event => { setSearch(event.target.value); setOffset(0); }} />
        </label>
        <button type="button" className="management-button management-button--primary" onClick={onCreateCollection}>
          <FolderPlus size={16} />{zh ? "创建用例集合" : "Create collection"}
        </button>
      </header>
      <div id="assets-panel" role="tabpanel" aria-labelledby={`assets-${tab}`} className={styles.panel}>
        <Results key={JSON.stringify([spaceId, tab, search.trim(), offset])}
          {...{ zh, spaceId, tab, offset, setOffset, openCollection }} search={search.trim()} />
      </div>
    </section>
  );
}

const timestamp = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function Results({ zh, spaceId, tab, search, offset, setOffset, openCollection }: {
  zh: boolean; spaceId: string; tab: RelationTab; search: string;
  offset: number; setOffset: (offset: number) => void;
  openCollection: ExtensionPageProps["openCollection"];
}) {
  const [result, setResult] = useState<RelationPage | "error">();
  const [retry, setRetry] = useState(0);
  const fr = tab === "fr";
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadCollectionRelations(spaceId, tab, search, offset, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        if (offset && offset >= data.total) setOffset(0);
        else setResult(data);
      }).catch(() => { if (!controller.signal.aborted) setResult("error"); });
    }, search && !offset && !retry ? 250 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [spaceId, tab, search, offset, setOffset, retry]);

  if (result === "error") return (
    <div className="management-empty" role="alert">
      <p>{zh ? "用例集加载失败" : "Could not load collections"}</p>
      <button type="button" className="management-button" onClick={() => {
        setResult(undefined);
        setRetry(value => value + 1);
      }}>{zh ? "重试" : "Retry"}</button>
    </div>
  );
  if (!result) return (
    <div className="management-loading" role="status">
      <LoaderCircle size={18} className="auth-spinner" />{zh ? "加载中…" : "Loading…"}
    </div>
  );
  if (!result.items.length) return (
    <div className="management-empty" role="status">
      {search ? <Search size={28} /> : <FolderOpen size={28} />}
      <strong>{search ? (zh ? "没有匹配的用例集" : "No matching collections")
        : fr ? (zh ? "暂无关联 FR 的用例集" : "No collections linked to an FR")
          : (zh ? "暂无未关联 FR 的用例集" : "No collections without an FR")}</strong>
      {fr && !search && <p>{zh ? "创建集合时可填写 FR 编号，未关联的集合在 Other 中查看。" : "Enter an FR number when creating a collection. Find unlinked collections under Other."}</p>}
    </div>
  );

  const end = offset + result.items.length;
  const labels = {
    name: zh ? "用例集名称" : "Collection name",
    number: zh ? "FR 编号" : "FR number",
    count: zh ? "用例数" : "Cases",
    created: zh ? "创建时间" : "Created",
    updated: zh ? "更新时间" : "Updated",
  };
  return (
    <>
      <div className={styles.scroll}>
        <table className={styles.table} aria-label={zh ? "用例集列表" : "Case collections"}>
          <thead><tr>
            <th scope="col">{labels.name}</th>
            {fr && <th scope="col" className={styles.fr}>{labels.number}</th>}
            <th scope="col" className={styles.count}>{labels.count}</th>
            <th scope="col" className={styles.time}>{labels.created}</th>
            <th scope="col" className={styles.time} aria-sort="descending">{labels.updated} <ArrowDown size={13} /></th>
          </tr></thead>
          <tbody>{result.items.map(item => (
            <tr key={item.id} onClick={event => {
              if (!(event.target as Element).closest("a")) openCollection(item.id);
            }}>
              <td>
                <a href={collectionPath(item.id)} onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openCollection(item.id);
                }}>
                  <Folder size={17} />{item.name}
                </a>
              </td>
              {fr && <td data-label={labels.number}>
                <div className={styles.numbers}>{item.fr_numbers.map(number => <span key={number}>{number}</span>)}</div>
              </td>}
              <td data-label={labels.count}>{item.case_count}</td>
              <td data-label={labels.created}>
                <time dateTime={item.created_at}>{timestamp.format(new Date(item.created_at))}</time>
              </td>
              <td data-label={labels.updated}>
                <time dateTime={item.updated_at}>{timestamp.format(new Date(item.updated_at))}</time>
                <ChevronRight className={styles.arrow} size={16} />
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <nav className="case-pagination" aria-label={zh ? "用例集分页" : "Collection pages"}>
        <span aria-live="polite">{offset + 1}–{end} / {result.total} {zh ? "个用例集" : "collections"}</span>
        <div>
          <button type="button" disabled={!offset} onClick={() => setOffset(offset - pageSize)}>
            <ChevronLeft size={15} /> {zh ? "上一页" : "Previous"}
          </button>
          <button type="button" disabled={end >= result.total} onClick={() => setOffset(offset + pageSize)}>
            {zh ? "下一页" : "Next"} <ChevronRight size={15} />
          </button>
        </div>
      </nav>
    </>
  );
}
