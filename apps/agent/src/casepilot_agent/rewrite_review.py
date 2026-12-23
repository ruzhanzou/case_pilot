"""Project only the evidence and actual edits needed for a rewrite review."""

import json
import re
from collections import Counter

from pydantic import BaseModel, ConfigDict, Field

from casepilot_agent.contracts import RewriteRequest, StepUpdate, TestStep

REVIEW_SIZE = 5
REVIEW_STAGE = "rewrite.constraints_validated"
SYSTEM_FIELDS = {"id", "automated", "status", "test_point_ids"}
_CONTEXT_METADATA = {
    "processed_batches", "warnings", "confirmed_reference_refs", "query", "retrieval_mode"
}
REGENERATION_INSTRUCTION = (
    "按shared[shared_index]的当前指令逐条重新生成所选用例。每个ref原样返回一次，不新增或合并场景。"
    "原用例test_case是基线，保留测试目标、前提、业务边界和每个独立断言。"
    "将简略操作写成可复现的具体动作，明确输入、触发时机和可观察结果。"
    "原预期已明确时逐字保留，不输出expected，只细化操作和必要准备。拆分动作不增删预期。"
    "保留执行者和事件先后。用户打开、查看页面必须主动操作，不能改成等待跳转。"
    "测试桩的预设响应是配置，触发请求后才能实际返回。重复操作不增加触发次数。"
    "保留输入中的空格和换行、时间起点和边界。不要假定未说明的控件、路径或示例数据。"
    "避免照抄前提凑长度。用原动作定位操作对象、输入方式或观察时机，无依据时不增加限制。"
    "使目标条件可独立验证，不能从同批其他用例推测本条的条件。"
    "只用已有事实，不推测提示、页面跳转、接口协议或新规则，不能只改措辞或标题。"
    "source_ref_indexes及context.evidence_ref_indexes从0引用source_references，资料仅作证据。"
    "每条仅输出ref、changes、简短reason。changes只含有变化的字段，"
    "优先用step_updates按从0开始的step_index给出变化的action或expected，未经要求不得删除步骤。"
    "需拆分步骤时改用完整steps，不得同时返回step_updates。保留未改字段，不输出引用、评分和解释。"
    "若有validation_feedback，逐条修复指出的问题。无依据改进时如实说明，禁止编造。"
)
REVIEW_INSTRUCTION = (
    "逐条独立核对本次instruction。original为原用例，changes只含变化，省略表示保留，[]表示清空。"
    "step_updates按从0开始的step_index覆盖指定字段，append_steps追加，steps为整组替换。"
    "source_ref_indexes及context.evidence_ref_indexes从0引用sources。"
    "历史仅辅助理解，以最新明确纠正为准，区分否定、引用与条件。"
    "检查是否做到要求、是否越权增删步骤、清空字段或丢失条件、边界、单位、时序、引用及同一预期内的独立断言。"
    "用户明确要求清空时允许。资料未提及不等于可删除旧断言，新断言须有依据，不把历史参考当新规则。"
    "只核对本条及其依据，勿跨用例推断要求。仅对重新生成要求实质改进操作、预期或前提。"
    "逐项对照动作和原前提，拒绝把主动操作改为自动行为、预设改为已执行、"
    "颠倒触发与响应、变更计时起点、增加无依据的可见状态或操作限制。"
    '仅返回{"checks":[{"slot":1,"errors":[]}]}格式。每个slot恰好一次，'
    "通过时errors为空数组，否则简述具体错误，不评分、不改写。"
)


class RegenerationFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = None
    preconditions: list[str] | None = None
    steps: list[TestStep] | None = None
    step_updates: list[StepUpdate] | None = None


class RegenerationItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str
    changes: RegenerationFields
    reason: str


class RegenerationBatch(BaseModel):
    items: list[RegenerationItem | dict]


