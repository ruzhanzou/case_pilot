import {
  caseSearchPageSize, getPlaylist, listPlaylists, listSpaceExecutionRuns, searchSpaceTestCases,
  type ExecutionRunSummaryDto, type PlaylistDto, type TestCaseDto,
} from "./casepilot-api";
import { casePilotPath } from "./casepilot-route";
import { emptyCaseSearch, matchesCaseCriteria, type CaseSearchCriteria } from "./case-search";
import { executionProgress } from "./execution-progress";
import { emptyRunFilters, matchesExecutionSearch, type RunFilters } from "./execution-search";

export type QuickKind = "cases" | "tasks" | "playlists";
export type QuickScope = {
  kind: QuickKind;
  spaceId: string;
  collectionId?: string;
  runId?: string;
  playlistId?: string;
  /** A page-provided scope is authoritative, including an empty selection. */
  cases?: TestCaseDto[];
  tasks?: ExecutionRunSummaryDto[];
  playlists?: PlaylistDto[];
  locale?: string;
};
export type QuickItem = {
  kind: QuickKind;
  id: string;
  title: string;
  detail: string;
  href: string;
  caseKey?: string;
  revisionId?: string;
  collectionIds?: string[];
  priority?: string;
  playlistSignature?: string;
};
export type QuickHandoff = {
  id: string;
  spaceId: string;
  kind: QuickKind;
  source: string;
  message: string;
  items: QuickItem[];
  question?: string;
  collectionId?: string;
};

export type QuickAction = "priority" | "playlist" | "task" | "edit" | "other";

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();
const limit = 20;

/** This classification can only offer a draft. It never authorizes an operation. */
export function quickAction(text: string): QuickAction | null {
  const q = normalize(withoutName(text));
  if (/如何|怎么|不要|不用|不需要|只查|是否|有没有|\bhow (to|do|can)\b/.test(q)) return null;
  if (/^(请)?(查询|查找|查一下|查看|列出|有哪些|哪些|搜索)|^(show|list|find|search)\b/.test(q)) return null;
  const create = /创建|新建|建[一为成个]|建\s*(playlist|清单)|做成|生成|发起|\b(create|make|start|generate)\b/.test(q);
  const edit = /改[为成到一]|只改|修改|变更|更新|调[到为整]|升[至为级]|设[置为]|^(把|将).+p[012]|\b(edit|set|change|update|modify)\b/.test(q);
  if (/删|移除|终止|复制|导入|加入|添加|\b(remove|delete|add|import|copy)\b/.test(q)) return "other";
  if (/重跑|复测|执行一下|\b(rerun|retest)\b/.test(q)) return "task";
  if (!create && !edit) return null;
  if (create && /执行任务|[建起](?:一个|个)?任务|发起.*执行|\btasks?\b/.test(q)) return "task";
  if (create && /playlist|清单|播放列表/.test(q)) return "playlist";
  if (edit && /p[012]|优先级|priority/.test(q)) return "priority";
  return edit ? "edit" : "other";
}

export function quickCaseItem(row: TestCaseDto, collectionId?: string): QuickItem {
  const collection = collectionId && row.collection_ids.includes(collectionId) ? collectionId : row.collection_ids[0];
  return {
    kind: "cases", id: row.id, title: row.title, priority: row.priority,
    caseKey: row.case_key, revisionId: row.current_revision_id, collectionIds: row.collection_ids,
    detail: [row.case_key, row.priority, row.module, "V" + row.revision_number].filter(Boolean).join(" · "),
    href: casePilotPath({ page: "library", collectionId: collection, caseId: row.id }),
  };
}

