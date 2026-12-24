import json
import re
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from datetime import UTC, datetime
from functools import lru_cache
from hashlib import sha256
from typing import Any
from uuid import UUID, uuid4

from pgvector.sqlalchemy import HALFVEC
from redis import Redis
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    case,
    create_engine,
    delete,
    func,
    insert,
    literal,
    or_,
    select,
    tuple_,
    union_all,
    update,
)
from sqlalchemy.dialects.postgresql import ENUM, JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.engine import Connection

from casepilot_agent.planning_boundary import point_boundary_markdown

metadata = MetaData()

_execution_connection: ContextVar[Connection | None] = ContextVar(
    "job_execution_connection", default=None
)


def generation_failure_message(error_code: str, output_payload: dict[str, Any]) -> str:
    friendly_message = {
        "WorkerInterrupted": "执行进程意外中断，已保留任务与已有结果，请重试当前任务。",
        "ProviderResponseError": "模型返回内容暂时无法解析，请稍后重试或更换模型。",
        "ModelBehaviorError": "模型输出格式仍不符合要求，本次处理已停止。可重试或更换模型。",
        "StageContractError": "模型输出未通过用例或来源核对校验，本次处理已停止" \
            "。请检查测试说明后重试。",
        "APITimeoutError": "模型响应超时，本次处理已停止。可稍后重试或更换模型。",
        "TimeoutError": "模型响应超时，请稍后重试。",
        "ConnectionError": "网络连接中断，请检查网络后重试。",
        "APIConnectionError": "模型服务连接中断，本次处理已停止。可稍后重试。",
        "GenerationQualityError": "候选用例未通过质量校验，请补充需求后重试。",
    }.get(error_code, "处理暂时未完成，请稍后重试。")
    ready = int(output_payload.get("generated_count") or 0)
    if ready:
        friendly_message += f"已核对的 {ready} 条预览已保留；重试同一任务可复用已完成阶段。"
    if error_code != "GenerationQualityError":
        return friendly_message
    quality = dict(output_payload.get("quality") or {})
    reasons = [
        str(issue.get("message", "")).strip()
        for issue in quality.get("issues", [])
        if issue.get("severity") == "error" and issue.get("message")
    ]
    if not reasons:
        return friendly_message
    return (
        "候选用例未通过质量校验："
        + "；".join(list(dict.fromkeys(reasons))[:3])
        + "。请根据以上问题调整测试说明后重试。"
    )


