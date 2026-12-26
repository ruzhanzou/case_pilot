from pathlib import Path
from zipfile import ZipFile

import pytest

from casepilot_agent.skills import (
    internal_project_guidance,
    load_test_case_generation_skill,
    stage_language_guidance,
    voice_design_guidance,
)


def test_case_output_language_is_scoped_to_new_content():
    writing = stage_language_guidance("test_case.generated")
    assert "默认使用英文" in writing and "明确指定用例语言" in writing
    assert "按实际流程确定步数" in writing and "原样保留话术" in writing
    assert "关键状态变化" in writing and "所有独立校验点" in writing
    assert "1–4" not in writing
    assert stage_language_guidance("enhancement.completed") == writing
    assert "保留各用例的原有语言" in stage_language_guidance("test_case.grounded")
    for stage in ("feature.generated", "test_point.generated", "test_case.rewritten"):
        assert "默认使用英文" not in stage_language_guidance(stage)


def test_codex_download_matches_both_standalone_skills():
    root = Path(__file__).resolve().parents[3]
    expected = {"LICENSE": root / "LICENSE", "使用说明.md": root / "docs/codex-skills.md"}
    with ZipFile(root / "docs/downloads/casepilot-codex-skills.zip") as archive:
        for folder, name in (
            ("test-case-generation", "casepilot-test-case-generation"),
            ("casepilot-case-workflow", "casepilot-case-workflow"),
        ):
            base = root / "apps/agent/skills" / folder
            references = (base / "references").glob("*.md")
            for file in [base / "SKILL.md", base / "agents/openai.yaml", *references]:
                expected[f"{name}/{file.relative_to(base).as_posix()}"] = file
            assert "references/case-format.md" in archive.read(f"{name}/SKILL.md").decode()
            template = archive.read(f"{name}/references/case-format.md").decode()
            assert "| Step | Action | Expected Result |" in template
            assert 'Say “停止” during playback.' in template
        assert sorted(archive.namelist()) == sorted(expected)
        for key, path in expected.items():
            content = archive.read(key)
            assert content == path.read_bytes(), key
            assert "1–4" not in content.decode(), key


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
