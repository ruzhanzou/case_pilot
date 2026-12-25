"""End-to-end HTTP contracts for the design gate and current-revision coverage."""

from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from test_codex_candidate_sync import keys, sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req, review
from test_codex_workbench_acceptance import REQUIREMENT

from casepilot_api.database import get_session_factory
from casepilot_api.design_lifecycle import Point, _design, latest_brief, propose
from casepilot_api.models import Conversation

pytestmark = pytest.mark.asyncio


async def test_context_design_distinguishes_login_triggers_after_shared_setup():
    setup = "选择离线测试账号"
    actions = ["输入正确验证码并提交", "输入错误验证码并提交"]
    samples = [
        {
            "module": "登录", "priority": "P1", "case_type": "功能",
            "steps": [
                {"action": setup, "expected": ""},
                {"action": "填写手机号", "expected": "进入验证码页"},
                {"action": action, "expected": result},
            ],
        }
        for action, result in zip(actions, ["进入首页", "提示验证码错误"], strict=True)
    ]
    points, examples = _design(samples, {}, from_context=True)
    assert [p["trigger"].splitlines() for p in points] == [
        [setup, "填写手机号", action] for action in actions
    ]
    assert [e["spec"] for e in examples] == samples
    assert _design(samples, {})[0][0]["trigger"] == setup

    samples[0]["steps"][0]["action"] = "长" * 2000
    trigger = _design(samples, {}, from_context=True)[0][0]["trigger"]
    assert len(trigger) == 2000 and trigger.endswith(actions[0])


async def test_fallback_objective_preserves_action_and_result():
    action = "在取件柜输入过期取件码并点击确认"
    sample = {
        "module": "取件", "priority": "P1", "case_type": "功能",
        "steps": [{"action": action, "expected": "柜门保持关闭"}],
    }
    points, _ = _design([sample], {})
    assert points[0]["objective"] == f"取件 · {action} → 柜门保持关闭"
    points, _ = _design([{**sample, "test_point": "过期凭证不可取件"}], {})
    assert points[0]["objective"] == "过期凭证不可取件"


async def test_rule_bindings_survive_redesign_and_revision_without_merging_distinct_rules(
    sandbox,  # noqa: F811
):
    client, post, cid, _, wid = sandbox
    endpoint = f"/workspaces/{wid}/design"
    review = {"verified_rule_ids": ["R1", "R3"]}

    def stage(rows, plan, redesign=None):
        job = SimpleNamespace(
            id=uuid4(), input_payload={"reference_binding": {}, "context_pack": {"review": review}},
            output_payload={"codex_phase_review": {"test_points": plan}},
        )
        with get_session_factory()() as db:
            conv = db.get(Conversation, UUID(wid))
            propose(db, conv, job, rows, "generate", {"type": "generation", "mode": "generate"},
                    redesign=redesign)
            db.commit()

    def example(title, **links):
        return {"title": title, "module": "支付", "priority": "P1", "case_type": "功能",
                "test_point": "核对退款", "steps": [{"action": title, "expected": "返回结果"}],
                **links}

    stage([example("原路退款", rule_ids=["R1"]), example("退款到余额", rule_ids=["R3"])], {})
    original = (await client.get(endpoint + "s")).json()["designs"][-1]
    assert [row.get("rule_ids") for row in original["points"]] == [["R1"], ["R3"]]
    stage([example("重新原路退款", test_point_ids=["TP-3"])],
          {"TP-3": {"objective": "核对原路退款", "rule_ids": ["R1"]}},
          SimpleNamespace(version=1, point_id="TP-01"))
    updated = (await client.get(endpoint + "s")).json()["designs"][-1]
    assert updated["points"][0] == original["points"][1]
    assert updated["points"][1]["rule_ids"] == ["R1"]

    # Older editors omit the rule field. An explicit forged link must not be persisted.
    points = [{k: p[k] for k in Point.model_fields if k != "rule_ids"} for p in updated["points"]]
    points[1]["risk"] = "P0"
    revise = {"collection_id": cid, "version": 2, "action": "revise", "points": points}
    invalid = {**revise, "points": [points[0], {**points[1], "rule_ids": ["R2"]}]}
    rejected = await client.post(endpoint, json=invalid)
    assert rejected.status_code == 422
    edited = await post(endpoint, revise)
    assert [p["rule_ids"] for p in edited["context"]["designs"][-1]["points"]] == [["R3"], ["R1"]]
    state = await post(endpoint, {
        "collection_id": cid, "version": 3, "action": "confirm", "selected": ["TP-01"],
    })
    assert state["candidates"][0]["snapshot"]["rule_ids"] == ["R1"]


