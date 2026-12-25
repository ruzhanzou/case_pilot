"""Agent edits are scoped, turn-local proposals. Only HTTP review can finalize them."""

import pytest
from test_codex_candidate_sync import sandbox  # noqa: F401
from test_codex_context_build import attach_server, context_req, review
from test_codex_workbench_acceptance import REQUIREMENT

from casepilot_api import codex_workbench_entry as entry

pytestmark = pytest.mark.asyncio


def _tool(call, name, key, **args):
    return call({"tool": name, "callId": key, "arguments": args})


def _final(result):
    assert result.get("status") == "staged", result
    return dict(kind="action", message="已准备修订，等待确认", effect="prepare", receipt_ids=[])


async def test_edit_points_requires_current_read_and_user_confirmation(sandbox, monkeypatch):  # noqa: F811
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    first = await client.post(path + "/messages", json={"content": REQUIREMENT})
    assert first.json()["action"]["type"] == "test_design"
    original = (await client.get(path)).json()["context"]["designs"][-1]
    point, sibling = original["points"]
    edit = dict(id=point["id"], risk="P0", expected="30 秒内提醒一次")
    patch = dict(base_version=1, edits=[edit])

    def handler(text, call):
        def update(key, **overrides):
            return _tool(call, "update_test_points", key, **{**patch, **overrides})

        assert update("blind")["error_code"] == "test_points_read_required"
        first = _tool(call, "read_test_points", "one", limit=1)
        assert first["version"] == 1 and first["total"] == 2
        assert first["points"][0]["id"] == point["id"]
        assert update("stale", base_version=2)["error_code"] == "test_brief_version_changed"
        other = {**edit, "id": sibling["id"]}
        assert update("hidden", edits=[other])["error_code"] == "test_points_read_required"
        made_up = {**edit, "expected": "弹出广告"}
        assert update("fake", edits=[made_up])["error_code"] == "user_quote_required"
        staged = update("ok")
        assert update("repeat")["error_code"] == "one_review_proposal_per_turn"
        return _final(staged)

    attach_server(monkeypatch, handler)
    turn = await client.post(
        path + "/messages", json={"content": "测试点一升为 P0，预期改为30 秒内提醒一次"}
    )
    assert turn.json()["action"]["type"] == "test_design", turn.text
    state = (await client.get(path)).json()
    previous, draft = state["context"]["designs"]
    assert previous == original and not state["candidates"]
    assert draft["version"] == 2 and draft["status"] == "draft"
    assert draft["points"][1] == sibling
    assert draft["points"][0]["expected"] == edit["expected"]
    approved = await post(
        f"/workspaces/{wid}/design",
        dict(action="confirm", version=2, collection_id=cid, selected=[point["id"]]),
    )
    (candidate,) = approved["candidates"]
    spec = candidate["snapshot"]
    assert spec["priority"] == edit["risk"]
    assert spec["steps"][0]["action"] == point["trigger"]
    assert spec["steps"][0]["expected"] == edit["expected"]
    ref = spec["source_refs"][-1]
    assert ref["locator"].startswith("conversation_message:") and ref["excerpt"] == edit["expected"]
    assert spec["step_evidence_ids"] == [[ref["locator"].replace("conversation_", "")]]
    assert not (await client.get(f"/collections/{cid}/test-cases")).json()


async def test_edit_context_drafts_new_edition_and_preserves_published(sandbox, monkeypatch):  # noqa: F811
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    workspace = f"/workspaces/{wid}"
    patch = {"context_build_enabled": True, "expected_collection_id": cid}
    assert (await client.patch(workspace, json=patch)).is_success
    attach_server(monkeypatch, lambda text, tools: review())
    await post(path + "/messages", context_req("第一版"))
    scope = {"expected_collection_id": cid, "expected_project_id": None}
    await post(workspace + "/context/1/publish", scope)
    new_fact = "开启语音提醒"
    detail = "振动两次"

    def handler(text, call):
        def update(key, **kwargs):
            return _tool(
                call,
                "update_context",
                key,
                **dict(
                    base_version=1,
                    edits=[
                        dict(section="facts", index=0, text=new_fact),
                        dict(section="details", index=1, text=detail),
                    ],
                )
                | kwargs,
            )

        assert update("blind")["error_code"] == "context_read_required"
        pack = _tool(call, "read_context", "read")
        assert (
            pack["version"] == 1 and pack["published"] and pack["review"]["facts"] == ["开启提醒"]
        )
        assert update("stale", base_version=2)["error_code"] == "context_pack_changed"
        unauthored = dict(section="facts", text="模型虚构规则")
        assert update("fake", edits=[unauthored])["error_code"] == "user_quote_required"
        unchanged = dict(section="facts", index=0, text="开启提醒")
        assert update("same", edits=[unchanged])["error_code"] == "draft_unchanged"
        return _final(update("ok"))

    attach_server(monkeypatch, handler)
    turn = await post(
        path + "/messages", {"content": f"更新 Context，把开启提醒改为{new_fact}，预期{detail}"}
    )
    assert turn["action"]["type"] == "context_pack" and turn["action"]["version"] == 2
    context = (await client.get(path)).json()["context"]
    draft = context["context_pack"]
    assert draft["version"] == 2 and not draft["published"]
    assert [v["version"] for v in context["context_history"]] == [1]
    assert draft["review"]["facts"] == [new_fact]
    assert draft["review"]["fact_sources"] == ["answer:1"]
    assert draft["review"]["details"][1] == dict(field="expected", text=detail, source="answer:1")
    assert draft["review"]["details"][0]["source"] == "goal"
    published = await post(workspace + "/context/2/publish", scope)
    assert published["context"]["context_pack"]["published"]


