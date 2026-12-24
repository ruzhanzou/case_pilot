from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID, uuid4

from pgvector.sqlalchemy import HALFVEC
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Computed,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class ExecutionStatus(StrEnum):
    NOT_RUN = "not_run"
    RUNNING = "running"
    PASSED = "passed"
    FAILED = "failed"
    SKIPPED = "skipped"
    BLOCKED = "blocked"


class GenerationStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    AWAITING_INPUT = "awaiting_input"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


def enum_values(enum_class: type[StrEnum]) -> list[str]:
    return [item.value for item in enum_class]


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )


class TaskOutbox(TimestampMixin, Base):
    """A Celery message committed atomically with the state that requires it."""

    __tablename__ = "task_outbox"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    task_name: Mapped[str] = mapped_column(String(160), nullable=False)
    task_args: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    task_id: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(24), default="pending", nullable=False, index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_error: Mapped[str | None] = mapped_column(String(240))
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
        index=True,
    )
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Account(TimestampMixin, Base):
    __tablename__ = "accounts"
    __table_args__ = (
        UniqueConstraint("email", name="uq_accounts_email"),
        Index("ix_accounts_email", "email", unique=True),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(320), nullable=False)
    display_name: Mapped[str] = mapped_column(String(120), nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)


class AccountSession(TimestampMixin, Base):
    __tablename__ = "account_sessions"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    account_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Space(TimestampMixin, Base):
    __tablename__ = "spaces"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)


class SpaceMembership(TimestampMixin, Base):
    __tablename__ = "space_memberships"
    __table_args__ = (UniqueConstraint("space_id", "account_id", name="uq_space_membership"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    account_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role: Mapped[str] = mapped_column(String(24), nullable=False, default="owner")


class AssetAccessToken(TimestampMixin, Base):
    __tablename__ = "asset_access_tokens"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    membership_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("space_memberships.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    scopes: Mapped[list[str]] = mapped_column(JSONB, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CaseCollection(TimestampMixin, Base):
    __tablename__ = "case_collections"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    reference_version: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0", nullable=False
    )
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    custom_fields: Mapped[dict[str, str]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    mind_map_notes: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CollectionContextPack(Base):
    """Current private context for one account in one collection."""

    __tablename__ = "collection_context_packs"

    collection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("case_collections.id", ondelete="CASCADE"),
        primary_key=True,
    )
    account_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True,
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    data: Mapped[dict] = mapped_column(JSONB, nullable=False)


class ContextEdition(Base):
    """Immutable input, published only by the initiating conversation."""

    __tablename__ = "context_editions"
    collection_id: Mapped[UUID] = mapped_column(
        ForeignKey("case_collections.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[UUID] = mapped_column(
        ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    project: Mapped[str] = mapped_column(Text, primary_key=True)
    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("conversations.id", ondelete="SET NULL"))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    data: Mapped[dict] = mapped_column(JSONB)


class CollectionReference(Base):
    __tablename__ = "collection_references"

    collection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="CASCADE"),
        primary_key=True,
    )
    source_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("knowledge_sources.id"), primary_key=True
    )