async def test_reordered_phase_examples_preserve_distinct_ids_through_local_redesign(
    sandbox,  # noqa: F811
):
    client, post, cid, _, wid = sandbox
    path = f"/workspaces/{wid}/design"

    def stage(rows, redesign=None):
        plan = {key: {"objective": objective} for key, objective, _ in rows}
        snapshots = [
            {"title": title, "module": "支付", "priority": "P1", "case_type": "功能",
             "steps": [{"action": title, "expected": "返回结果"}], "test_point_ids": [key]}
            for key, _, title in rows
        ]
        job = SimpleNamespace(
            id=uuid4(), input_payload={"reference_binding": {}},
            output_payload={"codex_phase_review": {"test_points": plan}},
        )
        with get_session_factory()() as db:
            conv = db.get(Conversation, UUID(wid))
            propose(db, conv, job, snapshots, "generate", {
                "type": "generation", "mode": "generate",
                "phase_review": {"test_points": plan, "findings": ["核对金额"]},
            }, redesign=redesign)
            db.commit()

    stage([
        ("TP-10", "超时", "支付超时"), ("TP-2", "退款", "退款到余额"),
        ("TP-1", "退款", "原路退款"), ("TP-1", "退款", "再次原路退款"),
    ])
    view = (await client.get(f"/conversations/{wid}")).json()
    points = view["context"]["designs"][0]["points"]
    assert {p["id"]: p["objective"] for p in points} == {
        "TP-1": "退款", "TP-2": "退款", "TP-10": "超时",
    }
    first = await post(path, {
        "action": "confirm", "collection_id": cid, "version": 1, "selected": ["TP-1"],
    })
    assert [(row["snapshot"]["title"], row["snapshot"]["test_point_ids"])
            for row in first["candidates"]] == [("原路退款", ["TP-1"]), ("再次原路退款", ["TP-1"])]
    review = first["messages"][-1]["metadata"]["codex_work"]["phase_review"]
    assert review["test_points"] == {"TP-1": {"objective": "退款"}}

    stage([("TP-1", "超时后重试", "支付重试")],
          redesign=SimpleNamespace(version=1, point_id="TP-10"))
    second = await post(path, {
        "action": "confirm", "collection_id": cid, "version": 2, "selected": ["TP-10"],
    })
    row = second["candidates"][-1]["snapshot"]
    assert row["test_point_ids"] == ["TP-10"] and row["test_point"] == "超时后重试"
    review = second["messages"][-1]["metadata"]["codex_work"]["phase_review"]
    assert review["test_points"] == {"TP-10": {"objective": "超时后重试"}}
    assert review["findings"] == ["核对金额"]


