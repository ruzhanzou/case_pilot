import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionRunSummaryDto, PlaylistDto, TestCaseDto } from "../lib/casepilot-api";
import { quickAction, quickCaseItem, quickDraftItems, quickPlaylistName, quickPlaylistSignature, queryQuickChat, type QuickScope } from "../lib/quick-chat";

const first: TestCaseDto = {
  id: "case-1", title: "密码错误", module: "登录", priority: "P1", case_key: "TC-1",
  collection_ids: ["shared", "current"], current_revision_id: "r1", revision_number: 7, tags: [],
  case_type: "functional", preconditions: [], steps: [], source: "manual", source_refs: [], created_at: "2026-01-01",
};
const cases = [first,
  { ...first, id: "case-2", case_key: "TC-10", title: "验证码登录", module: "注册" },
  { ...first, id: "case-3", case_key: "TC-11", priority: "P0" as const, title: "密码登录" },
  { ...first, id: "case-4", case_key: "TC-12", collection_ids: ["other"] },
];
const scope: QuickScope = { kind: "cases", spaceId: "space", collectionId: "current", cases };
const query = (source: QuickScope, text: string) => queryQuickChat(source, text, new AbortController().signal);
const ids = async (source: QuickScope, text: string) => (await query(source, text)).items.map(item => item.id);

test("only explicit change requests open a handoff, including actions involving a Playlist", () => {
  for (const q of ["查询登录相关用例", "哪些进行中的任务有阻塞？", "查询创建时间", "有哪些修改过的用例？",
    "查一下修改密码相关用例", "怎么创建 Playlist？", "不需要创建，只查询", "Show all playlists"]) {
    assert.equal(quickAction(q), null, q);
  }
  assert.equal(quickAction("把这 3 条改为 P0"), "priority");
  assert.equal(quickAction("将 TC-10 的优先级调整为 P1"), "priority");
  assert.equal(quickAction("用这 3 条创建 Playlist"), "playlist");
  assert.equal(quickAction("用阻塞用例创建 Playlist"), "playlist");
  assert.equal(quickAction("用这份 Playlist 创建执行任务"), "task");
  assert.equal(quickAction("Create an execution task from this playlist"), "task");
  assert.equal(quickAction("修改用例标题"), "edit");
  assert.equal(quickAction("删除这个 Playlist"), "other");
});

test("case search keeps selection, module, title, exact key and revision scope", async t => {
  t.mock.method(globalThis, "fetch", () => assert.fail("selection must stay local"));
  assert.deepEqual(await ids(scope, "列出全部用例"), ["case-1", "case-2", "case-3"]);
  assert.deepEqual(await ids(scope, "有哪些 P1 用例？"), ["case-1", "case-2"]);
  assert.deepEqual(await ids(scope, "登录模块有哪些 P1 用例？"), ["case-1"]);
  assert.deepEqual(await ids(scope, "查询登录相关用例"), ["case-1", "case-2", "case-3"]);
  assert.deepEqual(await ids(scope, "查询标题包含登录的用例"), ["case-2", "case-3"]);
  assert.deepEqual(await ids(scope, "查询编号 tc-1 的用例"), ["case-1"]);
  assert.deepEqual(await ids(scope, "请查询支付相关用例"), []);
  assert.deepEqual(await ids({ ...scope, cases: [] }, "列出全部用例"), []);
  const item = quickCaseItem(first, "current");
  assert.equal(item.href, "/cases/current/case-1");
  assert.equal(item.caseKey, "TC-1");
  assert.equal(item.revisionId, "r1");
  assert.deepEqual(item.collectionIds, ["shared", "current"]);
});

test("one bounded scoped GET, narrow rather than widening an unsupported keyword", async t => {
  const calls: URL[] = [];
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(init.signal, controller.signal);
    calls.push(new URL(url, "http://localhost"));
    return Response.json(cases);
  });
  const source = { ...scope, cases: undefined };
  const search = (q: string) => queryQuickChat(source, q, controller.signal);
  assert.deepEqual((await search("登录模块有哪些 P1 用例？")).items.map(item => item.id), ["case-1"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, "/api/v1/spaces/space/test-cases");
  const params = calls[0].searchParams;
  assert.equal(params.get("collection_id"), "current");
  assert.equal(params.get("priority"), "P1");
  assert.equal(params.get("limit"), "100");
  assert.match(params.get("filters")!, /"field":"module"/);
  assert.deepEqual((await search("请查询支付相关用例")).items, []);
  assert.equal(calls[1].searchParams.get("q"), "支付");
  controller.abort();
  await assert.rejects(search("列出全部用例"), { name: "AbortError" });
  assert.equal(calls.length, 2);
});

