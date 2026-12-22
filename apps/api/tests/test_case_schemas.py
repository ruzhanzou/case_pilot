import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from casepilot_api.case_management import (
    collection_lifecycle_status,
    validate_execution_record_update,
)
from casepilot_api.schemas import (
    AutomationCaseUpload,
    CandidateCreate,
    CaseCollectionUpdate,
    ExecutionRecordUpdate,
    ExecutionRunCreate,
    ExecutionRunUpdate,
    ExecutionStatus,
    GenerationStartRequest,
    PlaylistExecutionRunCreate,
    PlaylistWrite,
    WorkspaceCandidateUpdate,
    WorkspaceStateUpdate,
)
from casepilot_api.schemas import (
    TestCaseBatchCreate as BatchCreateSchema,
)
from casepilot_api.schemas import (
    TestCaseCreate as CaseCreateSchema,
)
from casepilot_api.schemas import (
    TestCaseUpdate as CaseUpdateSchema,
)


def test_collection_fields_normalize_text_and_bound_keys_and_values() -> None:
    assert CaseCollectionUpdate().custom_fields is None
    fields = {"ticket": " 0007 ", "blank": "\t　"}
    assert CaseCollectionUpdate(custom_fields=fields).custom_fields == {"ticket": "0007"}
    for invalid in [
        {"invalid key": "x"},
        {"ticket": "a\x00b"},
        {"ticket": "a" * 201},
        {"ticket": 7},
        {f"key_{i}": "text" for i in range(17)},
    ]:
        with pytest.raises(ValidationError):
            CaseCollectionUpdate.model_validate({"custom_fields": invalid})


def test_collection_text_nodes_round_trip() -> None:
    notes = [
        {"id": "note-one", "parent_id": "module-Selective%20Logging%2FODP",
         "text": "Location", "module": "Selective Logging/ODP"},
        {"id": "note-two", "parent_id": "note-one", "text": "Child",
         "module": "Selective Logging/ODP"},
    ]
    payload = CaseCollectionUpdate.model_validate({"mind_map_notes": notes})
    assert payload.model_dump()["mind_map_notes"] == notes
    assert CaseCollectionUpdate.model_validate({"name": "Rename"}).mind_map_notes is None
    assert CaseCollectionUpdate.model_validate({"mind_map_notes": []}).mind_map_notes == []


@pytest.mark.parametrize("notes", [
    [{"id": "note-one", "parent_id": "note-one", "text": "Cycle"}],
    [{"id": "note-one", "parent_id": "note-missing", "text": "Orphan"}],
    [{"id": "note-one", "parent_id": "collection-root", "text": " "}],
    [{"id": "note-one", "parent_id": "collection-root", "text": "Duplicate"}] * 2,
])
def test_collection_rejects_invalid_text_nodes(notes: list[dict]) -> None:
    with pytest.raises(ValidationError):
        CaseCollectionUpdate.model_validate({"mind_map_notes": notes})


def test_automation_case_upload_accepts_multiple_bindings_and_requires_timestamps() -> None:
    first = {
        "creator": " 张三 ",
        "git": "https://example.com/qa.git",
        "branch": "main",
        "commit": "a" * 40,
        "case_name": "tests/login.py::test_valid_login",
        "create_time": "2026-09-10T09:00:00+08:00",
        "update_time": "2026-09-17T10:00:00+08:00",
    }
    second = {**first, "case_name": "tests/login.py::test_invalid_login"}
    upload = AutomationCaseUpload.model_validate([first, second])
    assert len(upload.root) == 2
    assert upload.root[0].creator == "张三"
    assert len(AutomationCaseUpload.model_validate([]).root) == 0

    with pytest.raises(ValidationError):
        AutomationCaseUpload.model_validate([{**first, "update_time": "2026-09-01T09:00:00+08:00"}])
    with pytest.raises(ValidationError):
        AutomationCaseUpload.model_validate([{**first, "create_time": "2026-09-10T09:00:00"}])


def test_automation_case_upload_is_exposed_in_openapi() -> None:
    from casepilot_api.main import app

    path = app.openapi()["paths"]["/api/v1/test-cases/{case_id}/automation-cases/upload"]
    assert "post" in path
    assert path["post"]["requestBody"]["content"]["application/json"]["schema"]["$ref"] == (
        "#/components/schemas/AutomationCaseUpload"
    )


