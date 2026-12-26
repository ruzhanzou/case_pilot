"""Voice clarification decisions, provenance and actual provider spend."""

import json
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from pydantic import SecretStr
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req, review

from casepilot_api.config import get_settings
from casepilot_api.context_review import ContextReview
from casepilot_api.database import get_session_factory
from casepilot_api.workbench_continuation import reserve_initial_segment


def scenario(priority="blocking"):
    pack = review("播放期间听到“停止”时，原播报怎么处理？", "播放期间 插话")
    pack["details"].append(dict(field="platform", text="Android", source="goal"))
    pack["options"] = ["停止", "继续", "暂不确定"]
    pack["gaps"][0].update(key="interruption", priority=priority)
    return pack


def test_artifact_without_a_grounded_pass_condition_stays_open():
    result = ContextReview.model_validate(
        {
            **review(),
            "details": [
                dict(field="trigger", text="提交一段录音", source="goal"),
                dict(field="output_artifact", text="转录文本", source="goal"),
                dict(field="reference", text="历史样本", source="term_hints"),
                dict(field="expected", text="逐字相同", source="term_hints"),
            ],
        }
    )
    result.ground({"goal"})
    assert result.assumptions == ["历史样本", "逐字相同"]
    assert result.close("quick", 1, set()) is None
    assert result.gaps[0].key == "expected" and not result.verified_scope
    assert "怎样判断" in result.question
    assert result.close("deep", 15, set()) == "limited" and not result.question


@pytest.mark.asyncio
async def test_audio_comparison_survives_the_build_without_an_extra_call(
    sandbox,  # noqa: F811
    monkeypatch,
):
    from casepilot_api import codex_context_build as context

    client, post, _, _, wid = sandbox
    terms = {"VoiceDemo": "example transcription", "Unrelated": "irrelevant"}
    monkeypatch.setattr(context, "installed_context_terms", lambda: terms)
    details = [
        dict(field=key, text=value, source="goal")
        for key, value in [
            ("platform", "Windows"),
            ("input_sample", "中文录音"),
            ("input_role", "待转录的内容"),
            ("trigger", "提交录音"),
            ("output_artifact", "最终转录文本"),
            ("reference", "人工逐字稿"),
            ("measurement", "忽略标点"),
            ("expected", "其余文字逐字一致"),
        ]
    ]
    calls = []

    def respond(text, _):
        skill, data = text.split("\nInput data:\n", 1)
        calls.append(json.loads(data))
        assert "example transcription" not in skill
        assert calls[0]["term_hints"] == {"VoiceDemo": terms["VoiceDemo"]}
        assert calls[0]["depth"] == "deep"
        return {
            **review(),
            "scope": "核对转录",
            "details": details,
            "verified_scope": "核对转录",
            "facts": [],
            "fact_sources": [],
            "constraints": [],
            "constraint_sources": [],
        }

    attach_server(monkeypatch, respond)
    path = f"/conversations/{wid}"
    await post(
        path + "/messages",
        context_req(
            "Windows VoiceDemo 提交中文录音，最终转录文本与人工逐字稿忽略标点后逐字一致",
            context_depth="deep",
        ),
    )
    state = (await client.get(path)).json()
    saved = state["context"]["context_pack"]
    assert saved["rounds"] == len(calls) == 1 and saved["status"] == "ready"
    assert context._requirements(saved["review"])["details"] == details
    assert "term_hints" not in saved and not state["candidates"]


def test_platform_normalization_does_not_rewrite_an_edition():
    from casepilot_api.codex_context_build import _requirements

    labels = ["Android。", "windows.", "Linux", "Android 15", "Windows / Linux"]
    review = {"details": [dict(field="platform", text=name, source="goal") for name in labels]}
    assert [d["text"] for d in _requirements(review)["details"]] == [
        "Android",
        "Windows",
        "Linux",
        "Android 15",
        "Windows / Linux",
    ]
    assert [d["text"] for d in review["details"]] == labels


def test_context_design_preserves_all_step_outcomes_and_the_final_result():
    from test_codex_workflow import draft

    from casepilot_api.design_lifecycle import _design

    sample = draft("插话")
    outcomes = ["原播报立即停止。", "开始播放音乐。", "原播报不再恢复。"]
    sample["steps"] = [dict(action="听取播报", expected=text) for text in outcomes]
    points, examples = _design([sample], {}, from_context=True)
    assert points[0]["expected"].splitlines() == outcomes
    assert examples[0]["spec"]["steps"] == sample["steps"]
    assert _design([sample], {})[0][0]["expected"] == outcomes[-1]
    sample["steps"][0]["expected"] = "长" * 2000
    points, _ = _design([sample], {}, from_context=True)
    assert len(points[0]["expected"]) == 2000
    assert points[0]["expected"].endswith(outcomes[-1])


