"""Intent classification, test-object extraction and conversation titles."""

import re
from datetime import datetime

from casepilot_api.agent_router import normalize_routing_text
from casepilot_api.case_scope import requested_new_module
from casepilot_api.conversation import runtime
from casepilot_api.conversation.runtime import settings
from casepilot_api.models import ConversationMessage

INTENTS = {
    "CASE_GENERATE",
    "CASE_MODIFY",
    "CASE_DELETE",
    "CASE_QUERY",
    "CASE_REVIEW",
    "CASE_DEDUP",
    "COVERAGE_ANALYZE",
    "KNOWLEDGE_QA",
    "SMALL_TALK",
    "UNRESOLVED",
}
ANALYSIS_INTENTS = {"CASE_REVIEW", "CASE_DEDUP", "COVERAGE_ANALYZE"}
ASSET_INTENTS = {"CASE_GENERATE", "CASE_MODIFY", "CASE_DELETE", "CASE_QUERY"} | ANALYSIS_INTENTS
PENDING_CANDIDATE_SCOPE = re.compile(
    r"(?:全部|所有|剩余|未纳入)(?:的)?(?:未纳入(?:的)?)?(?:(\d+)\s*条)?候选(?:测试)?用例"
)
CHANGE_FIELDS = {
    "title",
    "module",
    "priority",
    "case_type",
    "tags",
    "preconditions",
    "steps",
    "source_refs",
}
# A candidate editor can change case content, never its generation or reuse binding.
CANDIDATE_EDIT_FIELDS = CHANGE_FIELDS - {"source_refs"}
GENERATE_TERMS = (
    "生成",
    "新增用例",
    "补充用例",
    "用例补充",
    "覆盖缺口",
    "重新设计",
    "重新生成",
    "测试场景",
)
ENGLISH_CASE_GENERATION = re.compile(
    r"\b(?:generate|create|write|draft|design)\s+(?:(?:some|new|more|a set of)\s+)?"
    r"test\s+cases?\b|\btest\s+case\s+generation\b",
    re.IGNORECASE,
)
ENGLISH_CASE_MODIFY = re.compile(
    r"\b(?:modify|edit|update|rewrite|revise)\b.{0,50}"
    r"\b(?:test\s+cases?|cases?|steps?|expected\s+results?|preconditions?|"
    r"priorit(?:y|ies)|selected|them)\b",
    re.IGNORECASE,
)
ENGLISH_CASE_DELETE = re.compile(
    r"\b(?:delete|remove|archive)\b.{0,50}"
    r"\b(?:test\s+cases?|cases?|selected|old\s+ones|them)\b",
    re.IGNORECASE,
)
ENGLISH_CASE_QUERY = re.compile(
    r"\b(?:find|list|search|show)\b.{0,50}\b(?:test\s+cases?|cases?)\b", re.IGNORECASE
)
NEGATED_CASE_GENERATION = re.compile(
    r"(?:不要|无需|不用|别|禁止|暂不|先别).{0,12}"
    r"(?:生成|创建|新增|补充|设计|编写).{0,40}(?:用例|场景)"
)
NEGATED_ENGLISH_CASE_ACTION = re.compile(
    r"\b(?:do\s+not|don't|never|without)\s+"
    r"(?:generate|create|write|draft|design|modify|edit|update|rewrite|"
    r"revise|delete|remove|archive)\b",
    re.IGNORECASE,
)
ENGLISH_CASE_QUESTION = re.compile(
    r"^\s*(?:how|why|what|when|whether|should|can\s+you\s+explain|"
    r"could\s+you\s+explain|(?:please\s+)?(?:explain|tell\s+me)\s+"
    r"(?:how|why|what))\b",
    re.IGNORECASE,
)
CURRENT_CASE_REFERENCE = re.compile(
    r"(?:当前用例(?!集)|这条用例|选中(?:的)?用例|"
    r"\b(?:current|selected)\s+(?:test\s+)?case\b)",
    re.IGNORECASE,
)
MODIFY_TERMS = ("修改", "改写", "删除步骤", "替换预期", "调整优先级", "合并重复", "改成", "改为")
MODIFY_OBJECT_TERMS = ("当前用例", "这条用例", "步骤", "预期结果", "前置条件", "优先级")
DELETE_TERMS = ("删除用例", "删除当前用例", "移除用例", "作废用例")
QUERY_TERMS = ("查询用例", "查找用例", "列出用例", "搜索用例", "有哪些用例")
NEGATED_ASSET_DELETE = re.compile(
    r"(?:不要|无需|不用|别|禁止|先别|暂不|暂时不要).{0,16}(?:删除|移除|作废)"
)
EXPLICIT_ASSET_DELETE = re.compile(
    r"(?:删除|移除|作废).{0,24}(?:用例|场景|模块)|"
    r"(?:用例|场景|模块).{0,24}(?:删除|移除|作废)"
)
EXPLICIT_ASSET_QUERY = re.compile(
    r"(?:查询|查找|列出|搜索|筛选|检索).{0,40}(?:用例|场景)|"
    r"(?:用例|场景).{0,24}(?:有哪些|列表|清单)"
)
EXPLICIT_ASSET_MODIFY = re.compile(
    r"(?:修改|改写|调整|替换|优化|完善|改得|改成|改为).{0,40}"
    r"(?:用例|场景|步骤|预期结果|前置条件|优先级)|"
    r"(?:用例|场景|步骤|预期结果|前置条件|优先级).{0,40}"
    r"(?:修改|改写|调整|替换|优化|完善|改得|改成|改为)|"
    r"(?:把|将).{0,40}(?:用例|步骤|预期结果|前置条件|标题).{0,24}"
    r"(?:写得|写成|补全|细化|明确)"
)
SMALL_TALK_TERMS = (
    "你好",
    "您好",
    "嗨",
    "早上好",
    "下午好",
    "晚上好",
    "晚安",
    "hello",
    "hi",
    "在吗",
    "谢谢",
    "辛苦了",
    "再见",
    "好的",
    "收到",
    "明白了",
    "你是谁",
    "叫什么",
)
CAPABILITY_TERMS = (
    "能做什么",
    "可以做什么",
    "能帮我做什么",
    "可以帮我做什么",
    "能帮我完成哪些",
    "可以帮我完成哪些",
    "支持什么",
    "支持哪些工作",
    "支持哪些功能",
    "有哪些能力",
    "有什么能力",
    "会什么",
    "擅长什么",
    "主要做什么",
)
QA_TERMS = (
    "什么是",
    "是什么",
    "为什么",
    "怎么",
    "如何",
    "如何理解",
    "区别",
    "介绍一下",
    "讲讲",
    "说明一下",
    "最佳实践",
    "应该",
    "能否",
    "是否",
    "是否提到",
    "有没有提到",
    "覆盖情况",
    "解释",
    "多少",
    "哪些",
    "哪个",
    "哪里",
    "何时",
    "吗",
    "？",
    "?",
)
DOMAIN_QA_TERMS = (
    "测试",
    "用例",
    "质量",
    "需求",
    "缺陷",
    "接口",
    "性能",
    "安全",
    "自动化",
    "验收",
    "冒烟",
    "回归",
    "边界值",
    "等价类",
)
TITLE_LIMIT = 32