async def test_review_revision_and_formal_lifecycle(sandbox):  # noqa: F811
    client, post, collection, other, wid = sandbox
    path = f"/conversations/{wid}"
    endpoint = f"/workspaces/{wid}/design"
    commit = f"/workspaces/{wid}/candidates/commit"
    turn = await client.post(path + "/messages", json={"content": REQUIREMENT})
    assert turn.json()["action"]["type"] == "test_design", turn.text
    state = (await client.get(path)).json()
    assert not state["candidates"] and not state["context"].get("context_pack")
    design = state["context"]["designs"][-1]
    assert design["version"] == 1 and not design["covered"]
    points = [{k: item[k] for k in Point.model_fields} for item in design["points"]]
    assert len(points) >= 2
    event = state["context"]["codex_flows"][collection]["events"][-1]
    assert event["kind"] == "test_design" and event["count"] == len(points)
    one = points[0]
    confirm = dict(action="confirm", version=1, collection_id=collection, selected=[one["id"]])
    for change in ({"collection_id": other}, {"selected": ["missing"]}, {"selected": []}):
        assert (await client.post(endpoint, json={**confirm, **change})).status_code in (409, 422)
    points = [
        {**one, "objective": "同一条件只提醒一次"},
        {**one, "id": "TP-extra", "objective": "重复提醒拦截"},
    ]
    v2 = await post(
        endpoint, dict(version=1, collection_id=collection, action="revise", points=points)
    )
    assert v2["context"]["designs"][0] == design
    assert v2["context"]["codex_flows"][collection]["events"][-1]["kind"] == "test_design"
    assert not v2["candidates"]
    assert (await client.post(endpoint, json=confirm)).status_code == 409
    approved = await post(endpoint, {**confirm, "version": 2})
    (candidate,) = approved["candidates"]
    assert candidate["snapshot"]["test_point_ids"] == [one["id"]]
    assert candidate["snapshot"]["design_version"] == 2
    assert not (await client.get(f"/collections/{collection}/test-cases")).json()
    edited = await client.patch(
        f"/workspace-candidates/{candidate['id']}",
        json={
            "base_version": 1,
            "snapshot": {"title": "更新后的标题"},
        },
    )
    assert edited.status_code == 200, edited.text
    assert (await client.post(commit, json=keys([candidate]))).status_code == 409
    stale = await client.post(
        commit, json={**keys([candidate]), "expected_collection_id": collection}
    )
    assert stale.status_code == 409 and stale.json()["detail"]["candidate_ids"] == [candidate["id"]]
    target = await client.post(
        commit, json={**keys([edited.json()]), "expected_collection_id": other}
    )
    assert target.status_code == 409 and target.json()["detail"] == "workbench_destination_changed"
    assert not (await client.get(f"/collections/{collection}/test-cases")).json()
    (case,) = await post(commit, {**keys([edited.json()]), "expected_collection_id": collection})
    replay = await client.post(commit, json=keys([edited.json()]))
    assert replay.status_code in (200, 409)
    assert len((await client.get(f"/collections/{collection}/test-cases")).json()) == 1

    async def latest():
        return (await client.get(endpoint + "s")).json()["designs"][-1]

    assert (await latest())["covered"] == 1
    resource = "/test-cases/" + case["id"]
    update = {
        "base_revision_id": case["current_revision_id"],
        "title": "仅改标题",
        "steps": case["steps"],
    }
    renamed = await client.patch(resource, json=update)
    assert renamed.status_code == 200, renamed.text
    assert (await latest())["covered"] == 1
    result = await client.patch(
        resource,
        json={
            "base_revision_id": renamed.json()["current_revision_id"],
            "title": "改步骤",
            "steps": [{"action": "改变输入", "expected": "改变预期"}],
        },
    )
    assert result.status_code == 200, result.text
    assert (await latest())["points"][0]["status"] == "review"
    assert (await client.delete(resource)).status_code == 204
    last = await latest()
    assert last["covered"] == 0 and last["total"] == 2
    assert last["points"][0]["status"] == "invalid"