// Keep unrecognized terms as search constraints, rather than falling back to "all".
function keywords(text: string) {
  return text
    .replace(/^(请|麻烦)?(帮我|给我)?(查一下|查询|查找|找出|搜索|查看|列出|显示|看看|查|找)/, " ")
    .replace(/有哪些|有多少|几条|多少条|哪些|全部|所有|当前|相关|包含|关于|有关|匹配|的|如何|怎么样|[吗呢]$/g, " ")
    .replace(/\b(please|find|list|show|search|all|the|me|which|what|are|with|for|about|related to)\b/g, " ")
    .replace(/[，,。?!、:「」“”"']/g, " ").trim().replace(/\s+/g, " ");
}

function caseCriteria(q: string, collectionId = ""): CaseSearchCriteria {
  const priorityToken = /(?<![a-z0-9_-])p[012](?![a-z0-9_-])/;
  const priority = q.match(priorityToken)?.[0].toUpperCase() as TestCaseDto["priority"] | undefined;
  const field = /模块|\bmodule\b/.test(q) ? "module" : /标题|\btitle\b/.test(q) ? "title" : undefined;
  const term = keywords(q.replace(priorityToken, " ").replace(/用例编号|编号|测试用例|用例|优先级|模块|标题|\b(test cases?|cases?|priority|title|module)\b(?!-)/g, " "));
  const key = /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(term);
  const criteria: CaseSearchCriteria = { ...emptyCaseSearch, priority: priority ?? "", collectionId };
  const filter = key ? "case_key" : field;
  if (filter && term) {
    return { ...criteria, filters: { mode: "and", conditions: [
      { id: 1, field: filter, operator: key ? "equals" : "contains", value: term },
    ] } };
  }
  return { ...criteria, query: term };
}

function taskCriteria(q: string) {
  const filters: RunFilters = { ...emptyRunFilters };
  const search = q
    .replace(/进行中|执行中|\b(active|in progress)\b/g, () => { filters.status = "active"; return " "; })
    .replace(/已完成|\bcompleted\b/g, () => { filters.status = "completed"; return " "; })
    .replace(/已终止|\baborted\b/g, () => { filters.status = "aborted"; return " "; })
    .replace(/有?阻塞|\bblocked\b/g, () => { filters.result = "blocked"; return " "; })
    .replace(/有?失败|未通过|不通过|\bfailed\b/g, () => { filters.result = "failed"; return " "; })
    .replace(/未执行|\bnot run\b/g, () => { filters.result = "not_run"; return " "; })
    .replace(/执行任务|任务|执行进度|进度|状态|\b(execution|tasks?|runs?|progress|status)\b/g, " ");
  return { filters, search: keywords(search) };
}

function taskItem(run: ExecutionRunSummaryDto, en: boolean): QuickItem {
  const { done, total } = executionProgress(run);
  const state = run.status === "active" ? (en ? "Active" : "进行中")
    : run.status === "completed" ? (en ? "Completed" : "已完成") : (en ? "Aborted" : "已终止");
  return {
    kind: "tasks", id: run.id, title: run.description || run.source_name,
    detail: [state, done + "/" + total, (en ? "Failed " : "失败 ") + run.failed_count,
      (en ? "Blocked " : "阻塞 ") + run.blocked_count, (en ? "Pending " : "未执行 ") + run.not_run_count].join(" · "),
    href: casePilotPath({ page: "execution", runId: run.id }),
  };
}

export function quickPlaylistSignature(playlist: PlaylistDto): string {
  return JSON.stringify(playlist.cases.map(row =>
    [row.position, row.case_id, row.available, row.test_case?.current_revision_id]));
}

export async function queryQuickChat(scope: QuickScope, text: string, signal: AbortSignal):
Promise<{ items: QuickItem[]; partial: boolean }> {
  signal.throwIfAborted();
  const { spaceId, collectionId } = scope;
  const q = normalize(text);
  const en = scope.locale?.startsWith("en") === true;
  if (scope.kind === "cases") {
    const criteria = caseCriteria(q, collectionId);
    const rows = scope.cases ?? await searchSpaceTestCases(spaceId, criteria, 0, signal);
    signal.throwIfAborted();
    const names = new Map<string, string>();
    const matches = rows.filter(row => row.collection_ids.length && matchesCaseCriteria(row, criteria, names));
    return {
      items: matches.slice(0, limit).map(row => quickCaseItem(row, collectionId)),
      partial: matches.length > limit || (!scope.cases && rows.length === caseSearchPageSize),
    };
  }
  if (scope.kind === "tasks") {
    const { search, filters } = taskCriteria(q);
    const rows = scope.tasks ?? await listSpaceExecutionRuns(spaceId);
    signal.throwIfAborted();
    const matches = rows.filter(row => (!row.space_id || row.space_id === spaceId) &&
      (!scope.runId || row.id === scope.runId) && (!collectionId || row.collection_id === collectionId) &&
      (!scope.playlistId || row.playlist_id === scope.playlistId) && matchesExecutionSearch(row, search, filters));
    return { items: matches.slice(0, limit).map(row => taskItem(row, en)), partial: matches.length > limit };
  }

  const search = keywords(q.replace(/\bplaylists?\b|播放列表|清单|测试用例|用例/g, " "));
  const rows = scope.playlists ?? (scope.playlistId ? [await getPlaylist(scope.playlistId)] : await listPlaylists(spaceId));
  signal.throwIfAborted();
  const matches = rows.filter(row => row.space_id === spaceId && (!scope.playlistId || row.id === scope.playlistId) &&
    (!collectionId || row.source_collection_ids.includes(collectionId)) &&
    search.split(" ").every(term => normalize(row.name).includes(term)));
  return {
    items: matches.slice(0, limit).map(row => ({
      kind: "playlists", id: row.id, title: row.name, detail: row.case_count + (en ? " cases" : " 条用例"),
      playlistSignature: quickPlaylistSignature(row),
      href: casePilotPath({ page: "playlists", playlistId: row.id }),
    })),
    partial: matches.length > limit,
  };
}

/** Read only an explicitly named destination, never a quoted source collection. */
export function quickPlaylistName(text: string): string | undefined {
  const named = text.match(/(?:命名为|名为|名称为|叫做?|取名为?|\b(?:named|called)\b)\s*[:：]?\s*(.+)/i)?.[1];
  const quoted = text.match(/(?:新建|创建|生成|建)(?:一个|一份|个|份)?\s*[「“"']([^」”"']+)[」”"']\s*(?:的\s*)?(?:playlist|清单|播放列表)/i);
  if (named === undefined) return quoted?.[1].trim() || undefined;
  const name = named.match(/^[「“"']([^」”"']+)[」”"']/)?.[1] ??
    named.split(/的\s*(?:playlist|清单|播放列表)|\s+(?:from|with|using)\s+|[。！？,，;；]/i)[0].replace(/[.!?]$/, "");
  return name.trim() || undefined;
}

function withoutName(text: string) {
  const name = quickPlaylistName(text);
  if (!name) return text;
  const start = text.lastIndexOf(name);
  return text.slice(0, start) + " " + text.slice(start + name.length);
}

/** A change to the draft may narrow the pinned set, never silently replace or expand it. */
export function quickDraftItems(text: string, items: QuickItem[]): QuickItem[] | null {
  const q = normalize(withoutName(text));
  if (/除了?|排除|不要|第\s*[\d一二三四五六七八九十]|\b(except|exclude|excluding|first|last)\b/.test(q)) return null;
  const selected: QuickItem[] = [];
  for (const token of q.match(/[a-z0-9]+(?:[-_][a-z0-9]+)*/g) ?? []) {
    if (/^p[012]$/.test(token)) continue;
    const matches = items.filter(item => item.caseKey && normalize(item.caseKey) === token);
    if (matches.length === 1) {
      if (!selected.includes(matches[0])) selected.push(matches[0]);
    } else if (matches.length > 1 || /^(tc|case)[-_]|^[a-z]+\d+$|[-_].*\d/.test(token)) {
      return null;
    }
  }
  let targets = selected.length ? selected : items;
  // A bare target ("change these to P0") must never act as a source filter.
  // Do not infer a title or module subset if the user did not specify keys.
  const priorities = [...q.matchAll(/(?<![a-z0-9_-])p[012](?![a-z0-9_-])/g)];
  const action = quickAction(text);
  if (action === "priority" && priorities.length) {
    const last = priorities[priorities.length - 1];
    const prefix = q.slice(0, last.index).trimEnd();
    if (/(?:为|至|成|到|→|\bto)\s*$/.test(prefix)) priorities.pop();
    else if (priorities.length > 1) return null;
    else if (!/^\s*(?:的?\s*用例|cases?\b)/.test(q.slice(last.index! + 2))) priorities.pop();
  }
  if (priorities.length > 1) return null;
  if (priorities.length === 1) {
    const priority = priorities[0][0].toUpperCase();
    targets = targets.filter(item => item.priority === priority);
    if (!targets.length || (selected.length && selected.length !== targets.length)) return null;
  } else if (!selected.length && items.length > 1 && /只|其中|\bonly\b/.test(q)) return null;
  const counts = q.matchAll(/(?:^|[^a-z0-9_-])(\d+|[一二三四五六七八九十两]+)\s*(?:条|个用例|cases?\b)/g);
  for (const [, count] of counts) {
    const value = count === "两" ? 2 : /^\d+$/.test(count) ? Number(count) : "零一二三四五六七八九十".indexOf(count);
    if (value !== targets.length) return null;
  }
  return targets;
}
