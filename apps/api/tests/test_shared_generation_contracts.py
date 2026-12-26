"""Exercise the worker with the payload produced by conversation confirmation."""

from casepilot_agent import store
from casepilot_agent.tasks import _generation_request
from sqlalchemy.dialects.postgresql import dialect

from casepilot_api.conversations import render_test_brief_markdown
from casepilot_api.models import Base


def test_api_boundary_brief_drops_only_the_redundant_tree_in_worker_batches():
    points = [
        {"feature_point_ids": ["clock"], "title": f"Sample {index}"} for index in range(6)
    ]
    points[0]["boundary_samples"] = [{
        "obligation_id": "expiry", "position": "at", "value": 7, "unit": "seconds",
        "initial_state": "issued", "assertion": "expired", "assertion_role": "primary",
        "assertion_feature_id": "clock", "axis": "elapsed", "time_origin": "issuance",
    }]
    plan = {
        "feature_points": [{"id": "clock", "module": "Tokens", "name": "Expiry"}],
        "test_points": points,
    }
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