async def test_context_publication_is_explicit_and_scoped(sandbox, monkeypatch):  # noqa: F811
    client, post, cid, other, wid = sandbox
    attach_server(monkeypatch, lambda text, tools: review())
    path = f"/conversations/{wid}"
    workspace = f"/workspaces/{wid}"
    patch = {"context_build_enabled": True, "expected_collection_id": cid}
    assert (await client.patch(workspace, json=patch)).is_success
    await post(path + "/messages", context_req("第一版"))
    second = await post("/conversations", {"collection_id": cid})
    assert not second["context"]["context_pack"]
    scope = {"expected_collection_id": cid, "expected_project_id": None}
    result = await post(workspace + "/context/1/publish", scope)
    assert result["context"]["context_pack"]["published"]
    second_path = "/conversations/" + second["id"]
    assert not (await client.get(second_path)).json()["context"]["context_pack"]
    url = "/workspaces/" + second["id"]
    assert (await client.patch(url, json=patch)).is_success
    reuse = url + "/context/1/reuse?current_version=0"
    for stale in (dict(scope, expected_collection_id=other), dict(scope, expected_project_id="p")):
        assert (await client.post(reuse, json=stale)).status_code == 409
        assert not (await client.get(second_path)).json()["context"]["context_pack"]
    reused = await post(reuse, scope)
    assert reused["context"]["context_pack"]["goal"] == "第一版"
    assert (await client.post(reuse, json=scope)).status_code == 409
    await post(path + "/messages", context_req("第二版", 1, context_restart=True))
    assert (await client.get(second_path)).json()["context"]["context_pack"]["version"] == 1
    await post(workspace + "/context/2/publish", scope)
    assert (await client.get(second_path)).json()["context"]["context_pack"]["version"] == 1
    history = (await client.get(second_path)).json()["context"]["context_history"]
    assert [r["goal"] for r in history] == ["第二版", "第一版"]
    assert not (await post("/conversations", {"collection_id": other}))["context"][
        "context_history"
    ]


async def _switch(client, wid, version, destination):
    result = await client.patch(f"/workspaces/{wid}/selection", json={
        "base_version": version, "action": "clear", "active_collection_id": destination,
    })
    assert result.is_success, result.text
    return result.json()


async def test_stale_publish_cannot_confirm_another_collections_v1(
    sandbox, monkeypatch,  # noqa: F811
):
    client, post, a, b, wid = sandbox
    attach_server(monkeypatch, lambda *_: review())
    path = f"/conversations/{wid}"
    workspace = f"/workspaces/{wid}"
    patch = {"context_build_enabled": True, "expected_collection_id": a}
    assert (await client.patch(workspace, json=patch)).is_success
    await post(path + "/messages", context_req("会议 A"))
    await _switch(client, wid, 0, b)
    await post(path + "/messages", context_req("会议 B", selection_version=1))
    publish = workspace + "/context/1/publish"
    scope = {"expected_collection_id": b, "expected_project_id": None}
    for stale in (dict(scope, expected_collection_id=a), dict(scope, expected_project_id="p")):
        assert (await client.post(publish, json=stale)).status_code == 409
    assert (await client.post(publish, json={"expected_collection_id": b})).status_code == 422
    state = (await client.get(path)).json()["context"]
    assert state["context_pack"]["goal"] == "会议 B"
    assert not state["context_pack"]["published"] and not state["context_history"]
    assert (await post(publish, scope))["context"]["context_pack"]["published"]


@pytest.mark.parametrize("action", ["confirm", "revise", "redesign", "read"])
async def test_returning_to_a_collection_uses_its_latest_design(
    sandbox, monkeypatch, action,  # noqa: F811
):
    client, post, a, b, wid = sandbox
    send = f"/conversations/{wid}/messages"
    endpoint = f"/workspaces/{wid}/design"
    for selection, destination in enumerate((b, a)):
        result = await client.post(send, json={"content": REQUIREMENT})
        assert result.json()["action"]["type"] == "test_design", result.text
        state = await _switch(client, wid, selection, destination)
    (draft,) = state["context"]["designs"]
    assert draft["version"] == 1 and draft["status"] == "draft"
    if action == "confirm":
        result = await post(endpoint, {
            "action": "confirm", "version": 1, "collection_id": a, "selected": ["TP-01"],
        })
        assert result["candidates"][0]["snapshot"]["design_version"] == 1
    elif action == "revise":
        points = [{k: row[k] for k in Point.model_fields} for row in draft["points"]]
        points[0]["risk"] = "P0"
        result = await post(endpoint, {
            "action": "revise", "version": 1, "collection_id": a, "points": points,
        })
        assert result["context"]["designs"][-1]["version"] == 3
        assert result["messages"][-1]["metadata"]["codex_work"]["version"] == 3
    elif action == "redesign":
        result = await client.post(send, json={
            "content": REQUIREMENT, "workbench_action": "generate",
            "redesign": {"version": 1, "point_id": "TP-01"},
        })
        assert result.is_success, result.text
        assert result.json()["action"].get("version") == 3, result.text
    else:
        observed = []

        def read(text, call):
            observed.append(call({"tool": "read_test_points", "callId": "r", "arguments": {}}))
            return dict(kind="answer", message="已查看", effect="read", receipt_ids=[])

        attach_server(monkeypatch, read)
        await post(send, {"content": "查看最新测试点"})
        assert observed[0].get("version") == 1, observed
    returned = await _switch(client, wid, 2, b)
    (unmodified,) = returned["context"]["designs"]
    assert unmodified["version"] == 2 and unmodified["status"] == "draft"
    assert not returned["candidates"]