def test_two_workers_cannot_claim_the_last_context_call():
    args = get_session_factory(), uuid4(), uuid4(), uuid4()
    budget = {"context_calls": 15}
    reserve_initial_segment(*args, {"context_calls": 14}, budget=budget)

    def claim(_):
        try:
            claim = reserve_initial_segment(*args, {"context_calls": 1}, budget=budget)
            return claim["used"]["context_calls"]
        except HTTPException as error:
            assert error.status_code == 409 and error.detail == "workbench_budget_exhausted"
            return 0

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert sorted(workers.map(claim, range(2))) == [0, 15]


@pytest.mark.asyncio
async def test_knowledge_is_opt_in_even_for_searchable_gaps(sandbox, monkeypatch):  # noqa: F811
    from casepilot_api import codex_workbench_entry as entry

    _, post, _, _, wid = sandbox
    attach_server(monkeypatch, lambda *_: scenario())
    monkeypatch.setattr(entry, "knowledge_mcp_tool", lambda *_: pytest.fail("not enabled"))
    result = await post(f"/conversations/{wid}/messages", context_req("Android 插话"))
    assert result["action"]["status"] == "waiting" and result["action"]["rounds"] == 1


@pytest.mark.parametrize(
    "depth,priority,turn,status",
    [
        ("quick", "important", 1, "ready"),
        ("quick", "blocking", 1, None),
        ("standard", "important", 12, None),
        ("deep", "important", 13, "ready"),
        ("deep", "optional", 1, "ready"),
        ("deep", "blocking", 14, None),
        ("deep", "blocking", 15, "ready"),
    ],
)
def test_stop_policy(depth, priority, turn, status):
    result = ContextReview(**scenario(priority))
    result.verified_scope = "验证独立的现场提醒"
    result.ground({"goal"})
    assert result.close(depth, turn, set()) == status
    if status:
        assert not result.question and not result.options and not result.query


def test_unidentified_source_cannot_supply_the_only_outcome():
    data = review()
    data["fact_sources"] = ["invented"]
    data["details"][1]["source"] = "MCP"
    result = ContextReview(**data)
    result.ground({"goal"})
    assert result.facts == [] and "提醒" in result.assumptions
    assert result.close("standard", 15, set()) == "limited"
    assert not result.verified_scope and not result.question


@pytest.mark.asyncio
async def test_uncertain_answer_and_superseding_correction(sandbox, monkeypatch):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    calls = []

    def respond(text, _):
        inputs = json.loads(text.split("Input data:\n")[-1])
        calls.append(inputs)
        assert inputs["call_number"] == len(calls)
        assert inputs["depth"] == "deep"
        if len(calls) < 3:
            return scenario()
        assert inputs["answers"][-1]["answer"] == "停止原播报"
        return {**review(), "facts": ["停止原播报"], "fact_sources": ["answer:2"]}

    attach_server(monkeypatch, respond)
    send = path + "/messages"
    first = context_req("Android 语音提醒", context_depth="deep", client_request_id=str(uuid4()))
    first_turn = await post(send, first)
    assert first_turn == await post(send, first)
    assert len(calls) == 1
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["review"]["options"] == ["停止", "继续"]
    assert pack["rounds"] == 1 and pack["depth"] == "deep"
    conflict = await client.post(send, json=context_req("改档", 1, context_depth="quick"))
    assert conflict.status_code == 409
    await post(send, context_req("暂不确定", 1))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["status"] == "blocked" and pack["rounds"] == 2
    assert not pack["review"]["question"]
    assert pack["deferred"] == ["interruption"] and pack["review"]["gaps"]
    await post(send, context_req("停止原播报", 2))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["status"] == "ready" and pack["rounds"] == 3
    assert pack["review"]["fact_sources"] == ["answer:2"]
    assert pack["review"]["facts"] == ["停止原播报"] and "facts" in pack["changed"]


@pytest.mark.asyncio
async def test_unsure_cannot_erase_a_gap_or_supply_its_outcome(sandbox, monkeypatch):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    incorrect = review()
    incorrect["details"][1]["source"] = "answer:1"
    responses = iter([scenario(), incorrect])
    attach_server(monkeypatch, lambda *_: next(responses))
    await post(path + "/messages", context_req("Android 播报中插话"))
    await post(path + "/messages", context_req("暂不确定", 1))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["deferred"] == ["interruption"]
    assert pack["status"] == "blocked" and not pack["review"]["question"]
    assert not pack["review"]["verified_scope"]


@pytest.mark.asyncio
async def test_failed_review_charged_and_restart_resets(sandbox, monkeypatch):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    send = path + "/messages"
    # A malformed response and its single read-only repair each consume a call.
    responses = iter([scenario(), {}, {}, review(), review()])
    attach_server(monkeypatch, lambda *_: next(responses))
    await post(send, context_req("Android 主题提醒"))
    await post(send, context_req("格式失败", 1))
    pack = (await client.get(path)).json()["context"]["context_pack"]
    assert pack["rounds"] == 3 and pack["version"] == 1
    result = await post(send, context_req("原播报停止", 1))
    assert result["action"]["rounds"] == 4
    fresh = await post(send, context_req("新需求", 2, context_restart=True))
    assert fresh["action"]["rounds"] == 1