UNKNOWN_TEST_OBJECT_TERMS = (
    "不知道",
    "不清楚",
    "不确定",
    "未明确",
    "没有明确",
    "尚未明确",
    "待定",
    "是什么",
    "是哪个",
    "不是明确",
)


def _extract_explicit_test_object(content: str) -> str:
    normalized = re.sub(r"[^\S\r\n]+", " ", content.strip())
    if not normalized or any(term in normalized for term in UNKNOWN_TEST_OBJECT_TERMS):
        return ""
    module = requested_new_module(normalized)
    if module and module != "空":
        return f"{module}模块"

    candidate = ""
    count_prefix = False
    for pattern_index, pattern in enumerate(
        (
            r"(?:测试对象|被测对象)\s*(?:是|为|：|:|包括|包含)\s*([^。；;\r\n]+)",
            r"(?:测试对象|被测对象)\s+([^。；;\r\n]+)",
            r"(?:为|针对|围绕)\s*(.+?)\s*(?:生成|设计|编写|创建)"
            r"(?:相关|恰好|至少|至多|不少于|不超过|大约|约|总共|共)?\s*"
            r"(?:[0-9一二两三四五六七八九十百]+[+＋]?\s*(?:条|个)?\s*)?"
            r"(?:候选)?(?:测试)?用例",
            r"(?:生成|设计|编写|创建)\s*(.+?)\s*(?:测试)?用例",
        )
    ):
        match = re.search(pattern, normalized, flags=re.IGNORECASE)
        if match:
            candidate = match.group(1)
            count_prefix = pattern_index == 3
            break

    candidate = candidate.strip(" ：:，,。；;“”\"'的")
    # Count and candidate qualifiers describe the output, not the test object.
    if count_prefix:
        candidate = re.sub(
            r"^(?:恰好|至少|至多|不少于|不超过|大约|约|总共|共)?\s*"
            r"[0-9一二两三四五六七八九十百]+\s*"
            r"(?:[+＋]?\s*(?:条|个)\s*(?:候选)?\s*|[+＋]\s*(?:候选)?\s*|候选?$|$)",
            "",
            candidate,
        )
    embedded_object = re.search(r"\s为\s*(.+)", candidate)
    if embedded_object:
        candidate = embedded_object.group(1).strip()
    candidate = re.sub(r"(?:生成|设计|编写|创建)(?:相关)?(?:测试)?用例.*$", "", candidate)
    candidate = re.sub(r"(?:测试)?用例(?:设计|生成)?$", "", candidate)
    candidate = candidate.strip(" ：:，,。；;“”\"'的")
    if (
        len(candidate) < 2
        or re.fullmatch(r"\d+\s*(?:条|个)?", candidate)
        or candidate in {"测试", "用例", "功能", "系统", "产品"}
        or any(term in candidate for term in UNKNOWN_TEST_OBJECT_TERMS)
    ):
        return ""
    return candidate[:200]


