"""Shared execution state under concurrent writes and batched reads."""

import pytest
from fastapi import HTTPException
from sqlalchemy import event, text, update
from sqlalchemy.exc import OperationalError
from test_multi_user_concurrency import team  # noqa: F401

from casepilot_api import case_management as cm
from casepilot_api.models import ExecutionRecord, ExecutionRun, SpaceMembership
from casepilot_api.schemas import (
    ExecutionRecordReassign,
    ExecutionRecordUpdate,
    ExecutionRunCreate,
    ExecutionRunUpdate,
)
from casepilot_api.schemas import TestCaseBatchCreate as CaseBatch
from casepilot_api.schemas import TestCaseCreate as CaseCreate
from casepilot_api.schemas import TestCaseUpdate as CaseUpdate


def add_cases(db, collection, manager, size):
    cm.create_test_cases_batch(
        collection.id,
        CaseBatch(
            cases=[
                CaseCreate(title=f"Test {i}", steps=[{"action": "Act", "expected": "Pass"}])
                for i in range(size)
            ]
        ),
        manager,
        db,
    )


@pytest.fixture
def execution(team):  # noqa: F811
    factory, (manager, tester), space, collection = team
    with factory() as db:
        db.execute(
            update(SpaceMembership)
            .where(SpaceMembership.account_id == tester.id)
            .values(role="member")
        )
        add_cases(db, collection, manager, 1)
        run = cm.create_execution_run(
            collection.id,
            ExecutionRunCreate(description="First run", assignee_ids=[tester.id]),
            manager,
            db,
        )
        cm.update_execution_record(
            run.records[0].id, ExecutionRecordUpdate(status="passed"), tester, db
        )
    return factory, manager, tester, space, collection, run


@pytest.mark.parametrize("action", ["save", "reassign", "abort"])
def test_closed_run_rejects_writers_with_cached_active_state(execution, action):
    factory, manager, tester, _, _, run = execution
    with factory() as writer:
        cached = writer.get(ExecutionRun, run.id)
        record = writer.get(ExecutionRecord, run.records[0].id)
        with factory() as closer:
            cm.update_execution_run(run.id, ExecutionRunUpdate(status="completed"), manager, closer)

        assert cached.status == "active"
        with pytest.raises(HTTPException) as conflict:
            if action == "save":
                cm.update_execution_record(
                    record.id,
                    ExecutionRecordUpdate(status="not_run", base_updated_at=record.updated_at),
                    tester,
                    writer,
                )
            elif action == "reassign":
                cm.reassign_execution_record(
                    record.id, ExecutionRecordReassign(assignee_id=manager.id), manager, writer
                )
            else:
                cm.update_execution_run(
                    run.id, ExecutionRunUpdate(status="aborted"), manager, writer
                )
        assert conflict.value.status_code == 409
        assert conflict.value.detail == (
            "execution_run_already_closed" if action == "abort" else "execution_run_closed"
        )
    with factory() as db:
        final = cm.get_execution_run(run.id, tester, db)
    assert final.status == "completed"
    assert final.records[0].status == "passed"
    assert final.records[0].assignee_id == tester.id
    assert not final.records[0].can_edit


def test_close_must_wait_for_an_in_flight_save_before_counting_remaining(execution):
    factory, manager, tester, _, _, run = execution
    close = ExecutionRunUpdate(status="completed")
    with factory() as writer:
        # Interleave the two actual transactions just before the save commits.
        @event.listens_for(writer, "before_commit")
        def try_close(_):
            with factory() as closer:
                closer.execute(text("SET LOCAL lock_timeout = '200ms'"))
                with pytest.raises(OperationalError) as blocked:
                    cm.update_execution_run(run.id, close, manager, closer)
                assert blocked.value.orig.sqlstate == "55P03"

        cm.update_execution_record(
            run.records[0].id, ExecutionRecordUpdate(status="not_run"), tester, writer
        )
    with factory() as closer, pytest.raises(HTTPException) as conflict:
        cm.update_execution_run(run.id, close, manager, closer)
    assert conflict.value.detail == "execution_run_incomplete"


