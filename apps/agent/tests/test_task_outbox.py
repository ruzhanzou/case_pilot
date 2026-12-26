from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

from sqlalchemy import MetaData, create_engine, event, insert, select

from casepilot_agent import tasks


def test_frequent_dispatch_only_reads_pending_rows_and_cleanup_is_separate(monkeypatch):
    engine = create_engine("sqlite://")
    table = tasks.task_outbox.to_metadata(MetaData())
    for column in table.columns:
        column.type = column.type.as_generic()
    table.create(engine)
    now = datetime.now(UTC)
    with engine.begin() as db:
        db.execute(insert(table), [
            {"id": uuid4(), "status": status, "task_id": name, "task_args": [],
             "available_at": now + timedelta(hours=1), "dispatched_at": now - timedelta(days=age)}
            for name, status, age in [
                ("old", "dispatched", 8), ("recent", "dispatched", 6), ("retry", "pending", 8),
            ]
        ])
    monkeypatch.setattr(tasks, "JobStore", lambda *_: SimpleNamespace(connection=engine.begin))
    statements = []
    event.listen(engine, "before_cursor_execute",
                 lambda conn, cursor, sql, *args: statements.append(sql.split()[0]))
    schedule = tasks.celery_app.conf.beat_schedule
    delivery = schedule["dispatch-task-outbox"]
    assert delivery["schedule"] <= 0.5
    assert delivery["options"]["expires"] >= delivery["schedule"]
    assert tasks.dispatch_task_outbox.run()["dispatched"] == 0
    assert statements == ["SELECT"]
    cleanup = schedule["cleanup-task-outbox"]
    assert cleanup["task"] == tasks.cleanup_task_outbox.name
    assert cleanup["schedule"] >= 60
    assert tasks.cleanup_task_outbox.run() == {"cleaned": 1}
    with engine.connect() as db:
        assert set(db.scalars(select(table.c.task_id))) == {"recent", "retry"}
