"use client";

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Layers3, ListOrdered, ListPlus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import {
  caseSearchPageSize, listTestCases, searchSpaceTestCases, type TestCaseDto,
} from "@/lib/casepilot-api";
import { emptyCaseSearch, hasCaseSearch, matchesCaseCriteria, type CaseSearchCriteria } from "@/lib/case-search";
import { useI18n } from "@/lib/i18n";
import { PlaylistCasePreview, PlaylistCaseSummary, PlaylistFilters } from "./playlist-case-browser";

export const playlistLimit = 500;
export type PlaylistSelection = Map<string, TestCaseDto | null>;

type EditorProps = {
  spaceId: string;
  collectionNames: Map<string, string>;
  selection: PlaylistSelection;
  onSelect: (next: PlaylistSelection) => void;
  onAdd: (load: () => Promise<TestCaseDto[]>) => void;
  criteria: CaseSearchCriteria;
  onFilter: (next: CaseSearchCriteria) => void;
  busy: boolean;
};

function groupCases(items: TestCaseDto[], names: Map<string, string>, preferredId = "") {
  const groups = new Map<string, TestCaseDto[]>();
  for (const item of items) {
    const id = item.collection_ids.includes(preferredId) ? preferredId :
      item.collection_ids.find(id => names.has(id)) ?? "";
    const group = groups.get(id) ?? [];
    group.push(item);
    groups.set(id, group);
  }
  return Array.from(groups, ([id, cases]) => ({ id, cases }));
}

