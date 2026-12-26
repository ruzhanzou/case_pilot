import assert from "node:assert/strict";
import test from "node:test";
import { canonicalSelection, createSelectionQueue, legacySelectionTargets } from "../lib/workbench-selection";

test("canonical selection rejects missing revision without guessing", () => {
  assert.equal(canonicalSelection({ targets: [], items: [] }), null);
  assert.equal(canonicalSelection({ schema_version: 1, version: 0, targets: [], items: [] })?.version, 0);
});
test("rapid selection edits serialize against acknowledged CAS revisions", async () => {
  const calls: [number, string][] = [];
  const queue = createSelectionQueue(async (version, input: string) => { calls.push([version, input]); return version + 1; }, result => result);
  queue.rebase(4);
  const first = queue.submit("a"), second = queue.submit("b");
  await Promise.all([first, second]); await queue.wait();
  assert.deepEqual(calls, [[4, "a"], [5, "b"]]);
  assert.equal(queue.version, 6); assert.equal(queue.pending, false);
});
test("conflict never replays queued stale scope; fresh user action requires rehydrate", async () => {
  const calls: string[] = [];
  const queue = createSelectionQueue(async (_version, input: string) => { calls.push(input); if (input === "a") throw new Error("409"); return 9; }, result => result);
  await Promise.allSettled([queue.submit("a"), queue.submit("stale")]);
  await assert.rejects(queue.wait(), /409/);
  assert.deepEqual(calls, ["a"]);
  queue.rebase(8);
  await queue.submit("fresh");
  assert.deepEqual(calls, ["a", "fresh"]);
});


test("reload ignores legacy shapes entirely when canonical selection exists", () => {
  const context = { workbench_selection: { schema_version: 1, version: 3, targets: [{kind: "case", case_ids:["new"]}], items:[] },
    get selected_targets(): unknown { throw new Error("must not access legacy selection"); } };
  assert.deepEqual(legacySelectionTargets(context, "Selected"), []);
});
test("legacy reload accepts both exact wrappers and bare targets without broadening", () => {
  const wrapped = {kind: "case" as const, case_ids:["a"], collection_id:"collection-a"};
  const bare = {kind: "case" as const, candidate_refs:["candidate:b"]};
  const rows = legacySelectionTargets({ selected_targets:[{label:"One case", target:wrapped}, bare] }, "Selected");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].target, wrapped); assert.deepEqual(rows[1].target, bare);
  assert.equal(rows[0].label, "One case"); assert.equal(rows[1].label, "Selected");
});
test("malformed legacy entries never turn missing case IDs into collection-wide targets", () => {
  const values = [null, 1, [], {}, {target:null}, {kind:"case"}, {kind:"case", case_ids:["a", 5]},
    {kind:"module"}, {kind:"condition", condition:42}, {kind:"previous_result"}, {kind:"all"}];
  assert.deepEqual(legacySelectionTargets({selected_targets:values}, "Selected"), []);
});

test("reloading the authoritative selection unblocks new waits after a failed save", async () => {
  const writes: string[] = [];
  const queue = createSelectionQueue(async (_version, label: string) => {
    writes.push(label);
    throw new Error("503");
  }, () => 0);
  queue.rebase(1);
  const edit = queue.submit("failed edit");
  const blocked = queue.wait();
  await Promise.all([assert.rejects(edit, /503/), assert.rejects(blocked, /503/)]);
  await assert.rejects(queue.wait(), /503/);
  queue.rebase(1);
  await queue.wait();
  assert.equal(queue.version, 1);
  assert.deepEqual(writes, ["failed edit"]);
});

test("rebase drains outstanding writes without inheriting their rejection or replaying the queue", async () => {
  const calls: [number, string][] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const queue = createSelectionQueue(async (version, input: string) => {
    calls.push([version, input]);
    await gate;
    return version + 1;
  }, result => result);
  const previous = queue.submit("before refresh");
  const queued = queue.submit("queued before refresh");
  await new Promise(resolve => setImmediate(resolve));
  queue.rebase(7);
  const ready = queue.wait();
  assert.equal(queue.pending, true);
  release();
  await Promise.all([assert.rejects(previous, /Selection changed/), assert.rejects(queued, /Selection changed/), ready]);
  assert.equal(queue.version, 7);
  await queue.submit("new selection");
  assert.deepEqual(calls, [[0, "before refresh"], [7, "new selection"]]);
});

test("extension observers stay unavailable until the complete queue is acknowledged or recovered", async () => {
  const queue = createSelectionQueue(async (version, target: string) => {
    if (target === "unavailable") throw new Error("503");
    return version + 1;
  }, result => result);
  const observed: (number | null)[] = [];
  const stop = queue.subscribe(() => observed.push(queue.acknowledgedVersion()));
  queue.rebase(1);
  const a = queue.submit("A"), b = queue.submit("B");
  assert.equal(queue.acknowledgedVersion(), null);
  await Promise.all([a, b]);
  assert.equal(queue.acknowledgedVersion(), 3);
  assert.ok(!observed.includes(2));
  await assert.rejects(queue.submit("unavailable"), /503/);
  assert.equal(queue.acknowledgedVersion(), null);
  queue.rebase(3);
  assert.equal(queue.acknowledgedVersion(), 3);
  stop();
  queue.rebase(4);
  assert.equal(observed.at(-1), 3);
});

test("switching collection drops queued edits and ignores a late acknowledgement", async () => {
  const writes: string[] = [];
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<number>();
  const queue = createSelectionQueue(async (version, input: string) => {
    writes.push(input);
    if (input !== "old") return version + 1;
    started.resolve();
    return result.promise;
  }, version => version);
  queue.rebase(9);
  const old = Promise.allSettled([queue.submit("old"), queue.submit("queued")]);
  await started.promise;
  queue.resetScope();
  queue.rebase(1);
  await queue.submit("new");
  assert.equal(queue.acknowledgedVersion(), 2);
  result.resolve(10);
  assert.deepEqual((await old).map(item => item.status), ["rejected", "rejected"]);
  assert.deepEqual(writes, ["old", "new"]);
  assert.equal(queue.acknowledgedVersion(), 2);
});