class TestCase(TimestampMixin, Base):
    __tablename__ = "test_cases"
    __table_args__ = (
        UniqueConstraint("space_id", "case_key", name="uq_test_case_space_key"),
        Index(
            "ix_test_case_key_search",
            "case_key",
            postgresql_using="gin",
            postgresql_ops={"case_key": "gin_trgm_ops"},
        ),
        Index(
            "ix_test_case_live_page",
            "space_id",
            "created_at",
            "id",
            postgresql_include=["current_revision_id"],
            postgresql_where=text("deleted_at IS NULL"),
        ),
        Index(
            "ix_test_case_live_space_id",
            "space_id",
            "id",
            postgresql_include=["current_revision_id"],
            postgresql_where=text("deleted_at IS NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    case_key: Mapped[str] = mapped_column(String(40), nullable=False)
    # Import provenance belongs to the case, independent of its editable revisions.
    import_fields: Mapped[dict[str, str]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    current_revision_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_case_revisions.id", ondelete="SET NULL", use_alter=True),
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TestCaseRevision(TimestampMixin, Base):
    __tablename__ = "test_case_revisions"
    __table_args__ = (
        Index(
            "ix_case_revision_management_text",
            "management_search_text",
            postgresql_using="gin",
            postgresql_ops={"management_search_text": "gin_trgm_ops"},
        ),
        Index(
            "ix_case_revision_reuse_text",
            "reuse_search_text",
            postgresql_using="gin",
            postgresql_ops={"reuse_search_text": "gin_trgm_ops"},
        ),
        Index(
            "ix_case_revision_reuse_search",
            text(
                "(title || ' ' || module || ' ' || preconditions:"
                ":text || ' ' || steps::text) gin_trgm_ops"
            ),
            postgresql_using="gin",
        ),
        UniqueConstraint(
            "test_case_id",
            "revision_number",
            name="uq_test_case_revision_number",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    revision_number: Mapped[int] = mapped_column(nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    management_search_text: Mapped[str] = mapped_column(
        Text,
        Computed(
            "title || ' ' || module || ' ' || case_type || ' "
            "' || priority || ' ' || COALESCE(source_refs->0-"
            ">>'label', '') || ' ' || tags::text || ' ' || te"
            "st_domains::text",
            persisted=True,
        ),
    )
    reuse_search_text: Mapped[str] = mapped_column(
        Text,
        Computed(
            "title || ' ' || module || ' ' || preconditions::text || ' ' || steps::text",
            persisted=True,
        ),
    )
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    module: Mapped[str] = mapped_column(String(4000), default="", nullable=False)
    priority: Mapped[str] = mapped_column(String(8), default="P1", nullable=False)
    case_type: Mapped[str] = mapped_column(String(40), default="功能", nullable=False)
    tags: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    preconditions: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    steps: Mapped[list[dict[str, str]]] = mapped_column(JSONB, default=list, nullable=False)
    source_refs: Mapped[list[dict[str, str]]] = mapped_column(JSONB, default=list, nullable=False)
    execution_level: Mapped[str] = mapped_column(String(4), default="L0", nullable=False)
    test_domains: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    automation_type: Mapped[str] = mapped_column(String(24), default="manual", nullable=False)
    automation_cases: Mapped[list[dict[str, str]]] = mapped_column(
        JSONB, default=list, nullable=False
    )


class CollectionCaseMembership(TimestampMixin, Base):
    __tablename__ = "collection_case_memberships"
    __table_args__ = (
        UniqueConstraint(
            "collection_id",
            "test_case_id",
            name="uq_collection_case_membership",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    collection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    position: Mapped[int] = mapped_column(default=0, nullable=False)


class Playlist(TimestampMixin, Base):
    __tablename__ = "playlists"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    creator_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )


class PlaylistCaseMembership(TimestampMixin, Base):
    __tablename__ = "playlist_case_memberships"
    __table_args__ = (UniqueConstraint("playlist_id", "test_case_id", name="uq_playlist_case"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    playlist_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("playlists.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    # Null retains legacy live-playlist behavior; agent-created playlists pin revisions.
    revision_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("test_case_revisions.id", ondelete="RESTRICT")
    )
    position: Mapped[int] = mapped_column(nullable=False)


class PlaylistSourceCollection(TimestampMixin, Base):
    __tablename__ = "playlist_source_collections"
    __table_args__ = (
        UniqueConstraint("playlist_id", "collection_id", name="uq_playlist_source_collection"),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    playlist_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("playlists.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    collection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    position: Mapped[int] = mapped_column(nullable=False)


class ExecutionRun(TimestampMixin, Base):
    __tablename__ = "execution_runs"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    collection_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
    )
    playlist_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("playlists.id", ondelete="SET NULL"),
        index=True,
    )
    source_type: Mapped[str] = mapped_column(String(24), default="collection", nullable=False)
    source_name: Mapped[str] = mapped_column(String(160), nullable=False)
    source_collection_count: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    executor_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    description: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="active", nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ExecutionRunAssignee(TimestampMixin, Base):
    __tablename__ = "execution_run_assignees"
    __table_args__ = (UniqueConstraint("run_id", "account_id", name="uq_execution_run_assignee"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("execution_runs.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    account_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )


class ExecutionRecord(TimestampMixin, Base):
    __tablename__ = "execution_records"
    __table_args__ = (UniqueConstraint("run_id", "test_case_id", name="uq_execution_run_case"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("execution_runs.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_cases.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    revision_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_case_revisions.id", ondelete="RESTRICT"),
        nullable=False,
    )
    assignee_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    updated_by_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
        index=True,
    )
    status: Mapped[ExecutionStatus] = mapped_column(
        Enum(ExecutionStatus, name="execution_status", values_callable=enum_values),
        default=ExecutionStatus.NOT_RUN,
        nullable=False,
        index=True,
    )
    completed_step_ids: Mapped[list[str]] = mapped_column(
        JSONB,
        default=list,
        nullable=False,
    )
    actual_result: Mapped[str] = mapped_column(Text, default="", nullable=False)
    defect_ref: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    logs: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    artifacts: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )


class CaseProject(TimestampMixin, Base):
    __tablename__ = "case_projects"
    __table_args__ = (
        UniqueConstraint("public_id", name="case_projects_public_id_key"),
        UniqueConstraint(
            "space_id",
            "source_system",
            "target_type",
            "target_id",
            name="uq_case_project_external_target",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    public_id: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("spaces.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("accounts.id", ondelete="RESTRICT"), nullable=False
    )
    collection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
    )
    source_system: Mapped[str] = mapped_column(String(40), nullable=False)
    target_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    target_id: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
    target_key: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    linked_fr_ids: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    linked_qpm_ids: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    test_context: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    platform_link_expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


class CaseGenerationSession(TimestampMixin, Base):
    __tablename__ = "case_generation_sessions"
    __table_args__ = (UniqueConstraint("public_id", name="case_generation_sessions_public_id_key"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    public_id: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    case_project_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("case_projects.id", ondelete="CASCADE"), nullable=False
    )
    generation_job_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("generation_jobs.id", ondelete="SET NULL"), unique=True
    )
    status: Mapped[str] = mapped_column(
        String(32), default="generating", nullable=False, index=True
    )
    error_code: Mapped[str | None] = mapped_column(String(120))
    callback_url: Mapped[str | None] = mapped_column(Text)
    callback_events: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    callback_correlation_id: Mapped[str | None] = mapped_column(String(200))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False
    )


class CaseGenerationCase(TimestampMixin, Base):
    __tablename__ = "case_generation_cases"
    __table_args__ = (
        UniqueConstraint(
            "case_generation_id",
            "test_case_id",
            name="uq_case_generation_case",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    case_generation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_generation_sessions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_cases.id", ondelete="CASCADE"),
        nullable=False,
    )
    revision_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_case_revisions.id", ondelete="CASCADE"),
        nullable=False,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)


class IntegrationTask(TimestampMixin, Base):
    __tablename__ = "integration_tasks"
    __table_args__ = (UniqueConstraint("public_id", name="integration_tasks_public_id_key"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    public_id: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    task_request_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), unique=True, nullable=False)
    case_project_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("case_projects.id", ondelete="CASCADE"), nullable=False
    )
    case_generation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_generation_sessions.id", ondelete="CASCADE"),
        nullable=False,
    )
    playlist_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("playlists.id", ondelete="CASCADE"), nullable=False
    )
    execution_run_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("execution_runs.id", ondelete="SET NULL"), unique=True
    )
    tester: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    execution_notes: Mapped[str] = mapped_column(Text, default="", nullable=False)
    task_context: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    callback_url: Mapped[str | None] = mapped_column(Text)
    callback_events: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    callback_correlation_id: Mapped[str | None] = mapped_column(String(200))
    selected_level: Mapped[str] = mapped_column(String(4), default="L4", nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), default="pending_confirmation", nullable=False, index=True
    )
    logs: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    artifacts: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False, index=True
    )


class PlaylistCreationSession(TimestampMixin, Base):
    __tablename__ = "playlist_creation_sessions"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    case_project_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_projects.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    creator_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="RESTRICT"),
        nullable=False,
        index=True,
    )
    playlist_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("playlists.id", ondelete="SET NULL"), unique=True
    )
    test_target: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    case_collections: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    playlist_draft: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    callback_url: Mapped[str] = mapped_column(Text, nullable=False)
    callback_events: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    callback_correlation_id: Mapped[str | None] = mapped_column(String(200))
    callback_context: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), default="pending_user_action", nullable=False, index=True
    )
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False
    )


