import json
from types import SimpleNamespace

from casepilot_agent.codex_voice_generation import VOICE_SKILL_IDS

from casepilot_api.codex_context_envelope import MAX_HISTORY_JSON_BYTES, compact_history
from casepilot_api.codex_workbench_drafts import CodexCaseDrafts


def test_history_budget_is_utf8_bytes_and_keeps_recent_verbatim_suffix():
    history = [{"role": "user" if index % 2 else "assistant",
                "content": f"{index}:" + "状态与证据" * 236}
               for index in range(100)]
    actual = compact_history(history)
    assert 0 < len(actual) <= 8
    assert actual == history[-len(actual):]
    assert len(json.dumps(
        actual, ensure_ascii=False, separators=(",", ":"),
    ).encode()) <= MAX_HISTORY_JSON_BYTES


def test_history_cap_also_applies_when_messages_are_short():
    history = [{"role": "user", "content": str(index)} for index in range(20)]
    assert compact_history(history) == history[-8:]


def test_full_voice_skills_are_not_injected_when_configured(tmp_path):
    for skill in VOICE_SKILL_IDS:
        path = tmp_path / ".agents" / "skills" / skill / "SKILL.md"
        path.parent.mkdir(parents=True)
        path.write_text(f"---\nname: {skill}\n---\nunique body {skill}")
    bridge = SimpleNamespace(payload=SimpleNamespace(content="检测录音保存"))
    drafts = CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=str(tmp_path)))
    assert "unique body" not in drafts.guidance() + drafts.request.instructions
    tool = drafts.skill_tool()
    results = tool.handler({"skill_id": "test-point-designer"})
    assert "unique body test-point-designer" in results["procedure"]
    assert "unique body context-builder" not in results["procedure"]
    assert results["is_product_evidence"] is False
    assert tool.handler({"skill_id": "context-builder"}).get("error_code")
    assert tool.handler({"skill_id": "test-case-reviewer"}).get("error_code")
    assert tool.handler({"skill_id": "context-maintainer"}).get("error_code")
