"""A product name cannot replace the user's explanation of their internal project."""

import json
from copy import deepcopy

import pytest
from fastapi import HTTPException
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req
from test_collection_codex_threads import projects  # noqa: F401
from test_context_rules import fact, transcript

from casepilot_api.codex_context_build import generation_pack
from casepilot_api.context_review import ContextReview

BACKGROUND = "这是供会务人员核对会议记录的内部工具"
GOAL = "验证双人访谈录音的说话人编号，轮流发言时与人工标注一致，重叠也要测"


def project_review(kind="internal", background=None):
    return {
        **transcript(), "project_kind": kind, "project_background": background,
        "knowledge_notes": ["公开产品通常支持逐句标注"],
    }


def test_schema_separates_project_background_and_model_knowledge():
    schema = ContextReview.output_schema()
    assert {"project_kind", "project_background", "knowledge_notes"} <= set(schema["required"])


@pytest.mark.asyncio
async def test_bound_project_requires_background_before_other_decisions_and_keeps_the_reply(
    sandbox, projects, monkeypatch,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    # The model ignored the binding, claimed full knowledge and suggested a lookup.
    first = project_review("external", fact("自行猜测的用途"))
    first["gaps"] = [dict(
        key="overlap", blocks=["R2"], priority="blocking", conflict=False, description="重叠规则",
    )]
    first.update(question="重叠怎么判？", query="重叠规则")
    second = project_review(background=fact(BACKGROUND, "answer:1"))
    third = project_review("external")
    third["rules"][1]["criterion"] = fact("两人都标注", "answer:2")
    reviews = iter([first, second, third])
    inputs = []

    def respond(text, _):
        inputs.append(json.loads(text.split("Input data:\n")[-1]))
        return next(reviews)

    attach_server(monkeypatch, respond)
    await post(path + "/messages", context_req(GOAL, internal_project_id="alpha"))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["status"] == "waiting" and pack["user_rounds"] == 1
    assert inputs[0]["internal_project"] == "Alpha app"
    assert not pack["lookups"]
    review = pack["review"]
    assert review["project_kind"] == "internal" and not review["project_background"]
    assert not review["verified_rule_ids"] and not review["targets"] and not review["rules"]
    assert not review["knowledge_notes"]
    assert [q["key"] for q in review["questions"]] == ["project_background"]
    assert "项目" in review["question"] and "重叠" not in review["question"]
    assert review["gaps"][0]["blocks"] == ["*"]
    bypass = await client.post(path + "/messages", json={
        "content": "仅设计已明确范围", "workbench_action": "generate", "context_pack_version": 1,
        "context_confirm_partial": True,
    })
    assert bypass.status_code == 409

    await post(path + "/messages", context_req(BACKGROUND, 1))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["user_rounds"] == 2 and pack["max_user_rounds"] == 3
    assert pack["review"]["project_background"] == fact(BACKGROUND, "answer:1")
    assert pack["review"]["verified_rule_ids"] == ["R1"]
    assert "重叠" in pack["review"]["question"]
    assert not pack["review"]["knowledge_notes"]
    await post(path + "/messages", context_req("两人都标注", 2))
    saved = (await client.get(path)).json()["context"]["context_pack"]
    assert saved["status"] == "ready" and saved["user_rounds"] == 2
    assert inputs[-1]["prior"]["project_background"] == fact(BACKGROUND, "answer:1")
    assert inputs[-1]["remaining_user_rounds"] == 1
    projected = generation_pack(saved)["review"]
    assert projected["project_kind"] == "internal"
    assert projected["project_background"] == fact(BACKGROUND, "answer:1")
    assert not projected["knowledge_notes"]
    forged = deepcopy(saved)
    forged["review"]["project_background"]["text"] = "不存在的用户说明"
    with pytest.raises(HTTPException, match="context_pack_not_ready"):
        generation_pack(forged)


@pytest.mark.asyncio
@pytest.mark.parametrize("depth", ["quick", "standard"])
async def test_self_declared_internal_project_never_uses_model_background_or_reasks_when_skipped(
    sandbox, monkeypatch, depth,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    answer = project_review(background=fact("公开产品说明", "model"))
    attach_server(monkeypatch, lambda *_: answer)
    await post(path + "/messages", context_req("这是一个内部项目。" + GOAL, context_depth=depth))
    if depth == "standard":
        await post(path + "/messages", context_req("暂不确定", 1))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["status"] == "blocked" and not pack["partial"]
    assert pack["user_rounds"] == (1 if depth == "standard" else 0)
    assert not pack["review"]["questions"] and not pack["review"]["verified_rule_ids"]
    assert pack["review"]["gaps"][0]["key"] == "project_background"
    assert not pack.get("internal_project_id")


@pytest.mark.asyncio
async def test_background_already_in_user_goal_does_not_consume_an_extra_round(
    sandbox, projects, monkeypatch,  # noqa: F811
):
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    answer = project_review(background=fact(BACKGROUND))
    answer["rules"].pop()
    attach_server(monkeypatch, lambda *_: answer)
    await post(path + "/messages", context_req(f"{BACKGROUND}。{GOAL}", internal_project_id="beta"))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["status"] == "ready" and pack["user_rounds"] == 0
    assert pack["review"]["project_background"] == fact(BACKGROUND)
    assert not pack["review"]["knowledge_notes"]


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["unspecified", "external"])
async def test_model_knowledge_is_distinct_from_original_evidence(sandbox, monkeypatch, kind):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    data = project_review(kind)
    data["rules"][1]["criterion"] = fact("两人都标注", "model")
    attach_server(monkeypatch, lambda *_: data)
    await post(path + "/messages", context_req(GOAL, context_depth="quick"))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    checked = pack["review"]
    assert checked["project_kind"] == kind
    assert checked["knowledge_notes"] == (data["knowledge_notes"] if kind == "external" else [])
    assert checked["verified_rule_ids"] == ["R1"]
    assert checked["rules"][1]["criterion"] is None and pack["partial"]
    assert not checked["facts"] and not pack["sources"]


def test_rechecking_an_older_edition_does_not_add_a_project_question_on_second_use():
    from casepilot_api.codex_context_build import recheck_review

    recorded = ContextReview(**transcript())
    recorded.ground({"goal"})
    saved = recorded.summary()
    for key in ("project_kind", "project_background", "knowledge_notes"):
        saved.pop(key, None)
    packet = dict(
        internal_project_id="fixture", goal=GOAL, answers=[], mode="requirement",
        partial=True, review=saved,
    )
    checked = recheck_review(packet)
    assert checked == saved
    assert recheck_review({**packet, "review": checked}) == saved


def test_project_name_alone_is_not_an_introduction():
    from casepilot_api.context_project import project_review as resolve

    review = ContextReview(**project_review(background=fact("Alpha app")))
    checked = resolve(review, "请测试 Alpha app", [], bound=True, name="Alpha app")
    assert not checked.project_background and not checked.rules
    assert checked.gaps[0].key == "project_background"