def _test_object_from_messages(
    messages: list[ConversationMessage], *, before: datetime | None = None
) -> str:
    if settings.agent_provider != "mock":
        return ""  # Views use the persisted model-authored brief, never re-infer on reads.
    for message in reversed(messages):
        if message.role != "user" or (before and message.created_at > before):
            continue
        test_object = _extract_explicit_test_object(message.content)
        if test_object:
            return test_object
    return ""


def _generation_test_object(details, memory):
    current = str(getattr(details, "test_object", "") or "").strip()
    return current if current else _test_object_from_memory(memory)


def _test_object_from_memory(memory: list[dict[str, str]]) -> str:
    if settings.agent_provider != "mock":
        if not memory:
            return ""
        return runtime.interpret_generation_choice(
            "", settings, conversation_memory=memory
        ).test_object
    for message in reversed(memory):
        if message.get("role") != "user":
            continue
        test_object = _extract_explicit_test_object(message.get("content", ""))
        if test_object:
            return test_object
    return ""


def summarize_conversation_title(content: str) -> str:
    """Create a stable, compact title from the first user turn."""
    normalized = " ".join(content.strip().split())
    if not normalized:
        return "新对话"

    compact = normalized.casefold().strip("。！？!?，, ")
    if compact in {"你好", "您好", "嗨", "hello", "hi", "在吗"}:
        return "与 CasePilot 打招呼"
    if "casepilot" in compact and any(
        term in compact for term in ("能做什么", "可以做什么", "帮我做什么", "能力")
    ):
        return "了解 CasePilot 能力"
    if any(term in compact for term in ("你是谁", "叫什么名字")):
        return "了解 CasePilot"

    cleaned = re.sub(r"^(?:请|麻烦|劳烦)?(?:帮我|协助我|替我)?", "", normalized).strip(" ：:，,")
    generation_match = re.search(
        r"(?:生成|设计|编写|创建|新增|补充)(?:一组|一些|相关)?(.{1,36}?)(?:测试)?用例", cleaned
    )
    generation_position = re.search(
        r"(?:生成|设计|编写|创建|新增|增加|补充|重新生成|重新设计)", cleaned
    )
    subject = ""
    if generation_position and generation_position.start() > 0:
        subject = cleaned[: generation_position.start()]
        subject = re.sub(r"^(?:为|针对|围绕|基于)", "", subject)
    elif generation_match:
        subject = generation_match.group(1)
    subject = subject.strip(" ：:，,。的")
    if subject:
        subject = re.sub(r"(?:相关)?(?:测试)?用例$", "", subject).strip()
        title = f"{subject}用例设计"
    else:
        title = cleaned.rstrip("。！？!?")
        title = title.replace("有什么区别", "的区别")
        title = re.sub(r"(?:是什么|有哪些)[吗呢]?$", "", title).strip(" 的")

    title = " ".join(title.split()).strip("。！？!?，, ")
    if not title:
        title = "新对话"
    return title if len(title) <= TITLE_LIMIT else f"{title[: TITLE_LIMIT - 1]}…"