callback_deliveries = Table(
    "callback_deliveries",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("event_id", PGUUID(as_uuid=True), nullable=False),
    Column("event_type", String(40), nullable=False),
    Column("aggregate_id", String(64), nullable=False),
    Column("callback_url", Text, nullable=False),
    Column("payload", JSONB, nullable=False),
    Column("status", String(24), nullable=False),
    Column("attempts", Integer, nullable=False),
    Column("next_attempt_at", DateTime(timezone=True), nullable=False),
    Column("last_error", Text),
    Column("delivered_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True), nullable=False),
)


@lru_cache
def _get_engine(database_url: str):
    return create_engine(database_url, pool_pre_ping=True, pool_recycle=300)


@lru_cache
def _get_redis(redis_url: str) -> Redis:
    return Redis.from_url(
        redis_url,
        decode_responses=True,
        socket_connect_timeout=2,
        socket_timeout=5,
    )


generation_status = ENUM(
    "queued",
    "running",
    "awaiting_input",
    "completed",
    "failed",
    "cancelled",
    name="generation_status",
    create_type=False,
)

BRIEF_SECTIONS = (
    ("测试范围", "scope"),
    ("角色", "roles"),
    ("核心流程", "core_flows"),
    ("业务规则", "business_rules"),
    ("约束", "constraints"),
    ("风险", "risks"),
    ("覆盖维度", "coverage_dimensions"),
    ("假设", "assumptions"),
)


def lexical_search_terms(search_query: str) -> list[str]:
    """Return stable, meaningful terms for multilingual substring ranking."""
    terms: list[str] = []
    for token in search_query.split():
        normalized = token.strip().lower()
        if (
            normalized
            and normalized not in terms
            and re.search(r"[a-z0-9\u3400-\u9fff]", normalized)
            and (len(normalized) > 1 or normalized.isdigit())
        ):
            terms.append(normalized)
    return terms[:32]


def render_test_brief_markdown(version: int, content: dict[str, Any]) -> str:
    lines = [
        f"# 结构化测试说明 V{version}",
        "",
        "## 测试对象",
        "",
        str(content.get("test_object") or "待澄清"),
        "",
        "## 测试目标",
        "",
        str(content.get("test_objective") or "未提供"),
    ]
    for title, key in BRIEF_SECTIONS:
        lines.extend(["", f"## {title}", ""])
        values = content.get(key) or []
        lines.extend(f"- {value}" for value in values)
        if not values:
            lines.append("未提供")
    lines.extend(["", "## 测试对象澄清", ""])
    questions = content.get("open_questions") or []
    if not questions:
        lines.append("测试对象已明确，无需澄清。")
    for item in questions:
        lines.append(f"- **待澄清**：{item.get('question', '')}")
        if item.get("impact"):
            lines.append(f"  - 影响：{item['impact']}")
    planning = content.get("planning") or {}
    reuse = planning.get("reuse") or {}
    if reuse:
        labels = {
            "fresh": "全新生成",
            "regression": "回归补充",
            "change": "按变更生成",
            "new": "新增",
            "reuse": "复用",
            "modify": "修改",
        }
        lines.extend(
            [
                "",
                "## 生成与复用策略",
                "",
                labels.get(reuse.get("strategy"), "全新生成"),
                reuse.get("note", ""),
            ]
        )
        for item in reuse.get("decisions", []):
            source = item.get("source") or {}
            choice = reuse.get("user_choices", {}).get(item["point_id"])
            choice_label = (
                "不纳入本次"
                if choice == "exclude"
                else "重新生成"
                if choice == "new"
                else "使用建议"
            )
            lines.append(
                f"- {item['point_id']}：建议"
                f"{labels.get(item['action'], item['action'])}；本次"
                f"{choice_label}；{item.get('reason', '')}；"
                f"{source.get('label', '')} "
                f"{source.get('locator', '')}"
            )
    if planning.get("test_points"):
        lines.extend(["", "## 测试规划", ""])
        for feature in planning.get("feature_points", []):
            lines.append(f"- {feature['module']} / {feature['name']}")
            for point in planning["test_points"]:
                if feature["id"] in point["feature_point_ids"]:
                    scenario = point.get("scenario") or feature["name"]
                    lines.append(f"  - {scenario} / {point['title']}（待生成）")
                    samples = point_boundary_markdown(point)
                    if samples:
                        lines.extend("    " + line for line in samples.splitlines())
    return "\n".join(lines).strip() + "\n"


generation_jobs = Table(
    "generation_jobs",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("account_id", PGUUID(as_uuid=True)),
    Column("operation", String),
    Column("collection_id", PGUUID(as_uuid=True)),
    Column("status", generation_status),
    Column("stage", String),
    Column("input_payload", JSONB),
    Column("output_payload", JSONB),
    Column("error_code", String),
)
task_outbox = Table(
    "task_outbox",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("task_name", String),
    Column("task_args", JSONB),
    Column("task_id", String),
    Column("status", String),
    Column("attempts", Integer),
    Column("last_error", String),
    Column("available_at", DateTime(timezone=True)),
    Column("dispatched_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
test_cases = Table(
    "test_cases",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("case_key", String),
    Column("current_revision_id", PGUUID(as_uuid=True)),
    Column("deleted_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
test_case_revisions = Table(
    "test_case_revisions",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("test_case_id", PGUUID(as_uuid=True)),
    Column("revision_number", Integer),
    Column("title", String),
    Column("reuse_search_text", Text),
    Column("module", String),
    Column("priority", String),
    Column("case_type", String),
    Column("tags", JSONB),
    Column("preconditions", JSONB),
    Column("steps", JSONB),
    Column("source_refs", JSONB),
    Column("execution_level", String),
    Column("test_domains", JSONB),
    Column("automation_type", String),
    Column("created_at", DateTime(timezone=True)),
)
collection_items = Table(
    "collection_case_memberships",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("collection_id", PGUUID(as_uuid=True)),
    Column("test_case_id", PGUUID(as_uuid=True)),
    Column("position", Integer),
    Column("created_at", DateTime(timezone=True)),
)
case_collections = Table(
    "case_collections",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("name", String),
    Column("deleted_at", DateTime(timezone=True)),
)
case_projects = Table(
    "case_projects",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("public_id", String),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("account_id", PGUUID(as_uuid=True)),
    Column("collection_id", PGUUID(as_uuid=True)),
    Column("target_type", String),
    Column("target_id", Integer),
    Column("target_key", String),
    Column("title", String),
)
case_generation_sessions = Table(
    "case_generation_sessions",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("public_id", String),
    Column("case_project_id", PGUUID(as_uuid=True)),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("status", String),
    Column("error_code", String),
    Column("updated_at", DateTime(timezone=True)),
)
case_generation_cases = Table(
    "case_generation_cases",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("case_generation_id", PGUUID(as_uuid=True)),
    Column("test_case_id", PGUUID(as_uuid=True)),
    Column("revision_id", PGUUID(as_uuid=True)),
    Column("position", Integer),
    Column("created_at", DateTime(timezone=True)),
)
artifacts = Table(
    "generation_artifacts",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("requirement_analysis", JSONB),
    Column("feature_points", JSONB),
    Column("test_points", JSONB),
    Column("open_questions", JSONB),
    Column("quality_report", JSONB),
    Column("model_metadata", JSONB),
    Column("coverage_matrix", JSONB),
    Column("test_cases", JSONB),
    Column("source_refs", JSONB),
    Column("created_at", DateTime(timezone=True)),
)
knowledge_sources = Table(
    "knowledge_sources",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("account_id", PGUUID(as_uuid=True)),
    Column("name", String),
    Column("kind", String),
    Column("persistence", String),
    Column("status", String),
    Column("error_code", String),
    Column("deleted_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
knowledge_documents = Table(
    "knowledge_documents",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("source_id", PGUUID(as_uuid=True)),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("original_name", String),
    Column("mime_type", String),
    Column("storage_key", String),
    Column("size_bytes", Integer),
    Column("checksum", String),
    Column("version", Integer),
    Column("status", String),
    Column("error_code", String),
    Column("expires_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
knowledge_chunks = Table(
    "knowledge_chunks",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("document_id", PGUUID(as_uuid=True)),
    Column("source_id", PGUUID(as_uuid=True)),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("parent_chunk_id", PGUUID(as_uuid=True)),
    Column("chunk_type", String),
    Column("ordinal", Integer),
    Column("section_path", String),
    Column("locator", String),
    Column("content", Text),
    Column("contextual_content", Text),
    Column("search_text", Text),
    Column("token_count", Integer),
    Column("embedding", HALFVEC(2048)),
    Column("metadata", JSONB),
    Column("created_at", DateTime(timezone=True)),
)
generation_stages = Table(
    "generation_job_stages",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("stage", String),
    Column("attempt", Integer),
    Column("status", String),
    Column("input_payload", JSONB),
    Column("output_payload", JSONB),
    Column("prompt_version", String),
    Column("schema_version", String),
    Column("model", String),
    Column("latency_ms", Integer),
    Column("token_usage", JSONB),
    Column("input_hash", String),
    Column("created_at", DateTime(timezone=True)),
)
generation_evidence = Table(
    "generation_evidence",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("stage", String),
    Column("chunk_id", PGUUID(as_uuid=True)),
    Column("query", Text),
    Column("rank", Integer),
    Column("scores", JSONB),
    Column("created_at", DateTime(timezone=True)),
)
candidates = Table(
    "candidate_revisions",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("test_case_id", PGUUID(as_uuid=True)),
    Column("base_revision_id", PGUUID(as_uuid=True)),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("instruction", Text),
    Column("proposed_snapshot", JSONB),
    Column("field_diff", JSONB),
    Column("reason", Text),
    Column("status", String),
    Column("created_by", PGUUID(as_uuid=True)),
    Column("created_at", DateTime(timezone=True)),
)
conversation_messages = Table(
    "conversation_messages",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("conversation_id", PGUUID(as_uuid=True)),
    Column("role", String),
    Column("content", Text),
    Column("intent", String),
    Column("intent_confidence", String),
    Column("status", String),
    Column("target_case_ids", JSONB),
    Column("related_job_id", PGUUID(as_uuid=True)),
    Column("citations", JSONB),
    Column("metadata", JSONB),
    Column("created_at", DateTime(timezone=True)),
)
conversation_operations = Table(
    "conversation_operations",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("conversation_id", PGUUID(as_uuid=True)),
    Column("message_id", PGUUID(as_uuid=True)),
    Column("sequence", Integer),
    Column("intent", String),
    Column("confidence", String),
    Column("status", String),
    Column("target", JSONB),
    Column("payload", JSONB),
    Column("result", JSONB),
    Column("requires_confirmation", Boolean),
    Column("related_job_id", PGUUID(as_uuid=True)),
    Column("related_change_set_id", PGUUID(as_uuid=True)),
    Column("error_code", String),
    Column("completed_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
conversations = Table(
    "conversations",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("account_id", PGUUID(as_uuid=True)),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("collection_id", PGUUID(as_uuid=True)),
    Column("context", JSONB),
    Column("updated_at", DateTime(timezone=True)),
)
workspace_test_briefs = Table(
    "workspace_test_briefs",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("conversation_id", PGUUID(as_uuid=True)),
    Column("source_operation_id", PGUUID(as_uuid=True)),
    Column("reference_binding", JSONB),
    Column("version", Integer),
    Column("content", JSONB),
    Column("markdown_content", Text),
    Column("status", String),
    Column("created_by", PGUUID(as_uuid=True)),
    Column("confirmed_by", PGUUID(as_uuid=True)),
    Column("confirmed_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
workspace_candidates = Table(
    "workspace_candidates",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("conversation_id", PGUUID(as_uuid=True)),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("ref", String),
    Column("version", Integer),
    Column("position", Integer),
    Column("snapshot", JSONB),
    Column("included", Boolean),
    Column("status", String),
    Column("created_by", PGUUID(as_uuid=True)),
    Column("created_at", DateTime(timezone=True)),
    Column("updated_at", DateTime(timezone=True)),
)
case_change_sets = Table(
    "case_change_sets",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("conversation_id", PGUUID(as_uuid=True)),
    Column("generation_job_id", PGUUID(as_uuid=True)),
    Column("instruction", Text),
    Column("scope", String),
    Column("status", String),
    Column("items", JSONB),
    Column("created_by", PGUUID(as_uuid=True)),
    Column("applied_at", DateTime(timezone=True)),
    Column("created_at", DateTime(timezone=True)),
)
audit_events = Table(
    "audit_events",
    metadata,
    Column("id", PGUUID(as_uuid=True), primary_key=True),
    Column("space_id", PGUUID(as_uuid=True)),
    Column("actor_id", PGUUID(as_uuid=True)),
    Column("action", String),
    Column("resource_type", String),
    Column("resource_id", PGUUID(as_uuid=True)),
    Column("payload", JSONB),
    Column("created_at", DateTime(timezone=True)),
)


class JobStore:
    def __init__(self, database_url: str, redis_url: str) -> None:
        self.engine = _get_engine(database_url)
        self.redis = _get_redis(redis_url)

    @contextmanager
    def execution_guard(self, job_id: UUID):
        # Transaction-scoped ownership vanishes when a worker process dies.
        # No timeout: a slow model call must never be mistaken for a lost worker.
        key = int.from_bytes(
            sha256(f"casepilot:job:{job_id}".encode()).digest()[:8], "big", signed=True
        )
        with self.engine.begin() as owner:
            acquired = bool(owner.scalar(select(func.pg_try_advisory_xact_lock(key))))
            token = _execution_connection.set(owner) if acquired else None
            try:
                yield acquired
            finally:
                if token is not None:
                    _execution_connection.reset(token)

    @contextmanager
    def connection(self):
        owner = _execution_connection.get()
        if owner is not None:
            # Do not persist late results after the ownership connection is lost.
            # An open transaction cannot silently reconnect and regain ownership.
            owner.execute(select(literal(1)))
        with self.engine.begin() as connection:
            yield connection

    def get_job(self, connection: Connection, job_id: UUID) -> dict[str, Any]:
        row = (
            connection.execute(select(generation_jobs).where(generation_jobs.c.id == job_id))
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise ValueError("generation_job_not_found")
        return dict(row)

    def get_job_for_update(
        self,
        connection: Connection,
        job_id: UUID,
    ) -> dict[str, Any]:
        # Final brief/candidate/change-set persistence can also write the
        # workspace. Use the same conversation → job order as API cancellation
        # and adoption; callers use short persistence transactions, not model calls.
        binding = connection.execute(
            select(
                generation_jobs.c.input_payload["conversation_id"].astext,
                generation_jobs.c.account_id,
                generation_jobs.c.space_id,
            ).where(generation_jobs.c.id == job_id)
        ).one_or_none()
        if binding is None:
            raise ValueError("generation_job_not_found")
        raw_conversation_id, account_id, space_id = binding
        if raw_conversation_id:
            conversation_id = UUID(raw_conversation_id)
            connection.execute(
                select(conversations.c.id)
                .where(
                    conversations.c.id == conversation_id,
                    conversations.c.account_id == account_id,
                    conversations.c.space_id == space_id,
                )
                .with_for_update()
            )
        row = (
            connection.execute(
                select(generation_jobs).where(generation_jobs.c.id == job_id).with_for_update()
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise ValueError("generation_job_not_found")
        return dict(row)

    def claim_job(
        self,
        connection: Connection,
        job_id: UUID,
        **values: Any,
    ) -> dict[str, Any] | None:
        """Atomically claim a queued job; duplicate deliveries become no-ops."""
        claimed = (
            connection.execute(
                update(generation_jobs)
                .where(
                    generation_jobs.c.id == job_id,
                    generation_jobs.c.status == "queued",
                )
                .values(status="running", error_code=None, **values)
                .returning(*generation_jobs.c)
            )
            .mappings()
            .one_or_none()
        )
        return dict(claimed) if claimed is not None else None

    def update_job(self, connection: Connection, job_id: UUID, **values: Any) -> None:
        updated = connection.execute(
            update(generation_jobs)
            .where(
                generation_jobs.c.id == job_id,
                generation_jobs.c.status != "cancelled",
            )
            .values(**values)
        )
        if updated.rowcount == 0:
            return
        if "status" not in values:
            return
        job = self.get_job(connection, job_id)
        from casepilot_agent.workbench_events import emit_job_completion

        emit_job_completion(connection, job)
        operation_id = dict(job.get("input_payload") or {}).get("conversation_operation_id")
        if not operation_id:
            return
        job_status = str(getattr(values["status"], "value", values["status"]))
        operation_status = {
            "queued": "queued",
            "running": "running",
            "awaiting_input": "awaiting_confirmation",
            "failed": "failed",
            "cancelled": "cancelled",
        }.get(job_status)
        if job_status == "completed":
            operation_status = (
                "awaiting_confirmation"
                if job["operation"] in {"draft_brief", "conversation_modify"}
                or bool(dict(values.get("output_payload") or {}).get("workspace_candidate_ids"))
                else "completed"
            )
        if job_status == "completed" and dict(values.get("output_payload") or {}).get("no_changes"):
            operation_status = "completed"
        if operation_status:
            operation_values: dict[str, Any] = {
                "status": operation_status,
                "related_job_id": job_id,
            }
            if job_status == "completed":
                output_payload = dict(values.get("output_payload", {}) or {})
                operation_values["result"] = conversation_operations.c.result.op("||")(
                    {
                        **output_payload,
                        "candidate_ids": output_payload.get(
                            "workspace_candidate_ids",
                            output_payload.get("candidate_ids", []),
                        ),
                    }
                )
                operation_values["completed_at"] = (
                    datetime.now(UTC) if operation_status == "completed" else None
                )
            if job_status == "failed":
                operation_values["error_code"] = values.get("error_code")
                operation_values["completed_at"] = datetime.now(UTC)
            else:
                operation_values["error_code"] = None
                if operation_status in {"queued", "running"}:
                    operation_values["completed_at"] = None
            connection.execute(
                update(conversation_operations)
                .where(conversation_operations.c.id == UUID(str(operation_id)))
                .values(**operation_values)
            )

    def is_cancelled(self, connection: Connection, job_id: UUID) -> bool:
        status = connection.scalar(
            select(generation_jobs.c.status).where(generation_jobs.c.id == job_id)
        )
        return str(getattr(status, "value", status)) == "cancelled"

    @staticmethod
    def _workspace_accepts_job(conversation_id: UUID, job: dict[str, Any] | None):
        condition = conversations.c.id == conversation_id
        if not job or not job.get("id"):
            return condition
        active_job = conversations.c.context["active_job_id"].astext
        condition &= or_(active_job.is_(None), active_job == str(job["id"]))
        if "collection_id" in job:
            condition &= conversations.c.collection_id.is_not_distinct_from(job["collection_id"])
        return condition

    def update_workspace_context(
        self,
        connection: Connection,
        conversation_id: UUID,
        *,
        publishing_job: dict[str, Any] | None = None,
        **values: Any,
    ) -> None:
        connection.execute(
            update(conversations)
            .where(self._workspace_accepts_job(conversation_id, publishing_job))
            .values(
                context=conversations.c.context.op("||")(values),
                updated_at=datetime.now(UTC),
            )
        )

    def get_source(self, connection: Connection, source_id: UUID) -> dict[str, Any]:
        row = (
            connection.execute(select(knowledge_sources).where(knowledge_sources.c.id == source_id))
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise ValueError("knowledge_source_not_found")
        return dict(row)

    def get_source_documents(
        self,
        connection: Connection,
        source_id: UUID,
    ) -> list[dict[str, Any]]:
        return [
            dict(row)
            for row in connection.execute(
                select(knowledge_documents)
                .where(knowledge_documents.c.source_id == source_id)
                .order_by(knowledge_documents.c.created_at)
            ).mappings()
        ]

    def update_source(
        self,
        connection: Connection,
        source_id: UUID,
        **values: Any,
    ) -> None:
        connection.execute(
            update(knowledge_sources).where(knowledge_sources.c.id == source_id).values(**values)
        )

    def update_document(
        self,
        connection: Connection,
        document_id: UUID,
        **values: Any,
    ) -> None:
        connection.execute(
            update(knowledge_documents)
            .where(knowledge_documents.c.id == document_id)
            .values(**values)
        )

    def replace_document_chunks(
        self,
        connection: Connection,
        document: dict[str, Any],
        chunks: list[dict[str, Any]],
    ) -> None:
        connection.execute(
            delete(knowledge_chunks).where(knowledge_chunks.c.document_id == document["id"])
        )
        now = datetime.now(UTC)
        parent_ids: dict[str, UUID] = {}
        for chunk in chunks:
            chunk_id = uuid4()
            key = str(chunk["key"])
            if chunk["chunk_type"] == "parent":
                parent_ids[key] = chunk_id
            connection.execute(
                insert(knowledge_chunks).values(
                    id=chunk_id,
                    document_id=document["id"],
                    source_id=document["source_id"],
                    space_id=document["space_id"],
                    parent_chunk_id=(
                        parent_ids.get(str(chunk.get("parent_key")))
                        if chunk.get("parent_key")
                        else None
                    ),
                    chunk_type=chunk["chunk_type"],
                    ordinal=chunk["ordinal"],
                    section_path=chunk["section_path"],
                    locator=chunk["locator"],
                    content=chunk["content"],
                    contextual_content=chunk["contextual_content"],
                    search_text=chunk["search_text"],
                    token_count=chunk["token_count"],
                    embedding=chunk["embedding"],
                    metadata=chunk.get("metadata", {}),
                    created_at=now,
                )
            )

    def cleanup_source(self, connection: Connection, source_id: UUID) -> list[str]:
        storage_keys = list(
            connection.scalars(
                select(knowledge_documents.c.storage_key).where(
                    knowledge_documents.c.source_id == source_id
                )
            )
        )
        connection.execute(
            delete(knowledge_chunks).where(knowledge_chunks.c.source_id == source_id)
        )
        return storage_keys

    def load_completed_stage(
        self,
        connection: Connection,
        job_id: UUID,
        stage: str,
        input_payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        input_hash = sha256(
            json.dumps(
                input_payload,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        row = (
            connection.execute(
                select(generation_stages)
                .where(
                    generation_stages.c.generation_job_id == job_id,
                    generation_stages.c.stage == stage,
                    generation_stages.c.status == "completed",
                    generation_stages.c.input_hash == input_hash,
                )
                .order_by(generation_stages.c.attempt.desc())
            )
            .mappings()
            .first()
        )
        return dict(row) if row else None

    def record_stage(
        self,
        connection: Connection,
        *,
        job_id: UUID,
        stage: str,
        input_payload: dict[str, Any],
        output_payload: dict[str, Any],
        status: str,
        model: str,
        latency_ms: int = 0,
        token_usage: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        input_hash = sha256(
            json.dumps(
                input_payload,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()
        attempt = (
            connection.scalar(
                select(func.max(generation_stages.c.attempt)).where(
                    generation_stages.c.generation_job_id == job_id,
                    generation_stages.c.stage == stage,
                )
            )
            or 0
        ) + 1
        values = {
            "id": uuid4(),
            "generation_job_id": job_id,
            "stage": stage,
            "attempt": attempt,
            "status": status,
            "input_payload": input_payload,
            "output_payload": output_payload,
            "prompt_version": "casepilot-agent-v1",
            "schema_version": "casepilot-artifact-v1",
            "model": model,
            "latency_ms": latency_ms,
            "token_usage": token_usage or {},
            "input_hash": input_hash,
            "created_at": datetime.now(UTC),
        }
        connection.execute(insert(generation_stages).values(**values))
        return values

    def read_task_documents(self, connection, *, space_id, document_ids):
        """Read non-overlapping parent blocks from all explicitly attached documents."""
        if not document_ids:
            return []
        documents = list(
            connection.execute(
                select(knowledge_documents)
                .join(knowledge_sources, knowledge_sources.c.id == knowledge_documents.c.source_id)
                .where(
                    knowledge_documents.c.space_id == space_id,
                    knowledge_documents.c.id.in_(document_ids),
                    knowledge_sources.c.deleted_at.is_(None),
                    or_(
                        knowledge_documents.c.expires_at.is_(None),
                        knowledge_documents.c.expires_at > func.now(),
                    ),
                )
            ).mappings()
        )
        if len(documents) != len(set(document_ids)) or any(
            item["status"] != "ready" for item in documents
        ):
            raise ValueError("附件尚未就绪或已失效，请等待解析完成后重试")
        rows = list(
            connection.execute(
                select(
                    knowledge_chunks,
                    knowledge_documents.c.original_name.label("document_name"),
                    knowledge_documents.c.version.label("document_version"),
                    knowledge_documents.c.checksum.label("document_checksum"),
                )
                .join(
                    knowledge_documents,
                    knowledge_documents.c.id == knowledge_chunks.c.document_id,
                )
                .where(
                    knowledge_chunks.c.space_id == space_id,
                    knowledge_chunks.c.document_id.in_(document_ids),
                    knowledge_chunks.c.chunk_type == "parent",
                )
                .order_by(knowledge_chunks.c.document_id, knowledge_chunks.c.ordinal)
            ).mappings()
        )
        if {row["document_id"] for row in rows} != set(document_ids):
            raise ValueError("附件没有可读取的正文，请检查扫描页或解析结果")
        return [dict(row, rrf=0.0, distance=None, lexical=0.0, task_document=True) for row in rows]

    def retrieve_context(
        self,
        connection: Connection,
        *,
        space_id: UUID,
        query: str,
        search_query: str,
        query_embedding: list[float] | None,
        source_ids: list[UUID],
        document_ids: list[UUID],
        use_space_knowledge: bool,
        limit: int = 12,
    ) -> list[dict[str, Any]]:
        filters = [
            knowledge_chunks.c.space_id == space_id,
            knowledge_chunks.c.chunk_type == "child",
            knowledge_sources.c.status == "ready",
            knowledge_sources.c.deleted_at.is_(None),
            knowledge_documents.c.status == "ready",
            or_(
                knowledge_documents.c.expires_at.is_(None),
                knowledge_documents.c.expires_at > func.now(),
            ),
        ]
        if source_ids and document_ids:
            filters.append(
                or_(
                    knowledge_chunks.c.source_id.in_(source_ids),
                    knowledge_chunks.c.document_id.in_(document_ids),
                )
            )
        elif source_ids:
            filters.append(knowledge_chunks.c.source_id.in_(source_ids))
        elif document_ids:
            selected_documents = knowledge_chunks.c.document_id.in_(document_ids)
            filters.append(
                or_(selected_documents, knowledge_sources.c.persistence == "space")
                if use_space_knowledge
                else selected_documents
            )
        elif use_space_knowledge:
            # Conversation uploads are temporary; removing them must not cause
            # their return through a broad space-knowledge search.
            filters.append(knowledge_sources.c.persistence == "space")
        else:
            return []
        distance = (
            knowledge_chunks.c.embedding.cosine_distance(query_embedding)
            if query_embedding is not None
            else literal(None)
        )
        lexical_terms = lexical_search_terms(search_query)
        lexical = sum(
            (
                case(
                    (
                        knowledge_chunks.c.search_text.contains(
                            term,
                            autoescape=True,
                        ),
                        1.0,
                    ),
                    else_=0.0,
                )
                for term in lexical_terms
            ),
            literal(0.0),
        ) / max(len(lexical_terms), 1)
        base = (
            select(
                knowledge_chunks,
                knowledge_documents.c.original_name.label("document_name"),
                distance.label("distance"),
                lexical.label("lexical"),
            )
            .join(
                knowledge_sources,
                knowledge_sources.c.id == knowledge_chunks.c.source_id,
            )
            .join(
                knowledge_documents,
                knowledge_documents.c.id == knowledge_chunks.c.document_id,
            )
            .where(*filters)
        )
        vector_rows = (
            list(
                connection.execute(
                    base.where(knowledge_chunks.c.embedding.is_not(None))
                    .order_by(distance.asc())
                    .limit(limit * 3)
                ).mappings()
            )
            if query_embedding is not None
            else []
        )
        lexical_rows = list(
            connection.execute(base.order_by(lexical.desc()).limit(limit * 3)).mappings()
        )
        merged: dict[UUID, dict[str, Any]] = {}
        exact_terms = {
            item.upper()
            for item in re.findall(
                r"\b(?:REQ[-_A-Z0-9]*\d|[A-Z]\d{3,})\b",
                query,
                flags=re.IGNORECASE,
            )
        }
        for ranking, rows in (("vector", vector_rows), ("lexical", lexical_rows)):
            for rank, row in enumerate(rows, start=1):
                item = merged.setdefault(
                    row["id"],
                    {**dict(row), "rrf": 0.0, "ranks": {}},
                )
                item["rrf"] += 1.0 / (60 + rank)
                item["ranks"][ranking] = rank
                content_upper = str(row["content"]).upper()
                if exact_terms and any(term in content_upper for term in exact_terms):
                    item["rrf"] += 1.0 / 30
                    item["ranks"]["exact"] = 1
        return sorted(merged.values(), key=lambda item: item["rrf"], reverse=True)[:limit]

    def persist_evidence(
        self,
        connection: Connection,
        job_id: UUID,
        stage: str,
        query: str,
        evidence: list[dict[str, Any]],
    ) -> None:
        connection.execute(
            delete(generation_evidence).where(
                generation_evidence.c.generation_job_id == job_id,
                generation_evidence.c.stage == stage,
            )
        )
        now = datetime.now(UTC)
        for rank, item in enumerate(evidence, start=1):
            connection.execute(
                insert(generation_evidence).values(
                    id=uuid4(),
                    generation_job_id=job_id,
                    stage=stage,
                    chunk_id=item["id"],
                    query=query,
                    rank=rank,
                    scores={
                        "rrf": float(item["rrf"]),
                        "vector": 1.0 - float(item["distance"] or 1.0),
                        "lexical": float(item["lexical"] or 0.0),
                    },
                    created_at=now,
                )
            )

    def attach_reuse_collections(self, connection, items, *, space_id):
        ids = [UUID(item["ref"]) for item in items if item.get("target_type") == "formal"]
        if not ids:
            return items
        rows = connection.execute(
            select(collection_items.c.test_case_id, case_collections.c.id, case_collections.c.name)
            .join(case_collections, case_collections.c.id == collection_items.c.collection_id)
            .where(
                collection_items.c.test_case_id.in_(ids),
                case_collections.c.space_id == space_id,
                case_collections.c.deleted_at.is_(None),
            )
        ).mappings()
        collections = {}
        for row in rows:
            collections.setdefault(str(row["test_case_id"]), []).append(
                {"id": str(row["id"]), "name": row["name"]}
            )
        return [{**item, "collections": collections.get(item["ref"], [])} for item in items]

    def search_reuse_cases(self, connection, *, space_id, terms, limit=100, metrics=None):
        if connection.dialect.name != "postgresql":
            return self._search_reuse_cases(
                connection, space_id=space_id, terms=terms, limit=limit, metrics=metrics
            )
        # Concurrent interactive searches must not each fan out into parallel
        # hash workers and exhaust shared memory. Scope this setting to this
        # read only; rollback to the savepoint also restores it on SQL errors.
        with connection.begin_nested():
            previous = connection.exec_driver_sql(
                "SHOW max_parallel_workers_per_gather"
            ).scalar_one()
            previous_memory = connection.exec_driver_sql("SHOW work_mem").scalar_one()
            connection.exec_driver_sql("SET LOCAL max_parallel_workers_per_gather=0")
            connection.exec_driver_sql("SET LOCAL work_mem='16MB'")
            result = self._search_reuse_cases(
                connection, space_id=space_id, terms=terms, limit=limit, metrics=metrics
            )
            connection.execute(select(func.set_config("work_mem", previous_memory, True)))
            connection.exec_driver_sql(f"SET LOCAL max_parallel_workers_per_gather={int(previous)}")
            return result

    def _search_reuse_cases(self, connection, *, space_id, terms, limit=100, metrics=None):
        terms = [str(t).strip()[:100] for t in terms if str(t).strip()][:6]
        if not terms:
            return []
        searchable = test_case_revisions.c.reuse_search_text
        predicates = [searchable.contains(term, autoescape=True) for term in terms]
        score = sum(case((predicate, 1), else_=0) for predicate in predicates)
        # Rank identifiers before loading full snapshots. Splitting the search
        # branches lets PostgreSQL use the revision trigram index even when a
        # case-key or collection-name match is also allowed.
        scope = (test_cases.c.space_id == space_id, test_cases.c.deleted_at.is_(None))
        body_hits = (
            select(test_cases.c.id.label("asset_id"), score.label("score"))
            .join(test_case_revisions, test_case_revisions.c.id == test_cases.c.current_revision_id)
            .where(*scope, or_(*predicates))
        )
        names = [case_collections.c.name.contains(term, autoescape=True) for term in terms]
        matching_collections = [
            row["id"]
            for row in connection.execute(
                select(case_collections.c.id).where(
                    case_collections.c.space_id == space_id,
                    case_collections.c.deleted_at.is_(None),
                    or_(*names),
                    select(collection_items.c.id)
                    .where(collection_items.c.collection_id == case_collections.c.id)
                    .exists(),
                )
            ).mappings()
        ]
        matching_keys = [
            row["id"]
            for row in connection.execute(
                select(test_cases.c.id).where(*scope, test_cases.c.case_key.in_(terms))
            ).mappings()
        ]
        collection_hits = (
            select(
                test_cases.c.id.label("asset_id"),
                func.max(sum(case((p, 1), else_=0) for p in names)).label("score"),
            )
            .select_from(case_collections)
            .join(collection_items, collection_items.c.collection_id == case_collections.c.id)
            .join(test_cases, test_cases.c.id == collection_items.c.test_case_id)
            .where(
                *scope,
                case_collections.c.space_id == space_id,
                case_collections.c.deleted_at.is_(None),
                case_collections.c.id.in_(matching_collections),
            )
            .group_by(test_cases.c.id)
        )
        key_hits = select(test_cases.c.id.label("asset_id"), literal(100).label("score")).where(
            *scope, test_cases.c.case_key.in_(terms)
        )
        branches = [body_hits]
        if matching_collections:
            branches.append(collection_hits)
        if matching_keys:
            branches.append(key_hits)
        # No duplicate IDs exist in the body branch. Avoid a space-sized hash
        # aggregation when the other search branches have no matches.
        if len(branches) == 1:
            ranked = body_hits.subquery()
        else:
            hits = union_all(*branches).subquery()
            ranked = (
                select(hits.c.asset_id, func.sum(hits.c.score).label("score"))
                .group_by(hits.c.asset_id)
                .subquery()
            )
        bounded_limit = max(0, min(limit, 100))
        perfect = []
        if len(branches) == 1 and bounded_limit:
            # All-term hits have the maximum possible score. If this bucket
            # fills the page, an index walk preserves the exact existing order
            # without scoring/sorting every matching case in the space.
            perfect = [
                row["asset_id"]
                for row in connection.execute(
                    select(test_cases.c.id.label("asset_id"))
                    .join(
                        test_case_revisions,
                        test_case_revisions.c.id == test_cases.c.current_revision_id,
                    )
                    .where(*scope, *predicates)
                    .order_by(test_cases.c.id)
                    .limit(bounded_limit)
                ).mappings()
            ]
        top = (
            select(ranked.c.asset_id, ranked.c.score)
            .order_by(ranked.c.score.desc(), ranked.c.asset_id)
            .limit(bounded_limit)
            .subquery()
        )
        all_hits_loaded = bool(
            bounded_limit
            and len(branches) == 1
            and len(predicates) == 1
            and len(perfect) < bounded_limit
        )
        if bounded_limit and (len(perfect) == bounded_limit or all_hits_loaded):
            top = (
                select(test_cases.c.id.label("asset_id"), literal(len(predicates)).label("score"))
                .where(test_cases.c.id.in_(perfect))
                .subquery()
            )
        rows = list(
            connection.execute(
                select(
                    test_cases.c.id.label("asset_id"), test_cases.c.case_key, test_case_revisions
                )
                .select_from(top)
                .join(test_cases, test_cases.c.id == top.c.asset_id)
                .join(
                    test_case_revisions,
                    test_case_revisions.c.id == test_cases.c.current_revision_id,
                )
                .where(*scope)
                .order_by(top.c.score.desc(), top.c.asset_id)
            ).mappings()
        )
        if metrics is not None:
            total = (
                len(perfect)
                if all_hits_loaded
                else connection.execute(select(func.count()).select_from(ranked)).scalar_one()
            )
            metrics.update(
                matched_case_count=total,
                returned_case_count=len(rows),
                candidate_limit=max(0, min(limit, 100)),
                truncated=total > len(rows),
            )
            metrics["scope_collection_count"] = connection.execute(
                select(func.count())
                .select_from(case_collections)
                .where(
                    case_collections.c.space_id == space_id, case_collections.c.deleted_at.is_(None)
                )
            ).scalar_one()
        return [
            {
                "ref": str(row["asset_id"]),
                "target_type": "formal",
                "snapshot": {
                    "id": row["case_key"],
                    "case_key": row["case_key"],
                    "current_revision_id": str(row["id"]),
                    "revision_number": row["revision_number"],
                    **{
                        key: row[key]
                        for key in (
                            "title",
                            "module",
                            "priority",
                            "case_type",
                            "tags",
                            "preconditions",
                            "steps",
                            "source_refs",
                        )
                    },
                },
            }
            for row in rows
        ]

    def load_existing_case_titles(
        self,
        connection: Connection,
        collection_id: UUID,
    ) -> list[dict[str, str]]:
        rows = connection.execute(
            select(
                test_cases.c.case_key,
                test_case_revisions.c.title,
            )
            .join(
                collection_items,
                collection_items.c.test_case_id == test_cases.c.id,
            )
            .join(
                test_case_revisions,
                test_case_revisions.c.id == test_cases.c.current_revision_id,
            )
            .where(collection_items.c.collection_id == collection_id)
        ).mappings()
        return [{"case_key": row["case_key"], "title": row["title"]} for row in rows]

    def persist_generation(
        self,
        connection: Connection,
        job: dict[str, Any],
        output: dict[str, Any],
    ) -> list[str]:
        now = datetime.now(UTC)
        requirement = output["requirement"]
        connection.execute(
            insert(artifacts).values(
                id=uuid4(),
                generation_job_id=job["id"],
                requirement_analysis=requirement,
                feature_points=output["feature_points"],
                test_points=output["test_points"],
                open_questions=requirement.get("open_questions", []),
                quality_report=output["quality"],
                model_metadata=output.get("model_metadata", {}),
                coverage_matrix=output.get("coverage_matrix", []),
                test_cases=output.get("test_cases", []),
                source_refs=output.get("source_refs", []),
                created_at=now,
            )
        )
        case_ids: list[str] = []
        # Workbench generations only produce candidates. Older queued jobs can
        # lack the flag or request direct persistence, but still need adoption.
        payload = job["input_payload"]
        persist_cases = not payload.get("conversation_id") and payload.get("persist_cases", True)
        current_count = (
            connection.scalar(
                select(func.count(collection_items.c.id)).where(
                    collection_items.c.collection_id == job["collection_id"]
                )
            )
            or 0
        )
        for index, draft in enumerate(output["test_cases"] if persist_cases else []):
            case_id = uuid4()
            revision_id = uuid4()
            connection.execute(
                insert(test_cases).values(
                    id=case_id,
                    space_id=job["space_id"],
                    case_key=draft["id"],
                    current_revision_id=revision_id,
                    created_at=now,
                )
            )
            connection.execute(
                insert(test_case_revisions).values(
                    id=revision_id,
                    test_case_id=case_id,
                    revision_number=1,
                    title=draft["title"],
                    module=draft["module"],
                    case_type=draft["case_type"],
                    priority=draft["priority"],
                    tags=draft.get("tags", []),
                    preconditions=draft.get("preconditions", []),
                    steps=[
                        {
                            "id": str(step.get("id") or uuid4()),
                            "action": step["action"],
                            "expected": step["expected"],
                        }
                        for step in draft.get("steps", [])
                    ],
                    source_refs=draft.get("source_refs", []),
                    created_at=now,
                )
            )
            connection.execute(
                insert(collection_items).values(
                    id=uuid4(),
                    collection_id=job["collection_id"],
                    test_case_id=case_id,
                    position=current_count + index,
                    created_at=now,
                )
            )
            case_ids.append(str(case_id))
        connection.execute(
            insert(audit_events).values(
                id=uuid4(),
                space_id=job["space_id"],
                actor_id=job["account_id"],
                action="generation.completed",
                resource_type="case_collection",
                resource_id=job["collection_id"],
                payload={"job_id": str(job["id"]), "case_ids": case_ids},
                created_at=now,
            )
        )
        return case_ids

    def persist_test_brief(
        self,
        connection: Connection,
        job: dict[str, Any],
        content: dict[str, Any],
    ) -> int:
        conversation_id = UUID(str(job["input_payload"]["conversation_id"]))
        current_version = (
            connection.scalar(
                select(func.max(workspace_test_briefs.c.version)).where(
                    workspace_test_briefs.c.conversation_id == conversation_id
                )
            )
            or 0
        )
        active = connection.scalar(
            select(conversations.c.id).where(self._workspace_accepts_job(conversation_id, job))
        )
        if not active:
            raise ValueError("workspace_generation_scope_changed")
        connection.execute(
            update(workspace_test_briefs)
            .where(
                workspace_test_briefs.c.conversation_id == conversation_id,
                workspace_test_briefs.c.status.in_(("draft", "confirmed")),
            )
            .values(status="superseded")
        )
        version = current_version + 1
        now = datetime.now(UTC)
        connection.execute(
            insert(workspace_test_briefs).values(
                id=uuid4(),
                conversation_id=conversation_id,
                source_operation_id=(
                    UUID(str(job["input_payload"]["conversation_operation_id"]))
                    if job["input_payload"].get("conversation_operation_id")
                    else None
                ),
                reference_binding=deepcopy(job["input_payload"].get("reference_binding") or {}),
                version=version,
                content=content,
                markdown_content=render_test_brief_markdown(version, content),
                status="draft",
                created_by=job["account_id"],
                confirmed_by=None,
                confirmed_at=None,
                created_at=now,
            )
        )
        self.update_workspace_context(
            connection,
            conversation_id,
            publishing_job=job,
            phase="brief_review",
            active_job_id=None,
            confirmed_brief_version=None,
            selected_brief_version=version,
        )
        return version

    @staticmethod
    def _assert_point_scope(connection, job, drafts):
        """Server-issued workspace jobs cannot widen the reviewed point set."""
        payload = job["input_payload"]
        if payload.get("output_contract") != "case_batch_v2" or not payload.get("conversation_id"):
            return
        version = payload.get("confirmed_test_brief_version")
        selected = {p["id"] for p in (payload.get("confirmed_plan") or {}).get("test_points", [])}
        if not version or not selected:
            raise ValueError("test_brief_not_confirmed")
        content = connection.scalar(
            select(workspace_test_briefs.c.content).where(
                workspace_test_briefs.c.conversation_id == UUID(str(payload["conversation_id"])),
                workspace_test_briefs.c.version == version,
                workspace_test_briefs.c.status == "confirmed",
            )
        )
        points = (content or {}).get("planning", {}).get("test_points", [])
        if not selected.issubset({p["id"] for p in points}) or any(
            not draft.get("test_point_ids") or not set(draft["test_point_ids"]) <= selected
            for draft in drafts
        ):
            raise ValueError("planning_selection_invalid")

    def persist_workspace_previews(self, connection, job, drafts):
        """Upsert validated batch previews without making them adoptable."""
        self._assert_point_scope(connection, job, drafts)
        conversation_id = UUID(str(job["input_payload"]["conversation_id"]))
        now = datetime.now(UTC)
        existing = {
            row["ref"]: row
            for row in connection.execute(
                select(workspace_candidates)
                .where(
                    workspace_candidates.c.generation_job_id == job["id"],
                    workspace_candidates.c.status == "generating",
                )
                .with_for_update()
            ).mappings()
        }
        new_refs = {str(draft["id"]) for draft in drafts} - existing.keys()
        versions = (
            dict(
                connection.execute(
                    select(workspace_candidates.c.ref, func.max(workspace_candidates.c.version))
                    .where(
                        workspace_candidates.c.conversation_id == conversation_id,
                        workspace_candidates.c.ref.in_(new_refs),
                    )
                    .group_by(workspace_candidates.c.ref)
                ).all()
            )
            if new_refs
            else {}
        )
        additions = []
        for position, draft in enumerate(drafts):
            ref = str(draft["id"])
            row = existing.get(ref)
            if row:
                if row["snapshot"] != draft or row["position"] != position:
                    connection.execute(
                        update(workspace_candidates)
                        .where(
                            workspace_candidates.c.id == row["id"],
                        )
                        .values(snapshot=draft, position=position, updated_at=now)
                    )
            else:
                additions.append(
                    dict(
                        id=uuid4(),
                        conversation_id=conversation_id,
                        generation_job_id=job["id"],
                        ref=ref,
                        version=versions.get(ref, 0) + 1,
                        position=position,
                        snapshot=draft,
                        included=False,
                        status="generating",
                        created_by=job["account_id"],
                        created_at=now,
                        updated_at=now,
                    )
                )
        if additions:
            connection.execute(insert(workspace_candidates), additions)

    def persist_workspace_candidates(
        self,
        connection: Connection,
        job: dict[str, Any],
        drafts: list[dict[str, Any]],
    ) -> list[str]:
        raw_conversation_id = job["input_payload"].get("conversation_id")
        if not raw_conversation_id:
            return []
        self._assert_point_scope(connection, job, drafts)
        conversation_id = UUID(str(raw_conversation_id))
        planning = job["input_payload"].get("confirmed_plan") or {}
        # A regeneration can replace earlier generated rows only within its
        # own collection. Parked batches and no-job imports are not its output.
        same_generation_scope = (
            select(generation_jobs.c.id)
            .where(
                generation_jobs.c.id == workspace_candidates.c.generation_job_id,
                generation_jobs.c.collection_id.is_not_distinct_from(job.get("collection_id")),
            )
            .correlate(workspace_candidates)
            .exists()
        )
        archive_filter = [
            workspace_candidates.c.conversation_id == conversation_id,
            workspace_candidates.c.status == "candidate",
            same_generation_scope,
            select(conversations.c.id).where(
                self._workspace_accepts_job(conversation_id, job)
            ).exists(),
        ]
        # A new confirmation of the same operation supersedes its previous
        # brief, including points outside this partial generation. Keep their
        # snapshots intact for history, but never offer them for adoption.
        operation = job["input_payload"].get("conversation_operation_id")
        version = job["input_payload"].get("confirmed_test_brief_version")
        if planning and operation and version:
            source = generation_jobs.c.input_payload
            superseded = select(generation_jobs.c.id).where(
                source["conversation_operation_id"].astext == str(operation),
                source["confirmed_test_brief_version"].as_integer() < version,
            )
            connection.execute(
                update(workspace_candidates)
                .where(*archive_filter, workspace_candidates.c.generation_job_id.in_(superseded))
                .values(status="archived", included=False, updated_at=datetime.now(UTC))
            )
        if planning.get("generation_budget", {}).get("preserve_existing"):
            archive_filter.append(workspace_candidates.c.generation_job_id == job["id"])
        elif planning:
            # Replace only coverage actually produced. A failed slot must not
            # erase its previous candidate, nor a sibling point sharing a case.
            selected = {point["id"] for point in planning.get("test_points", [])}
            replaced = selected & {
                point for draft in drafts for point in draft.get("test_point_ids", [])
            }
            previous = connection.execute(
                select(workspace_candidates).where(*archive_filter).with_for_update()
            ).mappings()
            replace_ids = []
            incoming_refs = {str(draft["id"]) for draft in drafts}
            for item in previous:
                refs = item["snapshot"].get("test_point_ids", [])
                if not replaced.intersection(refs):
                    continue
                remaining = [ref for ref in refs if ref not in replaced]
                if remaining:
                    retained_ref = (
                        f"TC-retained-{item['id'].hex}"
                        if item["ref"] in incoming_refs
                        else item["ref"]
                    )
                    connection.execute(
                        update(workspace_candidates)
                        .where(
                            workspace_candidates.c.id == item["id"],
                        )
                        .values(
                            ref=retained_ref,
                            snapshot={
                                **item["snapshot"],
                                "id": retained_ref,
                                "test_point_ids": remaining,
                            },
                            version=item["version"] + 1,
                            updated_at=datetime.now(UTC),
                        )
                    )
                else:
                    replace_ids.append(item["id"])
            archive_filter.append(workspace_candidates.c.id.in_(replace_ids))
        connection.execute(
            update(workspace_candidates)
            .where(*archive_filter)
            .values(status="archived", updated_at=datetime.now(UTC))
        )
        now = datetime.now(UTC)
        candidate_ids: list[str] = []
        for position, draft in enumerate(drafts):
            ref = str(draft["id"])
            preview_ref = ref
            if planning.get("generation_budget", {}).get("preserve_existing"):
                conflict = connection.scalar(
                    select(workspace_candidates.c.id)
                    .where(
                        workspace_candidates.c.conversation_id == conversation_id,
                        workspace_candidates.c.ref == ref,
                        workspace_candidates.c.status == "candidate",
                        workspace_candidates.c.generation_job_id.is_distinct_from(job["id"]),
                    )
                    .limit(1)
                )
                if conflict:
                    ref = f"{ref[:110]}-append-{str(job['id'])}"
                    draft = {**draft, "id": ref}
            preview_id = connection.scalar(
                select(workspace_candidates.c.id).where(
                    workspace_candidates.c.generation_job_id == job["id"],
                    workspace_candidates.c.ref == preview_ref,
                    workspace_candidates.c.status == "generating",
                )
            )
            if preview_id:
                connection.execute(
                    update(workspace_candidates)
                    .where(
                        workspace_candidates.c.id == preview_id,
                    )
                    .values(
                        ref=ref,
                        snapshot=draft,
                        position=position,
                        included=True,
                        status="candidate",
                        updated_at=now,
                    )
                )
                candidate_ids.append(str(preview_id))
                continue
            version = (
                connection.scalar(
                    select(func.max(workspace_candidates.c.version)).where(
                        workspace_candidates.c.conversation_id == conversation_id,
                        workspace_candidates.c.ref == ref,
                    )
                )
                or 0
            ) + 1
            candidate_id = uuid4()
            connection.execute(
                insert(workspace_candidates).values(
                    id=candidate_id,
                    conversation_id=conversation_id,
                    generation_job_id=job["id"],
                    ref=ref,
                    version=version,
                    position=position,
                    snapshot=draft,
                    included=True,
                    status="candidate",
                    created_by=job["account_id"],
                    created_at=now,
                    updated_at=now,
                )
            )
            candidate_ids.append(str(candidate_id))
        connection.execute(
            update(workspace_candidates)
            .where(
                workspace_candidates.c.generation_job_id == job["id"],
                workspace_candidates.c.status == "generating",
            )
            .values(status="archived", updated_at=now)
        )
        self.update_workspace_context(
            connection,
            conversation_id,
            publishing_job=job,
            phase="candidate_review",
            active_job_id=None,
            completed_job_id=str(job["id"]),
        )
        return candidate_ids

    def load_case_snapshot(
        self,
        connection: Connection,
        case_id: UUID,
        revision_id: UUID,
    ) -> dict[str, Any]:
        row = (
            connection.execute(
                select(test_case_revisions, test_cases.c.case_key)
                .join(test_cases, test_cases.c.id == test_case_revisions.c.test_case_id)
                .where(
                    test_case_revisions.c.id == revision_id,
                    test_case_revisions.c.test_case_id == case_id,
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise ValueError("base_revision_not_found")
        return JobStore._case_snapshot(row)

    @staticmethod
    def _case_snapshot(row):
        return {
            "id": row["case_key"],
            "case_key": row["case_key"],
            "revision_number": row["revision_number"],
            "title": row["title"],
            "module": row["module"],
            "case_type": row["case_type"],
            "priority": row["priority"],
            "tags": row["tags"],
            "automated": False,
            "status": "pending",
            "preconditions": row["preconditions"],
            "steps": row["steps"],
            "test_point_ids": [],
            "source_refs": row["source_refs"],
        }

    @staticmethod
    def _rewrite_scope(space_id, revisions):
        return (
            test_cases.c.space_id == space_id,
            test_cases.c.deleted_at.is_(None),
            tuple_(test_cases.c.id, test_cases.c.current_revision_id).in_(list(revisions.items())),
        )

    def load_rewrite_bases(self, connection, space_id, revisions):
        rows = connection.execute(
            select(test_case_revisions, test_cases.c.case_key)
            .join(test_cases, test_cases.c.id == test_case_revisions.c.test_case_id)
            .where(
                *self._rewrite_scope(space_id, revisions),
                test_case_revisions.c.id == test_cases.c.current_revision_id,
            )
        ).mappings()
        bases = {row["test_case_id"]: self._case_snapshot(row) for row in rows}
        if bases.keys() != revisions.keys():
            raise ValueError("base_revision_not_found")
        return bases

    def persist_candidate(
        self,
        connection: Connection,
        job: dict[str, Any],
        candidate: dict[str, Any],
    ) -> UUID:
        payload = job["input_payload"]
        candidate_id = uuid4()
        connection.execute(
            insert(candidates).values(
                id=candidate_id,
                test_case_id=UUID(payload["case_id"]),
                base_revision_id=UUID(payload["base_revision_id"]),
                generation_job_id=job["id"],
                instruction=payload["instruction"],
                proposed_snapshot=candidate["proposed"],
                field_diff=candidate["diff"],
                reason=candidate["reason"],
                status="pending",
                created_by=job["account_id"],
                created_at=datetime.now(UTC),
            )
        )
        connection.execute(
            insert(audit_events).values(
                id=uuid4(),
                space_id=job["space_id"],
                actor_id=job["account_id"],
                action="candidate_revision.created",
                resource_type="test_case",
                resource_id=UUID(payload["case_id"]),
                payload={
                    "candidate_id": str(candidate_id),
                    "job_id": str(job["id"]),
                    "base_revision_id": payload["base_revision_id"],
                },
                created_at=datetime.now(UTC),
            )
        )
        return candidate_id

    def update_conversation_message(
        self,
        connection: Connection,
        message_id: UUID,
        **values: Any,
    ) -> None:
        connection.execute(
            update(conversation_messages)
            .where(conversation_messages.c.id == message_id)
            .values(**values)
        )

    def complete_job_message(
        self,
        connection: Connection,
        job: dict[str, Any],
        *,
        content: str,
        status: str = "completed",
        citations: list[dict[str, Any]] | None = None,
        metadata_values: dict[str, Any] | None = None,
    ) -> None:
        message_id = job["input_payload"].get("assistant_message_id")
        if not message_id:
            return
        values: dict[str, Any] = {"content": content, "status": status}
        if citations is not None:
            values["citations"] = citations
        if metadata_values is not None:
            existing_metadata = (
                connection.scalar(
                    select(conversation_messages.c.metadata).where(
                        conversation_messages.c.id == UUID(str(message_id))
                    )
                )
                or {}
            )
            values["metadata"] = {**existing_metadata, **metadata_values}
        self.update_conversation_message(
            connection,
            UUID(str(message_id)),
            **values,
        )

    def fail_job_message(
        self,
        connection: Connection,
        job_id: UUID,
        error_code: str,
    ) -> None:
        job = self.get_job(connection, job_id)
        friendly_message = generation_failure_message(
            error_code,
            dict(job.get("output_payload") or {}),
        )
        connection.execute(
            update(conversation_messages)
            .where(conversation_messages.c.related_job_id == job_id)
            .values(
                status="failed",
                content=friendly_message,
                metadata=conversation_messages.c.metadata.op("||")(
                    {"error_kind": "provider_or_generation"}
                ),
            )
        )

    def persist_change_set_preview(self, connection, job, items):
        previous = dict(job["input_payload"].get("previous_proposals", {}))
        touched = {item["ref"] for item in items}
        combined = items + [item for ref, item in previous.items() if ref not in touched]
        connection.execute(
            update(case_change_sets)
            .where(
                case_change_sets.c.id == UUID(str(job["input_payload"]["change_set_id"])),
                case_change_sets.c.status == "generating",
            )
            .values(items=combined)
        )

    def persist_change_set(
        self,
        connection: Connection,
        *,
        job: dict[str, Any],
        items: list[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        if job["input_payload"].get("task_revision"):
            items = [
                {**item, "proposal_version": job["input_payload"]["task_revision"]}
                for item in items
            ]
        previous = job["input_payload"].get("previous_proposals", {})
        if previous:
            touched = {item["ref"] for item in items}
            version = max(int(item.get("proposal_version", 1)) for item in previous.values()) + 1
            items = [{**item, "proposal_version": version} for item in items] + [
                {
                    **item,
                    "previous_snapshot": item["proposed_snapshot"],
                    "proposal_version": version,
                }
                for ref, item in previous.items()
                if ref not in touched
            ]
        change_set_id = UUID(str(job["input_payload"]["change_set_id"]))
        # A retry can reuse a failed change set. Never revive a discarded review.
        saved = connection.execute(
            update(case_change_sets)
            .where(
                case_change_sets.c.id == change_set_id,
                case_change_sets.c.status.in_(("generating", "failed")),
            )
            .values(
                status="ready"
                if any(
                    item.get("field_diff") and item.get("status") not in {"applied", "rejected"}
                    for item in items
                )
                else "no_changes",
                items=items,
            )
        )
        if saved.rowcount == 0:
            raise ValueError("change_set_not_writable")

        previous_id = job["input_payload"].get("previous_change_set_id")
        if previous_id:
            replaced = connection.execute(
                update(case_change_sets)
                .where(
                    case_change_sets.c.id == UUID(str(previous_id)),
                    case_change_sets.c.conversation_id
                    == UUID(job["input_payload"]["conversation_id"]),
                    case_change_sets.c.status == "ready",
                )
                .values(status="superseded")
                .returning(case_change_sets.c["items"])
            ).scalar_one_or_none()
            if replaced is not None:
                # The worker input may contain only the selected subset. Retire
                # every old proposal except those carried into the new review.
                retained = {item.get("candidate_revision_id") for item in items}
                expired = [
                    UUID(value) for item in replaced
                    if (value := item.get("candidate_revision_id")) and value not in retained
                ]
                if expired:
                    connection.execute(
                        update(candidates)
                        .where(candidates.c.id.in_(expired), candidates.c.status == "pending")
                        .values(status="rejected")
                    )
                connection.execute(
                    update(conversation_operations)
                    .where(
                        conversation_operations.c.related_change_set_id == UUID(str(previous_id)),
                    )
                    .values(
                        status="cancelled",
                        completed_at=datetime.now(UTC),
                        result=conversation_operations.c.result.op("||")(
                            {
                                "superseded_by": str(change_set_id),
                            }
                        ),
                    )
                )

        return items

    def create_grouped_candidates(self, connection, job, revisions, items):
        # Recheck all pinned pairs together after inference, including unchanged cases.
        # Hold locks only during final persistence and always in the same order.
        current = connection.scalars(
            select(test_cases.c.id)
            .where(*self._rewrite_scope(job["space_id"], revisions))
            .order_by(test_cases.c.id)
            .with_for_update(read=True)
        )
        if set(current) != revisions.keys():
            raise ValueError("base_revision_not_found")
        rows = []
        for item in items:
            if item["target_type"] != "formal" or not item["field_diff"]:
                continue
            case_id = UUID(item["test_case_id"])
            candidate_id = uuid4()
            item["candidate_revision_id"] = str(candidate_id)
            rows.append(
                dict(
                    id=candidate_id,
                    test_case_id=case_id,
                    base_revision_id=revisions[case_id],
                    generation_job_id=job["id"],
                    instruction=job["input_payload"]["instruction"],
                    proposed_snapshot=item["proposed_snapshot"],
                    field_diff=item["field_diff"],
                    reason=item["reason"],
                    status="pending",
                    created_by=job["account_id"],
                    created_at=datetime.now(UTC),
                )
            )
        if rows:
            connection.execute(insert(candidates).values(rows))

    @staticmethod
    def is_integration_generation(job: dict[str, Any]) -> bool:
        return bool(job.get("input_payload", {}).get("integration_generation_id"))

    def _integration_rows(
        self,
        connection: Connection,
        job: dict[str, Any],
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        payload = dict(job.get("input_payload") or {})
        generation_id = payload.get("integration_generation_id")
        project_id = payload.get("integration_case_project_id")
        if not generation_id or not project_id:
            return None
        generation = (
            connection.execute(
                select(case_generation_sessions).where(
                    case_generation_sessions.c.id == UUID(str(generation_id))
                )
            )
            .mappings()
            .one_or_none()
        )
        project = (
            connection.execute(
                select(case_projects).where(case_projects.c.id == UUID(str(project_id)))
            )
            .mappings()
            .one_or_none()
        )
        if generation is None or project is None:
            raise RuntimeError("integration_generation_context_not_found")
        return dict(generation), dict(project)

    def _queue_integration_callback(
        self,
        connection: Connection,
        job: dict[str, Any],
        event_type: str,
        aggregate_id: str,
        payload: dict[str, Any],
    ) -> None:
        input_payload = job.get("input_payload", {})
        subscribed_events = input_payload.get("integration_callback_events")
        if subscribed_events is not None and event_type not in subscribed_events:
            return
        callback_url = str(input_payload.get("integration_callback_url") or "").strip()
        if not callback_url:
            base_url = str(input_payload.get("integration_callback_base_url") or "").rstrip("/")
            if not base_url:
                raise RuntimeError("integration_callback_url_missing")
            callback_url = f"{base_url}/api/case-service/callbacks/{event_type}"
        event_time = datetime.now(UTC)
        event_id = uuid4()
        callback_payload = {**payload, "event_id": str(event_id)}
        correlation_id = input_payload.get("integration_callback_correlation_id")
        if correlation_id:
            callback_payload["callback_correlation_id"] = correlation_id
        connection.execute(
            insert(callback_deliveries).values(
                id=uuid4(),
                event_id=event_id,
                event_type=event_type,
                aggregate_id=aggregate_id,
                callback_url=callback_url,
                payload=callback_payload,
                status="pending",
                attempts=0,
                next_attempt_at=event_time,
                created_at=event_time,
            )
        )

    def update_integration_generation_progress(
        self,
        connection: Connection,
        job: dict[str, Any],
        *,
        stage: str,
        progress: int,
    ) -> None:
        rows = self._integration_rows(connection, job)
        if rows is None:
            return
        generation, project = rows
        event_time = datetime.now(UTC)
        callback_status = "awaiting_review" if stage == "quality.completed" else "generating"
        connection.execute(
            update(case_generation_sessions)
            .where(case_generation_sessions.c.id == generation["id"])
            .values(status=callback_status, updated_at=event_time, error_code=None)
        )
        self._queue_integration_callback(
            connection,
            job,
            "generation-status",
            generation["public_id"],
            {
                "target_type": project["target_type"],
                "target_id": project["target_id"],
                "case_project_id": project["public_id"],
                "case_generation_id": generation["public_id"],
                "generation_status": callback_status,
                "generation_stage": stage,
                "generation_progress": progress,
                "generation_updated_at": event_time.isoformat(),
                "case_platform_url": job["input_payload"]["integration_case_platform_url"],
            },
        )

    @staticmethod
    def _integration_levels(drafts: list[dict[str, Any]]) -> list[str]:
        risk_words = ("稳定", "性能", "压力", "长时间", "兼容", "隐私", "安全")
        levels = []
        for draft in drafts:
            searchable = " ".join(
                (
                    str(draft.get("title", "")),
                    str(draft.get("case_type", "")),
                    " ".join(str(item) for item in draft.get("tags", [])),
                )
            )
            if any(word in searchable for word in risk_words):
                levels.append("L4")
            elif str(draft.get("priority")) == "P0":
                levels.append("L0")
            else:
                levels.append("L2")
        if len(levels) >= 3:
            levels[0] = "L0"
            levels[len(levels) // 2] = "L2"
            levels[-1] = "L4"
        return levels

    def persist_integration_generation(
        self,
        connection: Connection,
        job: dict[str, Any],
        output: dict[str, Any],
    ) -> list[str]:
        rows = self._integration_rows(connection, job)
        if rows is None:
            return []
        generation, project = rows
        event_time = datetime.now(UTC)
        drafts = list(output.get("test_cases") or [])
        levels = self._integration_levels(drafts)
        existing_rows = list(
            connection.execute(
                select(test_cases, collection_items.c.position)
                .join(
                    collection_items,
                    collection_items.c.test_case_id == test_cases.c.id,
                )
                .where(collection_items.c.collection_id == project["collection_id"])
            ).mappings()
        )
        cases_by_key = {str(item["case_key"]): dict(item) for item in existing_rows}
        if existing_rows:
            connection.execute(
                update(test_cases)
                .where(test_cases.c.id.in_([item["id"] for item in existing_rows]))
                .values(deleted_at=event_time)
            )
        case_ids: list[str] = []
        summary_cases: dict[str, dict[str, Any]] = {}
        for index, (draft, level) in enumerate(zip(drafts, levels, strict=True), 1):
            case_key = f"{project['public_id']}-CASE-{index:03d}"
            existing = cases_by_key.get(case_key)
            case_id = UUID(str(existing["id"])) if existing else uuid4()
            revision_id = uuid4()
            if existing:
                revision_number = (
                    connection.scalar(
                        select(func.max(test_case_revisions.c.revision_number)).where(
                            test_case_revisions.c.test_case_id == case_id
                        )
                    )
                    or 0
                ) + 1
            else:
                revision_number = 1
                connection.execute(
                    insert(test_cases).values(
                        id=case_id,
                        space_id=project["space_id"],
                        case_key=case_key,
                        current_revision_id=None,
                        deleted_at=None,
                        created_at=event_time,
                    )
                )
                connection.execute(
                    insert(collection_items).values(
                        id=uuid4(),
                        collection_id=project["collection_id"],
                        test_case_id=case_id,
                        position=index - 1,
                        created_at=event_time,
                    )
                )
            test_domains = [
                value
                for value in (
                    str(draft.get("case_type", "")).strip(),
                    str(draft.get("module", "")).strip(),
                )
                if value
            ][:2]
            automation_type = "automated" if draft.get("automated") else "manual"
            connection.execute(
                insert(test_case_revisions).values(
                    id=revision_id,
                    test_case_id=case_id,
                    revision_number=revision_number,
                    title=draft["title"],
                    module=draft.get("module", ""),
                    case_type=draft.get("case_type", "功能"),
                    priority=draft.get("priority", "P1"),
                    tags=draft.get("tags", []),
                    preconditions=draft.get("preconditions", []),
                    steps=[
                        {
                            "id": str(step.get("id") or uuid4()),
                            "action": step["action"],
                            "expected": step["expected"],
                        }
                        for step in draft.get("steps", [])
                    ],
                    source_refs=draft.get("source_refs", []),
                    execution_level=level,
                    test_domains=test_domains,
                    automation_type=automation_type,
                    created_at=event_time,
                )
            )
            connection.execute(
                update(test_cases)
                .where(test_cases.c.id == case_id)
                .values(current_revision_id=revision_id, deleted_at=None)
            )
            connection.execute(
                insert(case_generation_cases).values(
                    id=uuid4(),
                    case_generation_id=generation["id"],
                    test_case_id=case_id,
                    revision_id=revision_id,
                    position=index - 1,
                    created_at=event_time,
                )
            )
            case_ids.append(str(case_id))
            summary_cases[case_key] = {
                "stage": level,
                "test_domain": test_domains,
                "title": draft["title"],
                "automation_type": automation_type,
            }
        connection.execute(
            update(case_generation_sessions)
            .where(case_generation_sessions.c.id == generation["id"])
            .values(status="approved", updated_at=event_time, error_code=None)
        )
        base_payload = {
            "target_type": project["target_type"],
            "target_id": project["target_id"],
            "case_project_id": project["public_id"],
            "case_generation_id": generation["public_id"],
            "generation_status": "approved",
            "generation_updated_at": event_time.isoformat(),
            "case_platform_url": job["input_payload"]["integration_case_platform_url"],
        }
        self._queue_integration_callback(
            connection,
            job,
            "generation-status",
            generation["public_id"],
            {**base_payload, "generation_stage": "completed", "generation_progress": 100},
        )
        self._queue_integration_callback(
            connection,
            job,
            "case-summary",
            generation["public_id"],
            {**base_payload, "cases": summary_cases},
        )
        return case_ids

    def finish_integration_generation(
        self,
        connection: Connection,
        job: dict[str, Any],
        *,
        status: str,
        error_code: str | None = None,
    ) -> None:
        rows = self._integration_rows(connection, job)
        if rows is None:
            return
        generation, project = rows
        event_time = datetime.now(UTC)
        connection.execute(
            update(case_generation_sessions)
            .where(case_generation_sessions.c.id == generation["id"])
            .values(status=status, updated_at=event_time, error_code=error_code)
        )
        self._queue_integration_callback(
            connection,
            job,
            "generation-status",
            generation["public_id"],
            {
                "target_type": project["target_type"],
                "target_id": project["target_id"],
                "case_project_id": project["public_id"],
                "case_generation_id": generation["public_id"],
                "generation_status": status,
                "generation_stage": status,
                "generation_progress": 100 if status in {"failed", "cancelled"} else 25,
                "generation_updated_at": event_time.isoformat(),
                "case_platform_url": job["input_payload"]["integration_case_platform_url"],
                "error_code": error_code,
            },
        )

    def publish(self, job_id: UUID, event: dict[str, Any]) -> None:
        key = f"casepilot:generation:{job_id}:events"
        self.redis.rpush(key, json.dumps(event, ensure_ascii=False))
        self.redis.expire(key, 24 * 3600)
