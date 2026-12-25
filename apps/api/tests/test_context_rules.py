"""Bounded clarifications only authorize branches with an observable, grounded verdict."""

from copy import deepcopy

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req, review

from casepilot_api.codex_context_build import generation_pack
from casepilot_api.context_review import ContextReview


def fact(text, source="goal"):
    return {"text": text, "source": source}


def transcript():
    data = review()
    data.update(
        scope="检查会议转写的说话人归属",
        details=[], facts=[], fact_sources=[], constraints=[], constraint_sources=[],
        verified_scope="所有说话人归属",  # The model missed a gap.
        targets=[{
            "id": "T1", "capability": fact("说话人归属"), "exclusions": [fact("文字准确率")],
            "materials": [
                {"id": "M1", "role": "input", **fact("访谈录音")},
                {"id": "M2", "role": "output", **fact("最终转写稿")},
                {"id": "M3", "role": "reference", **fact("人工标注")},
                {"id": "M4", "role": "input", **fact("重叠样本")},
            ],
        }],
        rules=[
            {
                "id": "R1", "target_id": "T1", "given": [fact("轮流说话")],
                "when": fact("导入录音"), "input_ids": ["M1"], "output_id": "M2",
                "reference_ids": ["M3"], "observe": fact("逐句说话人"),
                "criterion": fact("逐句与人工标注一致"),
            },
            {
                "id": "R2", "target_id": "T1", "given": [fact("重叠发言")],
                "when": fact("导入录音"), "input_ids": ["M4"], "output_id": "M2",
                "reference_ids": [], "observe": fact("重叠处说话人"),
                "criterion": None,
            },
        ],
    )
    return data


def test_two_flat_triggers_must_not_silently_share_one_expected():
    data = review()
    data["details"].append({"field": "trigger", **fact("音箱播放主题")})
    checked = ContextReview(**data)
    checked.ground({"goal"})
    assert not checked.verified_scope and checked.gaps
    assert checked.close("standard", 1, set()) is None


def test_partial_projection_rechecks_rule_ids_and_does_not_leak_unverified_material():
    checked = ContextReview(**transcript())
    checked.ground({"goal"})
    assert checked.gaps[0].blocks == ["R2"]
    assert "重叠" in checked.question
    assert checked.close("standard", 15, set()) == "ready"
    packet = {
        "mode": "requirement", "goal": "测试转写", "answers": [], "origin": "origin",
        "partial": True, "review": checked.summary(),
    }
    saved = deepcopy(packet)
    view = generation_pack(packet)["review"]
    assert view["verified_rule_ids"] == ["R1"]
    assert [r["id"] for r in view["rules"]] == ["R1"]
    assert [m["id"] for m in view["targets"][0]["materials"]] == ["M1", "M2", "M3"]
    assert "轮流说话" in view["scope"] and "重叠" not in view["scope"]
    assert packet == saved
    packet["review"]["verified_rule_ids"].append("R2")
    with pytest.raises(HTTPException, match="context_pack_not_ready"):
        generation_pack(packet)


@pytest.mark.parametrize("key", ["when", "observe", "criterion"])
def test_unknown_source_is_not_a_rule_fact(key):
    data = transcript()
    data["rules"][0][key]["source"] = "unknown"
    checked = ContextReview(**data)
    checked.ground({"goal"})
    assert checked.summary()["verified_rule_ids"] == []
    assert not checked.verified_scope
    assert checked.close("standard", 15, set()) == "limited"


@pytest.mark.parametrize(
    "patch",
    [
        {"target_id": "T9"}, {"input_ids": ["M3"]}, {"reference_ids": ["M1"]},
        {"output_id": "M1"}, {"id": "R2"}, {"input_ids": ["M1", "M1"]},
    ],
)
def test_reject_mixed_material_roles_or_unknown_and_duplicate_ids(patch):
    data = transcript()
    data["rules"][0].update(patch)
    with pytest.raises(ValidationError):
        ContextReview(**data)


