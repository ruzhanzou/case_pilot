"""Exercise real snapshot and proposal SQL against an isolated in-memory store."""

from contextlib import nullcontext
from uuid import uuid4

import pytest
from sqlalchemy import MetaData, create_engine, event, insert, select, update
from sqlalchemy.pool import StaticPool
from test_rewrite_preservation import original
from test_rewrite_review import Provider

from casepilot_agent import tasks
from casepilot_agent.store import (
    JobStore,
    candidates,
    case_change_sets,
    test_case_revisions,
    test_cases,
)


@pytest.fixture
def rewrite_worker(monkeypatch):
    # Use portable DDL for UUID and JSON columns. All DML is production SQL.
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    metadata = MetaData()
    for table in (test_cases, test_case_revisions, candidates, case_change_sets):
        for column in table.to_metadata(metadata).columns:
            column.type = column.type.as_generic()
    metadata.create_all(engine)
    space, job_id, change_id = uuid4(), uuid4(), uuid4()
    pairs = [(uuid4(), uuid4()) for _ in range(100)]
    draft = original().model_dump(
        mode="json", exclude={"id", "status", "automated", "test_point_ids"}
    )
    with engine.begin() as db:
        db.execute(
            insert(test_cases),
            [
                dict(id=cid, case_key=f"CP-{i}", current_revision_id=rid, space_id=space)
                for i, (cid, rid) in enumerate(pairs)
            ],
        )
        db.execute(
            insert(test_case_revisions),
            [
                {**draft, "id": rid, "test_case_id": cid, "revision_number": i + 1}
                for i, (cid, rid) in enumerate(pairs)
            ],
        )
        db.execute(insert(case_change_sets).values(id=change_id, status="generating"))
    payload = {
        "instruction": "重新生成所有用例",
        "change_set_id": str(change_id),
        "use_space_knowledge": False,
        "formal_targets": [
            {"case_id": str(cid), "base_revision_id": str(rid)} for cid, rid in reversed(pairs)
        ],
    }
    job = {"id": job_id, "space_id": space, "account_id": uuid4(), "input_payload": payload}
    previews = []

    class OfflineStore(JobStore):
        def __init__(self, *_):
            self.engine = engine

        def execution_guard(self, *_):
            return nullcontext(True)

        def claim_job(self, *args, **kwargs):
            return job

        def get_job(self, *_):
            return {**job, "status": "running"}

        get_job_for_update = get_job

        def is_cancelled(self, *_):
            return False

        def update_job(self, connection, job_id, **values):
            if "status" not in values:
                saved = connection.scalar(select(case_change_sets.c["items"]))
                assert "items" not in values["output_payload"]
                assert len(saved) == values["output_payload"]["generated_count"]
                previews.append(saved)

        def record_stage(self, *args, **kwargs):
            pass

        def publish(self, *_):
            pass

        def fail_job_message(self, *_):
            pass

    monkeypatch.setattr(tasks, "JobStore", OfflineStore)
    monkeypatch.setattr(tasks, "create_provider", lambda *_: Provider())
    yield engine, job, pairs, previews
    engine.dispose()


def test_hundred_rewrites_read_bases_and_insert_proposals_in_batches(rewrite_worker, monkeypatch):
    engine, job, pairs, previews = rewrite_worker
    sql, rendered = [], []

    @event.listens_for(engine, "before_cursor_execute")
    def count_sql(conn, cursor, statement, *args):
        if "test_cases" in statement or "INSERT INTO candidate_revisions" in statement:
            sql.append(statement)

    render = tasks._rewrite_review_payload

    def track(base, *args):
        rendered.append(base.id)
        return render(base, *args)

    monkeypatch.setattr(tasks, "_rewrite_review_payload", track)
    output = tasks.rewrite_test_cases_batch.run(str(job["id"]))
    assert [len(batch) for batch in previews] == list(range(5, 101, 5))
    assert [item["ref"] for item in previews[-1]] == [str(cid) for cid, _ in reversed(pairs)]
    assert all(not item["candidate_revision_id"] for item in previews[-1])
    assert [item["base_snapshot"]["revision_number"] for item in output["items"]] == list(
        range(100, 0, -1)
    )
    with engine.begin() as db:
        actual = {
            str(row.id): (row.test_case_id, row.base_revision_id)
            for row in db.execute(select(candidates))
        }
    assert [actual[item["candidate_revision_id"]] for item in output["items"]] == pairs[::-1]
    assert len(sql) <= 3
    assert len(rendered) == 100


@pytest.mark.parametrize("rejected", [False, True])
def test_changed_base_after_preview_blocks_whole_proposal(rewrite_worker, monkeypatch, rejected):
    engine, job, pairs, _ = rewrite_worker
    job["input_payload"]["formal_targets"] = job["input_payload"]["formal_targets"][:5]
    save = tasks.JobStore.persist_change_set_preview

    def invalidate(self, db, *args):
        save(self, db, *args)
        if rejected:
            db.execute(update(case_change_sets).values(status="rejected"))
        db.execute(
            update(test_cases)
            .where(test_cases.c.id == pairs[-1][0])
            .values(current_revision_id=uuid4())
        )

    monkeypatch.setattr(tasks.JobStore, "persist_change_set_preview", invalidate)
    with pytest.raises(ValueError, match="base_revision_not_found"):
        tasks.rewrite_test_cases_batch.run(str(job["id"]))
    with engine.begin() as db:
        assert db.scalar(select(candidates.c.id)) is None
        assert db.scalar(select(case_change_sets.c.status)) == (
            "rejected" if rejected else "failed"
        )


@pytest.mark.parametrize("invalid", ["wrong_space", "swapped_versions", "duplicate"])
def test_bad_scope_never_reaches_preview_or_proposal(rewrite_worker, invalid):
    engine, job, _, previews = rewrite_worker
    targets = job["input_payload"]["formal_targets"]
    if invalid == "wrong_space":
        job["space_id"] = uuid4()
    elif invalid == "swapped_versions":
        a, b = targets[:2]
        a["base_revision_id"], b["base_revision_id"] = b["base_revision_id"], a["base_revision_id"]
    else:
        targets.append(targets[0])
    with pytest.raises(ValueError, match="base_revision_not_found|duplicate_rewrite_target"):
        tasks.rewrite_test_cases_batch.run(str(job["id"]))
    assert previews == []
    with engine.begin() as db:
        assert db.scalar(select(candidates.c.id)) is None


def test_rejected_preview_cannot_become_a_ready_proposal(rewrite_worker, monkeypatch):
    engine, job, _, _ = rewrite_worker
    job["input_payload"]["formal_targets"] = job["input_payload"]["formal_targets"][:5]
    save = tasks.JobStore.persist_change_set_preview

    def reject(self, db, *args):
        save(self, db, *args)
        db.execute(update(case_change_sets).values(status="rejected"))

    monkeypatch.setattr(tasks.JobStore, "persist_change_set_preview", reject)
    with pytest.raises(ValueError, match="change_set_not_writable"):
        tasks.rewrite_test_cases_batch.run(str(job["id"]))
    with engine.begin() as db:
        assert db.scalar(select(candidates.c.id)) is None
        assert db.scalar(select(case_change_sets.c.status)) == "rejected"
