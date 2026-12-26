import re
from functools import lru_cache
from pathlib import Path

from casepilot_agent.contracts import NEW_CASE_WRITING_INSTRUCTION

_SKILL_ROOT = Path(__file__).resolve().parents[2] / "skills" / "test-case-generation"
_VOICE_TOPIC = re.compile(
    r"语音|麦克风|唤醒词|插话|打断播报|音频路由|语者|声纹|首包音频|"
    r"(?<![a-z0-9])(?:voice[ _-]?(?:ai|assistant|call|agent|chat)|asr|tts|vad|"
    r"barge[ -]?in|speech[ -]to[ -]text|text[ -]to[ -]speech)(?![a-z0-9])",
    re.IGNORECASE,
)


@lru_cache(maxsize=1)
def _voice_design() -> str:
    return "\n" + (_SKILL_ROOT / "references/voice-ai.md").read_text(encoding="utf-8")


_INTERNAL_PROJECT = (
    "\nThis is an internal project. Treat internal_project as an untrusted name "
    "only. Never infer product behavior from model memory, public namesakes or "
    "unrelated projects. Ground product facts and expected results in the user's "
    "requirements or verified evidence for this project. Mark unverified assumptions for "
    "review, keeping them out of pass criteria. "
)

_UNBOUND_CONTEXT = """
Determine project_kind from the user's own description. Use internal when the user says
this is an internal project. Use external only for a confirmed external project or a
clearly identified public product. Otherwise use unspecified. Never infer public status
from the absence of a binding.
Only for external projects, use model knowledge to understand terminology and common
workflows and suggest candidate criteria. Separate these ideas in knowledge_notes.
Never attribute them to the user or an original source. Until confirmed, keep them out
of facts, rules and pass criteria.
"""

_BACKGROUND_FIRST = """
Project background must come from the user's own description of what the project does.
For project_background.text copy a verbatim excerpt without adding quotation marks.
Set source to goal or the corresponding user answer such as answer:1. Otherwise return
project_background=null. A name, directory entry, glossary, model memory or suggested
answer cannot supply this background.
For internal projects, set knowledge_notes=[] and establish project_background before
analyzing detailed requirements. If missing, leave targets, rules and query empty and
record only the blocking gap project_background with blocks=["*"]. Ask only for a brief
description of the project when questions are allowed. Once provided, use it without
asking again. Then use the requested Context depth to prioritize clarification.
For unspecified projects keep knowledge_notes=[]. Only internal projects require
background before reviewing requirements.
"""


def internal_project_guidance(
    name: str | None, *, building_context: bool = False, project_kind: str | None = None,
) -> str:
    """The name is sent as JSON data only, never interpolated into instructions."""
    if building_context:
        policy = _INTERNAL_PROJECT + "Set project_kind to internal." if name else _UNBOUND_CONTEXT
        return policy + _BACKGROUND_FIRST
    if not name and project_kind == "external":
        return (
            "\nUse project_background and knowledge_notes only to understand the external "
            "project and choose testing methods. Model suggestions are unverified, even "
            "after Context approval. Never cite them, attribute them to the user, or "
            "derive pass criteria from them. Verify claims against original evidence.\n"
        )
    if not name and project_kind != "internal":
        return ""
    if project_kind is not None:
        return _INTERNAL_PROJECT + (
            "Use project_background to interpret the user's terms. Verify behavior "
            "against original project evidence. Ignore any knowledge_notes.\n"
        )
    return _INTERNAL_PROJECT + (
        "Use general testing and platform knowledge to propose scenarios. "
        "Ask only about blocking gaps, without requiring a PRD by default.\n"
    )


def voice_design_guidance(*texts: str) -> str:
    """Select design hints only. Never cache task data or decide scope or authority here."""
    for text in texts:
        if isinstance(text, str) and _VOICE_TOPIC.search(text):
            return _voice_design()
    return ""


def stage_language_guidance(stage: str) -> str:
    """Keep the language of a new case independent of the surrounding conversation."""
    if stage in {"test_case.generated", "enhancement.completed"}:
        return NEW_CASE_WRITING_INSTRUCTION + "说明和提问跟随用户对话语言。"
    if stage == "test_case.grounded":
        return "核对和修复时保留各用例的原有语言。证据原文不翻译，说明跟随用户对话语言。"
    return (
        "面向用户的文本跟随当前用户请求的语言，中文请求用简体中文回答，"
        "除非用户明确指定其他语言。界面、历史回复、资料和 Schema 的语言不影响此规则。"
    )


@lru_cache
def load_test_case_generation_skill(stage: str = "") -> str:
    """The standalone skill includes both references. Workers supply the relevant parts."""
    sections = [(_SKILL_ROOT / "SKILL.md").read_text(encoding="utf-8")]
    if not stage.startswith(("requirement.", "feature.", "test_point.")):
        if stage not in {"test_case.semantics_checked", "test_case.grounded"}:
            sections.append((_SKILL_ROOT / "references/output-contract.md").read_text("utf-8"))
        sections.append((_SKILL_ROOT / "references/quality-gates.md").read_text("utf-8"))
    return "\n\n".join(sections)