function PlaylistResults({ spaceId, collectionNames, selection, onSelect, onAdd, criteria }: EditorProps) {
  const { pick } = useI18n();
  const [cases, setCases] = useState<TestCaseDto[]>([]);
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState<{ more: boolean; error?: string }>();
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [preview, setPreview] = useState("");
  const groups = groupCases(cases, collectionNames, criteria.collectionId);
  const filtered = hasCaseSearch(criteria);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const items = await searchSpaceTestCases(spaceId, criteria, offset, controller.signal);
        if (controller.signal.aborted) return;
        setCases(previous => [...new Map([...previous, ...items].map(item => [item.id, item])).values()]);
        setPage({ more: items.length === caseSearchPageSize });
      } catch (caught) {
        if (!controller.signal.aborted) setPage({ more: false, error:
          caught instanceof Error ? caught.message : pick("Search failed", "用例搜索失败") });
      }
    }, offset ? 0 : 250);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [criteria, offset, pick, retry, spaceId]);

  // Stage every remaining page before changing the selection. A failed or
  // oversized batch must never silently become a partial playlist.
  async function allMatches() {
    const items = new Map(cases.map(item => [item.id, item]));
    let more = page?.more;
    for (let start = offset + caseSearchPageSize; more && items.size <= playlistLimit; start += caseSearchPageSize) {
      const batch = await searchSpaceTestCases(spaceId, criteria, start);
      for (const item of batch) items.set(item.id, item);
      more = batch.length === caseSearchPageSize;
    }
    return [...items.values()];
  }

  return <section className="playlist-case-picker">
    <div className="playlist-section-heading">
      <strong>{pick("Matching cases", "候选用例")}</strong>
      <span role="status">{pick(`${cases.length} shown`, `已显示 ${cases.length} 条`)}{page?.more && pick(" · More available", " · 可加载更多")}</span>
      {filtered && <button type="button" className="playlist-text-button" disabled={!cases.length || !page || !!page.error}
        onClick={() => onAdd(allMatches)}><ListPlus size={15} />{pick("Add all matches", "加入全部匹配")}</button>}
    </div>
    <div className="playlist-case-tree" aria-busy={!page}>
      {groups.map(group => {
        const expanded = !collapsed.includes(group.id);
        const count = group.cases.filter(item => selection.has(item.id)).length;
        const name = collectionNames.get(group.id) ?? pick("Unassigned", "未归属集合");
        return <article key={group.id}>
          <div className="playlist-tree__collection">
            <button className="playlist-tree__toggle" type="button" aria-expanded={expanded}
              onClick={() => setCollapsed(expanded ? [...collapsed, group.id] : collapsed.filter(id => id !== group.id))}>
              {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              <Layers3 size={15} /><strong title={name}>{name}</strong><small>{count} / {group.cases.length}</small>
            </button>
            {group.id && !filtered ?
              <button className="playlist-text-button" type="button" onClick={() => onAdd(() => listTestCases(group.id))}>
                <ListPlus size={14} />{pick("Add all", "完整加入")}
              </button> : (groups.length > 1 || page?.more) &&
              <button className="playlist-text-button" type="button" disabled={count === group.cases.length}
                onClick={() => onAdd(async () => group.cases)}>{pick(`Add ${group.cases.length} shown`, `加入本组 ${group.cases.length} 条`)}</button>}
          </div>
          {expanded && group.cases.map(item => <div className="playlist-result" key={item.id}>
            <label>
              <input type="checkbox" checked={selection.has(item.id)} onChange={() => {
                const next = new Map(selection);
                if (!next.delete(item.id)) next.set(item.id, item);
                onSelect(next);
              }} />
              <PlaylistCaseSummary item={item} />
            </label>
            <button className="playlist-icon" type="button" aria-expanded={preview === item.id}
              aria-label={pick(`Preview ${item.case_key}`, `预览 ${item.case_key}`)}
              onClick={() => setPreview(preview === item.id ? "" : item.id)}>
              {preview === item.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>
            {preview === item.id && <PlaylistCasePreview item={item} />}
          </div>)}
        </article>;
      })}
      {!page && <p className="playlist-placeholder" role="status">{pick("Searching cases…", "正在搜索用例…")}</p>}
      {page?.error ? <>
        <p className="playlist-warning" role="alert">{page.error}</p>
        <button type="button" className="management-button" onClick={() => { setPage(undefined); setRetry(retry + 1); }}>
          {pick("Retry search", "重试搜索")}
        </button>
      </> : page && !cases.length && <p className="playlist-placeholder">{pick("No matching cases", "没有匹配的用例")}</p>}
      {page?.more && <button type="button" className="management-button" onClick={() => {
        setPage(undefined);
        setOffset(offset + caseSearchPageSize);
      }}>{pick("Load more cases", "加载更多用例")}</button>}
    </div>
  </section>;
}

function PlaylistQueue({ selection, onSelect, collectionNames }: EditorProps) {
  const { pick } = useI18n();
  const [query, setQuery] = useState("");
  const [grouped, setGrouped] = useState(false);
  const entries = Array.from(selection);
  const criteria = { ...emptyCaseSearch, query };
  const rows = entries.flatMap(([id, item], index) => {
    const matches = !query.trim() || (item ? matchesCaseCriteria(item, criteria, collectionNames) : id.includes(query.trim()));
    return matches ? [{ id, item, index }] : [];
  });
  const canMove = !grouped && !query.trim();
  const move = (from: number, to: number) => {
    const next = [...entries];
    next.splice(to, 0, ...next.splice(from, 1));
    onSelect(new Map(next));
  };
  const renderRow = ({ id, item, index }: typeof rows[number]) =>
    <div className="playlist-queue-row" key={id}>
      <label>
        <input type="checkbox" checked onChange={() => {
          const next = new Map(selection);
          next.delete(id);
          onSelect(next);
        }} />
        <span className="playlist-position">{index + 1}</span>
        {item ? <PlaylistCaseSummary item={item} compact /> :
          <span className="playlist-warning">{pick("Unavailable case", "不可用用例")} · {id}</span>}
      </label>
      {canMove && <div className="playlist-order">
        <button className="playlist-icon" type="button" disabled={!index}
          aria-label={pick(`Move #${index + 1} up`, `上移第 ${index + 1} 条`)} onClick={() => move(index, index - 1)}><ArrowUp size={14} /></button>
        <button className="playlist-icon" type="button" disabled={index === entries.length - 1}
          aria-label={pick(`Move #${index + 1} down`, `下移第 ${index + 1} 条`)} onClick={() => move(index, index + 1)}><ArrowDown size={14} /></button>
      </div>}
    </div>;
  const rowMap = new Map(rows.map(row => [row.id, row]));
  return <section className="playlist-selected-picker" aria-label={pick("Selected cases", "已选择的用例")}>
    <div className="playlist-section-heading">
      <strong>{pick("Selected", "已选用例")} · {selection.size}</strong>
      <button type="button" className="playlist-text-button" onClick={() => setGrouped(!grouped)}
        aria-pressed={grouped} title={pick("Group by collection and case", "按一级用例集合、二级用例展示")}>
        {grouped ? <><ListOrdered size={14} />{pick("Execution order", "执行顺序")}</> : <><Layers3 size={14} />{pick("Group", "按集合")}</>}
      </button>
    </div>
    <div className="playlist-selected-tree">
      {(selection.size > 0 || query) && <div className="playlist-queue-tools">
        <div className="playlist-search">
          <Search size={15} aria-hidden />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)}
            aria-label={pick("Search selected cases", "搜索已选用例")} placeholder={pick("Search selected", "搜索已选用例")} />
        </div>
        <button type="button" disabled={!rows.length} className="playlist-text-button" onClick={() => {
          if (!window.confirm(pick(`Remove ${rows.length} cases from the draft?`, `从草稿中移除这 ${rows.length} 条用例？`))) return;
          onSelect(new Map(entries.filter(([id]) => !rowMap.has(id))));
          setQuery("");
        }}>{query.trim() ? pick(`Remove ${rows.length}`, `移除 ${rows.length} 条`) : pick("Clear", "清空已选")}</button>
      </div>}
      {!rows.length && <p className="playlist-placeholder">{query.trim() ? pick("No matching cases", "没有匹配的用例") :
        pick("Select cases to arrange their execution order.", "勾选候选用例后，可在这里调整执行顺序。")}</p>}
      {grouped ? <>
        {rows.filter(row => !row.item).map(renderRow)}
        {groupCases(rows.flatMap(row => row.item ? [row.item] : []), collectionNames).map(group =>
          <details key={group.id} open>
            <summary>{collectionNames.get(group.id) ?? pick("Unassigned", "未归属集合")} · {group.cases.length}</summary>
            {group.cases.map(item => renderRow(rowMap.get(item.id)!))}
          </details>)}
      </> : rows.map(renderRow)}
    </div>
  </section>;
}

export function PlaylistCaseEditor(props: EditorProps) {
  return <fieldset className="playlist-case-editor" disabled={props.busy}>
    <PlaylistFilters value={props.criteria} onChange={props.onFilter} collectionNames={props.collectionNames} />
    <div className="playlist-columns">
      <PlaylistResults key={JSON.stringify(props.criteria)} {...props} />
      <PlaylistQueue {...props} />
    </div>
  </fieldset>;
}