class TestToolLease(TimestampMixin, Base):
    __tablename__ = "test_tool_leases"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    integration_task_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("integration_tasks.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
    )
    account_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False
    )
    worker_id: Mapped[str] = mapped_column(String(160), nullable=False)
    lease_token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False
    )


class IntegrationUpdate(TimestampMixin, Base):
    __tablename__ = "integration_updates"

    update_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    integration_task_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("integration_tasks.id", ondelete="CASCADE"), nullable=False
    )
    response_payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)


class CallbackDelivery(TimestampMixin, Base):
    __tablename__ = "callback_deliveries"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    event_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), unique=True, nullable=False)
    event_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    aggregate_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    callback_url: Mapped[str] = mapped_column(Text, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="pending", nullable=False, index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    next_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False, index=True
    )
    last_error: Mapped[str | None] = mapped_column(Text)
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class GenerationJob(TimestampMixin, Base):
    __tablename__ = "generation_jobs"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    account_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
        index=True,
    )
    operation: Mapped[str] = mapped_column(String(32), default="generate", nullable=False)
    collection_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="CASCADE"),
        index=True,
    )
    status: Mapped[GenerationStatus] = mapped_column(
        Enum(
            GenerationStatus,
            name="generation_status",
            values_callable=enum_values,
        ),
        default=GenerationStatus.QUEUED,
        nullable=False,
        index=True,
    )
    stage: Mapped[str] = mapped_column(String(80), default="queued", nullable=False)
    input_payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    output_payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(120))


