"""Preview must not author new assertions, change source cells or write cases."""

from uuid import uuid4

import pytest
from casepilot_agent import providers
from casepilot_agent.config import get_settings
from fastapi.testclient import TestClient

from casepilot_api.main import app


@pytest.fixture
def preview():
    with TestClient(app) as client:
        registration = client.post("/api/v1/auth/register", json={
            "email": f"excel-{uuid4().hex}@casepilot.test",
            "display_name": "Excel preview", "password": "CasePilot123!",
        })
        space = registration.json()["spaces"][0]["id"]
        yield client, f"/api/v1/spaces/{space}"


def respond(monkeypatch, result):
    class Model:
        def complete(self, *, result_type, **kwargs):
            return result_type.model_validate(result), None

    monkeypatch.setattr(get_settings(), "provider", "openai_compatible")
    monkeypatch.setattr(providers, "create_provider", lambda _: Model())


def test_excel_column_mapping_excludes_ambiguous_or_unknown_columns(preview, monkeypatch):
    client, space = preview
    respond(monkeypatch, {"matches": [
        {"column": 7, "field": "test_procedure"}, {"column": 8, "field": "module"},
        {"column": 8, "field": "title"}, {"column": 99, "field": "validation"},
    ]})
    response = client.post(space + "/case-import/columns", json={"columns": [
        {"column": 7, "header": "怎么做", "samples": ["点登录"]},
        {"column": 8, "header": "内容", "samples": ["账号"]},
    ]})
    assert response.status_code == 200
    assert response.json() == {"matches": [{"column": 7, "field": "test_procedure"}]}


def test_excel_suggestions_only_fill_blanks_and_copy_same_row_evidence(preview, monkeypatch):
    client, space = preview
    before = client.get(space + "/collections").json()
    rows = [
        {"row": 3, "title": "登录", "test_procedure": "点击登录", "description": "应显示首页"},
        {"row": 5, "module": "使用指南", "description": "点击入口，显示帮助页"},
        {"row": 6, "title": "忘记密码", "test_procedure": "点击帮助"},
    ]
    def suggestion(row):
        return {"row": row, "title": "查看帮助", "module": " 账号 / 登录 ",
                "test_procedure": "点击入口", "validation": "显示首页", "setup": "已登录"}

    respond(monkeypatch, {"suggestions": [suggestion(i) for i in [3, 5, 6, 6, 77]]})
    result = client.post(space + "/case-import/suggestions", json={"rows": rows, "modules": []})
    assert result.status_code == 200
    assert result.json() == {"suggestions": [
        {"row": 3, "module": "账号/登录", "validation": "显示首页"},
        {"row": 5, "title": "查看帮助", "test_procedure": "点击入口"},
    ]}
    assert client.get(space + "/collections").json() == before


def test_excel_preview_requires_membership_and_limits_model_input(preview):
    client, space = preview
    payload = {"rows": [{"row": 2, "title": "登录"}], "modules": []}
    path = "/case-import/suggestions"
    assert client.post(f"/api/v1/spaces/{uuid4()}" + path, json=payload).status_code == 403
    assert client.post(space + path, json=payload).status_code == 503
    payload["rows"] *= 2
    assert client.post(space + path, json=payload).status_code == 422
    payload["rows"] = [{"row": i, "title": "登录"} for i in range(2, 43)]
    assert client.post(space + path, json=payload).status_code == 422


def test_unavailable_default_uses_configured_alternative_without_logging_cells(
    preview, monkeypatch, caplog,
):
    import logging

    client, space = preview

    class Unsupported(Exception):
        status_code = 404
        code = "UnsupportedModel"

    class Provider:
        def complete(self, *, model_id, payload, result_type, **kwargs):
            if model_id == "auto":
                logging.getLogger("openai.agents").error(
                    "Error getting response; filtered.input=%s", payload
                )
                raise Unsupported
            if model_id == "backup":
                return result_type(matches=[{"column": 2, "field": "title"}]), None
            raise AssertionError("unconfigured model")

    settings = get_settings()
    monkeypatch.setattr(settings, "provider", "openai_compatible")
    monkeypatch.setattr(settings, "local_model", "backup")
    monkeypatch.setattr(settings, "models", "main,backup")
    monkeypatch.setattr(providers, "create_provider", lambda _: Provider())
    path = space + "/case-import/columns"
    data = {"columns": [{"column": 2, "header": "场景名", "samples": ["private cell"]}]}
    result = client.post(path, json=data)
    assert "private cell" not in caplog.text
    assert result.json() == {"matches": [{"column": 2, "field": "title"}]}
    monkeypatch.setattr(settings, "models", "main")
    assert client.post(path, json=data).status_code == 502