async def test_failed_turn_cannot_persist_and_other_chats_cannot_read(sandbox, monkeypatch):  # noqa: F811
    client, post, cid, _, wid = sandbox
    path = f"/conversations/{wid}"
    first = await client.post(path + "/messages", json={"content": REQUIREMENT})
    assert first.json()["action"]["type"] == "test_design"
    prepared = []

    def fails_after_stage(text, call):
        if prepared:
            return {}
        row = _tool(call, "read_test_points", "load")
        prepared.append(
            _tool(
                call,
                "update_test_points",
                "edit",
                base_version=row["version"],
                edits=[dict(id=row["points"][0]["id"], risk="P0")],
            )
        )
        return {}

    attach_server(monkeypatch, fails_after_stage)
    await post(path + "/messages", {"content": "本轮将首条测试点改为 P0"})
    assert prepared[0]["status"] == "staged"
    (design,) = (await client.get(path)).json()["context"]["designs"]
    assert design["points"][0]["risk"] == "P1"

    def read_other_chat(text, call):
        assert _tool(call, "read_test_points", "points")["error_code"] == "test_design_required"
        assert _tool(call, "read_context", "context")["error_code"] == "context_disabled"
        return dict(kind="answer", message="没有可读的测试设计", effect="read", receipt_ids=[])

    attach_server(monkeypatch, read_other_chat)
    other = await post("/conversations", {"collection_id": cid})
    await post(f"/conversations/{other['id']}/messages", {"content": "读取测试点和 Context"})


async def test_case_shortcuts_can_read_design_but_cannot_revise_it(sandbox, monkeypatch):  # noqa: F811
    client, post, _, _, wid = sandbox
    path = f"/conversations/{wid}"
    await post(path + "/messages", {"content": REQUIREMENT})
    read = {"read_test_points", "read_context"}
    write = {"update_test_points", "update_context"}
    observed = []

    def inspect(text, call):
        if action != "search":
            observed.append(_tool(call, "read_test_points", "load"))
        return dict(kind="answer", message="查看完毕", effect="read", receipt_ids=[])

    attach_server(monkeypatch, inspect)
    run = entry.run_codex_workbench
    requests = []

    def record(**kwargs):
        requests.append(({tool.name for tool in kwargs["tools"]}, kwargs["instructions"]))
        return run(**kwargs)

    monkeypatch.setattr(entry, "run_codex_workbench", record)
    for action in (None, "generate", "rewrite", "coverage", "search"):
        await post(path + "/messages", {"content": "查看测试计划", "workbench_action": action})
        tools, rules = requests[-1]
        if action == "search":
            assert tools.isdisjoint(read | write)
            continue
        assert read <= tools and observed[-1]["version"] == 1
        assert all(name in rules for name in read)
        assert all(
            name in rules
            for name in (
                "next_cursor",
                "next_documents_cursor",
                "document_id",
                "incomplete",
                "budget_exhausted",
                "this turn",
            )
        )
        if action:
            assert tools.isdisjoint(write)
        else:
            assert write <= tools and all(name in rules for name in write)
            assert "测试计划" in rules and "base_version" in rules
    assert len((await client.get(path)).json()["context"]["designs"]) == 1


async def test_freeform_reuses_only_a_published_pack_read_this_turn(sandbox, monkeypatch):  # noqa: F811
    from test_codex_context_build import draft

    client, post, cid, _, wid = sandbox
    workspace = f"/workspaces/{wid}"
    send = f"/conversations/{wid}/messages"
    patch = {"context_build_enabled": True, "expected_collection_id": cid}
    assert (await client.patch(workspace, json=patch)).is_success
    attach_server(monkeypatch, lambda text, tools: review())
    await post(send, context_req("提醒初始需求"))

    def handler(text, call):
        args = {"cases": [draft("启用后提醒")], "review_notes": []}
        assert _tool(call, "stage_case_drafts", "before", **args)["error_code"] == (
            "context_pack_not_ready"
        )
        pack = _tool(call, "read_context", "ctx")
        staged = _tool(call, "stage_case_drafts", "after", **args)
        if not pack["published"]:
            assert staged["error_code"] == "context_pack_not_ready"
            return dict(kind="answer", message="等待确认", effect="none", receipt_ids=[])
        return _final(staged)

    attach_server(monkeypatch, handler)
    await post(send, {"content": "基于当前需求补充用例"})
    assert not (await client.get(f"/conversations/{wid}")).json()["context"]["designs"]
    scope = {"expected_collection_id": cid, "expected_project_id": None}
    await post(workspace + "/context/1/publish", scope)
    generated = await post(send, {"content": "基于刚确认的需求补充用例"})
    assert generated["action"]["context_pack_version"] == 1
    assert not (await client.get(f"/collections/{cid}/test-cases")).json()


