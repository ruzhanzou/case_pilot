"""Exercise the worker with the payload produced by conversation confirmation."""

from uuid import UUID

import pytest
from casepilot_agent import store
from casepilot_agent.tasks import _generation_request
from httpx import ASGITransport, AsyncClient
from sqlalchemy.dialects.postgresql import dialect

from casepilot_api.conversations import render_test_brief_markdown
from casepilot_api.database import get_session_factory
from casepilot_api.main import app
from casepilot_api.models import Base, GenerationJob, WorkspaceTestBrief


def boundary_plan():
    points = [
        {"id": f"p{i}", "feature_point_ids": ["clock"], "title": f"Sample {i}"} for i in range(6)
    ]
    points[0]["boundary_samples"] = [{
        "obligation_id": "expiry", "position": "at", "value": 7, "unit": "seconds",
        "initial_state": "issued", "assertion": "expired", "assertion_role": "primary",
        "assertion_feature_id": "clock", "axis": "elapsed", "time_origin": "issuance",
        "assertion_source_ref": {"label": "Spec", "excerpt": "Expired after seven seconds"},
    }]
    return {
        "feature_points": [{"id": "clock", "module": "Tokens", "name": "Expiry"}],
        "test_points": points,
    }


def test_api_boundary_brief_drops_only_the_redundant_tree_in_worker_batches():
    plan = boundary_plan()
    brief = {"planning": plan, "constraints": ["Reset the clock for every case"]}
    markdown = render_test_brief_markdown(3, brief)
    assert "at = 7.0 seconds" in markdown
    payload = {
        "prompt": "Test expiry", "conversation_id": "session", "persist_cases": False,
        "output_contract": "case_batch_v2", "confirmed_plan": plan,
        "confirmed_test_brief": brief, "confirmed_test_brief_version": 3,
        "markdown_content": markdown,
    }
    request = _generation_request(payload)
    assert request.markdown_content == markdown
    assert request.batch_brief and "Reset the clock" in request.batch_brief
    assert "Sample 5" not in request.batch_brief
    assert request.confirmed_plan["test_points"][0]["boundary_samples"][0]["value"] == 7
    # The optimization must never discard text supplied by a user.
    edited = markdown + "\nExtra user constraint"
    custom = _generation_request({**payload, "markdown_content": edited})
    assert custom.batch_brief is None
    assert custom.markdown_content == edited


def test_worker_column_types_match_the_migration_owner():
    # Worker tables intentionally project a subset. Ignore VARCHAR length, but
    # distinguish INTEGER from BIGINT and floats from string bind parameters.
    postgres = dialect()
    mismatches = {}
    for name, table in store.metadata.tables.items():
        source = Base.metadata.tables[name]
        for column in table.c:
            expected = source.c[column.name].type.compile(dialect=postgres).split("(")[0]
            actual = column.type.compile(dialect=postgres).split("(")[0]
            if actual != expected:
                mismatches[f"{name}.{column.name}"] = (expected, actual)
    assert not mismatches


def test_existing_indexed_excel_rows_split_only_matching_numbered_steps():
    from casepilot_api.codex_evidence import _excel_case

    row = {
        "title": "Signature", "priority": "P1", "case_type": "functional", "preconditions": [],
        "steps": [{"action": "1. Open\n2. Sign", "expected": "1. Pending\n2. Signed"}],
    }
    assert _excel_case(row)["steps"] == [
        {"action": "Open", "expected": "Pending"}, {"action": "Sign", "expected": "Signed"},
    ]
    assert row["steps"][0]["action"].startswith("1.")
    row["steps"][0]["expected"] = "Signed"
    assert len(_excel_case(row)["steps"]) == 1


def test_excel_reuse_keeps_measurements_versions_and_signs_intact():
    from casepilot_api.codex_evidence import _excel_case

    row = {
        "title": "Voltage", "priority": "P1", "case_type": "functional",
        "preconditions": ["1.2.3 firmware", "-10 °C"],
        "steps": [{"action": "1. Set low\n2. Set high", "expected": "1.5 V\n2.5 V"}],
    }
    case = _excel_case(row)
    assert case["steps"] == row["steps"]
    assert case["preconditions"] == row["preconditions"]
    row["steps"] = [{"action": "1.打开", "expected": "1. 1.5 V"},
                    {"action": "2) 关闭", "expected": "-0.5 V"}]
    assert _excel_case(row)["steps"] == [
        {"action": "打开", "expected": "1.5 V"}, {"action": "关闭", "expected": "-0.5 V"},
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("source", ["canonical", "edited", "legacy"])
async def test_confirmation_preserves_markdown_for_download_and_worker_batches(source):
    from test_workbench_bridge_integration import setup

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        _, _, workspace = await setup(client)
        content = {"test_object": "Tokens", "planning": boundary_plan()}
        markdown = render_test_brief_markdown(1, content)
        if source == "edited":
            markdown += "\nExtra user constraint\n"
        elif source == "legacy":
            # Older releases rendered boundary samples outside the indented tree.
            markdown = markdown.replace("    ### Proposed", "\n### Proposed").replace(
                "    - expiry:", "- expiry:"
            )
            assert "\n### Proposed boundary samples" in markdown
        with get_session_factory()() as db:
            db.add(WorkspaceTestBrief(
                conversation_id=UUID(workspace["id"]), version=1, status="draft",
                content=content, markdown_content=markdown,
            ))
            db.commit()
        url = f"/api/v1/workspaces/{workspace['id']}/test-briefs"
        response = await client.post(f"{url}/confirm", json={"version": 1})
        assert response.status_code == 202, response.text
        assert (await client.get(f"{url}/1/download")).text == markdown
        with get_session_factory()() as db:
            job = db.get(GenerationJob, UUID(response.json()["action"]["job_id"]))
            request = _generation_request(job.input_payload)
            assert request.markdown_content == markdown
            if source == "canonical":
                assert request.batch_brief and "Sample 5" not in request.batch_brief
            else:
                assert request.batch_brief is None