@pytest.mark.asyncio
async def test_dictation_is_ephemeral_and_space_scoped(sandbox, monkeypatch):  # noqa: F811
    client, _, _, _, wid = sandbox
    cfg = get_settings()
    conv = (await client.get(f"/conversations/{wid}")).json()
    url = f"/spaces/{conv['space_id']}/dictation"
    monkeypatch.setattr(cfg, "qwen_asr_home", "")
    monkeypatch.setattr(cfg, "transcription_url", "")
    audio = {"content": b"synthetic", "headers": {"content-type": "audio/webm;codecs=opus"}}
    assert (await client.post(url, **audio)).status_code == 503
    monkeypatch.setattr(cfg, "transcription_url", "https://example.invalid/transcribe")
    monkeypatch.setattr(cfg, "transcription_model", "test")
    monkeypatch.setattr(cfg, "transcription_token", SecretStr("fixture"))
    assert (await client.post(f"/spaces/{uuid4()}/dictation", **audio)).status_code == 403
    assert (await client.post(url, content=b"bad")).status_code == 415
    assert (await client.post(url, headers=audio["headers"])).status_code == 422
    monkeypatch.setattr("casepilot_api.dictation.MAX_BYTES", 10)
    assert (await client.post(url, **{**audio, "content": b"x" * 11})).status_code == 413

    sent = []

    async def upstream(request):
        sent.append(request)
        assert request.headers["authorization"] == "Bearer fixture"
        assert b"synthetic" in request.content and b"test" in request.content
        return (
            httpx.Response(200, json={"text": "  停止播报  "})
            if len(sent) == 1
            else (httpx.Response(503, text="private error"))
        )

    original = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: original(
            transport=httpx.MockTransport(upstream),
            **kwargs,
        ),
    )
    response = await client.post(url, **audio)
    assert response.json() == {"text": "停止播报"}
    assert response.headers["cache-control"] == "no-store"
    failed = await client.post(url, **audio)
    assert failed.status_code == 502 and "private error" not in failed.text
    after = (await client.get(f"/conversations/{wid}")).json()
    assert after["messages"] == conv["messages"] and not after["context"]["context_pack"]


@pytest.mark.asyncio
async def test_partial_scope_confirmation_keeps_platform_and_excludes_unknowns(
    sandbox,  # noqa: F811
    monkeypatch,
):
    from test_codex_workflow import draft

    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    send = path + "/messages"

    def respond(text, call):
        if "Context builder" in text:
            data = scenario("important")
            data["verified_scope"] = "仅验证录音回放"
            return data
        messages = json.loads(text.split("\n", 1)[1])
        context = next(m["context_pack"] for m in messages if "context_pack" in m)
        assert context["review"]["scope"] == "仅验证录音回放"
        assert "原播报" in context["review"]["exclusions"][0]
        result = call(
            dict(
                tool="stage_case_drafts",
                callId="stage",
                arguments={"cases": [draft("录音回放")], "review_notes": []},
            )
        )
        assert result["status"] == "staged"
        return dict(kind="action", message="完成", effect="prepare", receipt_ids=[])

    attach_server(monkeypatch, respond)
    await post(send, context_req("Android 回放录音不提醒，插话行为未定义", context_depth="quick"))
    state = (await client.get(path)).json()
    pack = state["context"]["context_pack"]
    assert pack["rounds"] == 1 and pack["partial"]
    assert not state["context"]["designs"] and not state["candidates"]
    request = dict(content="按已明确范围设计", context_pack_version=1, workbench_action="generate")
    assert (await client.post(send, json=request)).status_code == 409
    result = await client.post(send, json={**request, "context_confirm_partial": True})
    assert result.json()["action"]["type"] == "test_design"
    state = (await client.get(path)).json()
    assert not state["candidates"]
    assert state["context"]["designs"][0]["points"][0]["platform"] == "Android"


@pytest.mark.asyncio
async def test_ready_correction_is_reassessed_before_design(sandbox, monkeypatch):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    answers = iter([review(), {**review(), "facts": ["不开启提醒"], "fact_sources": ["answer:1"]}])
    attach_server(monkeypatch, lambda *_: next(answers))
    await post(path + "/messages", context_req("开启提醒"))
    await post(path + "/messages", context_req("更正为不开启提醒", 1))
    state = (await client.get(path)).json()
    pack = state["context"]["context_pack"]
    assert pack["rounds"] == 2 and pack["review"]["facts"] == ["不开启提醒"]
    assert not state["context"]["designs"] and not state["candidates"]