class Conversation(TimestampMixin, Base):
    __tablename__ = "conversations"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    collection_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_collections.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    account_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
        index=True,
    )
    title: Mapped[str] = mapped_column(String(240), default="新对话", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="active", nullable=False)
    context: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )


class CollectionCodexThread(Base):
    """Only a committed last_turn_id authorizes another native turn."""

    __tablename__ = "collection_codex_threads"

    collection_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("case_collections.id", ondelete="CASCADE"),
        primary_key=True,
    )
    version: Mapped[int] = mapped_column(Integer, server_default="0", nullable=False)
    reset_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    thread_id: Mapped[str | None] = mapped_column(Text, unique=True)
    last_turn_id: Mapped[str | None] = mapped_column(Text)
    last_run_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("workbench_runs.id", ondelete="SET NULL")
    )
    scope_hash: Mapped[str | None] = mapped_column(String(64))
    state_hash: Mapped[str | None] = mapped_column(String(64))
    # No SET NULL on deletion. Losing the owner must never make a private thread public.
    private_conversation_id: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))


class WorkspaceTestBrief(TimestampMixin, Base):
    __tablename__ = "workspace_test_briefs"
    design: Mapped[dict | None] = mapped_column(JSONB)
    __table_args__ = (
        UniqueConstraint(
            "conversation_id",
            "version",
            name="uq_workspace_test_brief_version",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    source_operation_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversation_operations.id", ondelete="SET NULL"),
        index=True,
    )
    reference_binding: Mapped[dict] = mapped_column(
        JSONB,
        default=dict,
        server_default=text("'{}'::jsonb"),
        nullable=False,
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    content: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    markdown_content: Mapped[str] = mapped_column(Text, default="", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="draft", nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
    )
    confirmed_by: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
    )
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class WorkspaceCandidate(TimestampMixin, Base):
    __tablename__ = "workspace_candidates"
    revisions: Mapped[list | None] = mapped_column(JSONB)
    adoption: Mapped[dict | None] = mapped_column(JSONB)
    __table_args__ = (
        UniqueConstraint(
            "conversation_id",
            "ref",
            "version",
            name="uq_workspace_candidate_version",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    generation_job_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="SET NULL"),
        index=True,
    )
    ref: Mapped[str] = mapped_column(String(160), nullable=False)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    snapshot: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    included: Mapped[bool] = mapped_column(default=True, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="candidate", nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )


class ConversationMessage(TimestampMixin, Base):
    __tablename__ = "conversation_messages"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    intent: Mapped[str | None] = mapped_column(String(32), index=True)
    intent_confidence: Mapped[float | None] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(32), default="completed", nullable=False)
    target_case_ids: Mapped[list[str]] = mapped_column(JSONB, default=list, nullable=False)
    related_job_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="SET NULL"),
        index=True,
    )
    citations: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    message_metadata: Mapped[dict] = mapped_column(
        "metadata",
        JSONB,
        default=dict,
        nullable=False,
    )