def test_closing_response_uses_latest_committed_record(execution):
    factory, manager, tester, _, _, run = execution
    with factory() as closer:
        cached = closer.get(ExecutionRecord, run.records[0].id)
        with factory() as writer:
            saved = cm.update_execution_record(
                cached.id, ExecutionRecordUpdate(status="failed"), tester, writer
            )
        assert cached.status == "passed"
        closed = cm.update_execution_run(
            run.id, ExecutionRunUpdate(status="completed"), manager, closer
        )
        assert closed.records[0].status == saved.status
        assert closed.records[0].updated_at == saved.updated_at


def test_reassignment_rechecks_cached_assignee_and_retains_contributors(execution):
    factory, manager, tester, space, _, run = execution
    with factory() as stale:
        record = stale.get(ExecutionRecord, run.records[0].id)
        with factory() as db:
            cm.reassign_execution_record(
                record.id, ExecutionRecordReassign(assignee_id=manager.id), manager, db
            )
        assert record.assignee_id == tester.id
        with pytest.raises(HTTPException) as denied:
            cm.update_execution_record(
                record.id, ExecutionRecordUpdate(status="failed"), tester, stale
            )
        assert denied.value.detail == "execution_record_assignee_required"

    with factory() as db:
        saved = cm.update_execution_record(
            run.records[0].id, ExecutionRecordUpdate(status="blocked"), manager, db
        )
        cm.update_test_case(
            saved.test_case.id,
            CaseUpdate(
                base_revision_id=saved.test_case.current_revision_id,
                title="New revision",
                steps=[{"action": "New", "expected": "Changed"}],
            ),
            manager,
            db,
        )
    with factory() as db:
        detail = cm.get_execution_run(run.id, tester, db)
        (summary,) = cm.list_space_execution_runs(space.id, tester, db)
    assert not detail.can_manage and not summary.can_manage
    assert detail.assignee_ids == summary.assignee_ids == [tester.id, manager.id]
    assert detail.assignee_names == summary.assignee_names == ["B", "A"]
    assert set(detail.contributor_names) == set(summary.contributor_names) == {"A", "B"}
    assert detail.last_activity_at == summary.last_activity_at == saved.updated_at
    assert summary.total_count == summary.blocked_count == 1
    assert summary.not_run_count == summary.passed_count == 0
    assert detail.records[0].test_case == saved.test_case
    assert detail.records[0].assignee_name == detail.records[0].updated_by_name == "A"
    assert not detail.records[0].can_edit


def measured(factory, handler, *args, **kwargs):
    with factory() as db:
        queries = []
        event.listen(
            db.connection(),
            "before_cursor_execute",
            lambda conn, cursor, sql, *rest: queries.append(sql),
        )
        result = handler(*args, db, **kwargs)
        return result, len(queries)


def test_batched_execution_queries_and_optional_pagination(execution):
    factory, manager, tester, space, collection, first = execution
    _, single_list = measured(factory, cm.list_space_execution_runs, space.id, manager)
    _, single_detail = measured(factory, cm.get_execution_run, first.id, manager)
    with factory() as db:
        for index in range(19):
            if index == 18:
                add_cases(db, collection, manager, 49)
            latest = cm.create_execution_run(
                collection.id,
                ExecutionRunCreate(
                    description=f"Run {index}", assignee_ids=[manager.id, tester.id]
                ),
                manager,
                db,
            )

    runs, many_list = measured(factory, cm.list_space_execution_runs, space.id, manager)
    by_collection, collection_queries = measured(
        factory, cm.list_execution_runs, collection.id, manager
    )
    detail, many_detail = measured(factory, cm.get_execution_run, latest.id, manager)
    assert len(runs) == 20
    assert runs == by_collection
    assert runs[0].id == latest.id and runs[-1].id == first.id
    assert runs[0].total_count == runs[0].not_run_count == len(detail.records) == 50
    assert runs[0].contributor_names == ["A"]
    assert runs[-1].passed_count == 1
    assert set(runs[-1].contributor_names) == {"A", "B"}
    assert many_list == single_list <= 6
    assert collection_queries <= 7
    assert many_detail == single_detail <= 15
    with factory() as db:
        assert cm.list_space_execution_runs(space.id, manager, db, 4, 2) == runs[2:6]
        assert cm.list_execution_runs(collection.id, manager, db, 4, 2) == runs[2:6]
