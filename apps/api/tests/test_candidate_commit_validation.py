"""Regression coverage for persisted candidates with oversized evidence excerpts."""

from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from casepilot_api.conversation import candidates as conversation_candidates
from casepilot_api.models import GenerationJob
from casepilot_api.schemas import SourceRefInput, WorkspaceCandidateCommitRequest


@pytest.mark.parametrize("length", [0, 3999, 4000, 4001, 12000])
def test_candidate_excerpt_preview_preserves_reference_and_original(length):
    ref = {
        "source_id": str(uuid4()), "document_id": str(uuid4()), "chunk_id": str(uuid4()),
        "label": "需求", "locator": "第 8 节", "excerpt": ("中🙂" * length)[:length],
    }
    snapshot = {"source_refs": [ref]}
    original = deepcopy(snapshot)
    normalized = conversation_candidates._candidate_source_refs(snapshot)
    assert normalized == [{**ref, "excerpt": ref["excerpt"][:4000]}]
    SourceRefInput.model_validate(normalized[0])
    assert snapshot == original
    if length > 4000:
        # Manual case inputs retain their existing strict validation contract.
        with pytest.raises(ValidationError):
            SourceRefInput.model_validate(ref)


@pytest.mark.parametrize("invalid_last", [False, True])
def test_commit_160_candidates_validates_whole_batch_before_writing(monkeypatch, invalid_last):
    from casepilot_api import candidate_review

    # Disclosure/ownership projection has real-PG coverage. This unit isolates
    # whole-batch snapshot validation with its intentionally minimal fake session.
    monkeypatch.setattr(candidate_review, "generation_reviews", lambda *args: {})
    conversation = SimpleNamespace(id=uuid4(), space_id=uuid4(), collection_id=uuid4(), context={})
    candidates = [
        SimpleNamespace(
            id=uuid4(), generation_job_id=uuid4(), ref=f"TC-{i}", status="candidate", version=1,
            snapshot={
                "title": f"候选 {i}",
                "steps": [{"action": "执行操作", "expected": "符合需求"}],
                "source_refs": [{"label": "需求", "excerpt": "摘" * (5000 if i == 159 else 50)}],
            },
        )
        for i in range(160)
    ]
    if invalid_last:
        candidates[-1].snapshot["steps"] = []
    originals = deepcopy([item.snapshot for item in candidates])
    db = Mock()
    db.scalars.side_effect = [candidates, [], []]
    db.execute.return_value = []
    # No bound operation or remaining candidate for each synthetic source job.
    db.scalar.side_effect = lambda statement: (
        SimpleNamespace(
            space_id=conversation.space_id, collection_id=conversation.collection_id,
            input_payload={},
        )
        if statement.column_descriptions[0].get("entity") is GenerationJob
        else None
    )
    from casepilot_api import workbench_continuation
    monkeypatch.setattr(workbench_continuation, "record_approval", lambda *a, **k: None)
    monkeypatch.setattr(workbench_continuation, "capture_approval_binding", lambda *a, **k: None)
    monkeypatch.setattr(conversation_candidates, "_ensure_conversation", lambda *args: conversation)
    monkeypatch.setattr(conversation_candidates, "_require_idle_conversation", lambda *args: None)
    monkeypatch.setattr(
        conversation_candidates, "ensure_collection", lambda *args: SimpleNamespace()
    )
    create = Mock(
        side_effect=lambda *args, **kwargs: SimpleNamespace(id=uuid4(), current_revision_id=uuid4())
    )
    monkeypatch.setattr(conversation_candidates, "create_test_case_record", create)
    monkeypatch.setattr(conversation_candidates, "case_to_view", lambda db, case: case)
    monkeypatch.setattr(
        conversation_candidates, "TestCaseView", SimpleNamespace(model_validate=lambda case: case)
    )
    request = WorkspaceCandidateCommitRequest(
        candidate_ids=[row.id for row in candidates],
        candidate_versions={row.id: row.version for row in candidates},
    )
    args = (conversation.id, request, SimpleNamespace(id=uuid4()), db)
    if invalid_last:
        with pytest.raises(HTTPException) as caught:
            conversation_candidates.commit_workspace_candidates(*args)
        assert caught.value.status_code == 422
        assert caught.value.detail == "invalid_workspace_candidate"
        create.assert_not_called()
        db.commit.assert_not_called()
        assert all(item.status == "candidate" for item in candidates)
    else:
        result = conversation_candidates.commit_workspace_candidates(*args)
        assert len(result) == create.call_count == 160
        assert len(create.call_args_list[-1].kwargs["payload"].source_refs[0].excerpt) == 4000
        assert len(create.call_args_list[0].kwargs["payload"].source_refs[0].excerpt) == 50
        assert all(item.status == "incorporated" for item in candidates)
        db.commit.assert_called_once()
    assert [item.snapshot for item in candidates] == originals


def test_edit_legacy_candidate_with_long_excerpt(monkeypatch):
    from casepilot_api.schemas import WorkspaceCandidateUpdate

    snapshot = {
        "title": "修改标题", "steps": [{"action": "执行", "expected": "成功"}],
        "source_refs": [{"label": "需求", "locator": "第 8 节", "excerpt": "摘" * 5000}],
    }
    candidate = SimpleNamespace(
        id=uuid4(), conversation_id=uuid4(), status="candidate", version=1,
        ref="TC-1", snapshot={**snapshot, "title": "旧标题"},
    )
    db = Mock()
    conversation = SimpleNamespace(id=candidate.conversation_id, collection_id=uuid4(), context={})
    db.scalar.side_effect = [conversation.id, candidate]
    monkeypatch.setattr(conversation_candidates, "_ensure_conversation", lambda *args: conversation)
    monkeypatch.setattr(conversation_candidates, "_candidate_view", lambda item: item)
    conversation_candidates.update_workspace_candidate(
        candidate.id, WorkspaceCandidateUpdate(base_version=1, snapshot=snapshot),
        SimpleNamespace(id=uuid4()), db,
    )
    assert candidate.version == 2
    assert candidate.snapshot["title"] == "修改标题"
    assert candidate.snapshot["source_refs"] == [
        {"source_id": None, "document_id": None, "chunk_id": None,
         "label": "需求", "locator": "第 8 节", "excerpt": "摘" * 4000},
    ]
    assert len(snapshot["source_refs"][0]["excerpt"]) == 5000
    db.commit.assert_called_once()


def test_commit_payload_supports_large_reviews_and_rejects_oversized_batches():
    ids = [uuid4() for _ in range(2001)]
    for count in (101, 2000):
        request = WorkspaceCandidateCommitRequest(
            candidate_ids=ids[:count], candidate_versions=dict.fromkeys(ids[:count], 1)
        )
        assert len(request.candidate_ids) == count
    with pytest.raises(ValidationError):
        WorkspaceCandidateCommitRequest(candidate_ids=ids, candidate_versions=dict.fromkeys(ids, 1))