def test_conflict_can_block_a_complete_rule_and_shared_expected_is_explicit():
    data = transcript()
    data["rules"][1]["criterion"] = fact("逐句与人工标注一致", "answer:1")
    data["rules"][1]["reference_ids"] = ["M3"]
    checked = ContextReview(**data)
    checked.ground({"goal", "answer:1"})
    assert checked.summary()["verified_rule_ids"] == ["R1", "R2"]
    assert checked.close("standard", 1, set()) == "ready"
    data["gaps"] = [dict(
        key="dispute", priority="blocking", description="两份标准冲突", conflict=True,
        blocks=["R2"],
    )]
    checked = ContextReview(**data)
    checked.ground({"goal", "answer:1"})
    assert checked.summary()["verified_rule_ids"] == ["R1"]
    data["gaps"][0]["blocks"] = ["*"]
    checked = ContextReview(**data)
    checked.ground({"goal", "answer:1"})
    assert not checked.verified_scope


def test_codex_requires_the_structure_but_never_decides_eligibility():
    schema = ContextReview.output_schema()
    assert {"targets", "rules", "questions"} <= set(schema["required"])
    assert "verified_rule_ids" not in schema["properties"]
    for model in [schema, *schema["$defs"].values()]:
        assert set(model["properties"]) == set(model["required"])
        assert model["additionalProperties"] is False