class ConversationOperation(TimestampMixin, Base):
    __tablename__ = "conversation_operations"
    __table_args__ = (
        UniqueConstraint(
            "message_id",
            "sequence",
            name="uq_conversation_operation_sequence",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    message_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversation_messages.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    intent: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    confidence: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="queued", nullable=False)
    target: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    result: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    requires_confirmation: Mapped[bool] = mapped_column(default=False, nullable=False)
    related_job_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="SET NULL"),
        index=True,
    )
    related_change_set_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("case_change_sets.id", ondelete="SET NULL"),
        index=True,
    )
    error_code: Mapped[str | None] = mapped_column(String(120))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CaseChangeSet(TimestampMixin, Base):
    __tablename__ = "case_change_sets"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("conversations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    generation_job_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="SET NULL"),
        index=True,
    )
    reference_binding: Mapped[dict] = mapped_column(
        JSONB, default=dict, server_default="{}", nullable=False
    )
    instruction: Mapped[str] = mapped_column(Text, nullable=False)
    scope: Mapped[str] = mapped_column(String(32), default="current", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="generating", nullable=False)
    items: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))
    applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class GenerationArtifact(TimestampMixin, Base):
    __tablename__ = "generation_artifacts"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    generation_job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    requirement_analysis: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    feature_points: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    test_points: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    open_questions: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    quality_report: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    model_metadata: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    coverage_matrix: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    test_cases: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    source_refs: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)