def classify_intent(
    content: str, has_targets: bool = False, phase: str = "idle"
) -> tuple[str, float]:
    normalized = " ".join(normalize_routing_text(content).strip().split())
    # Trailing preservation constraints are not additional requested actions.
    # Keep standalone negations intact so their existing QA/clarification path applies.
    normalized = re.sub(
        r"[，,。；;]\s*(?:请)?(?:不要|无需|不用|禁止|暂不|不)"
        r"(?:改写|修改|删除|生成|新增|移除)"
        r"(?:(?:或|和|、)(?:改写|修改|删除|生成|新增|移除))*"
        r"[^，,。；;]*",
        "",
        normalized,
    )
    compact = normalized.casefold().strip("。！？!?，, ")
    asks_about_capabilities = ("casepilot" in compact or "你" in compact) and any(
        term in compact for term in CAPABILITY_TERMS
    )
    if (
        compact in SMALL_TALK_TERMS
        or any(term in compact for term in ("你是谁", "叫什么名字", "谢谢", "辛苦了", "再见"))
        or asks_about_capabilities
    ):
        return "SMALL_TALK", 0.99
    analysis_intent = None
    if re.search(
        r"冗余|查重|重复用例|用例重复|检查.*重复|查找.*重复|\b(?:duplicates?|redundan\w*|dedup\w*)\b",
        normalized,
        re.I,
    ):
        analysis_intent = "CASE_DEDUP"
    elif re.search(r"覆盖(?:率|缺口|不足)|遗漏|漏测|\bcoverage\b", normalized, re.I):
        analysis_intent = "COVERAGE_ANALYZE"
    elif re.search(
        r"评审|审查|检查.*(?:用例|模块)|(?<![a-z])(?:review|audit)(?![a-z])", normalized, re.I
    ):
        analysis_intent = "CASE_REVIEW"
    informational = re.search(
        r"^(?:请问)?(?:如何|怎么|什么|为什么)|^(?:how|what|why)\b", normalized, re.I
    )
    first_action = re.search(
        r"生成|编写|新增|增加|补充|修改|改写|删除|移除|检查|查重|查找|评审|审查|分析|"
        r"(?<![a-z])(?:generate|create|write|modify|rewrite|delete|remove|review|audit|check|find)(?![a-z])",
        normalized,
        re.I,
    )
    write_requested = first_action and first_action.group().casefold() in {
        "生成",
        "编写",
        "新增",
        "增加",
        "补充",
        "修改",
        "改写",
        "删除",
        "移除",
        "generate",
        "create",
        "write",
        "modify",
        "rewrite",
        "delete",
        "remove",
    }
    negated_analysis = re.search(r"(?:不要|别|暂不|无需).{0,8}(?:检查|评审|分析|查重)", normalized)
    if analysis_intent and not informational and not write_requested and not negated_analysis:
        return analysis_intent, 0.96
    if (
        requested_new_module(normalized)
        and not informational
        and not NEGATED_ENGLISH_CASE_ACTION.search(normalized)
        and not re.search(r"(?:不要|别|不必|不用|无需).{0,5}(?:新增|增加|添加|创建)", normalized)
    ):
        return "CASE_GENERATE", 0.98
    if (
        re.search(r"补上.{0,12}(?:缺失|遗漏|场景|用例)", normalized)
        and not informational
        and not re.search(r"(?:不要|别|不必|无需|暂不).{0,5}补上", normalized)
    ):
        return "CASE_GENERATE", 0.96
    if NEGATED_CASE_GENERATION.search(normalized) or NEGATED_ENGLISH_CASE_ACTION.search(normalized):
        return "KNOWLEDGE_QA", 0.96
    if ENGLISH_CASE_QUESTION.search(normalized):
        return "KNOWLEDGE_QA", 0.94
    if ENGLISH_CASE_GENERATION.search(normalized):
        return "CASE_GENERATE", 0.98
    if ENGLISH_CASE_DELETE.search(normalized):
        return "CASE_DELETE", 0.98
    if ENGLISH_CASE_QUERY.search(normalized):
        return "CASE_QUERY", 0.96
    if ENGLISH_CASE_MODIFY.search(normalized):
        return "CASE_MODIFY", 0.96 if has_targets else 0.91
    question_like = any(term in normalized for term in QA_TERMS)
    question_like = question_like or any(
        term in normalized for term in ("什么", "为何", "含义", "指什么")
    )
    generation_request = any(
        term in normalized for term in ("帮我", "请为", "请生成", "给我生成", "替我")
    )
    if NEGATED_ASSET_DELETE.search(normalized):
        return "KNOWLEDGE_QA", 0.96
    if any(term in normalized for term in DELETE_TERMS) or EXPLICIT_ASSET_DELETE.search(normalized):
        explicit_delete_request = any(
            term in normalized
            for term in ("请删除", "帮我删除", "我要删除", "立即删除", "现在删除")
        )
        if question_like and not explicit_delete_request:
            return "KNOWLEDGE_QA", 0.94
        return "CASE_DELETE", 0.98
    if any(term in normalized for term in QUERY_TERMS) or EXPLICIT_ASSET_QUERY.search(normalized):
        return "CASE_QUERY", 0.96
    if phase == "brief_review":
        if question_like and not generation_request:
            return "KNOWLEDGE_QA", 0.94
        # A direct answer to a brief question can omit the verb “补充”.
        if re.match(r"^(?:测试对象|成功标准)\s*(?:是|为|[:：])\s*[^\s，。！？?]", normalized):
            return "CASE_GENERATE", 0.97
        if any(term in normalized for term in ("补充", "增加", "覆盖", "修改", "调整")):
            return "CASE_GENERATE", 0.97
        if re.fullmatch(r"(?:继续|照这个|按这个|改一下)[吧。！!]?", normalized):
            return "UNRESOLVED", 0.55
        return "KNOWLEDGE_QA", 0.82
    if "测试说明" in normalized and any(
        term in normalized for term in ("修改", "调整", "补充", "增加", "删除")
    ):
        return "CASE_GENERATE", 0.98
    explicitly_generates_cases = bool(
        re.search(
            r"(?:生成|设计|编写|创建|新增|增加|补充|重新生成|重新设计)"
            r"[^。；;]{0,40}?(?:测试)?用例",
            normalized,
        )
    )
    if question_like and not generation_request:
        return "KNOWLEDGE_QA", 0.94
    if explicitly_generates_cases and not re.search(
        r"(?:修改|改写|调整).{0,8}(?:刚|已|上述|前面)生成", normalized
    ):
        return "CASE_GENERATE", 0.98
    if EXPLICIT_ASSET_MODIFY.search(normalized):
        return "CASE_MODIFY", 0.96 if has_targets else 0.91
    generate_score = sum(term in normalized for term in GENERATE_TERMS)
    modify_score = sum(term in normalized for term in MODIFY_TERMS)
    qa_score = sum(term in normalized for term in QA_TERMS)

    if "补充" in normalized:
        if any(term in normalized for term in MODIFY_OBJECT_TERMS):
            modify_score += 2
        elif "用例" in normalized or "场景" in normalized:
            generate_score += 2
    if modify_score and has_targets and any(term in normalized for term in MODIFY_OBJECT_TERMS):
        modify_score += 1
    if generate_score and modify_score:
        winner = "CASE_MODIFY" if modify_score > generate_score else "CASE_GENERATE"
        margin = abs(modify_score - generate_score)
        return winner, 0.84 if margin >= 2 else 0.68
    if modify_score:
        return "CASE_MODIFY", 0.96 if modify_score >= 2 else 0.88
    if generate_score:
        return "CASE_GENERATE", 0.96 if generate_score >= 2 else 0.88
    if has_targets and any(term in normalized for term in ("优化", "完善", "调整")):
        return "CASE_MODIFY", 0.68
    if qa_score or any(term in normalized for term in DOMAIN_QA_TERMS):
        return "KNOWLEDGE_QA", 0.88 if qa_score else 0.84
    if any(term in normalized for term in ("改一下", "调整一下", "处理一下", "弄一下")):
        return "UNRESOLVED", 0.55
    return "KNOWLEDGE_QA", 0.82