@pytest.mark.asyncio
async def test_partial_then_resolved_rule_is_versioned_in_the_actual_workbench(
    sandbox, monkeypatch,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    first = transcript()
    second = deepcopy(first)
    second["rules"][1]["criterion"] = fact("同时标出两人的编号", "answer:1")
    replies = iter([first, second])
    attach_server(monkeypatch, lambda *_: next(replies))
    await post(path + "/messages", context_req("检查双人发言，轮流时应逐句与标注一致，重叠也要测"))
    pending = (await client.get(path)).json()["context"]["context_pack"]
    assert pending["status"] == "waiting" and pending["review"]["verified_rule_ids"] == ["R1"]
    await post(path + "/messages", context_req("同时标出两人的编号", pending["version"]))
    saved = (await client.get(path)).json()
    current = saved["context"]["context_pack"]
    assert current["version"] == 2 and current["status"] == "ready" and not current["partial"]
    assert current["review"]["verified_rule_ids"] == ["R1", "R2"]
    assert current["review"]["rules"][1]["criterion"]["source"] == "answer:1"
    assert not saved["candidates"] and not saved["context"]["designs"]


@pytest.mark.asyncio
async def test_rule_revision_is_pinned_to_its_id_and_published_source_is_immutable(
    sandbox, monkeypatch,  # noqa: F811
):
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    workspace = f"/workspaces/{wid}"
    assert (await client.patch(workspace, json={
        "context_build_enabled": True, "expected_collection_id": cid,
    })).is_success
    initial = transcript()
    initial["rules"][1]["criterion"] = fact("标出两人的编号")
    attach_server(monkeypatch, lambda *_: initial)
    await post(path + "/messages", context_req("核对说话人，重叠处标出两人的编号"))
    await post(workspace + "/context/1/publish", {
        "expected_collection_id": cid, "expected_project_id": None,
    })

    def handler(_prompt, call):
        result = call({"tool": "read_context", "callId": "read", "arguments": {}})
        assert result["review"]["verified_rule_ids"] == ["R1", "R2"]
        result = call({
            "tool": "update_context", "callId": "update",
            "arguments": {"base_version": 1, "edits": [
                {"section": "criterion", "rule_id": "R2", "text": "仅标先说话的人"},
            ]},
        })
        assert result["status"] == "staged"
        return dict(kind="action", message="已修订，等待确认", effect="prepare", receipt_ids=[])

    attach_server(monkeypatch, handler)
    await post(path + "/messages", {"content": "把重叠规则改成仅标先说话的人"})
    state = (await client.get(path)).json()["context"]
    latest = state["context_pack"]
    assert not latest["published"] and latest["version"] == 2
    rules = latest["review"]["rules"]
    assert rules[0] == initial["rules"][0]
    assert rules[1]["criterion"] == fact("仅标先说话的人", "answer:1")
    assert state["context_history"][0]["review"]["rules"] == initial["rules"]


def test_target_without_rules_remains_pending_without_blocking_an_independent_target():
    data = transcript()
    data["rules"].pop()
    data["targets"].append({
        "id": "T2", "capability": fact("行动项归属"), "materials": [], "exclusions": [],
    })
    checked = ContextReview(**data)
    checked.ground({"goal"})
    assert checked.summary()["verified_rule_ids"] == ["R1"]
    assert "行动项归属" in checked.question
    assert checked.close("standard", 1, set()) is None
    assert checked.close("standard", 15, set()) == "ready"
    saved = checked.summary()
    view = generation_pack({
        "mode": "requirement", "goal": "两项能力", "answers": [], "origin": "id",
        "partial": True, "review": saved,
    })["review"]
    assert [target["id"] for target in view["targets"]] == ["T1"]


def test_structured_rules_are_the_only_branch_verdicts_and_round_trip_at_capacity():
    data = transcript()
    data["rules"] = [
        {**data["rules"][0], "id": f"R{i}"} for i in range(1, 65)
    ]
    data["details"] = [
        {"field": "expected", **fact("旧标准")}, {"field": "trigger", **fact("旧触发")},
        {"field": "platform", **fact("Android")},
    ]
    data["facts"] = [f"旧事实{i}" for i in range(32)]
    checked = ContextReview(**data)
    checked.ground({"goal"})
    assert [d.field for d in checked.details] == ["platform"]
    assert "R64" in checked.verified_scope
    view = generation_pack({
        "mode": "requirement", "goal": "检查所有分支", "answers": [], "origin": "id",
        "partial": False, "review": checked.summary(),
    })["review"]
    assert len(view["verified_rule_ids"]) == 64


def test_output_from_another_target_is_not_a_valid_verdict():
    data = transcript()
    data["targets"].append({
        "id": "T2", "capability": fact("行动项归属"), "exclusions": [],
        "materials": [{"id": "M5", "role": "output", **fact("会议纪要")}],
    })
    data["rules"][0]["output_id"] = "M5"
    with pytest.raises(ValidationError, match="invalid_context_material"):
        ContextReview(**data)


@pytest.mark.asyncio
@pytest.mark.parametrize("available", [True, False])
async def test_early_partial_design_needs_explicit_selection_and_a_verified_rule(
    sandbox, monkeypatch, available,  # noqa: F811
):
    from test_codex_workflow import draft

    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    send = path + "/messages"
    initial = transcript()
    if not available:
        initial["rules"][0]["criterion"] = None
    attach_server(monkeypatch, lambda *_: initial)
    await post(send, context_req("检查双人发言，轮流时逐句对照人工标注，重叠也要测"))
    state = (await client.get(path)).json()
    assert state["context"]["context_pack"]["status"] == "waiting"
    unconfirmed = await client.post(f"/workspaces/{wid}/context/1/publish", json={
        "expected_collection_id": cid, "expected_project_id": None,
    })
    assert unconfirmed.status_code == 409
    payload = dict(content="仅设计已明确范围", workbench_action="generate", context_pack_version=1)
    assert (await client.post(send, json=payload)).status_code == 409

    def design(text, call):
        import json

        messages = json.loads(text.split("\n", 1)[1])
        review = next(m["context_pack"]["review"] for m in messages if "context_pack" in m)
        assert review["verified_rule_ids"] == ["R1"]
        assert [rule["id"] for rule in review["rules"]] == ["R1"]
        assert not review["question"]
        case = {**draft("轮流发言"), "test_point": "逐句核对说话人", "rule_ids": ["R1"]}
        result = call(dict(tool="stage_case_drafts", callId="stage", arguments={
            "cases": [case], "review_notes": [],
        }))
        assert result["status"] == "staged"
        return dict(kind="action", message="待确认", effect="prepare", receipt_ids=[])

    attach_server(monkeypatch, design)
    result = await client.post(send, json={**payload, "context_confirm_partial": True})
    if not available:
        assert result.status_code == 409
        return
    assert result.is_success, result.text
    assert result.json()["action"]["type"] == "test_design"
    state = (await client.get(path)).json()
    saved = state["context"]["context_pack"]
    assert saved["published"] and saved["partial"] and saved["status"] == "ready"
    assert saved["user_rounds"] == 1 and not saved["answers"]
    assert not saved["review"]["questions"] and saved["review"]["gaps"][0]["blocks"] == ["R2"]
    assert state["context"]["designs"][0]["points"][0]["rule_ids"] == ["R1"]
    assert not state["candidates"]