const run = { id: "one", space_id: "space", description: "登录回归", status: "active",
  not_run_count: 2, passed_count: 3, failed_count: 0, blocked_count: 1, skipped_count: 0,
  total_count: 6, assignee_names: [], contributor_names: [] } as unknown as ExecutionRunSummaryDto;
const tasks = [run, { ...run, id: "two", status: "completed", blocked_count: 0 },
  { ...run, id: "three", space_id: "wrong" }];

test("task queries combine progress and lifecycle, respect the active run and space", async () => {
  const source: QuickScope = { kind: "tasks", spaceId: "space", tasks };
  const { items } = await query(source, "哪些进行中的任务有阻塞？");
  assert.equal(items.length, 1);
  assert.match(items[0].detail, /4\s*\/\s*6/);
  assert.match(items[0].detail, /阻塞 1/);
  assert.equal(items[0].href, "/executions/tasks/one");
  assert.deepEqual(await ids(source, "查看已完成的任务"), ["two"]);
  assert.deepEqual(await ids(source, "列出全部任务"), ["one", "two"]);
  assert.deepEqual(await ids({ ...source, runId: "two" }, "哪些任务有阻塞？"), []);
  assert.deepEqual(await ids({ ...source, runId: "one" }, "当前任务进度如何？"), ["one"]);
});

test("task and Playlist fallback requests use only the current space and GET", async t => {
  const playlist = { id: "list", name: "登录冒烟", space_id: "space", case_count: 3, cases: [] } as unknown as PlaylistDto;
  const playlists = [playlist, { ...playlist, id: "other", name: "账号回归" },
    { ...playlist, id: "foreign", space_id: "wrong" }];
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method ?? "GET", "GET");
    const path = new URL(url, "http://localhost").pathname;
    calls.push(path);
    return Response.json(path.endsWith("/execution-runs") ? tasks : playlists);
  });
  const source: QuickScope = { kind: "playlists", spaceId: "space" };
  const { items } = await query(source, "有哪些登录相关的 Playlist？");
  assert.equal(items.length, 1);
  assert.equal(items[0].href, "/playlists/list");
  assert.match(items[0].detail, /3/);
  assert.deepEqual(await ids({ ...source, playlists }, "列出所有 Playlist"), ["list", "other"]);
  assert.deepEqual(await ids({ ...source, playlists, playlistId: "other" }, "有哪些登录相关的 Playlist？"), []);
  assert.deepEqual(await ids({ ...source, kind: "tasks" }, "列出全部任务"), ["one", "two"]);
  assert.deepEqual(calls, ["/api/v1/spaces/space/playlists", "/api/v1/spaces/space/execution-runs"]);
});

test("partial results are marked so a visible page is never mistaken for the entire scope", async () => {
  const many = Array.from({ length: 21 }, (_, i) => ({ ...first, id: String(i) }));
  const { items, partial } = await query({ ...scope, cases: many }, "列出全部用例");
  assert.equal(items.length, 20);
  assert.equal(partial, true);
});

test("read an explicit Playlist name without inventing one from source cases", () => {
  for (const [request, name] of [
    ["用这 3 条创建 Playlist，命名为周五回归", "周五回归"],
    ["创建一个「登录回归」Playlist", "登录回归"],
    ["创建名为登录安全专项的清单", "登录安全专项"],
    ["创建一个叫周五冒烟的 Playlist", "周五冒烟"],
    ["Create a playlist named Friday Smoke from these 3 cases", "Friday Smoke"],
    ['Create a playlist called "Weekly, P0"', "Weekly, P0"],
  ]) assert.equal(quickPlaylistName(request), name, request);
  assert.equal(quickPlaylistName("用「登录」模块创建 Playlist"), undefined);
  assert.equal(quickPlaylistName("Create a playlist from these 3 cases"), undefined);
});

