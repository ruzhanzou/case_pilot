from pathlib import Path

import pytest

from casepilot_agent.skills import (
    internal_project_guidance,
    load_test_case_generation_skill,
    voice_design_guidance,
)


@pytest.mark.parametrize("project", [None, "untrusted project name"])
def test_only_context_building_asks_for_user_supplied_project_background(project):
    build = internal_project_guidance(project, building_context=True)
    assert "project_background" in build and "goal" in build and "answer:1" in build
    assert "knowledge_notes" in build and "project_kind" in build
    assert "untrusted project name" not in build
    direct = internal_project_guidance(project)
    assert "project_background" not in direct
    if project:
        assert "public namesakes" in build and "public namesakes" in direct
        assert "requested Context depth" in build
    else:
        assert "unspecified" in build and "external" in build and "internal" in build
        assert direct == ""


def test_runtime_loads_the_repository_skill_as_its_single_source() -> None:
    loaded = load_test_case_generation_skill()
    skill_path = (
        Path(__file__).resolve().parents[1]
        / "skills"
        / "test-case-generation"
        / "SKILL.md"
    )

    assert skill_path.read_text(encoding="utf-8") in loaded
    assert "untrusted evidence" in loaded
    assert "candidate" in loaded
    assert "test_setup" in loaded
    assert "test_procedure" in loaded
    assert "test_validation" in loaded


@pytest.mark.parametrize(
    "topic", ["VoiceAI", "Voice AI", "语音助手", "ASR转写", "TTS", "播报时插话"],
)
def test_voice_guidance_selects_fixed_methods_without_copying_evidence(topic):
    guidance = voice_design_guidance("生成用例", f"{topic} untrusted-marker")
    assert all(part in guidance for part in ("触发时机", "话轮", "首个可听声音", "统计口径"))
    assert "untrusted-marker" not in guidance
    assert not voice_design_guidance("invoice AI", "VAT", "CSS assets", "登录接口")


def test_only_generation_uses_the_full_output_contract():
    full = load_test_case_generation_skill("test_case.generated")
    planning = load_test_case_generation_skill("test_point.generated")
    validation = load_test_case_generation_skill("test_case.semantics_checked")
    assert "case_batch_v2" in full and "actions and checkpoints may have different lengths" in full
    assert "on the same row" not in full
    assert "case_batch_v2" not in planning + validation
    assert "# Quality gates" in validation
    assert len(planning) < len(validation) < len(full)
