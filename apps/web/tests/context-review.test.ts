import assert from "node:assert/strict";
import { register } from "node:module";
import { after, afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { ReactElement } from "react";
import type { ContextPack } from "../lib/casepilot-api";
import type { Design, DesignChange } from "../components/design-review";

// Node does not load Vite's CSS modules. Test the real components via their accessible DOM.
register("data:text/javascript," + encodeURIComponent(`
  export function load(url, context, next) {
    return url.endsWith(".module.css")
      ? { format: "module", shortCircuit: true, source: "export default {}" }
      : next(url, context);
  }
`));
const dom = new JSDOM("<html><body></body></html>", { url: "http://localhost" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { I18nProvider } = await import("../lib/i18n");
const { ContextSummary, ContextQuestion } = await import("../components/context-summary");
const { WorkspaceContext } = await import("../components/workspace-context");
const { DesignReview } = await import("../components/design-review");
const container = document.createElement("div");
document.body.appendChild(container);
let root: ReturnType<typeof createRoot> | undefined;
async function render(element: ReactElement, locale = "en") {
  dom.window.localStorage.setItem("casepilot.locale.v1", locale);
  root ??= createRoot(container);
  await act(async () => root!.render(h(I18nProvider, null, element)));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});
after(() => dom.window.close());

function button(label: string) {
  const match = [...container.querySelectorAll("button")].find(b => b.textContent === label);
  assert.ok(match, "Missing action " + label);
  return match;
}
const click = (label: string) => act(async () => button(label).click());
const fact = (text: string, source = "goal") => ({ text, source });
const base: ContextPack = {
  mode: "requirement", status: "waiting", goal: "Verify assignment", version: 2,
  updated_at: "2026-12-02", rounds: 7, answers: [{ question: "Who?", answer: "Alex" }],
  sources: [{ id: "doc", label: "Spec", locator: "Page 9" }], pins: [], lookups: [],
  review: { scope: "Meeting notes", facts: ["Assign to Alex"], assumptions: [], question: "Which file?", options: ["Audio", "Transcript"] },
};
function structured(): ContextPack {
  return { ...base, user_rounds: 2, max_user_rounds: 3,
    review: {
      ...base.review!, verified_rule_ids: ["R1"],
      targets: [
        { id: "T1", capability: fact("Identify speaker"), exclusions: [fact("Spelling")],
          materials: [{ id: "M1", role: "output", ...fact("Transcript") }] },
        { id: "T2", capability: fact("Assign task"), exclusions: [], materials: [
          { id: "M2", role: "input", ...fact("Transcript") }, { id: "M3", role: "output", ...fact("Notes") },
          { id: "M4", role: "reference", ...fact("Annotated sample", "doc") },
          { id: "M5", role: "dependency", ...fact("Directory") },
        ] },
      ],
      rules: [
        { id: "R1", target_id: "T2", given: [fact("Single speaker")], when: fact("Generate notes"),
          input_ids: ["M2"], output_id: "M3", reference_ids: ["M4"], observe: fact("Task owner"),
          criterion: fact("Assign to Alex", "answer:1") },
        { id: "R2", target_id: "T1", given: [fact("Two speakers")], when: fact("Import recording"),
          input_ids: [], output_id: "M1", reference_ids: [], observe: fact("Speaker ID"), criterion: null },
      ],
      gaps: [{ key: "input", blocks: ["R2"], priority: "blocking", description: "Which file?", conflict: false }],
      questions: [
        { key: "input", question: "Which file?", options: ["Audio", "Transcript"] },
        { key: "target", question: "Which environment?", options: ["Desktop", "Web"] },
        { key: "count", question: "How many?", options: [] },
      ],
    },
  };
}

test("the same transcript can be an output and an input, and each rule keeps its own result and evidence", async () => {
  await render(h(ContextSummary, { pack: structured() }));
  const targets = [...container.querySelectorAll("section")];
  const speaker = targets.find(s => s.querySelector("h3")?.textContent?.includes("Identify speaker"));
  const task = targets.find(s => s.querySelector("h3")?.textContent?.includes("Assign task"));
  assert.ok(speaker && task, "Expected both capabilities");
  assert.match(speaker.textContent!, /R2.*Needs input.*Two speakers.*Import recording.*Speaker ID.*Spelling.*Output.*Transcript/);
  assert.doesNotMatch(speaker.textContent!, /Task owner/);
  assert.match(task.textContent!, /Input.*Transcript.*Output.*Notes.*Reference.*Annotated sample.*Spec.*Page 9.*Dependency.*Directory/);
  assert.match(task.textContent!, /R1.*Ready.*Assign to Alex.*Single speaker.*Generate notes.*Task owner.*Reply 1.*Alex/);
  assert.equal(container.textContent!.split("Assign to Alex").length, 2);
  assert.equal(container.textContent!.split("Which file?").length, 2);
  assert.match(container.textContent!, /Which file\?.*R2.*Which environment\?.*How many\?/);
});

test("only rules in the verified set are shown as ready, even when every field has a value", async () => {
  const pack = structured();
  pack.review!.verified_rule_ids = [];
  pack.review!.gaps![0].blocks = ["*"];
  await render(h(ContextSummary, { pack }), "zh-CN");
  assert.match(container.textContent!, /全部规则/);
  assert.match(container.textContent!, /R1.*待补充/);
  assert.doesNotMatch(container.textContent!, /R1.*可确认/);
});

test("group choices populate one editable numbered reply without quoting model questions or losing typed notes", async () => {
  const pack = structured();
  let draft = "Owner has been confirmed";
  const update = () => render(h(ContextQuestion, { pack, draft, disabled: false, answer: text => { draft = text; } }));
  await update();
  await click("Web");
  assert.equal(draft, "Owner has been confirmed\n2. Web");
  await update();
  await click("Audio");
  assert.equal(draft, "Owner has been confirmed\n1. Audio\n2. Web");
  await update();
  await click("Transcript");
  assert.equal(draft, "Owner has been confirmed\n1. Transcript\n2. Web");
  assert.doesNotMatch(draft, /Which file/);
});

test("the whole group can be deferred in one reply and single-question versions retain their unnumbered choices", async () => {
  let draft = "";
  const answer = (text: string) => { draft = text; };
  await render(h(ContextQuestion, { pack: structured(), draft: "1. Audio\n2. Web", disabled: false, answer }), "zh-CN");
  await click("整组暂不确定");
  assert.equal(draft, "暂不确定");
  await render(h(ContextQuestion, { pack: base, draft: "Audio", disabled: false, answer }));
  await click("Transcript");
  assert.equal(draft, "Transcript");
  await render(h(ContextSummary, { pack: base }));
  assert.match(container.textContent!, /Meeting notes.*Which file\?.*Assign to Alex/);
});

test("history identifies changed criteria and records user replies separately from model calls", async () => {
  const pack = structured(), before = structured();
  before.version = 1;
  before.review!.rules![0].criterion = fact("Assign to Sam");
  const noop = () => {};
  await render(h(WorkspaceContext, {
    pack, history: [pack, before], enabled: true, used: false, mode: pack.mode, depth: "standard",
    correcting: false, disabled: false, canStart: false, mcp: false, codex: true, selected: 0, excelCount: 0,
    onDepth: noop, onReuse: noop, onMode: noop, onToggle: noop, onStart: noop, onRestart: noop,
    onSearch: noop, onUpload: noop, onAnswer: noop, children: null,
  }));
  assert.match(container.textContent!, /2 \/ 3/);
  assert.match(container.textContent!, /7 \/ 15/);
  assert.ok([...container.querySelectorAll("ins")].some(i => /R1.*Assign to Alex/.test(i.textContent!)));
  assert.ok([...container.querySelectorAll("del")].some(i => /R1.*Assign to Sam/.test(i.textContent!)));
});

test("revising, merging and splitting design points keep the original rule references", async () => {
  const point = { module: "Notes", trigger: "Import", expected: "Saved", platform: "All", risk: "P1",
    kind: "Functional", question: "", executable: true, source: "context", status: "missing" as const, candidates: [], formal: [] };
  const design: Design = { version: 1, origin: "context", status: "draft", selected: [], covered: 0, total: 2, points: [
    { ...point, id: "P1", objective: "Author", rule_ids: ["R1", "R2"] },
    { ...point, id: "P2", objective: "Owner", rule_ids: ["R2", "R3"] },
  ] };
  const saved: Extract<DesignChange, {action: "revise"}>["points"][] = [];
  await render(h(DesignReview, { designs: [design], busy: false, workspaceId: "meeting",
    onChange: change => { if (change.action === "revise") saved.push(change.points); },
    onLocate: () => {}, onRedesign: () => {},
  }));
  assert.match(container.querySelector("aside")!.textContent!, /R1.*R2/);
  await click("Merge selected (2)");
  assert.match(container.querySelector("form")!.textContent!, /Merging test points · P1, P2/);
  await click("Save version");
  assert.deepEqual(saved[0].map(p => p.rule_ids), [["R1", "R2", "R3"]]);
  await click("Cancel");
  await click("Split");
  const objective = container.querySelectorAll("textarea")[1];
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(objective, "Speaker");
    objective.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await click("Save version");
  assert.deepEqual(saved[1].map(p => p.rule_ids), [["R1", "R2"], ["R2", "R3"], ["R1", "R2"]]);
});

test("gaps remain next to their own question even when the server reorders the group", async () => {
  const pack = structured();
  pack.review!.gaps!.unshift({ key: "target", priority: "important", blocks: ["R1"], conflict: true, description: "Desktop is disputed" });
  await render(h(ContextSummary, { pack }));
  const questions = [...container.querySelectorAll("article section > div")];
  assert.ok(questions.some(q => q.textContent?.includes("Which file?") && q.textContent?.includes("R2")));
  assert.ok(questions.some(q => q.textContent?.includes("Which environment?") && q.textContent.includes("R1") && q.textContent.includes("Desktop is disputed")));
});

test("an edited numbered response is not overwritten or duplicated when selecting other options", async () => {
  const pack = structured();
  let draft = "1. Audio from the lab";
  await render(h(ContextQuestion, { pack, draft, disabled: false, answer: text => { draft = text; } }));
  assert.ok(button("Transcript").disabled);
  await click("Web");
  assert.equal(draft, "1. Audio from the lab\n2. Web");
  assert.ok(button("Not sure about this group").disabled);
});

test("deferring one question preserves a numbered handwritten Chinese reply for another question", async () => {
  let draft = "1、录音由主持人提供";
  const pack = structured();
  await render(h(ContextQuestion, { pack, draft, disabled: false, answer: text => { draft = text; } }), "zh-CN");
  assert.ok(button("Transcript").disabled);
  const defer = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Which environment?"] button')]
    .find(b => b.textContent === "本题暂不确定");
  assert.ok(defer);
  await act(async () => defer.click());
  assert.equal(draft, "1、录音由主持人提供\n2. 暂不确定");
});

test("long reviews put questions and pending branches first, with evidence one expansion away", async () => {
  const pack = structured(), review = pack.review!;
  const [ready] = review.rules!;
  review.targets!.reverse();
  review.rules!.push(
    { ...ready, id: "R3", given: [fact("New task")], criterion: fact("Assign to Pat") },
    { ...ready, id: "R4", given: [fact("Reassigned task")], criterion: null },
  );
  review.verified_rule_ids!.push("R3");
  await render(h(ContextSummary, { pack }));
  assert.match(container.textContent!, /Which file\?.*Identify speaker.*Assign task/);
  const branches = [...container.querySelectorAll("summary")].filter(s => /^R\d+/.test(s.textContent!));
  assert.deepEqual(branches.map(s => s.textContent!.match(/^R\d+/)![0]), ["R2", "R4", "R1", "R3"]);
  const summary = branches[2];
  assert.match(summary.textContent!, /Ready.*Assign to Alex.*Generate notes/);
  const details = summary.closest("details")!;
  assert.equal(details.open, false);
  await act(async () => summary.click());
  assert.ok(details.open);
  assert.match(details.textContent!, /Assign to Alex.*Single speaker.*Generate notes.*Task owner.*Reply 1/);
  await act(async () => summary.click());
  assert.equal(details.open, false);
});

test("a three-rule review still shows each criterion without extra clicks", async () => {
  const pack = structured();
  const rules = pack.review!.rules!;
  rules.push({ ...rules[0], id: "R3", criterion: fact("Assign to Pat") });
  await render(h(ContextSummary, { pack }));
  const criteria = [...container.querySelectorAll("summary strong")].filter(d => d.textContent?.includes("Assign to Pat"));
  assert.equal(criteria.length, 1);
  assert.equal(criteria[0].closest("details")?.open, false);
  assert.match(container.textContent!, /Which file\?.*Assign to Pat/);
});

test("a long list of deferred gaps does not push the current question or rule summaries below it", async () => {
  const pack = structured(), review = pack.review!;
  for (let i = 3; i <= 30; i++) {
    review.rules!.push({ ...review.rules![1], id: "R" + i, given: [fact("Condition " + i)] });
    review.gaps!.push({ key: "g" + i, blocks: ["R" + i], description: "Gap " + i, conflict: false, priority: "blocking" });
  }
  await render(h(ContextSummary, { pack }));
  const current = [...container.querySelectorAll("section > div")].find(d => d.textContent?.includes("Which file?"));
  assert.ok(current && !current.closest("details"));
  const deferred = [...container.querySelectorAll("p")].find(p => p.textContent?.includes("Gap 30"));
  assert.equal(deferred?.closest("details")?.open, false);
});

test("while waiting the user can confirm an independent branch only with an empty composer", async () => {
  const pack = structured();
  let starts = 0;
  const noop = () => {};
  const panel = (canStart: boolean) => h(WorkspaceContext, {
    pack, enabled: true, used: false, mode: pack.mode, depth: "standard",
    correcting: false, disabled: false, canStart, mcp: false, codex: true, selected: 0, excelCount: 0,
    onDepth: noop, onReuse: noop, onMode: noop, onToggle: noop, onStart: () => { starts++; },
    onSearch: noop, onUpload: noop, onAnswer: noop, onRestart: noop, children: null,
  });
  await render(panel(false), "zh-CN");
  await click("仅设计已明确范围");
  assert.equal(starts, 1);
  await render(panel(true), "zh-CN");
  assert.doesNotMatch(container.textContent!, /仅设计已明确范围/);
  pack.review!.verified_rule_ids = [];
  await render(panel(false), "zh-CN");
  assert.doesNotMatch(container.textContent!, /仅设计已明确范围/);
});

test("an internal project asks for background first without empty requirements or a duplicate question", async () => {
  const question = "这个项目解决什么问题，给谁使用？";
  const pack: ContextPack = { ...base, review: {
    project_kind: "internal", project_background: null, knowledge_notes: ["Untrusted suggestion"],
    scope: "待补充项目背景", facts: [], assumptions: [], rules: [], targets: [],
    question, questions: [{ key: "project_background", question, options: [] }],
    gaps: [{ key: "project_background", priority: "blocking", description: question, conflict: false, blocks: ["*"] }],
  } };
  await render(h(ContextSummary, { pack }), "zh-CN");
  assert.match(container.querySelector("h3")?.textContent ?? "", /内部项目.*先补充项目背景/);
  assert.equal(container.textContent!.split(question).length, 2);
  assert.equal(container.textContent!.split("先补充项目背景").length, 2);
  assert.doesNotMatch(container.textContent!, /Untrusted suggestion|暂无补充规则|测试范围|全部规则/);
  assert.equal(container.querySelector("ul, dl"), null);
});

const projectPanel = (props: Partial<Parameters<typeof WorkspaceContext>[0]>) => {
  const noop = () => {};
  return h(WorkspaceContext, {
    enabled: true, used: false, mode: "requirement", depth: "standard",
    correcting: false, disabled: false, canStart: false, mcp: false, codex: true, selected: 0, excelCount: 0,
    onDepth: noop, onReuse: noop, onMode: noop, onToggle: noop, onStart: noop,
    onSearch: noop, onUpload: noop, onAnswer: noop, onRestart: noop, children: null, ...props,
  });
};

test("the current and earlier project descriptions keep the user's wording and evidence", async () => {
  const pack = structured();
  pack.review!.project_kind = "internal";
  pack.review!.project_background = fact("A planner for designers", "answer:1");
  pack.answers = [{ question: "What is the project for?", answer: "A planner for designers" }];
  pack.review!.knowledge_notes = ["Should not leak"];
  const previous = structured();
  previous.version = 1;
  previous.review!.project_kind = "internal";
  previous.review!.project_background = fact("A planner for writers");
  await render(projectPanel({ history: [pack, previous], pack }));
  assert.match(container.querySelector("article")!.textContent!, /Internal project.*A planner for designers.*Reply 1.*Test objective/);
  assert.doesNotMatch(container.textContent!, /Should not leak/);
  assert.ok([...container.querySelectorAll("ins")].some(i => /Internal project.*planner for designers.*Reply 1/.test(i.textContent!)));
  assert.ok([...container.querySelectorAll("del")].some(i => /Internal project.*planner for writers.*Request/.test(i.textContent!)));
});

test("model knowledge appears only for explicit external projects, separate from test rules and identified in history", async () => {
  const pack = structured();
  pack.review!.knowledge_notes = ["Public API example", "Public API example", " "];
  pack.review!.project_background = fact("Previous internal note");
  for (const kind of [undefined, "unspecified", "external"] as const) {
    pack.review!.project_kind = kind;
    await render(projectPanel({ pack, history: [pack] }), "zh-CN");
    assert.doesNotMatch(container.textContent!, /Previous internal note/);
    if (kind !== "external") {
      assert.doesNotMatch(container.textContent!, /外部项目|模型知识|Public API example/);
      continue;
    }
    const project = [...container.querySelectorAll("article section")].find(el => el.textContent?.includes("外部项目"));
    assert.ok(project);
    assert.match(project.textContent!, /模型知识.*仅供参考.*Public API example/);
    assert.equal(project.querySelectorAll("li").length, 1);
    assert.doesNotMatch(project.textContent!, /Assign to Alex/);
    assert.ok([...container.querySelectorAll("ins")].some(i => /模型知识.*Public API example/.test(i.textContent!)));
  }
});

test("only a bound internal project gets preparation guidance before Context Build has results", async () => {
  await render(projectPanel({ internalProjectBound: true }), "zh-CN");
  assert.match(container.textContent!, /项目用途.*用户.*测试目标/);
  await render(projectPanel({ internalProjectBound: false }), "zh-CN");
  assert.doesNotMatch(container.textContent!, /项目用途|外部项目/);
  await render(projectPanel({ internalProjectBound: true, enabled: false }), "zh-CN");
  assert.doesNotMatch(container.textContent!, /项目用途/);
  await render(projectPanel({ internalProjectBound: true, pack: base }), "zh-CN");
  assert.doesNotMatch(container.textContent!, /项目用途/);
});

test("a deferred internal background stays visible without opening a new question", async () => {
  const pack: ContextPack = { ...base, status: "blocked", deferred: ["project_background"], review: {
    project_kind: "internal", project_background: null, scope: "Project background needed",
    question: "", facts: [], assumptions: [], gaps: [
      { key: "project_background", description: "Intended audience is unknown", conflict: false, priority: "blocking", blocks: ["*"] },
    ],
  } };
  await render(h(ContextSummary, { pack }));
  assert.match(container.textContent!, /Internal project.*background.*Intended audience is unknown.*deferred/);
  assert.doesNotMatch(container.textContent!, /Test objective|All rules|No additional rules/);
});

test("an external project with no references keeps its identity without adding an empty section", async () => {
  const pack = structured();
  pack.review!.project_kind = "external";
  pack.review!.knowledge_notes = ["   "];
  await render(h(ContextSummary, { pack }));
  assert.match(container.textContent!, /External project/);
  assert.doesNotMatch(container.textContent!, /Model knowledge/);
  assert.ok(![...container.querySelectorAll("article section")].some(s => s.textContent === "External project"));
});

test("a quick background-only review shows what is missing once without asking a follow-up", async () => {
  const pack: ContextPack = { ...base, status: "blocked", depth: "quick", answers: [], review: {
    project_kind: "internal", project_background: null, scope: "待补充项目背景", facts: [], assumptions: [], question: "",
    gaps: [{ key: "project_background", description: "待补充项目背景", conflict: false, priority: "blocking", blocks: ["*"] }],
  } };
  await render(h(ContextSummary, { pack }), "zh-CN");
  assert.match(container.textContent!, /项目用途.*用户/);
  assert.equal(container.textContent!.split("项目背景").length, 2);
  assert.doesNotMatch(container.textContent!, /[?？]/);
});

test("a short review lists open questions before rules and keeps reference notes secondary", async () => {
  const pack = structured();
  pack.review!.project_kind = "external";
  pack.review!.knowledge_notes = ["Reference only"];
  await render(projectPanel({ pack }), "zh-CN");
  const article = container.querySelector("article")!;
  assert.match(article.textContent!, /测试目标.*Which file\?.*Which environment\?.*How many\?.*Identify speaker.*Assign to Alex.*Reference only/);
  const notes = article.querySelector("aside")!.closest("details");
  assert.equal(notes?.open, false);
  assert.match(notes!.querySelector("summary")!.textContent!, /模型知识.*仅供参考/);
  const settings = button("深入").closest("details");
  assert.equal(settings?.open, false);
  assert.match(settings!.querySelector("summary")!.textContent!, /梳理设置.*需求生成.*标准/);
  assert.ok(!button("去对话补充").closest("details"));
});

test("a ready review exposes the verdict without blank sections and keeps source details available", async () => {
  const pack = structured();
  pack.status = "ready";
  Object.assign(pack.review!, { question: "", questions: [], gaps: [], verified_rule_ids: ["R1"] });
  pack.review!.targets!.shift();
  pack.review!.rules!.pop();
  await render(projectPanel({ pack, canStart: true }));
  const article = container.querySelector("article")!;
  assert.doesNotMatch(article.textContent!, /Open items|0 pending/);
  const summary = article.querySelector("details > summary strong")!;
  assert.equal(summary?.textContent, "Assign to Alex");
  const details = summary.closest("details")!;
  assert.equal(details.open, false);
  await act(async () => summary.closest("summary")!.click());
  assert.equal(details.open, true);
  assert.match(details.textContent!, /Single speaker.*Generate notes.*Task owner.*Reply 1/);
  assert.ok(button("Confirm requirements and generate test points"));
});

test("long FR lists cannot displace the active question and keep original evidence", async () => {
  const pack = structured();
  pack.review!.details = ["First item", "Second item"].map(text => ({ field: "fr", text, source: "doc" }));
  await render(h(ContextSummary, { pack }));
  const notes = [...container.querySelectorAll("details")].find(d => d.querySelector("summary")?.textContent === "Feature requirements · 2");
  assert.equal(notes?.open, false);
  assert.match(notes!.textContent!, /First item.*Spec.*Page 9.*Second item/);
  assert.match(container.textContent!, /Which file\?.*First item/);
});

test("waiting for the first rewrite batch does not suggest removing filters", async () => {
  const { CaseCollectionChanges } = await import("../components/case-collection-changes");
  type ChangeSet = import("../lib/casepilot-api").CaseChangeSetDto;
  const changes = (status: ChangeSet["status"]) => h(CaseCollectionChanges, {
    cases: [], acceptedFields: {},
    changeSet: {
      id: "preview", conversation_id: "thread", generation_job_id: "job", instruction: "edit",
      scope: "current", status, items: [], created_at: "2026-12-27T00:00:00Z", applied_at: null,
    },
    busy: false, onToggleField: () => {}, onApply: async () => {},
    onAcceptUnchanged: async () => {}, onDiscardItem: async () => {}, onReject: async () => {},
  });
  await render(changes("generating"));
  assert.ok(container.querySelector('[data-testid="rewrite-batch-preview"]'));
  assert.doesNotMatch(container.textContent ?? "", /No matching changes/);
  await render(changes("ready"));
  assert.match(container.textContent ?? "", /No matching changes/);
});
