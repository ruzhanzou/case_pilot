import type { ContextFact, ContextPack } from "./casepilot-api";

type PickLabel = (english: string, chinese: string) => string;

export function contextQuestions(review: NonNullable<ContextPack["review"]>) {
  if (review.questions?.length) return review.questions;
  return review.question ? [{
    key: review.gaps?.[0]?.key ?? "single", question: review.question, options: review.options ?? [],
  }] : [];
}

export function contextSource(pack: ContextPack, id: string, pick: PickLabel) {
  if (id === "goal") return { label: pick("Request", "原始需求"), detail: pack.goal };
  if (id.startsWith("answer:")) {
    const index = Number(id.slice(7));
    return { label: pick("Reply ", "用户补充 ") + index, detail: pack.answers?.[index - 1]?.answer };
  }
  const ref = pack.sources?.find(s => s.id === id);
  return { label: ref?.label, detail: ref?.locator };
}

// Use the same role assignments, rule status and field labels in the live review and its history.
export function contextRows(review: NonNullable<ContextPack["review"]>, pick: PickLabel) {
  const internal = review.project_kind === "internal";
  const external = review.project_kind === "external";
  const background = internal && review.project_background?.text.trim() ? review.project_background : null;
  const project = {
    label: internal ? pick("Internal project", "内部项目") : external ? pick("External project", "外部项目") : "",
    background,
    pending: internal && !background,
    notes: external ? [...new Set(review.knowledge_notes?.map(note => note.trim()).filter(Boolean))] : [],
    noteLabel: pick("Model knowledge · For reference only", "模型知识 · 仅供参考"),
  };
  const roles = {
    input: pick("Input", "输入"), output: pick("Output", "产物"),
    reference: pick("Reference", "验收对照"), dependency: pick("Dependency", "外部依赖"),
  };
  const covered = new Set<string>();
  if (background) covered.add(background.text);
  const row = (label: string, fact: ContextFact | null) => {
    if (fact) covered.add(fact.text);
    return { label, text: fact?.text ?? pick("Unspecified", "未明确"), source: fact?.source };
  };
  const verified = new Set(review.verified_rule_ids);
  const targets = (review.targets ?? []).map(target => ({
    id: target.id,
    capability: row(target.id, target.capability),
    fields: target.materials.map(m => row(roles[m.role] + " · " + m.id, m)),
    exclusions: target.exclusions.map(item => row(pick("Excluded", "暂不包含"), item)),
    rules: (review.rules ?? []).filter(rule => rule.target_id === target.id).map(rule => ({
      id: rule.id,
      ready: verified.has(rule.id),
      criterion: rule.criterion && row(pick("Pass criterion", "通过标准"), rule.criterion),
      trigger: rule.when?.text || rule.given.map(f => f.text).join(" · "),
      status: verified.has(rule.id) ? pick("Ready for review", "可确认") : pick("Needs input", "待补充"),
      materials: [
        rule.input_ids.length && roles.input + " " + rule.input_ids.join(", "),
        roles.output + " " + (rule.output_id ?? pick("Unspecified", "未明确")),
        rule.reference_ids.length && roles.reference + " " + rule.reference_ids.join(", "),
      ].filter(Boolean).join(" · "),
      fields: [
        ...rule.given.map(item => row(pick("Given", "条件"), item)),
        row(pick("Trigger", "触发"), rule.when),
        row(pick("Observe", "观察项"), rule.observe),
      ],
    })),
  }));
  const gaps = (review.gaps ?? []).map(g => ({
    ...g, affected: g.blocks?.includes("*") ? pick("All rules", "全部规则") : g.blocks?.join(", "),
  }));
  const questions = contextQuestions(review).map(q => ({ ...q, gap: gaps.find(g => g.key === q.key) }));
  const otherGaps = gaps.filter(g => !questions.some(q => q.key === g.key));
  const facts = [
    ...review.facts.map((text, i) => ({ text, source: review.fact_sources?.[i] })),
    ...(review.constraints ?? []).map((text, i) => ({ text, source: review.constraint_sources?.[i] })),
  ].filter(item => !covered.has(item.text));
  const details = (review.details ?? []).filter(d => !covered.has(d.text));
  const exclusions = (review.exclusions ?? []).filter(text => !covered.has(text));
  return { project, targets, details, exclusions, facts, otherGaps, questions };
}

export function contextHistoryLines(pack: ContextPack, pick: PickLabel) {
  if (!pack.review || pack.status === "stale") return new Set<string>();
  const review = pack.review;
  const { project, targets, details, exclusions, facts, otherGaps, questions } = contextRows(review, pick);
  const line = (field: { label: string; text: string; source?: string }) =>
    [field.label, field.text, field.source && contextSource(pack, field.source, pick).label].filter(Boolean).join(" · ");
  const lines = [
    project.background ? line({ label: project.label, ...project.background }) : project.label,
    ...project.notes.map(note => project.noteLabel + " · " + note),
    review.scope, ...details.map(d => d.text), ...facts.map(f => f.text), ...exclusions, ...review.assumptions,
    ...targets.flatMap(target => [
      line(target.capability),
      ...[...target.fields, ...target.exclusions].map(f => target.id + " · " + line(f)),
      ...target.rules.flatMap(rule => {
        const prefix = target.id + " · " + rule.id + " · ";
        return [prefix + rule.status + " · " + rule.materials, ...rule.fields.map(f => prefix + line(f)),
          prefix + line(rule.criterion ?? { label: pick("Pass criterion", "通过标准"), text: pick("Unspecified", "未明确") })];
      }),
    ]),
    ...otherGaps.map(g => [g.affected, g.description].filter(Boolean).join(" · ")),
    ...questions.map(q => [q.gap?.affected, q.question, q.gap?.description !== q.question && q.gap?.description]
      .filter(Boolean).join(" · ")),
    ...(pack.sources ?? []).map(s => [s.label, s.locator].filter(Boolean).join(" · ")),
  ];
  return new Set(lines.filter(Boolean));
}