def valid_case_payload() -> dict:
    return {
        "case_key": "AUTH-001",
        "title": "使用正确邮箱与密码登录成功",
        "module": "账号与认证",
        "priority": "P0",
        "case_type": "功能",
        "tags": ["登录", "账号"],
        "preconditions": ["账号已注册"],
        "steps": [
            {
                "id": "submit-login",
                "action": "提交正确账号与密码",
                "expected": "登录成功并进入工作台",
            }
        ],
        "source": "验收基线",
    }


def test_structured_case_requires_at_least_one_complete_step() -> None:
    payload = valid_case_payload()
    payload["steps"] = []

    with pytest.raises(ValidationError):
        CaseCreateSchema.model_validate(payload)


def test_import_fields_preserve_original_text_with_bounded_keys_and_values() -> None:
    payload = valid_case_payload()
    assert CaseCreateSchema.model_validate(payload).import_fields == {}
    fields = {"automation_info": "  [1, 2]\n", "title": "  示例  ", "ticket": "0003"}
    imported = CaseCreateSchema.model_validate({**payload, "import_fields": fields})
    assert imported.import_fields == fields
    for invalid in [
        {"": "empty key"},
        {"title": "a\x00b"},
        {"title": "a" * 32768},
        {"ticket": {"id": 7}},
        {f"key_{i}": "text" for i in range(17)},
    ]:
        with pytest.raises(ValidationError):
            CaseCreateSchema.model_validate({**payload, "import_fields": invalid})


def test_execution_status_is_scoped_to_execution_records() -> None:
    assert {item.value for item in ExecutionStatus} == {
        "not_run",
        "passed",
        "failed",
        "skipped",
        "blocked",
    }


def test_execution_record_accepts_step_completion_and_actual_result() -> None:
    record = ExecutionRecordUpdate.model_validate(
        {
            "status": "passed",
            "completed_step_ids": ["submit-login"],
            "actual_result": "登录成功",
            "defect_ref": "",
            "base_updated_at": "2026-07-27T10:00:00+08:00",
        }
    )

    assert record.status is ExecutionStatus.PASSED
    assert record.completed_step_ids == ["submit-login"]
    assert record.base_updated_at is not None


def test_execution_run_requires_task_description() -> None:
    with pytest.raises(ValidationError):
        ExecutionRunCreate.model_validate({"description": "", "assignee_ids": []})
    assignee_id = "00000000-0000-0000-0000-000000000002"
    assert (
        ExecutionRunCreate.model_validate(
            {
                "description": "Audio 回归测试",
                "assignee_ids": [assignee_id],
            }
        ).description
        == "Audio 回归测试"
    )


def test_playlist_requires_cases_and_playlist_run_requires_playlist() -> None:
    case_id = "00000000-0000-0000-0000-000000000010"
    collection_id = "00000000-0000-0000-0000-000000000030"
    assignee_id = "00000000-0000-0000-0000-000000000002"
    playlist_id = "00000000-0000-0000-0000-000000000020"
    playlist = PlaylistWrite.model_validate(
        {
            "name": "登录回归",
            "case_ids": [case_id],
            "source_collection_ids": [collection_id],
        }
    )
    assert str(playlist.case_ids[0]) == case_id
    with pytest.raises(ValidationError):
        PlaylistWrite.model_validate({"name": "空清单", "case_ids": []})
    run = PlaylistExecutionRunCreate.model_validate(
        {
            "playlist_id": playlist_id,
            "description": "验证登录回归",
            "assignee_ids": [assignee_id],
        }
    )
    assert str(run.playlist_id) == playlist_id


def test_execution_run_can_only_close_as_completed_or_aborted() -> None:
    update = ExecutionRunUpdate.model_validate({"status": "completed"})
    assert update.status == "completed"
    assert update.allow_incomplete is False
    assert (
        ExecutionRunUpdate.model_validate(
            {"status": "completed", "allow_incomplete": True}
        ).allow_incomplete
        is True
    )
    with pytest.raises(ValidationError):
        ExecutionRunUpdate.model_validate({"status": "active"})


def test_batch_case_create_requires_at_least_one_case() -> None:
    with pytest.raises(ValidationError):
        BatchCreateSchema.model_validate({"cases": []})
    assert len(
        BatchCreateSchema.model_validate({"cases": [valid_case_payload()]}).cases
    ) == 1


@pytest.mark.parametrize("count", [100, 101, 147, 1000])
def test_batch_case_create_accepts_large_imports(count: int) -> None:
    cases = [{**valid_case_payload(), "case_key": f"IMPORT-{i}"} for i in range(count)]
    assert len(BatchCreateSchema.model_validate({"cases": cases}).cases) == count