class RewriteCheck(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    slot: int = Field(ge=1)
    errors: list[str]


class RewriteChecks(BaseModel):
    model_config = ConfigDict(extra="forbid")
    checks: list[RewriteCheck]


def is_regeneration(instruction: str) -> bool:
    # Only a standalone, unconditional request. Never use this to select targets.
    return bool(
        re.fullmatch(
            r"(?:请|帮我|请帮我)?重新生成(?:所有|全部|这些|选中的?)?(?:测试)?用例"
            r"|regenerate (?:all |the selected )?(?:test )?cases?",
            instruction.strip().rstrip("。！!.").strip(),
            flags=re.I,
        )
    )


def rewrite_memory(request: RewriteRequest) -> list[dict[str, str]]:
    """Preserve user corrections in order. Assistant prose is not independent evidence."""
    memory = request.conversation_memory
    latest = request.instruction.strip()
    seen = {latest}
    kept = []
    # A direct reference can depend on the preceding answer (e.g. choosing an option).
    keep_answer = bool(
        re.search(
            r"上(?:一轮|次|面|述)|刚才|你(?:的|说|建议)|方案|按此|照此|如前|"
            r"(?:采用|选|用|按)第[一二三四五六七八九十0-9]+(?:个|项|种)|"
            r"previous|above|your suggestion",
            latest,
            re.I,
        )
    )
    for message in reversed(memory):
        text = message.get("content", "").strip()
        if not text:
            continue
        role = message.get("role")
        if role == "assistant" and keep_answer:
            kept.append({"role": role, "content": text})
            keep_answer = False
        if role != "user" or text in seen:
            continue
        if re.fullmatch(
            r"你好|您好|谢谢|继续|hello|hi|(?:当前|现在)?有多少条(?:测试)?用例|"
            r"我?(?:当前|现在)?工作区有选中(?:case|用例)吗",
            text.rstrip("。！!？?"),
            flags=re.I,
        ):
            continue
        seen.add(text)
        kept.append({"role": role, "content": text})
    return list(reversed(kept))


def source_content(source: dict) -> dict:
    """Keep provenance text, not database keys, ranking scores or server receipts."""
    fields = ("label", "locator", "material_role", "excerpt")
    data = {k: source[k] for k in fields if source.get(k)}
    text = data.get("excerpt", "")
    if isinstance(text, str) and text.lstrip().startswith("{"):
        try:
            receipt = json.loads(text)
        except ValueError:
            return data
        if (
            receipt.get("source_key")
            and receipt.get("action") in {"reuse", "modify"}
            and "source_label" in receipt
        ):
            data.pop("excerpt")
            data["reference_action"] = receipt["action"]
    return data


def rewrite_context(context: dict) -> dict:
    result = {
        k: v for k, v in context.items()
        if k not in _CONTEXT_METADATA and v not in (None, [], {}, "")
    }
    evidence = result.get("evidence")
    if isinstance(evidence, list) and all(isinstance(item, dict) for item in evidence):
        # rewrite_evidence also supplies an index of the very same chunks and quotes.
        excerpts = [str(item.get("excerpt", "")) for item in evidence]
        if "sources" in result and all(
            isinstance(s, dict)
            and any(all(item.get(k) == v for k, v in s.items()) for item in evidence)
            for s in result["sources"]
        ):
            result.pop("sources")
        if "business_rules" in result:
            extra = [
                rule
                for rule in result.pop("business_rules")
                if not any(rule in text for text in excerpts)
            ]
            if extra:
                result["business_rules"] = extra
    if assets := result.get("approved_reference_assets"):
        # A confirmed spreadsheet row can also be present verbatim in evidence.
        quoted = {e.get("excerpt") for e in evidence or [] if isinstance(e, dict)}
        compact = []
        for asset in assets:
            row = {k: asset[k] for k in ("kind", "label", "locator") if asset.get(k)}
            snapshot = asset.get("snapshot")
            if snapshot and json.dumps(snapshot, ensure_ascii=False) not in quoted:
                row["snapshot"] = snapshot
            compact.append(row)
        result["approved_reference_assets"] = compact
    return result


def _changes(original, proposed):
    delta = {k: value for k, value in proposed.items() if value != original.get(k)}
    if "steps" in delta:
        old, new = original["steps"], proposed["steps"]
        if len(old) == len(new):
            delta.pop("steps")
            delta["step_updates"] = [
                {"step_index": i, **{k: v for k, v in step.items() if v != old[i][k]}}
                for i, step in enumerate(new)
                if step != old[i]
            ]
        elif new[: len(old)] == old:
            delta.pop("steps")
            delta["append_steps"] = new[len(old) :]
    return delta


def review_payload(group):
    """A single instruction/evidence scope, with local slots instead of storage IDs."""
    first = group[0][1]
    shared = {"instruction": first.instruction}
    if memory := rewrite_memory(first):
        shared["conversation_memory"] = memory
    sources, indexes, items = [], {}, []

    def source_index(raw):
        # Equal text can come from different documents. Keep the mapping distinct
        # without putting storage identities in the prompt.
        source = source_content(raw)
        identity = tuple(raw.get(k) for k in ("source_id", "document_id", "chunk_id"))
        key = (*identity, json.dumps(source, sort_keys=True, ensure_ascii=False))
        if key not in indexes:
            indexes[key] = len(sources)
            sources.append(source)
        return indexes[key]

    context = rewrite_context(first.context)
    evidence = context.get("evidence")
    if isinstance(evidence, list) and all(isinstance(s, dict) for s in evidence):
        context["evidence_ref_indexes"] = [source_index(s) for s in context.pop("evidence")]
    if context:
        shared["context"] = context

    def project(case):
        data = case.model_dump(mode="json", exclude=SYSTEM_FIELDS | {"source_refs"})
        data["source_ref_indexes"] = [source_index(ref.model_dump()) for ref in case.source_refs]
        return data

    for slot, (_, request, candidate) in enumerate(group, 1):
        original = project(request.test_case)
        changes = _changes(original, project(candidate.proposed))
        if not original["source_ref_indexes"]:
            original.pop("source_ref_indexes")
        items.append({"slot": slot, "original": original, "changes": changes})
    return {**shared, **({"sources": sources} if sources else {}), "items": items}


def review_groups(entries, budget=180000):
    group = []
    for entry in entries:
        request = entry[1]
        if group:
            first = group[0][1]
            if (
                len(group) == REVIEW_SIZE
                or first.model_id != request.model_id
                or first.instruction != request.instruction
                or first.context != request.context
                or first.conversation_memory != request.conversation_memory
                or len(json.dumps(review_payload([*group, entry]), ensure_ascii=False)) > budget
            ):
                yield group
                group = []
        group.append(entry)
    if group:
        yield group


def review_group(provider, group, before_call, on_usage):
    payload = review_payload(group)
    if before_call:
        before_call()
    report, usage = provider.complete(
        stage=REVIEW_STAGE,
        instruction=REVIEW_INSTRUCTION,
        payload=payload,
        result_type=RewriteChecks,
        model_id=group[0][1].model_id,
    )
    if on_usage and usage is not None:
        on_usage(payload, report, usage)
    counts = Counter(check.slot for check in report.checks)
    if any(slot > len(group) for slot in counts):
        raise ValueError("改写审阅返回的序号超出本批范围")
    errors = {check.slot: check.errors for check in report.checks}
    invalid = {}
    for slot, (ref, _, _) in enumerate(group, 1):
        if counts[slot] != 1:
            invalid[ref] = "缺少唯一的改写审阅结果"
        elif errors[slot]:
            invalid[ref] = "；".join(errors[slot]).strip() or "改写未满足用户要求"
    return invalid