test("the edited draft can only narrow the pinned revisions with unambiguous keys", () => {
  const items = ["TC-103", "TC-1031", "CASE-8AE12C", "QA-LOGIN-12"].map((case_key, i) =>
    quickCaseItem({ ...first, id: String(i), case_key }));
  assert.deepEqual(quickDraftItems("只把 tc-103 改为 P0", items), [items[0]]);
  assert.deepEqual(quickDraftItems("只改 CASE-8ae12c 和 QA-LOGIN-12 的优先级为 P1", items), items.slice(2));
  assert.deepEqual(quickDraftItems("Change these 4 cases to P0", items), items);
  assert.deepEqual(quickDraftItems("用这 4 条创建 Playlist，命名为 P0-2026", items), items);
  assert.deepEqual(quickDraftItems("把这 3 条改为 P0", items.slice(0, 3)), items.slice(0, 3));
  for (const q of ["改 TC-103 和 TC-999", "只改 CASE-ABCDEF", "把这 3 条改为 P0",
    "Change these 2 cases to P1", "把前两条改成 P1", "除了 TC-103 都改成 P0"]) {
    assert.equal(quickDraftItems(q, items), null, q);
  }
});

test("real CASE keys stay exact, including keys with priority-like suffixes", async () => {
  const source = { ...scope, cases: ["CASE-2A96DB", "CASE-2A96DB2", "QA-LOGIN-P1", "QA-LOGIN-P10"]
    .map((case_key, i) => ({ ...first, id: String(i), case_key })) };
  assert.deepEqual(await ids(source, "查询 CASE-2A96DB"), ["0"]);
  assert.deepEqual(await ids(source, "查询 QA-LOGIN-P1"), ["2"]);
  assert.deepEqual(await ids(scope, "List all cases"), ["case-1", "case-2", "case-3"]);
  assert.deepEqual(await ids(scope, "Show P1 cases"), ["case-1", "case-2"]);
  assert.equal(quickAction("只改 TC-103"), "edit");
  assert.equal(quickAction("创建一个任务"), "task");
  assert.equal(quickAction("用这 3 条创建 Playlist，命名为复测"), "playlist");
});

test("an edited draft distinguishes source priority from destination and rejects ambiguous subsets", () => {
  const items = cases.slice(0, 3).map(row => quickCaseItem(row));
  assert.deepEqual(quickDraftItems("只用其中 P1 的用例创建 Playlist，命名为核心回归", items), items.slice(0, 2));
  assert.deepEqual(quickDraftItems("Create a playlist using only P0 cases", items), [items[2]]);
  assert.deepEqual(quickDraftItems("把其中 P1 的用例改为 P0", items), items.slice(0, 2));
  assert.deepEqual(quickDraftItems("Change P0 cases to P1", items), [items[2]]);
  assert.deepEqual(quickDraftItems("把这 3 条改为 P1", items), items);
  assert.deepEqual(quickDraftItems("创建一个「P1 回归」Playlist", items), items);
  for (const q of ["用其中登录失败的用例创建 Playlist", "只将登录相关用例改为 P1", "只用 P2 的用例创建 Playlist",
    "只用 P0 和 P1 创建 Playlist", "Create a playlist using only payment cases"]) {
    assert.equal(quickDraftItems(q, items), null, q);
  }
});

test("the query captures a stable Playlist membership, order and revision signature", async () => {
  const pins = cases.slice(0, 2).map((test_case, position) =>
    ({ test_case, case_id: test_case.id, position, available: true }));
  const playlist: PlaylistDto = {
    id: "list", name: "登录", space_id: "space", cases: pins, case_count: 2,
    unavailable_case_ids: [], source_collection_ids: ["current"], source_collection_names: ["账号"],
    created_at: "2026-01-01", updated_at: "2026-01-01",
  };
  const { items } = await query({ kind: "playlists", spaceId: "space", playlists: [playlist] }, "列出所有 Playlist");
  const signature = items[0].playlistSignature;
  assert.equal(signature, quickPlaylistSignature(playlist));
  for (const changed of [[...pins].reverse(), pins.slice(0, 1),
    [pins[0], { ...pins[1], case_id: "replaced" }],
    [pins[0], { ...pins[1], test_case: { ...pins[1].test_case, current_revision_id: "r2" } }]]) {
    assert.notEqual(signature, quickPlaylistSignature({ ...playlist, cases: changed }));
  }
});