class KnowledgeSource(TimestampMixin, Base):
    __tablename__ = "knowledge_sources"
    __table_args__ = (Index("ix_knowledge_sources_space_status", "space_id", "status"),)

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    account_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="SET NULL"),
    )
    reference_revision: Mapped[int] = mapped_column(
        Integer, default=1, server_default="1", nullable=False
    )
    name: Mapped[str] = mapped_column(String(240), nullable=False)
    kind: Mapped[str] = mapped_column(String(32), default="upload", nullable=False)
    persistence: Mapped[str] = mapped_column(String(24), default="space", nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="uploaded", nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(160))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class KnowledgeDocument(TimestampMixin, Base):
    __tablename__ = "knowledge_documents"
    __table_args__ = (
        Index("ix_knowledge_documents_space_status", "space_id", "status"),
        Index("ix_knowledge_documents_source_id", "source_id"),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    source_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("knowledge_sources.id", ondelete="CASCADE"),
        nullable=False,
    )
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    original_name: Mapped[str] = mapped_column(String(300), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(160), nullable=False)
    storage_key: Mapped[str] = mapped_column(String(160), nullable=False, unique=True)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="uploaded", nullable=False)
    error_code: Mapped[str | None] = mapped_column(String(160))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class KnowledgeChunk(TimestampMixin, Base):
    __tablename__ = "knowledge_chunks"
    __table_args__ = (
        Index("ix_knowledge_chunks_scope", "space_id", "source_id", "document_id"),
        Index(
            "ix_knowledge_chunks_search_trgm",
            "search_text",
            postgresql_using="gin",
            postgresql_ops={"search_text": "gin_trgm_ops"},
        ),
        Index(
            "ix_knowledge_chunks_embedding_hnsw",
            "embedding",
            postgresql_using="hnsw",
            postgresql_ops={"embedding": "halfvec_cosine_ops"},
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    document_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("knowledge_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    source_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("knowledge_sources.id", ondelete="CASCADE"),
        nullable=False,
    )
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    parent_chunk_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("knowledge_chunks.id", ondelete="SET NULL"),
    )
    chunk_type: Mapped[str] = mapped_column(String(16), nullable=False)
    ordinal: Mapped[int] = mapped_column(Integer, nullable=False)
    section_path: Mapped[str] = mapped_column(String(1000), default="", nullable=False)
    locator: Mapped[str] = mapped_column(String(500), default="", nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    contextual_content: Mapped[str] = mapped_column(Text, nullable=False)
    search_text: Mapped[str] = mapped_column(Text, nullable=False)
    token_count: Mapped[int] = mapped_column(Integer, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(HALFVEC(2048))
    chunk_metadata: Mapped[dict] = mapped_column(
        "metadata",
        JSONB,
        default=dict,
        nullable=False,
    )


class GenerationJobStage(TimestampMixin, Base):
    __tablename__ = "generation_job_stages"
    __table_args__ = (
        UniqueConstraint(
            "generation_job_id",
            "stage",
            "attempt",
            name="uq_generation_job_stage_attempt",
        ),
        Index(
            "ix_generation_job_stages_job_stage",
            "generation_job_id",
            "stage",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    generation_job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="CASCADE"),
        nullable=False,
    )
    stage: Mapped[str] = mapped_column(String(80), nullable=False)
    attempt: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    input_payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    output_payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    prompt_version: Mapped[str] = mapped_column(String(40), default="v1", nullable=False)
    schema_version: Mapped[str] = mapped_column(String(40), default="v1", nullable=False)
    model: Mapped[str] = mapped_column(String(160), default="", nullable=False)
    latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    token_usage: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    input_hash: Mapped[str] = mapped_column(String(64), nullable=False)


class GenerationEvidence(TimestampMixin, Base):
    __tablename__ = "generation_evidence"
    __table_args__ = (
        Index(
            "ix_generation_evidence_job_stage",
            "generation_job_id",
            "stage",
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    generation_job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="CASCADE"),
        nullable=False,
    )
    stage: Mapped[str] = mapped_column(String(80), nullable=False)
    chunk_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("knowledge_chunks.id", ondelete="SET NULL"),
    )
    query: Mapped[str] = mapped_column(Text, default="", nullable=False)
    rank: Mapped[int] = mapped_column(Integer, nullable=False)
    scores: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)


class CandidateRevision(TimestampMixin, Base):
    __tablename__ = "candidate_revisions"

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_cases.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    base_revision_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("test_case_revisions.id", ondelete="CASCADE"),
        nullable=False,
    )
    generation_job_id: Mapped[UUID | None] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("generation_jobs.id", ondelete="SET NULL"),
    )
    instruction: Mapped[str] = mapped_column(Text, nullable=False)
    proposed_snapshot: Mapped[dict] = mapped_column(JSONB, nullable=False)
    field_diff: Mapped[list[dict]] = mapped_column(JSONB, default=list, nullable=False)
    reason: Mapped[str] = mapped_column(Text, default="", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="pending", nullable=False)
    created_by: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))


