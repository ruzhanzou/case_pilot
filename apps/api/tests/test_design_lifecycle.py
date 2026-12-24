"""End-to-end HTTP contracts for the design gate and current-revision coverage."""

import pytest
from test_codex_candidate_sync import keys, sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req, review
from test_codex_workbench_acceptance import REQUIREMENT

from casepilot_api.design_lifecycle import Point, _design

pytestmark = pytest.mark.asyncio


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
    result = await post(workspace + "/context/1/publish", {})
    assert result["context"]["context_pack"]["published"]
    second_path = "/conversations/" + second["id"]
    assert not (await client.get(second_path)).json()["context"]["context_pack"]
    url = "/workspaces/" + second["id"]
    assert (await client.patch(url, json=patch)).is_success
    reused = await post(url + "/context/1/reuse?current_version=0", {})
    assert reused["context"]["context_pack"]["goal"] == "第一版"
    assert (await client.post(url + "/context/1/reuse?current_version=0")).status_code == 409
    await post(path + "/messages", context_req("第二版", 1, context_restart=True))
    assert (await client.get(second_path)).json()["context"]["context_pack"]["version"] == 1
    await post(workspace + "/context/2/publish", {})
    assert (await client.get(second_path)).json()["context"]["context_pack"]["version"] == 1
    history = (await client.get(second_path)).json()["context"]["context_history"]
    assert [r["goal"] for r in history] == ["第二版", "第一版"]
    assert not (await post("/conversations", {"collection_id": other}))["context"][
        "context_history"
    ]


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
