from types import SimpleNamespace
from uuid import uuid4

import pytest

from casepilot_api import codex_workbench_drafts as module


def build(monkeypatch, *, blocking):
    skills = SimpleNamespace(fingerprint="skills")
    monkeypatch.setattr(module.VoiceSkillBundle, "load", lambda _: skills)
    settings = SimpleNamespace(
        codex_voice_skill_root="/configured", codex_voice_phases_enabled=True,
        codex_app_server_command="codex", codex_app_server_model="model",
        codex_app_server_timeout_seconds=180,
    )
    bridge = SimpleNamespace(
        payload=SimpleNamespace(content="合成要求"),
        conversation=SimpleNamespace(context={}),
        reference_binding={"binding": 1}, authorize=lambda: None,
        current_payload=lambda: None,
    )

    class Server:
        def __init__(self, _command, **kwargs):
            assert kwargs["timeout"] < 180

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

    monkeypatch.setattr(module, "CodexAppServer", Server)
    drafts = module.CodexCaseDrafts(bridge, settings)
    scope = (uuid4(), 1)
    monkeypatch.setattr(drafts, "_scope", lambda: scope)

    def phased(_server, request, supplied_skills, **kwargs):
        assert request.prompt and supplied_skills is skills
        assert kwargs["goal"] == "生成草稿"
        assert kwargs["knowledge_hints"] is drafts.knowledge_hints
        assert kwargs["workbench_context"] == (drafts.pack["review"] if drafts.pack else {})
        return SimpleNamespace(
            drafts=object(), usage=[],
            points=SimpleNamespace(points=[SimpleNamespace(
                model_dump=lambda **_: {"objective": "现场提醒", "evidence_ids": ["REQ-1"]},
            )]),
            review=SimpleNamespace(blocking=blocking, findings=["检查观察结果"], evidence_gap=None),
        )

    monkeypatch.setattr(module, "generate_with_phases", phased)
    return drafts


@pytest.mark.parametrize("blocking", [True, False])
def test_phase_tool_dispatch_respects_review(monkeypatch, blocking):
    drafts = build(monkeypatch, blocking=blocking)
    if not blocking:
        drafts.pack = {"goal": "提醒", "answers": [], "review": {"scope": "现场提醒"}}
    staged = []
    monkeypatch.setattr(
        drafts, "_stage_result",
        lambda result: staged.append(result) or {"status": "staged"},
    )
    tool = drafts.generation_tool()
    assert tool.name == "generate_case_drafts"
    outcome = tool.handler({"goal": "生成草稿"})
    assert drafts.phase_report["test_points"]["TP-1"]["objective"] == "现场提醒"
    if blocking:
        assert outcome["error_code"] == "codex_generation_review_blocked"
        assert not staged
    else:
        assert outcome["status"] == "staged"
        assert len(staged) == 1
    assert tool.handler({"goal": "生成草稿"})["error_code"] == "one_case_batch_per_turn"


def test_feature_flag_rejects_missing_skill_root():
    settings = SimpleNamespace(codex_voice_skill_root="", codex_voice_phases_enabled=True)
    with pytest.raises(module.VoiceGenerationError, match="voice_phases_require_configured_skills"):
        module.CodexCaseDrafts(None, settings)