class AuditEvent(TimestampMixin, Base):
    __tablename__ = "audit_events"
    __table_args__ = (
        Index("ix_audit_space_actor", "space_id", "actor_id", "action", "resource_type"),
        Index(
            "ix_audit_case_creator",
            "resource_type",
            "action",
            "resource_id",
            "created_at",
            "id",
            postgresql_include=["actor_id"],
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    space_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True),
        ForeignKey("spaces.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    actor_id: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))
    action: Mapped[str] = mapped_column(String(160), nullable=False)
    resource_type: Mapped[str] = mapped_column(String(120), nullable=False)
    resource_id: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))
    payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)


class WorkspaceCaseLink(TimestampMixin, Base):
    __tablename__ = "workspace_case_links"
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )
    __table_args__ = (
        UniqueConstraint(
            "brief_id", "test_point_id", "test_case_id", name="uq_workspace_point_case"
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    brief_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("workspace_test_briefs.id", ondelete="CASCADE"), index=True
    )
    test_point_id: Mapped[str] = mapped_column(String(200))
    test_case_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("test_cases.id", ondelete="CASCADE"), index=True
    )
    revision_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("test_case_revisions.id", ondelete="CASCADE")
    )
    origin: Mapped[str] = mapped_column(String(20), default="manual")


class ConversationSubmission(TimestampMixin, Base):
    __tablename__ = "conversation_submissions"

    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), primary_key=True
    )
    request_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response: Mapped[dict] = mapped_column(JSONB, nullable=False)


class WorkbenchRun(TimestampMixin, Base):
    """Durable authority and cumulative budget for one real user's agent goal."""

    __tablename__ = "workbench_runs"
    __table_args__ = (
        UniqueConstraint("conversation_id", "request_id", name="uq_workbench_run_request"),
        Index("ix_workbench_run_conversation_status", "conversation_id", "status"),
    )
    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), nullable=False)
    space_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), nullable=False)
    root_message_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("conversation_messages.id"), nullable=False
    )
    request_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="active", nullable=False)
    epoch: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    cursor: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    plan: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    binding: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    checkpoint: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    budget: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    used: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class WorkbenchContinuation(TimestampMixin, Base):
    """A unique domain observation, claimed separately from slow model execution."""

    __tablename__ = "workbench_continuations"
    __table_args__ = (
        UniqueConstraint(
            "run_id",
            "event_kind",
            "source_id",
            "source_version",
            name="uq_workbench_continuation_source",
        ),
        Index("ix_workbench_continuation_status", "status"),
    )
    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("workbench_runs.id", ondelete="CASCADE"), nullable=False
    )
    event_kind: Mapped[str] = mapped_column(String(64), nullable=False)
    source_id: Mapped[str] = mapped_column(String(160), nullable=False)
    source_version: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)
    expected_epoch: Mapped[int] = mapped_column(Integer, nullable=False)
    cursor: Mapped[int] = mapped_column(Integer, nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    receipt: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    claim_token: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)


class WorkbenchReservation(TimestampMixin, Base):
    """Independent first-segment spend; intentionally no uncommitted-root FKs."""

    __tablename__ = "workbench_reservations"
    account_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    conversation_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    request_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    budget: Mapped[dict] = mapped_column(JSONB, nullable=False)
    used: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PlanningReview(TimestampMixin, Base):
    __tablename__ = "planning_reviews"
    __table_args__ = (
        CheckConstraint(
            "requests_used >= 0 AND requests_used <= 2", name="ck_planning_review_budget"
        ),
    )
    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True, default=uuid4)
    conversation_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), index=True
    )
    account_id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), ForeignKey("accounts.id"))
    brief_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("workspace_test_briefs.id")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        server_default=text("now()"),
        nullable=False,
    )
    base_version: Mapped[int] = mapped_column(Integer)
    binding: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(32), default="audit_pending")
    requests_used: Mapped[int] = mapped_column(Integer, default=0)
    data: Mapped[dict] = mapped_column(JSONB, default=dict)
    error_code: Mapped[str | None] = mapped_column(String(80))
    applied_brief_id: Mapped[UUID | None] = mapped_column(PGUUID(as_uuid=True))
