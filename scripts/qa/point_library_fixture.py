"""Replay the library catalogue through ordinary test planning and draft generation.

Use a disposable local PostgreSQL database, Redis, migrated API, workbench
worker and beat. Export their DATABASE_URL, REDIS_URL, CELERY_BROKER_URL and
CELERY_RESULT_BACKEND, CASEPILOT_AI_MODE=mock, CASEPILOT_AGENT_PROVIDER=mock
and CASEPILOT_WORKBENCH_AGENT_ENABLED=false. Run this as the only agent worker:

    PYTHONPATH=apps/agent/src:apps/api/src .venv/bin/python scripts/qa/point_library_fixture.py

Start an empty collection and ask:
    请为图书馆预约系统生成100条测试用例，覆盖图书检索、馆藏详情、提交预约、候补排队、
    取书安排、取消预约、消息提醒、个人预约、借阅资格、馆员管理 10 个模块。
    每个模块 10 条，先生成100个测试点，确认后再为每个测试点生成一条草稿。

Review 10 features and 100 points, then confirm all points for 100 drafts.
Only model responses are scripted. Planning, source binding, validation, user
confirmation and draft persistence are handled by the regular application.
"""

import os
from time import monotonic, sleep
from urllib.parse import urlsplit

from casepilot_agent.config import AgentSettings
from casepilot_agent.contracts import UsageMetadata
from casepilot_agent.providers.mock import MockProvider
from codex_library_fixture import CASES, MODULES

OBJECT = "图书馆预约系统"
SCENARIOS = {case["title"].split(" ", 1)[1]: case for case in CASES}
default_complete = MockProvider.complete


def analyze(payload):
    slot = payload["source_catalog"][0]["slot"]
    return {
        "test_object": OBJECT,
        "test_object_specified": True,
        "summary": "检查读者检索、预约、取书及馆员处理全流程，每个模块覆盖十个场景。",
        "actors": ["读者", "馆员"],
        "flows": [module for module, _, _ in MODULES],
        "feature_points": [
            {
                "id": f"F{index}",
                "name": module,
                "description": setup,
                "module": module,
                "requirement_refs": [module],
                "source_refs": [{"label": "selection", "locator": slot}],
            }
            for index, (module, setup, _) in enumerate(MODULES, 1)
        ],
    }


def plan(payload):
    features = payload["feature_points"]["feature_points"]
    bindings = {item["feature_id"]: item["id"] for item in payload["primary_bindings"]}
    return {
        "test_points": [
            {
                "id": case["title"].split(" ", 1)[0],
                "title": title,
                "scenario": case["steps"][0]["action"],
                "objective": case["test_point"],
                "category": case["case_type"],
                "priority": case["priority"],
                "priority_reason": "验证读者和馆员的常用业务流程。",
                "primary_binding": bindings[feature["id"]],
            }
            for feature in features
            for title, case in SCENARIOS.items()
            if case["module"] == feature["module"]
        ]
    }


def draft(item):
    case = SCENARIOS[item["point"]["title"]]
    return {
        "slot": item["slot"],
        "title": case["title"],
        "preconditions": case["preconditions"],
        "steps": [
            {"action": step["action"], "expected": step["expected"]}
            for step in case["steps"]
        ],
    }


def library_complete(self, *, stage, payload, result_type, **kwargs):
    start = monotonic()
    prompt = payload.get("prompt", "")
    if stage == "requirement.analyzed" and OBJECT in prompt:
        response = analyze(payload)
    elif stage == "output_quantity.interpreted" and OBJECT in prompt:
        count = len(payload.get("confirmed_test_points") or CASES)
        response = {"case_count": count, "test_point_count": count}
    elif (
        stage == "test_point.generated"
        and payload.get("requirement", {}).get("test_object") == OBJECT
    ):
        response = plan(payload)
    elif (
        stage == "test_case.generated"
        and OBJECT in prompt
        and payload.get("output_contract") == "case_batch_v2"
    ):
        response = {"test_cases": [draft(item) for item in payload["points"]]}
    else:
        return default_complete(
            self, stage=stage, payload=payload, result_type=result_type, **kwargs
        )
    # Simulate model latency so that streaming progress is legible during replay.
    sleep(0.7)
    return result_type.model_validate(response), UsageMetadata(
        model="mock-library", latency_ms=round((monotonic() - start) * 1000)
    )


if __name__ == "__main__":
    if AgentSettings().provider != "mock":
        raise SystemExit("This replay requires the mock provider.")
    for name in (
        "DATABASE_URL",
        "REDIS_URL",
        "CELERY_BROKER_URL",
        "CELERY_RESULT_BACKEND",
    ):
        if urlsplit(os.environ.get(name, "")).hostname not in {
            "127.0.0.1",
            "localhost",
            "::1",
        }:
            raise SystemExit(f"Set {name} to an isolated loopback service.")
    from casepilot_agent.tasks import celery_app

    MockProvider.complete = library_complete
    celery_app.worker_main(
        ["worker", "--pool=solo", "--hostname=library@%h", "--loglevel=INFO"]
    )