def test_batch_case_create_rejects_more_than_1000_cases() -> None:
    with pytest.raises(ValidationError):
        BatchCreateSchema.model_validate({"cases": [valid_case_payload()] * 1001})


def test_case_update_can_preserve_structured_source_refs() -> None:
    payload = valid_case_payload()
    payload.pop("case_key")
    payload["base_revision_id"] = "00000000-0000-0000-0000-000000000001"
    payload["source_refs"] = [
        {
            "document_id": "00000000-0000-0000-0000-000000000002",
            "label": "登录需求 V2",
            "locator": "第 3 节",
            "excerpt": "登录成功后进入工作台",
        }
    ]

    update = CaseUpdateSchema.model_validate(payload)

    assert update.source_refs is not None
    assert update.source_refs[0].locator == "第 3 节"


def test_workspace_candidate_update_requires_version_and_content() -> None:
    update = WorkspaceCandidateUpdate.model_validate(
        {"base_version": 2, "included": False}
    )
    assert update.base_version == 2

    with pytest.raises(ValidationError):
        WorkspaceCandidateUpdate.model_validate({"included": True})
    with pytest.raises(ValidationError):
        WorkspaceCandidateUpdate.model_validate({"base_version": 2})


def test_generation_requests_accept_configured_model_names() -> None:
    collection_id = "00000000-0000-0000-0000-000000000001"
    request = GenerationStartRequest.model_validate(
        {
            "prompt": "生成支付测试用例",
            "collection_id": collection_id,
            "model_id": "deepseek-v4-pro",
        }
    )
    candidate = CandidateCreate.model_validate(
        {
            "base_revision_id": collection_id,
            "instruction": "补充边界场景",
            "model_id": "glm-5.2",
        }
    )

    assert request.model_id == "deepseek-v4-pro"
    assert candidate.model_id == "glm-5.2"


def test_generation_requests_reject_unsafe_model_names() -> None:
    with pytest.raises(ValidationError):
        GenerationStartRequest.model_validate(
            {
                "prompt": "生成支付测试用例",
                "collection_id": "00000000-0000-0000-0000-000000000001",
                "model_id": "../unexpected-model",
            }
        )


def test_workspace_state_accepts_safe_model_names() -> None:
    state = WorkspaceStateUpdate.model_validate(
        {"model_id": "doubao-seed-2.0-lite"}
    )

    assert state.model_id == "doubao-seed-2.0-lite"
    with pytest.raises(ValidationError):
        WorkspaceStateUpdate.model_validate({"model_id": "../unexpected-model"})


@pytest.mark.parametrize("status", ["not_run", "passed", "failed", "skipped", "blocked"])
@pytest.mark.parametrize("notes", ["", "  ", "Observed a different result"])
def test_execution_status_allows_optional_notes(status: str, notes: str) -> None:
    payload = ExecutionRecordUpdate.model_validate(
        {
            "status": status,
            "completed_step_ids": [],
            "actual_result": notes,
            "defect_ref": "",
        }
    )
    validate_execution_record_update(payload, {"submit-login"})


def test_execution_status_rejects_unknown_steps() -> None:
    payload = ExecutionRecordUpdate.model_validate(
        {"status": "failed", "completed_step_ids": ["unknown"], "actual_result": ""}
    )
    with pytest.raises(HTTPException) as caught:
        validate_execution_record_update(payload, {"submit-login"})
    assert caught.value.detail == "invalid_execution_step"


def test_passed_execution_allows_optional_step_tracking() -> None:
    payload = ExecutionRecordUpdate.model_validate(
        {
            "status": "passed",
            "completed_step_ids": ["first"],
            "actual_result": "",
            "defect_ref": "",
        }
    )
    validate_execution_record_update(payload, {"first", "second"})


@pytest.mark.parametrize(
    ("context", "case_count", "expected"),
    [
        (None, 0, "empty"),
        ({"phase": "idle"}, 3, "maintenance"),
        ({"phase": "brief_drafting"}, 3, "brief_drafting"),
        ({"phase": "brief_review"}, 3, "brief_review"),
        ({"phase": "generating"}, 3, "generating"),
        ({"phase": "candidate_review"}, 3, "candidate_review"),
        ({"phase": "maintenance"}, 0, "empty"),
    ],
)
def test_collection_lifecycle_status(
    context: dict | None,
    case_count: int,
    expected: str,
) -> None:
    assert collection_lifecycle_status(context, case_count) == expected
