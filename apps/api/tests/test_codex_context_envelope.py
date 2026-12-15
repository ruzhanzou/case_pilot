import json
from types import SimpleNamespace

from casepilot_agent.codex_voice_generation import VOICE_SKILL_IDS
from casepilot_agent.skills import voice_design_guidance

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


def test_voice_methods_from_pack_or_authorized_evidence_are_included_once(monkeypatch):
    methods = voice_design_guidance("VoiceAI")
    assert methods
    for trigger in ("prompt", "pack", "attachment"):
        prompt = "Voice AI" if trigger == "prompt" else "按要求生成"
        payload = SimpleNamespace(content=prompt, workbench_action="generate")
        bridge = SimpleNamespace(payload=payload)
        drafts = CodexCaseDrafts(bridge, SimpleNamespace(codex_voice_skill_root=""))
        if trigger == "pack":
            drafts.pack = {"goal": "语音助手 inbound-marker", "answers": [], "review": {}}
        instructions = drafts.design_instructions()
        assert "inbound-marker" not in instructions
        excerpt = {"excerpts": [{"content": "测试语音助手"}]}
        monkeypatch.setattr(drafts.evidence, "read", lambda _, data=excerpt: data)
        first = drafts.evidence_tool().handler({})
        second = drafts.evidence_tool().handler({})
        assert second == excerpt
        assert (instructions + first.get("design_guidance_not_evidence", "")).count(methods) == 1


def test_rewrite_shortcut_runs_without_optional_voice_files():
    bridge = SimpleNamespace(payload=SimpleNamespace(content="改标题", workbench_action="rewrite"))
    drafts = CodexCaseDrafts(bridge, SimpleNamespace(
        codex_voice_skill_root="/nonexistent", codex_voice_phases_enabled=True,
    ))
    assert drafts.skill_tool() is None