def small_talk_response(content: str) -> str:
    normalized = " ".join(content.strip().split()).casefold()
    if any(term in normalized for term in ("谢谢", "辛苦了", "thank")):
        return "不客气，有需要时继续告诉我即可。"
    if any(term in normalized for term in ("再见", "晚安", "bye")):
        return "再见，需要继续维护测试用例时随时回来。"
    if any(term in normalized for term in CAPABILITY_TERMS) or any(
        term in normalized for term in ("你是谁", "叫什么")
    ):
        return (
            "我是 CasePilot，可以帮你生成、修改、删除和查询测试用例，也可以回答测试与工程问题。"
            "在新对话里，你可以直接查当前空间的正式用例、用例集、Playlist 和执行任务。"
            "例如，试试“查询登录相关的 P0 用例”。生成的候选需要你确认后才会纳入正式集合。"
        )
    return "你好！我是 CasePilot。你可以直接告诉我想生成、修改、删除或查询哪些测试用例。"


def _looks_like_brief_confirmation(content: str) -> bool:
    normalized = " ".join(content.strip().split())
    return any(
        phrase in normalized
        for phrase in (
            "确认说明",
            "确认测试说明",
            "确认结构化测试说明",
            "测试说明没问题",
            "测试说明没有问题",
            "说明没问题",
            "说明没有问题",
        )
    ) and any(term in normalized for term in ("生成", "开始", "确认"))
