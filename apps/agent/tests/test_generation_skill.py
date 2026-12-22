from pathlib import Path

import pytest

from casepilot_agent.skills import load_test_case_generation_skill, voice_design_guidance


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
