"""The model describes requirements. Only the host decides what can happen next."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

MAX_ROUNDS = 15
Line = Annotated[str, Field(min_length=1, max_length=400)]
Source = Annotated[str, Field(min_length=1, max_length=80)]
Options = Annotated[list[Annotated[str, Field(min_length=1, max_length=180)]], Field(max_length=4)]
TargetId = Annotated[str, Field(pattern=r"^T[1-9][0-9]{0,5}$")]
MaterialId = Annotated[str, Field(pattern=r"^M[1-9][0-9]{0,5}$")]
RuleId = Annotated[str, Field(pattern=r"^R[1-9][0-9]{0,5}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Fact(StrictModel):
    text: Line
    source: Source


class Material(Fact):
    id: MaterialId
    role: Literal["input", "output", "reference", "dependency"]


class Target(StrictModel):
    id: TargetId
    capability: Fact
    materials: list[Material] = Field(max_length=48)
    exclusions: list[Fact] = Field(max_length=16)


class Rule(StrictModel):
    id: RuleId
    target_id: TargetId
    given: list[Fact] = Field(max_length=16)
    when: Fact | None
    input_ids: list[MaterialId] = Field(max_length=16)
    output_id: MaterialId | None
    reference_ids: list[MaterialId] = Field(max_length=16)
    observe: Fact | None
    criterion: Fact | None

    def label(self):
        parts = [item.text for item in self.given]
        parts.extend(item.text for item in (self.when, self.observe) if item)
        return " · ".join(parts)[:160] or self.id


class Question(StrictModel):
    key: Source
    question: Line
    options: Options


class Detail(StrictModel):
    field: Literal[
        "product",
        "feature",
        "fr",
        "platform",
        "version",
        "initial_state",
        "speaker",
        "input_role",
        "input_method",
        "input_sample",
        "utterance",
        "timing",
        "acoustics",
        "dialogue",
        "trigger",
        "output_artifact",
        "reference",
        "measurement",
        "expected",
        "included",
        "impact",
    ] = Field(
        description=(
            "Shared details only. Use speaker for distinct emitting parties, input_role "
            "for the sound's purpose and input_method for how it arrives. Put operations "
            "and pass conditions in rules. Do not repeat materials or verdicts here."
        )
    )
    text: Line
    source: Source


class Gap(StrictModel):
    key: Source
    priority: Literal["blocking", "important", "optional"]
    description: Line
    conflict: bool
    blocks: list[RuleId | Literal["*"]] = Field(default_factory=list, max_length=64)


class ContextReview(StrictModel):
    scope: Line
    details: list[Detail] = Field(max_length=48)
    facts: list[Line] = Field(max_length=32)
    fact_sources: list[Source] = Field(max_length=32)
    constraints: list[Line] = Field(max_length=16)
    constraint_sources: list[Source] = Field(max_length=16)
    exclusions: list[Line] = Field(max_length=16)
    # A saved review can include rejected facts, constraints and details as assumptions,
    # and both deferred decisions and server-detected gaps. Limit the provider separately.
    assumptions: list[Line] = Field(max_length=112)
    gaps: list[Gap] = Field(max_length=128)
    # A self-contained, evidence-backed subset. Empty when nothing can be tested.
    verified_scope: str = Field(max_length=512)
    question: str = Field(max_length=400)
    options: Options
    query: str = Field(max_length=100)
    # Pre-structure editions and old providers may omit these fields. Codex must supply them.
    targets: list[Target] = Field(default_factory=list, max_length=32)
    rules: list[Rule] = Field(default_factory=list, max_length=64)
    questions: list[Question] = Field(default_factory=list, max_length=20)
    project_kind: Literal["internal", "external", "unspecified"] = "unspecified"
    project_background: Fact | None = Field(
        default=None, description="Internal only. Exact user quote about the project's purpose."
    )
    knowledge_notes: list[Line] = Field(
        default_factory=list, max_length=4,
        description="External only. Model knowledge for orientation, never product evidence.",
    )
    _verified: list[str] = PrivateAttr(default_factory=list)

    @classmethod
    def output_schema(cls):
        schema = cls.model_json_schema()
        for obj in [schema, *schema["$defs"].values()]:
            obj["required"] = list(obj["properties"])
        schema["properties"]["assumptions"]["maxItems"] = 16
        schema["properties"]["gaps"]["maxItems"] = 20
        return schema

    @property
    def structured(self):
        return bool({"targets", "rules"} & self.model_fields_set)

    @model_validator(mode="after")
    def validate_links(self):
        if not self.structured:
            return self
        targets = {t.id: {m.id: m.role for m in t.materials} for t in self.targets}
        materials = [m.id for t in self.targets for m in t.materials]
        ids = {r.id for r in self.rules}
        if (len(targets) != len(self.targets) or len(ids) != len(self.rules)
                or len(set(materials)) != len(materials)):
            raise ValueError("duplicate_context_id")
        for rule in self.rules:
            if rule.target_id not in targets:
                raise ValueError("unknown_context_target")
            roles = targets[rule.target_id]
            for role, refs in (
                ("input", rule.input_ids), ("reference", rule.reference_ids),
                ("output", [rule.output_id] if rule.output_id else []),
            ):
                if len(refs) != len(set(refs)) or any(roles.get(mid) != role for mid in refs):
                    raise ValueError("invalid_context_material")
        if any(set(g.blocks) - ids - {"*"} for g in self.gaps):
            raise ValueError("unknown_context_rule")
        return self

    def summary(self):
        saved = self.model_dump(exclude={"query"})
        # Revalidating a pre-background edition must not opt it into a new intake
        # on the next read, or create changes when a user edits a single rule.
        if "project_kind" not in self.model_fields_set:
            for key in ("project_kind", "project_background", "knowledge_notes"):
                saved.pop(key)
        if self.structured:
            saved["verified_rule_ids"] = list(self._verified)
        else:
            saved.pop("targets")
            saved.pop("rules")
        return saved

    def ground(self, sources: set[str]):
        """Reject fabricated source IDs and never turn search leads into requirements."""
        for name, refs in (("facts", "fact_sources"), ("constraints", "constraint_sources")):
            rows, ids = getattr(self, name), getattr(self, refs)
            accepted = []
            for i, row in enumerate(rows):
                if i < len(ids) and ids[i] in sources:
                    accepted.append((row, ids[i]))
                else:
                    self.assumptions.append(row)
            setattr(self, name, [row for row, _ in accepted])
            setattr(self, refs, [ref for _, ref in accepted])
        for item in self.details:
            if item.source not in sources:
                self.assumptions.append(item.text)
        self.details = [item for item in self.details if item.source in sources]
        self.options = list(
            dict.fromkeys(
                opt
                for opt in self.options
                if opt.casefold() not in {"暂不确定", "不确定", "unsure", "not sure"}
            )
        )
        if self.structured:
            self.details = [d for d in self.details if d.field not in {"trigger", "expected"}]
            self._ground_rules(sources)
            return
        fields = {d.field for d in self.details}
        if any(len({d.text for d in self.details if d.field == field}) > 1
               for field in ("trigger", "utterance")):
            self._missing("branches", "多个输入需要分别核对预期", "各个输入分别应该有什么结果？")
            return
        if not fields.intersection({"trigger", "utterance"}):
            self._missing("trigger", "缺少可执行的输入或触发条件", "在什么情况下触发这项功能？")
        if "expected" not in fields:
            if "output_artifact" in fields:
                self._missing(
                    "expected", "产物已明确，缺少通过条件", "拿到这份输出后，怎样判断它符合预期？"
                )
            else:
                self._missing(
                    "expected", "缺少可观察的预期结果", "触发后，应该能听到或看到什么结果？"
                )

    def _ground_rules(self, sources):
        """The provider may omit a gap or claim a wider scope than its evidence supports."""
        self._verified = []
        self.verified_scope = ""
        if not self.targets:
            self._missing("target", "待测能力或观察结果尚未明确", "这次要验证哪项功能的什么结果？")
            return
        targets = {t.id: t for t in self.targets}
        # Give an omitted branch an empty, addressable rule. It needs its own gap
        # so an unrelated, fully grounded capability can still be reviewed.
        missing = targets.keys() - {r.target_id for r in self.rules}
        if len(self.rules) + len(missing) > 64:
            self._missing("scope", "待测分支超过单次容量", "请把需求按待测能力拆开，先核对哪一项？")
            return
        used_ids = {rule.id for rule in self.rules}
        available = (f"R{i}" for i in range(1, 65) if f"R{i}" not in used_ids)
        for target_id in targets:
            if target_id in missing:
                self.rules.append(Rule(
                    id=next(available), target_id=target_id, given=[], when=None, input_ids=[],
                    output_id=None, reference_ids=[], observe=None, criterion=None,
                ))
        blocked = set()
        for gap in self.gaps:
            if gap.conflict or gap.blocks:
                gap.priority = "blocking" if gap.priority == "optional" else gap.priority
            if gap.priority != "optional":
                blocked.update(gap.blocks or ["*"])
        labels = []
        for rule in self.rules:
            target = targets[rule.target_id]
            used = {rule.output_id, *rule.input_ids, *rule.reference_ids}
            facts = [target.capability, *target.exclusions, *rule.given]
            facts.extend(m for m in target.materials if m.id in used or m.role == "dependency")
            unsupported = any(f.source not in sources for f in facts)
            for name in ("when", "observe", "criterion"):
                value = getattr(rule, name)
                if value and value.source not in sources:
                    setattr(rule, name, None)
            if "*" in blocked or rule.id in blocked:
                continue
            if unsupported:
                prompt = "哪些条件或材料适用于这个场景？"
            elif not rule.when:
                prompt = "需要执行什么操作？"
            elif not rule.output_id or not rule.observe:
                prompt = "操作后需要观察什么结果？"
            elif not rule.criterion:
                prompt = "怎样判断结果符合预期？"
            else:
                self._verified.append(rule.id)
                labels.append(f"{rule.id} {target.capability.text} · {rule.label()}")
                continue
            label = rule.label() if not unsupported else rule.id
            if label == rule.id and target.capability.source in sources:
                label = target.capability.text[:160]
            key = f"rule-{rule.id}"
            question = f"{label}，{prompt}"
            self.gaps.append(Gap(key=key, priority="blocking", description=question,
                                 conflict=False, blocks=[rule.id]))
            if len(self.questions) < 20:
                self.questions.append(Question(key=key, question=question, options=[]))
            if not self.question and self.gaps[0].key == key:
                self.question, self.options, self.query = question, [], ""
        scope = "、".join(labels)
        self.verified_scope = scope if len(scope) <= 512 else "、".join(self._verified)

    def _missing(self, key, description, question):
        self.verified_scope = ""
        if not any(g.priority == "blocking" for g in self.gaps):
            self.gaps.insert(
                0,
                Gap(
                    key=key,
                    priority="blocking",
                    description=description,
                    conflict=False,
                ),
            )
            self.question, self.options, self.query = question, [], ""

    def close(self, depth, rounds, deferred):
        """Return a terminal state, or None when the first gap merits a lookup or reply."""
        first = self.gaps[0] if self.gaps else None
        incomplete = any(g.priority != "optional" for g in self.gaps)
        if (
            first
            and (self.question or self.query)
            and first.key not in deferred
            and rounds < MAX_ROUNDS
            and (
                first.priority == "blocking"
                or (first.priority == "important" and depth != "quick" and rounds < 13)
            )
        ):
            return None
        self.question, self.options, self.query = "", [], ""
        self.questions = []
        if incomplete and not self.verified_scope:
            return "limited" if rounds >= MAX_ROUNDS else "blocked"
        return "ready"
