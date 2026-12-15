import { ChevronLeft, ChevronRight, Link2, Link2Off, LoaderCircle, Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { ExtensionPageProps } from "@/extensions/sdk";
import { loadCaseRelations, pageSize, type CaseRelation, type RelationPage, type RelationTab } from "./client";
import { casePath, slug, title } from "./navigation";
import styles from "./page.module.css";

export function CaseRelationsPage({ spaceId, segments, locale, openPage }: ExtensionPageProps) {
  const zh = locale === "zh-CN";
  const tab = segments[0] === "other" ? "other" : "fr";
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const placeholder = tab === "fr"
    ? (zh ? "搜索 FR、用例编号、标题或集合" : "Search FR, case ID, title or collection")
    : (zh ? "搜索用例编号、标题或集合" : "Search case ID, title or collection");

  return (
    <section className={styles.page} aria-label={title[locale]}>
      <header className={styles.toolbar}>
        <div className="view-segment" role="tablist" aria-label={zh ? "关系类型" : "Relationship type"}>
          {(["fr", "other"] as const).map(value => (
            <button key={value} type="button" role="tab" id={`relations-${value}`}
              aria-selected={value === tab} aria-controls="relations-panel"
              tabIndex={value === tab ? 0 : -1} className={value === tab ? "is-active" : ""}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const first = event.key === "Home" || (event.key !== "End" && value === "other");
                document.getElementById(first ? "relations-fr" : "relations-other")?.focus();
              }}
              onClick={() => value === "fr" ? openPage(slug) : openPage(slug, "other")}>
              {value === "fr" ? <><Link2 size={15} /> FR</> : <><Link2Off size={15} /> Other</>}
            </button>
          ))}
        </div>
        <span>{tab === "fr" ? (zh ? "已关联 FR" : "Linked to an FR") : (zh ? "未关联 FR" : "No FR linked")}</span>
        <label className="case-search">
          <Search size={16} />
          <input type="search" placeholder={placeholder} aria-label={placeholder} maxLength={200}
            value={search} onChange={event => { setSearch(event.target.value); setOffset(0); }} />
        </label>
      </header>
      <div id="relations-panel" role="tabpanel" aria-labelledby={`relations-${tab}`} className={styles.panel}>
        <Results key={JSON.stringify([spaceId, tab, search.trim(), offset])}
          {...{ zh, spaceId, tab, offset, setOffset }} search={search.trim()} />
      </div>
    </section>
  );
}

function Results({ zh, spaceId, tab, search, offset, setOffset }: {
  zh: boolean; spaceId: string; tab: RelationTab; search: string;
  offset: number; setOffset: (offset: number) => void;
}) {
  const [result, setResult] = useState<RelationPage | "error">();
  const [retry, setRetry] = useState(0);
  const fr = tab === "fr";
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadCaseRelations(spaceId, tab, search, offset, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        if (offset && offset >= data.total) setOffset(0);
        else setResult(data);
      }).catch(() => { if (!controller.signal.aborted) setResult("error"); });
    }, search && !offset && !retry ? 250 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [spaceId, tab, search, offset, setOffset, retry]);

  if (result === "error") return (
    <div className="management-empty" role="alert">
      <p>{zh ? "用例关系加载失败" : "Could not load case relationships"}</p>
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
      {search ? <Search size={28} /> : <Link2Off size={28} />}
      <strong>{search ? (zh ? "没有匹配的用例" : "No matching cases")
        : fr ? (zh ? "暂无关联 FR 的用例" : "No cases linked to an FR yet")
          : (zh ? "暂无未关联 FR 的用例" : "No cases without an FR")}</strong>
      {fr && !search && <p>{zh ? "从 Excel 导入用例时可填写 FR 编号。" : "Enter an FR number when importing cases from Excel."}</p>}
    </div>
  );

  const end = offset + result.items.length;
  return (
    <>
      <div className={styles.scroll} tabIndex={0}>
        <table className={styles.table} aria-label={zh ? "用例关系列表" : "Case relationships"}>
          <thead><tr>
            <th scope="col">{zh ? "用例" : "Test case"}</th>
            {fr && <th scope="col">{zh ? "FR 编号" : "FR number"}</th>}
            <th scope="col">{zh ? "用例集合" : "Collection"}</th>
            <th scope="col">{zh ? "自动化信息" : "Automation info"}</th>
          </tr></thead>
          <tbody>{result.items.map(item => <CaseRow key={item.id} item={item} fr={fr} zh={zh} />)}</tbody>
        </table>
      </div>
      <nav className="case-pagination" aria-label={zh ? "用例关系分页" : "Case relationship pages"}>
        <span aria-live="polite">{offset + 1}–{end} / {result.total} {zh ? "条用例" : "cases"}</span>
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

function CaseRow({ item, fr, zh }: { item: CaseRelation; fr: boolean; zh: boolean }) {
  const first = item.collections[0];
  const info = item.automation_info;
  return (
    <tr>
      <td>
        <div className={styles.key}>
          <code>{item.case_key}</code>
          <span className={`priority-badge priority-badge--${item.priority.toLowerCase()}`}>{item.priority}</span>
        </div>
        <strong>{first ? <a href={casePath(first.id, item.id)}>{item.title}</a> : item.title}</strong>
      </td>
      {fr && <td data-label={zh ? "FR 编号" : "FR number"}>
        <div className={styles.numbers}>{item.fr_numbers.map(number => <span key={number}>{number}</span>)}</div>
      </td>}
      <td data-label={zh ? "用例集合" : "Collection"}>
        {item.collections.length ? item.collections.map(collection => (
          <a key={collection.id} href={casePath(collection.id, item.id)}>{collection.name}</a>
        )) : "—"}
      </td>
      <td data-label={zh ? "自动化信息" : "Automation info"}>
        {info.length > 70 || info.includes("\n") ? (
          <details><summary>{zh ? "查看自动化信息" : "View automation info"}</summary>
            <div className={styles.info}>{info}</div>
          </details>
        ) : <span className={styles.info}>{info || "—"}</span>}
      </td>
    </tr>
  );
}