async def test_returning_to_an_unbound_project_restores_its_design(
    sandbox, monkeypatch,  # noqa: F811
):
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    monkeypatch.setattr("casepilot_api.conversation_projects.list_projects", lambda *_: [
        {"id": "example", "name": "Example", "aliases": []},
    ])
    for project in ("off", "example"):
        turn = await client.post(path + "/messages", json={
            "content": REQUIREMENT, "internal_project_id": project,
        })
        assert turn.is_success, turn.text
        assert turn.json()["action"]["type"] == "test_design"
    attach_server(monkeypatch, lambda *_: {
        "kind": "answer", "effect": "none", "message": "已查看", "receipt_ids": [],
    })
    await post(path + "/messages", {"content": "继续讨论", "internal_project_id": "off"})
    state = (await client.get(path)).json()
    assert [item["version"] for item in state["context"]["designs"]] == [1]
    result = await post(f"/workspaces/{wid}/design", {
        "action": "confirm", "version": 1, "collection_id": cid, "selected": ["TP-01"],
    })
    assert result["candidates"][0]["snapshot"]["design_version"] == 1


@pytest.mark.parametrize("adopt_first", [False, True])
async def test_adoption_reaches_only_unchanged_descendants(sandbox, adopt_first):  # noqa: F811
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    workspace = f"/workspaces/{wid}"
    await post(path + "/messages", {"content": REQUIREMENT})
    state = (await client.get(path)).json()
    design = state["context"]["designs"][-1]
    points = [{k: row[k] for k in Point.model_fields} for row in design["points"]]
    commit = workspace + "/candidates/commit"
    payload = {**keys(state["candidates"]), "expected_collection_id": cid}
    if adopt_first:
        await post(commit, payload)
    # V2 changes TP-02. V3 inherits both points from V2, but TP-02 must
    # never regain the V1 link just because its ID is unchanged.
    points[1]["objective"] = "已更新目标"
    for version in (1, 2):
        if version == 2:
            points.append({**points[1], "id": "TP-extra", "objective": "新增目标"})
        await post(workspace + "/design", {
            "action": "revise", "version": version, "collection_id": cid, "points": points,
        })
    if not adopt_first:
        await post(commit, payload)
    state = (await client.get(path)).json()
    original, second, third = state["context"]["designs"]
    assert original["covered"] == 2
    source_link = original["points"][0]["formal"][0]
    for row in (second, third):
        retained, changed = row["points"][:2]
        assert row["covered"] == 1 and retained["status"] == "covered"
        assert retained["formal"] == [{**source_link, "brief_version": row["version"]}]
        assert changed["status"] == "missing" and not changed["formal"]
    assert len(state["planning_case_links"]) == 4


async def test_partial_redesign_keeps_unaffected_point(sandbox):  # noqa: F811
    client, _, cid, _, wid = sandbox
    url = f"/conversations/{wid}/messages"
    before = await client.post(url, json={"content": REQUIREMENT})
    assert before.json()["action"]["type"] == "test_design"
    turn = await client.post(
        url,
        json={
            "content": REQUIREMENT,
            "workbench_action": "generate",
            "redesign": {"version": 1, "point_id": "TP-01"},
        },
    )
    assert turn.is_success, turn.text
    state = (await client.get(f"/conversations/{wid}")).json()
    old, new = state["context"]["designs"]
    assert new["version"] == 2 and new["points"][0] == old["points"][1]
    assert not state["candidates"]
    result = await client.post(
        f"/workspaces/{wid}/design",
        json={
            "collection_id": cid,
            "version": 2,
            "action": "confirm",
            "selected": ["TP-02"],
        },
    )
    assert result.status_code == 422