async def test_search_shortcut_resolves_named_collection_before_asset_query(
    sandbox, monkeypatch,  # noqa: F811
):
    client, post, current, other, wid = sandbox
    for cid in (current, other):
        await post(f"/collections/{cid}/test-cases", {
            "title": "Notify the next reader", "case_type": "Functional",
            "steps": [{"action": "Return a book", "expected": "Notification delivered"}],
        })
    observed = []

    def search(text, call):
        result = _tool(call, "query_collections", "lookup", search="Review B")
        observed.append(result.get("collections"))
        if observed[-1]:
            rows = _tool(call, "query_assets", "read", scope="space", search="Notify",
                         collection_ids=[observed[-1][0]["id"]])
            observed.append([row["ref"] for row in rows["cases"]])
        return dict(kind="answer", message="Reviewed", effect="read", receipt_ids=[])

    attach_server(monkeypatch, search)
    turn = await post(f"/conversations/{wid}/messages", {
        "content": "Find Notify in Review B", "workbench_action": "search",
    })
    saved = (await client.get(f"/collections/{other}/test-cases")).json()
    assert observed == [[{"id": other, "name": "Review B"}], ["asset:" + saved[0]["id"]]]
    assert (await client.get(f"/conversations/{wid}")).json()["collection_id"] == current
    assert turn["action"] == {"type": "case_query", "count": 1}
    query = turn["assistant_message"]["metadata"]["case_query"]
    assert [row["ref"] for row in query["matches"]] == observed[1]
    assert len(query["receipt_ids"]) == 1

    def ambiguous(text, call):
        _tool(call, "query_collections", "lookup", search="Review")
        return dict(kind="answer", message="Which collection?", effect="read", receipt_ids=[])

    attach_server(monkeypatch, ambiguous)
    answer = await post(f"/conversations/{wid}/messages", {
        "content": "Find Notify in Review", "workbench_action": "search",
    })
    assert "case_query" not in answer["assistant_message"]["metadata"]


async def test_reference_batch_binds_each_draft_to_its_selected_base(
    sandbox, monkeypatch,  # noqa: F811
):
    client, post, current, other, wid = sandbox
    originals = {}
    for title in ("Reserve", "Renew"):
        originals[title] = await post(f"/collections/{other}/test-cases", {
            "title": title, "module": "Books", "case_type": "Functional",
            "steps": [{"action": title, "expected": "Success"}],
        })

    def generate(text, call):
        found = _tool(call, "query_assets", "read", scope="space", collection_ids=[other])
        refs = {row["snapshot"]["title"]: row["ref"] for row in found["cases"]}
        sources = [{"ref": row["ref"], "version": row["version"]} for row in found["cases"]]
        selected = _tool(call, "select_assets", "select", base_version=0, sources=sources)
        assert selected["status"] == "completed"
        rows = [
            dict(title=title, base_case_ref=refs[title], module="Books", case_type="Functional",
                 priority="P1", tags=[], preconditions=[], test_point=title,
                 steps=[dict(action=title, expected=expected, evidence_ids=["REQ-1"])])
            for title, expected in [("Reserve", "Success"), ("Renew", "Rejected")]
        ]
        invalid = [{**rows[0], "base_case_ref": "asset:unknown"}, rows[1]]
        result = _tool(call, "stage_case_drafts", "invalid", reference=True,
                       cases=invalid, review_notes=[])
        assert result["error_code"] == "invalid_base_case_ref"
        return _final(_tool(call, "stage_case_drafts", "stage", reference=True,
                            cases=rows, review_notes=[]))

    attach_server(monkeypatch, generate)
    turn = await post(f"/conversations/{wid}/messages", {
        "content": "Reuse Reserve with Success, adapt Renew to expect Rejected.",
    })
    assert turn["action"]["type"] == "generation"
    approved = (await client.get(f"/conversations/{wid}")).json()
    assert len(approved["candidates"]) == 2
    for item in approved["candidates"]:
        snapshot = item["snapshot"]
        source = originals[snapshot["title"]]
        assert snapshot["reference_cases"] == [{
            "ref": "asset:" + source["id"], "version": source["current_revision_id"],
            "label": source["title"],
            "action": "reuse" if source["title"] == "Reserve" else "modify",
        }]
    assert not (await client.get(f"/collections/{current}/test-cases")).json()
