"""The model describes requirements. Only the host decides what can happen next."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_ROUNDS = 15
Line = Annotated[str, Field(min_length=1, max_length=400)]
Source = Annotated[str, Field(min_length=1, max_length=80)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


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
            "For a recording, put the supplied sample description (speaker count, language, "
            "duration, segmentation) in input_sample. Use speaker only for distinct emitting "
            "parties, input_role for the sound's purpose, input_method for how it arrives, "
            "and trigger for the operation. Keep output_artifact, comparison reference, "
            "measurement method and expected pass condition separate."
        )
    )
    text: Line
    source: Source


class Gap(StrictModel):
    key: Source
    priority: Literal["blocking", "important", "optional"]
    description: Line
    conflict: bool


class ContextReview(StrictModel):
    scope: Line
    details: list[Detail] = Field(max_length=48)
    facts: list[Line] = Field(max_length=32)
    fact_sources: list[Source] = Field(max_length=32)
    constraints: list[Line] = Field(max_length=16)
    constraint_sources: list[Source] = Field(max_length=16)
    exclusions: list[Line] = Field(max_length=16)
    assumptions: list[Line] = Field(max_length=16)
    gaps: list[Gap] = Field(max_length=20)
    # A self-contained, evidence-backed subset. Empty when nothing can be tested.
    verified_scope: str = Field(max_length=400)
    question: str = Field(max_length=400)
    options: list[Annotated[str, Field(min_length=1, max_length=180)]] = Field(max_length=4)
    query: str = Field(max_length=100)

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
        fields = {d.field for d in self.details}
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
            and self.question
            and first.key not in deferred
            and rounds < MAX_ROUNDS
            and (
                first.priority == "blocking"
                or (first.priority == "important" and depth != "quick" and rounds < 13)
            )
        ):
            return None
        self.question, self.options, self.query = "", [], ""
        if incomplete and not self.verified_scope:
            return "limited" if rounds >= MAX_ROUNDS else "blocked"
        return "ready"