@pytest.mark.parametrize("switch", ["collection", "project"])
async def test_manual_links_use_the_latest_visible_design(
    sandbox, monkeypatch, switch,  # noqa: F811
):
    client, post, a, b, wid = sandbox
    case = await post(f"/collections/{a}/test-cases", {
        "title": "Reminder", "steps": [{"action": "start", "expected": "visible"}],
    })
    path = f"/conversations/{wid}"
    endpoint = f"/workspaces/{wid}/test-point-links"
    monkeypatch.setattr("casepilot_api.conversation_projects.list_projects", lambda *_: [
        {"id": "example", "name": "Example", "aliases": []},
    ])
    first = await client.post(path + "/messages", json={"content": REQUIREMENT})
    assert first.json()["action"]["type"] == "test_design"
    point = (await client.get(path)).json()["context"]["designs"][-1]["points"][0]
    link = {
        "brief_version": 1, "test_point_id": point["id"], "test_case_id": case["id"],
        "revision_id": case["current_revision_id"],
    }
    added = await client.put(endpoint, json=link)
    assert added.is_success and added.json()[0]["brief_version"] == 1
    if switch == "collection":
        await _switch(client, wid, 0, b)
    second = await client.post(path + "/messages", json={
        "content": REQUIREMENT, "internal_project_id": "example" if switch == "project" else "off",
    })
    assert second.json()["action"]["type"] == "test_design"
    assert not (await client.get(path)).json()["planning_case_links"]
    assert (await client.put(endpoint, json={**link, "remove": True})).status_code == 409
    if switch == "collection":
        await _switch(client, wid, 1, a)
    else:
        attach_server(monkeypatch, lambda *_: dict(
            kind="answer", effect="none", message="OK", receipt_ids=[],
        ))
        await post(path + "/messages", {"content": "返回", "internal_project_id": "off"})
    current = (await client.get(path)).json()
    assert current["planning_case_links"] == added.json()
    assert [row["version"] for row in current["context"]["designs"]] == [1]
    assert (await client.put(endpoint, json={**link, "brief_version": 2})).status_code == 409
    assert (await client.put(endpoint, json={**link, "remove": True})).json() == []
    assert (await client.put(endpoint, json=link)).json() == added.json()


async def test_direct_generation_keeps_design_provenance_but_never_adopts(sandbox):  # noqa: F811
    client, _, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    request = {"content": REQUIREMENT, "direct_generation": True, "client_request_id": str(uuid4())}
    response = await client.post(path + "/messages", json=request)
    assert response.is_success, response.text
    action = response.json()["action"]
    assert action["type"] == "generation" and action["status"] == "awaiting_review"
    assert action["requires_human_review"] and action["candidate_count"] >= 2
    state = (await client.get(path)).json()
    assert state["context"]["phase"] == "candidate_review"
    assert [row["id"] for row in state["candidates"]] == action["candidate_ids"]
    design = state["context"]["designs"][-1]
    assert design["status"] == "confirmed" and design["version"] == action["design_version"]
    assert {point["id"] for point in design["points"]} == set(action["point_ids"])
    assert action["direct_generation"] is True
    with get_session_factory()() as db:
        brief = latest_brief(db, db.get(Conversation, UUID(wid)))
        assert brief.design["direct_generation"]
        assert brief.confirmed_by is None and brief.confirmed_at is None
    assert all(
        row["snapshot"]["design_version"] == design["version"] for row in state["candidates"]
    )
    assert (await client.get(f"/collections/{cid}/test-cases")).json() == []
    assert (await client.post(path + "/messages", json=request)).json() == response.json()
    changed = await client.post(path + "/messages", json={**request, "direct_generation": False})
    assert changed.status_code == 409
    assert (await client.get(path)).json()["candidates"] == state["candidates"]
