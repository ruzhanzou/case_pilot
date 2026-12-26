from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    StringConstraints,
    field_validator,
    model_serializer,
    model_validator,
)

from casepilot_api.field_constraints import PRIORITY_PATTERN


class ExecutionStatus(StrEnum):
    NOT_RUN = "not_run"
    PASSED = "passed"
    FAILED = "failed"
    SKIPPED = "skipped"
    BLOCKED = "blocked"


class ConversationOperationStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    AWAITING_INTENT = "awaiting_intent"
    AWAITING_COLLECTION = "awaiting_collection"
    AWAITING_TARGET = "awaiting_target"
    AWAITING_CONFIRMATION = "awaiting_confirmation"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"
    SKIPPED = "skipped"


class CaseCollectionLifecycleStatus(StrEnum):
    EMPTY = "empty"
    BRIEF_DRAFTING = "brief_drafting"
    BRIEF_REVIEW = "brief_review"
    GENERATING = "generating"
    CANDIDATE_REVIEW = "candidate_review"
    MAINTENANCE = "maintenance"


def _account_email(identifier: str) -> str:
    # Local usernames share the existing unique email key, never an external domain.
    if "@" in identifier:
        return identifier
    email = f"{identifier}@casepilot.local"
    if len(email) > 320:
        raise ValueError("Local username is too long")
    return email


AccountIdentifier = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        max_length=320,
        pattern=r"^[^@\s\x00]+(@[^@\s\x00]+\.[^@\s\x00]+)?$",
    ),
    AfterValidator(_account_email),
]


class AccountRegistration(BaseModel):
    email: AccountIdentifier
    display_name: str = Field(min_length=2, max_length=120)
    password: str = Field(min_length=10, max_length=128)


class AccountLogin(BaseModel):
    email: AccountIdentifier
    password: str = Field(min_length=1, max_length=128)


class SpaceView(BaseModel):
    id: UUID
    name: str
    description: str
    role: str


class SpaceMemberView(BaseModel):
    account_id: UUID
    email: str
    display_name: str
    role: str
    created_at: datetime


class SpaceMemberAdd(BaseModel):
    email: AccountIdentifier


class AccountView(BaseModel):
    id: UUID
    email: str
    display_name: str
    spaces: list[SpaceView]


CustomFieldKey = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,63}$")]
CollectionFields = Annotated[
    dict[CustomFieldKey, Annotated[str, Field(max_length=200, pattern=r"^[^\x00]*$")]],
    Field(max_length=16),
    AfterValidator(lambda fields: {k: v.strip() for k, v in fields.items() if v.strip()}),
]


class CaseCollectionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=2000)
    custom_fields: CollectionFields = Field(default_factory=dict)


class MindMapNote(BaseModel):
    kind: str = Field(default="text", pattern=r"^(text|module)$")
    id: str = Field(min_length=1, max_length=160, pattern=r"^note-[A-Za-z0-9-]+$")
    parent_id: str = Field(min_length=1, max_length=1000)
    text: str = Field(min_length=1, max_length=4000)
    module: str = Field(default="", max_length=4000)

    @model_serializer(mode="wrap")
    def serialize_kind(self, handler):
        data = handler(self)
        if self.kind == "text":
            data.pop("kind", None)
        return data


class CaseCollectionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    custom_fields: CollectionFields | None = None
    mind_map_notes: list[MindMapNote] | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def validate_note_tree(self):
        notes = self.mind_map_notes or []
        by_id = {note.id: note for note in notes}
        if len(by_id) != len(notes):
            raise ValueError("Duplicate text node IDs")
        for note in notes:
            if not note.text.strip():
                raise ValueError("Text node content cannot be blank")
            seen = {note.id}
            parent = note.parent_id
            while parent.startswith("note-"):
                if parent in seen or parent not in by_id:
                    raise ValueError("Invalid text node parent")
                seen.add(parent)
                parent = by_id[parent].parent_id
            if parent != "collection-root" and not parent.startswith(
                ("module-", "case-", "empty-module")
            ):
                raise ValueError("Invalid text node parent")
        return self


class CollectionCreatorView(BaseModel):
    id: UUID
    display_name: str
    email: str


class CollectionTargetView(BaseModel):
    source_system: str
    target_type: str
    target_id: int
    target_key: str
    title: str
    linked_fr_ids: list[int | str] = Field(default_factory=list)
    linked_qpm_ids: list[int | str] = Field(default_factory=list)


class CaseCollectionView(BaseModel):
    id: UUID
    space_id: UUID
    name: str
    description: str
    custom_fields: dict[str, str] = Field(default_factory=dict)
    mind_map_notes: list[MindMapNote] = Field(default_factory=list)
    case_count: int
    lifecycle_status: CaseCollectionLifecycleStatus
    creator: CollectionCreatorView | None = None
    test_target: CollectionTargetView | None = None
    created_at: datetime


class CaseStepInput(BaseModel):
    id: str | None = Field(default=None, max_length=80)
    action: str = Field(default="", max_length=4000)
    expected: str = Field(default="", max_length=4000)


SOURCE_REF_EXCERPT_MAX_LENGTH = 4000


class SourceRefInput(BaseModel):
    source_id: UUID | None = None
    document_id: UUID | None = None
    chunk_id: UUID | None = None
    label: str = Field(min_length=1, max_length=300)
    locator: str = Field(default="", max_length=500)
    excerpt: str = Field(default="", max_length=SOURCE_REF_EXCERPT_MAX_LENGTH)


class AutomationCaseBinding(BaseModel):
    """One automated test associated with a test case."""

    creator: str = Field(min_length=1, max_length=160, description="自动化用例维护人")
    git: str = Field(min_length=1, max_length=500, description="Git 仓库地址")
    branch: str = Field(min_length=1, max_length=160, description="Git 分支")
    commit: str = Field(min_length=1, max_length=160, description="Git commit SHA")
    case_name: str = Field(
        min_length=1, max_length=500, description="自动化用例名称或仓库内唯一标识"
    )
    update_time: AwareDatetime = Field(description="自动化用例最近更新时间，ISO 8601 格式")
    create_time: AwareDatetime = Field(description="自动化用例创建时间，ISO 8601 格式")

    @model_validator(mode="after")
    def trim_fields(self) -> "AutomationCaseBinding":
        for name in ("creator", "git", "branch", "commit", "case_name"):
            value = getattr(self, name).strip()
            if not value:
                raise ValueError(f"{name} must not be blank")
            setattr(self, name, value)
        if self.update_time < self.create_time:
            raise ValueError("update_time must not precede create_time")
        return self


class AutomationCaseUpload(RootModel[list[AutomationCaseBinding]]):
    """Complete binding list; uploading [] removes all bindings."""

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                [
                    {
                        "creator": "张三",
                        "git": "https://github.com/example/automation.git",
                        "branch": "main",
                        "commit": "8c4f0b4d9a7b6a1e0123456789abcdef01234567",
                        "case_name": "tests/login.py::test_valid_login",
                        "update_time": "2026-09-17T10:30:00+08:00",
                        "create_time": "2026-09-10T09:00:00+08:00",
                    }
                ]
            ]
        }
    )
    root: list[AutomationCaseBinding] = Field(max_length=100)


ImportFields = dict[
    CustomFieldKey,
    Annotated[str, Field(max_length=32767, pattern=r"^[^\x00]*$")],
]


class TestCaseCreate(BaseModel):
    case_key: str | None = Field(default=None, max_length=40)
    import_fields: ImportFields = Field(default_factory=dict, max_length=16)
    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=4000)
    module: str = Field(default="", max_length=4000)
    priority: str = Field(default="P1", pattern=PRIORITY_PATTERN)
    case_type: str = Field(default="功能", max_length=40)
    tags: list[str] = Field(default_factory=list, max_length=20)
    preconditions: list[str] = Field(default_factory=list, max_length=50)
    steps: list[CaseStepInput] = Field(min_length=1, max_length=100)
    source: str = Field(default="人工创建", max_length=500)
    source_refs: list[SourceRefInput] = Field(default_factory=list, max_length=30)
    execution_level: str = Field(default="L0", pattern=r"^L(0|2|4)$")
    test_domains: list[str] = Field(default_factory=list, max_length=20)
    automation_type: str = Field(default="manual", pattern=r"^(manual|automated)$")

    @field_validator("steps")
    @classmethod
    def require_case_content(cls, rows):
        if not any(row.action.strip() for row in rows) or not any(
            row.expected.strip() for row in rows
        ):
            raise ValueError("case_requires_procedure_and_checkpoints")
        return rows


class TestCaseBatchCreate(BaseModel):
    cases: list[TestCaseCreate] = Field(min_length=1, max_length=1000)


class TestCaseUpdate(BaseModel):
    base_revision_id: UUID
    title: str = Field(min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=4000)
    module: str = Field(default="", max_length=4000)
    priority: str = Field(default="P1", pattern=PRIORITY_PATTERN)
    case_type: str = Field(default="功能", max_length=40)
    tags: list[str] = Field(default_factory=list, max_length=20)
    preconditions: list[str] = Field(default_factory=list, max_length=50)
    steps: list[CaseStepInput] = Field(min_length=1, max_length=100)
    source: str = Field(default="人工编辑", max_length=500)
    source_refs: list[SourceRefInput] | None = Field(default=None, max_length=30)
    execution_level: str | None = Field(default=None, pattern=r"^L(0|2|4)$")
    test_domains: list[str] | None = Field(default=None, max_length=20)
    automation_type: str | None = Field(default=None, pattern=r"^(manual|automated)$")

    @field_validator("steps")
    @classmethod
    def require_case_content(cls, rows):
        if not any(row.action.strip() for row in rows) or not any(
            row.expected.strip() for row in rows
        ):
            raise ValueError("case_requires_procedure_and_checkpoints")
        return rows


class TestCaseCreatorView(BaseModel):
    id: UUID
    display_name: str
    email: str


class TestCaseTargetView(BaseModel):
    source_system: str
    target_type: str
    target_id: int
    target_key: str
    title: str
    linked_fr_ids: list[int | str] = Field(default_factory=list)
    linked_qpm_ids: list[int | str] = Field(default_factory=list)


class TestCaseView(BaseModel):
    id: UUID
    case_key: str
    import_fields: dict[str, str] = Field(default_factory=dict)
    collection_ids: list[UUID]
    current_revision_id: UUID
    revision_number: int
    title: str
    description: str = ""
    module: str
    priority: str
    case_type: str
    tags: list[str]
    preconditions: list[str]
    steps: list[CaseStepInput]
    source: str
    source_refs: list[SourceRefInput] = Field(default_factory=list)
    execution_level: str = "L0"
    test_domains: list[str] = Field(default_factory=list)
    automation_type: str = "manual"
    automation_cases: list[AutomationCaseBinding] = Field(default_factory=list)
    creator: TestCaseCreatorView | None = None
    test_targets: list[TestCaseTargetView] = Field(default_factory=list)
    created_at: datetime


class CaseFilterCondition(BaseModel, extra="forbid"):
    field: Literal[
        "title",
        "case_key",
        "module",
        "priority",
        "tags",
        "case_type",
        "preconditions",
        "action",
        "expected",
    ]
    operator: Literal["contains", "not_contains", "equals", "not_equals"]
    value: str = Field(max_length=4000, pattern=r"^[^\x00]*$")


class CaseSearchFilters(BaseModel, extra="forbid"):
    mode: Literal["and", "or"]
    conditions: list[CaseFilterCondition] = Field(max_length=32)


class PlaylistWrite(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    case_ids: list[UUID] = Field(min_length=1, max_length=500)
    source_collection_ids: list[UUID] = Field(min_length=1, max_length=100)


class PlaylistCaseView(BaseModel):
    case_id: UUID
    position: int
    available: bool
    test_case: TestCaseView | None = None


class PlaylistView(BaseModel):
    id: UUID
    space_id: UUID
    name: str
    source_collection_ids: list[UUID]
    source_collection_names: list[str]
    cases: list[PlaylistCaseView]
    case_count: int
    unavailable_case_ids: list[UUID]
    created_at: datetime
    updated_at: datetime


class GenerationStartRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=8000)
    markdown_content: str = Field(default="", max_length=100_000)
    file_names: list[str] = Field(default_factory=list, max_length=10)
    collection_id: UUID
    model_id: str = Field(
        default="auto",
        min_length=1,
        max_length=120,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    document_ids: list[UUID] = Field(default_factory=list, max_length=6)
    knowledge_source_ids: list[UUID] = Field(default_factory=list, max_length=50)
    use_space_knowledge: bool = True


class GenerationJobView(BaseModel):
    analysis_progress: dict | None = None
    planning_preview: dict | None = None
    planning_progress: dict | None = None
    retry_attempt: int | None = None
    batch_start_index: int | None = None
    batch_count: int | None = None
    active_batches: list[dict[str, Any]] = Field(default_factory=list)
    started_at: str | None = None
    generated_count: int | None = None
    total_count: int | None = None
    id: UUID
    status: str
    stage: str
    space_id: UUID
    progress: int = 0
    error_code: str | None = None
    questions: list[dict] = Field(default_factory=list)
    stages: list[dict] = Field(default_factory=list)
    requirement: dict = Field(default_factory=dict)
    feature_points: list[dict] = Field(default_factory=list)
    test_points: list[dict] = Field(default_factory=list)
    test_cases: list[dict] = Field(default_factory=list)
    coverage_matrix: list[dict] = Field(default_factory=list)
    quality: dict = Field(default_factory=dict, description=(
        "Stage check results and notes; passed/score do not certify business semantics or "
        "coverage independently. Candidate adoption does not change this review status."
    ))
    source_refs: list[dict] = Field(default_factory=list)


class GenerationAnswerInput(BaseModel):
    question_id: str = Field(min_length=1, max_length=120)
    answer: str = Field(min_length=1, max_length=8000)


class GenerationAnswersRequest(BaseModel):
    answers: list[GenerationAnswerInput] = Field(min_length=1, max_length=30)


class ConversationCreate(BaseModel):
    space_id: UUID | None = None
    collection_id: UUID | None = None
    title: str = Field(default="新对话", min_length=1, max_length=240)
    knowledge_source_ids: list[UUID] = Field(default_factory=list, max_length=50)
    document_ids: list[UUID] = Field(default_factory=list, max_length=6)
    use_space_knowledge: bool = True


class ConversationTargetSnapshot(BaseModel):
    ref: str = Field(min_length=1, max_length=160)
    version: int = Field(default=1, ge=1)
    snapshot: dict


class ConversationTarget(BaseModel):
    kind: str = Field(pattern=r"^(case|module|condition|previous_result)$")
    collection_id: UUID | None = None
    case_ids: list[UUID] = Field(default_factory=list, max_length=100)
    candidate_refs: list[str] = Field(default_factory=list, max_length=100)
    module: str = Field(default="", max_length=4000)
    condition: str = Field(default="", max_length=1000)
    source_operation_id: UUID | None = None


class ReuseDestination(BaseModel):
    """A proposed output, never permission to create or switch a collection."""
    model_config = ConfigDict(extra="forbid")
    kind: Literal["current", "existing", "new"]
    collection_id: UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=160)

    @model_validator(mode="after")
    def exact_destination(self):
        if self.kind == "new":
            if self.collection_id is not None or not self.name or not self.name.strip():
                raise ValueError("reuse_destination_name_required")
            self.name = self.name.strip()
        elif self.name is not None or (self.kind == "existing" and self.collection_id is None):
            raise ValueError("reuse_destination_id_required")
        elif self.kind == "current" and self.collection_id is not None:
            raise ValueError("reuse_destination_current_has_no_id")
        return self


class SendAttachments(BaseModel):
    preview_only: list[UUID] = Field(default_factory=list, max_length=100)
    document_ids: list[UUID] = Field(min_length=1, max_length=100)


class PointRedesign(BaseModel):
    version: int = Field(ge=1)
    point_id: str = Field(pattern=r"^TP-[A-Za-z0-9_-]{1,64}$")


class ContextEditionScope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_collection_id: UUID
    # A null project pins an unbound workspace. Omitting the field is ambiguous.
    expected_project_id: str | None = Field(min_length=1, max_length=80)


class ConversationMessageCreate(BaseModel):
    # Older clients always review the generated test points first.
    direct_generation: bool = Field(default=False, strict=True)
    codex_thread_version: int | None = Field(default=None, ge=0, strict=True)
    redesign: PointRedesign | None = None
    # Omission keeps the conversation choice. "auto" and "off" are explicit resets.
    internal_project_id: str | None = Field(default=None, min_length=1, max_length=80)
    # Omitted by legacy clients. An explicit empty list disables all optional tools.
    enabled_tool_names: list[Annotated[str, Field(min_length=1, max_length=64)]] | None = None
    context_build_enabled: bool | None = None
    requested_case_count: int | None = Field(default=None, strict=True, ge=1, le=20)
    coverage_report_id: UUID | None = None
    context_pack_version: int | None = Field(default=None, ge=0)
    context_scope: ContextEditionScope | None = None
    context_mode: Literal["requirement", "excel", "assets"] = "requirement"
    context_depth: Literal["quick", "standard", "deep"] = "standard"
    context_confirm_partial: bool = False
    context_restart: bool = False
    workbench_action: Literal[
        "build_context", "generate", "reference_excel",
        "search", "coverage", "fill_gaps", "reference", "rewrite", "regenerate",
    ] | None = None
    reuse_destination: ReuseDestination | None = None
    selection_version: int | None = Field(default=None, ge=0)
    client_request_id: UUID | None = None
    generation_strategy: Literal["select", "generate", "select_and_generate"] | None = None
    prefer_existing_assets: bool = False
    source_collection_ids: list[UUID] = Field(default_factory=list, max_length=100)
    target_scope: str = Field(default="inferred", pattern=r"^(inferred|selected)$")
    content: str = Field(min_length=1, max_length=8000)
    model_id: str = Field(
        default="auto",
        min_length=1,
        max_length=120,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    scope: str = Field(
        default="current",
        pattern=r"^(current|module)$",
    )
    target_case_ids: list[UUID] = Field(default_factory=list, max_length=100)
    target_candidate_snapshots: list[ConversationTargetSnapshot] = Field(
        default_factory=list,
        max_length=100,
    )
    targets: list[ConversationTarget] = Field(default_factory=list, max_length=100)
    knowledge_source_ids: list[UUID] = Field(default_factory=list, max_length=50)
    document_ids: list[UUID] = Field(default_factory=list, max_length=6)
    inherit_attachments: bool = True
    use_space_knowledge: bool = False
    source_operation_id: UUID | None = None
    intent_override: str | None = Field(
        default=None,
        pattern=r"^(CASE_GENERATE|CASE_MODIFY|CASE_DELETE|CASE_QUERY|CASE_REVIEW|CASE_DEDUP|COVERAGE_ANALYZE|KNOWLEDGE_QA|SMALL_TALK|UNRESOLVED)$",
    )

    @model_validator(mode="after")
    def count_for_new_cases_only(self):
        if self.redesign and self.workbench_action != "generate":
            raise ValueError("redesign_requires_generation")
        if self.requested_case_count is not None and self.workbench_action not in {
            "generate", "reference", "reference_excel",
        }:
            raise ValueError("requested_case_count_requires_generation")
        return self


class IntentConfirmationRequest(BaseModel):
    intent: str = Field(
        pattern=r"^(CASE_GENERATE|CASE_MODIFY|CASE_DELETE|CASE_QUERY|CASE_REVIEW|CASE_DEDUP|COVERAGE_ANALYZE|KNOWLEDGE_QA|SMALL_TALK|UNRESOLVED)$"
    )


class ConversationBindingUpdate(BaseModel):
    collection_id: UUID


class ChatPreviewDestination(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    direct_generation: bool = Field(default=False, strict=True)

    collection_id: UUID | None = None
    new_collection_name: str | None = Field(default=None, min_length=1, max_length=160,
                                            pattern=r"^[^\x00]*$")
    custom_fields: CollectionFields = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_choice(self):
        if (self.collection_id is None) == (self.new_collection_name is None):
            raise ValueError("exactly_one_collection_choice_required")
        if self.collection_id and self.custom_fields:
            raise ValueError("collection_fields_require_new_collection")
        return self


class ChatPreviewConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    collection_id: UUID
    selection_version: int = Field(ge=0, strict=True)
    # One-based numbers refer to the original, immutable chat suggestions.
    point_numbers: list[Annotated[int, Field(strict=True, ge=1, le=20)]] | None = Field(
        default=None, min_length=1, max_length=20,
    )


class WorkbenchCollectionConfirmRequest(BaseModel):
    name: str
    collection_id: str | None = None
    custom_fields: CollectionFields = Field(default_factory=dict)


class ConversationOperationCollectionConfirmRequest(BaseModel):
    collection_id: UUID | None = None
    create_collection_name: str | None = Field(default=None, min_length=1, max_length=160)
    create_collection_fields: CollectionFields = Field(default_factory=dict)

    @model_validator(mode="after")
    def require_exactly_one_collection_choice(
        self,
    ) -> "ConversationOperationCollectionConfirmRequest":
        if (self.collection_id is None) == (self.create_collection_name is None):
            raise ValueError("exactly_one_collection_choice_required")
        if self.create_collection_name is not None:
            self.create_collection_name = self.create_collection_name.strip()
        elif self.create_collection_fields:
            raise ValueError("collection_fields_require_new_collection")
        return self


class ConversationOperationContinueRequest(BaseModel):
    collection_id: UUID


class ConversationOperationResumeRequest(BaseModel):
    document_ids: list[UUID] = Field(default_factory=list, max_length=100)
    knowledge_source_ids: list[UUID] = Field(default_factory=list, max_length=100)
    confirm_modification: bool = False
    content: str | None = Field(default=None, min_length=1, max_length=8000)
    intent: str | None = Field(
        default=None,
        pattern=r"^(CASE_GENERATE|CASE_MODIFY|CASE_DELETE|CASE_QUERY|CASE_REVIEW|CASE_DEDUP|COVERAGE_ANALYZE|KNOWLEDGE_QA|SMALL_TALK|UNRESOLVED)$",
    )
    targets: list[ConversationTarget] = Field(default_factory=list, max_length=100)
    target_case_ids: list[UUID] = Field(default_factory=list, max_length=100)
    target_candidate_snapshots: list[ConversationTargetSnapshot] = Field(
        default_factory=list,
        max_length=100,
    )


class ConversationOperationView(BaseModel):
    source_message_id: UUID | None = None
    completed_at: datetime | None = None
    id: UUID
    sequence: int
    intent: str
    confidence: float
    status: ConversationOperationStatus
    target: dict
    payload: dict
    result: dict
    requires_confirmation: bool
    related_job_id: UUID | None
    related_change_set_id: UUID | None
    error_code: str | None
    created_at: datetime


class ConversationOperationPlanView(BaseModel):
    status: str
    source_message_id: UUID | None = None
    current_operation_id: UUID | None = None
    operations: list[ConversationOperationView] = Field(default_factory=list)


class TestBriefContent(BaseModel):
    asset_selection: dict = Field(default_factory=dict)
    generation_strategy: Literal["select", "generate", "select_and_generate"] | None = None
    planning: dict = Field(default_factory=dict)
    test_object: str = Field(default="", max_length=1000)
    test_objective: str = Field(default="", max_length=8000)
    scope: list[str] = Field(default_factory=list, max_length=2000)
    roles: list[str] = Field(default_factory=list, max_length=2000)
    core_flows: list[str] = Field(default_factory=list, max_length=2000)
    business_rules: list[str] = Field(default_factory=list, max_length=2000)
    constraints: list[str] = Field(default_factory=list, max_length=2000)
    risks: list[str] = Field(default_factory=list, max_length=2000)
    coverage_dimensions: list[str] = Field(default_factory=list, max_length=2000)
    assumptions: list[str] = Field(default_factory=list, max_length=2000)
    open_questions: list[dict] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def keep_only_test_object_clarification(self) -> "TestBriefContent":
        pending = self.planning.get("pending_reserved_outputs")
        pending_reason = pending.get("reason") if isinstance(pending, dict) else None
        pending_clarification = pending_reason in {
            "reserved_reuse_mapping_requires_clarification",
            "reserved_reuse_point_budget_requires_clarification",
        }
        scope_clarification = (
            self.planning.get("pending_planning_clarification")
            == {"reason": "coverage_scope_limit"}
            and (self.planning.get("coverage_review") or {}).get("status")
            == "pending_independent_review"
            and "coverage_scope_limit"
            in (self.planning.get("coverage_review") or {}).get("warnings", [])
        )
        if self.planning:
            features = self.planning.get("feature_points", [])
            points = self.planning.get("test_points", [])
            if (
                not isinstance(features, list)
                or not isinstance(points, list)
                or len(features) > 2000
                or len(points) > 2000
                or not all(isinstance(item, dict) for item in [*features, *points])
            ):
                raise ValueError("planning_structure_invalid")
            if not all(isinstance(item.get("id"), str) for item in [*features, *points]):
                raise ValueError("planning_ids_invalid")
            feature_ids = [item.get("id") for item in features]
            point_ids = [item.get("id") for item in points]
            if (
                (not features or not points)
                and not (
                    pending_clarification
                    and not features
                    and not points
                    or scope_clarification
                    and bool(features)
                    and not points
                )
                or len(set(feature_ids)) != len(feature_ids)
                or len(set(point_ids)) != len(point_ids)
            ):
                raise ValueError("planning_ids_invalid")
            for feature in features:
                # Older/model-produced plans may omit a module label. Match the
                # generator's grouping fallback without inventing a new domain.
                if isinstance(feature.get("module"), str) and not feature["module"].strip():
                    feature["module"] = feature.get("name", "")
                if not all(
                    isinstance(feature.get(key), str) and feature[key].strip()
                    for key in ("id", "name", "module")
                ):
                    raise ValueError("planning_feature_invalid")
            for point in points:
                if (
                    not all(
                        isinstance(point.get(key), str) and point[key].strip()
                        for key in ("id", "title")
                    )
                    or not isinstance(point.get("executable", True), bool)
                    or not isinstance(point.get("feature_point_ids"), list)
                    or not point.get("feature_point_ids")
                    or not all(isinstance(ref, str) for ref in point["feature_point_ids"])
                    or set(point["feature_point_ids"]) - set(feature_ids)
                ):
                    raise ValueError("planning_point_invalid")
                if "primary_feature_id" in point and (
                    not isinstance(point["primary_feature_id"], str)
                    or not point["primary_feature_id"].strip()
                    or point["primary_feature_id"] not in point["feature_point_ids"]
                ):
                    raise ValueError("planning_primary_feature_invalid")
                if "boundary_samples" in point:
                    from casepilot_agent.planning_boundary import BoundarySample

                    samples = point["boundary_samples"]
                    if not isinstance(samples, list) or len(samples) > 2000:
                        raise ValueError("planning_boundary_samples_invalid")
                    for sample in samples:
                        parsed = BoundarySample.model_validate(sample)
                        if (
                            "assertion_source_slot" in sample
                            or "assertion_binding" in sample
                            or parsed.assertion_source_ref is None
                            or not parsed.assertion_source_ref.label.strip()
                            or not parsed.assertion_source_ref.excerpt.strip()
                            or not all(
                                value.strip()
                                for value in (parsed.unit, parsed.axis, parsed.time_origin)
                            )
                            or parsed.assertion_feature_id not in point["feature_point_ids"]
                        ):
                            raise ValueError("planning_boundary_sample_canonical_required")
            coverage = self.planning.get("coverage_review") or {}
            quantity_axes = {}
            quantity_contracts = {}
            for batch in coverage.get("batches", []):
                for obligation in batch.get("obligations", []):
                    if "boundary_contract" in obligation:
                        from casepilot_agent.planning_boundary import BoundaryContract

                        value = obligation["boundary_contract"]
                        parsed = BoundaryContract.model_validate(value)
                        if (
                            "source_slot" in value
                            or parsed.source_ref is None
                            or not parsed.source_ref.label.strip()
                            or not parsed.source_ref.excerpt.strip()
                        ):
                            raise ValueError("planning_boundary_contract_canonical_required")
                        if parsed.quantity_axis_id is not None:
                            from casepilot_agent.planning_boundary import boundary_evidence_bindings

                            bindings = boundary_evidence_bindings(
                                {"evidence": [parsed.source_ref.model_dump(mode="json")]}
                            )
                            if not any(
                                all(
                                    getattr(parsed, field) == binding[field]
                                    for field in (
                                        "quantity_axis_id",
                                        "source_literal",
                                        "threshold",
                                        "unit",
                                    )
                                )
                                for binding in bindings
                            ):
                                raise ValueError("planning_boundary_quantity_identity_invalid")
                        for point_id in obligation.get("point_ids", []):
                            quantity_axes.setdefault((point_id, obligation.get("id")), set()).add(
                                parsed.quantity_axis_id
                            )
                            quantity_contracts.setdefault(
                                (point_id, obligation.get("id")), []
                            ).append(parsed)
            for point in points:
                for sample in point.get("boundary_samples", []):
                    actual = sample.get("quantity_axis_id")
                    expected = quantity_axes.get((point["id"], sample["obligation_id"]), set())
                    # Old samples have no new metadata and retain their old semantics.
                    # A new identity is valid only on the same point's linked obligation.
                    if (actual is not None or any(value is not None for value in expected)) and (
                        actual not in expected
                    ):
                        raise ValueError("planning_boundary_quantity_identity_invalid")
                    if actual is not None:
                        from decimal import Decimal

                        coordinate_matches = False
                        for contract in quantity_contracts.get(
                            (point["id"], sample["obligation_id"]), []
                        ):
                            if (
                                actual != contract.quantity_axis_id
                                or sample["unit"] != contract.unit
                            ):
                                continue
                            coordinate = Decimal(str(contract.threshold))
                            if sample["position"] != "at":
                                if (
                                    contract.sampling_step is None
                                    or not contract.sampling_literal.strip()
                                ):
                                    continue
                                direction = -1 if sample["position"] == "before" else 1
                                coordinate += Decimal(str(contract.sampling_step)) * direction
                            if Decimal(str(sample["value"])) == coordinate:
                                coordinate_matches = True
                                break
                        if not coordinate_matches:
                            raise ValueError("planning_boundary_coordinate_invalid")
        self.test_object = self.test_object.strip()
        reserved_questions = [
            question
            for question in self.open_questions
            if (
                (pending_clarification and question.get("id") == pending_reason)
                or (scope_clarification and question.get("id") == "coverage_scope_limit")
            )
            and question.get("blocking") is True
        ]
        self.open_questions = (
            reserved_questions
            if self.test_object
            else [
                {
                    "id": "Q-TEST-OBJECT",
                    "question": "请明确本次需要生成测试用例的测试对象。",
                    "impact": "未指定测试对象，无法确定用例生成范围。",
                    "blocking": True,
                },
                *reserved_questions,
            ]
        )
        return self


class WorkspaceTestBriefView(BaseModel):
    id: UUID
    source_operation_id: UUID | None = None
    version: int
    content: TestBriefContent
    markdown_content: str
    status: str
    confirmed_at: datetime | None
    created_at: datetime


class WorkspaceCandidateView(BaseModel):
    id: UUID
    generation_job_id: UUID | None
    ref: str
    version: int
    position: int
    snapshot: dict
    included: bool
    status: str
    updated_at: datetime


class WorkspaceStateUpdate(BaseModel):
    draft_text: str | None = Field(default=None, max_length=8000)
    draft_base_revision: int | None = Field(default=None, ge=0)
    expected_collection_id: UUID | None = None
    model_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    selected_case_id: str | None = Field(default=None, max_length=160)
    selected_targets: list[dict] | None = Field(default=None, max_length=100)
    context_build_enabled: bool | None = None
    active_view: str | None = Field(default=None, pattern=r"^(list|map|plan|files|context)$")
    search_query: str | None = Field(default=None, max_length=500)
    filters: dict | None = None
    chat_width: int | None = Field(default=None, ge=280, le=720)
    inspector_width: int | None = Field(default=None, ge=280, le=520)
    selected_brief_version: int | None = Field(default=None, ge=1)


class TestBriefCreate(BaseModel):
    base_version: int | None = Field(default=None, ge=1)
    content: TestBriefContent


class TestBriefConfirmRequest(BaseModel):
    reuse_confirmation: Literal["reuse", "fresh"] | None = None
    selected_test_point_ids: list[str] = Field(
        default_factory=list, min_length=1, max_length=2000,
        description="Omit for all eligible points. An explicit selection must be nonempty.",
    )
    version: int = Field(ge=1)
    model_id: str = Field(
        default="auto",
        min_length=1,
        max_length=120,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )


class WorkspaceCandidateUpdate(BaseModel):
    base_version: int = Field(ge=1)
    snapshot: dict | None = None
    included: bool | None = None

    @model_validator(mode="after")
    def require_candidate_change(self) -> "WorkspaceCandidateUpdate":
        if self.snapshot is None and self.included is None:
            raise ValueError("candidate_update_required")
        return self


class WorkspaceCandidateInclusionUpdate(BaseModel):
    expected_collection_id: UUID
    candidate_versions: dict[UUID, Annotated[int, Field(strict=True, ge=1)]] = Field(
        min_length=1, max_length=2000
    )
    included: bool = Field(strict=True)


class WorkspaceCandidateCommitRequest(BaseModel):
    """Adopt the exact reviewed versions as one atomic batch of up to 2000 candidates."""

    expected_collection_id: UUID | None = None
    candidate_ids: list[UUID] = Field(min_length=1, max_length=2000)
    candidate_versions: dict[UUID, Annotated[int, Field(strict=True, ge=1)]] = Field(
        min_length=1, max_length=2000
    )

    @model_validator(mode="after")
    def require_exact_versions(self) -> "WorkspaceCandidateCommitRequest":
        if (len(self.candidate_ids) != len(self.candidate_versions)
                or set(self.candidate_ids) != set(self.candidate_versions)):
            raise ValueError("candidate_version_conflict")
        return self


class ConversationMessageView(BaseModel):
    id: UUID
    role: str
    content: str
    intent: str | None
    intent_confidence: float | None
    status: str
    target_case_ids: list[str]
    related_job_id: UUID | None
    citations: list[dict]
    metadata: dict
    created_at: datetime


class ConversationWorkflowStageView(BaseModel):
    stage: str
    attempt: int
    status: str
    progress: int
    model: str
    latency_ms: int
    created_at: datetime


class ConversationWorkflowRunView(BaseModel):
    job_id: UUID
    message_id: UUID
    operation: str
    status: str
    current_stage: str
    progress: int
    error_code: str | None = None
    stages: list[ConversationWorkflowStageView] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class PlanningCaseLinkRequest(BaseModel):
    brief_version: int = Field(ge=1)
    test_point_id: str = Field(min_length=1, max_length=200)
    test_case_id: UUID
    revision_id: UUID
    remove: bool = False


class CandidateReviewIssue(BaseModel):
    code: str
    message: str
    object_id: str | None = None
    severity: str = "unknown"


class CandidateGenerationReview(BaseModel):
    authority: Literal["server_generation_job"] = "server_generation_job"
    generation_job_id: UUID
    ai_review_available: bool = False
    status: Literal["pending_manual", "not_assessed"] = "not_assessed"
    independent_quality_verified: Literal[False] = False
    structural_passed: bool | None = None
    grounding_status: Literal["unverified", "model_reviewed", "unknown"] = "unknown"
    issues: list[CandidateReviewIssue] = Field(default_factory=list)


class CandidateReviewTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: UUID
    version: int = Field(ge=1, strict=True)


class CandidateReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    candidates: list[CandidateReviewTarget] = Field(min_length=1, max_length=500)


class ReviewedCandidate(BaseModel):
    id: UUID
    version: int
    ref: str


class CandidateReviewResult(ReviewedCandidate):
    grounding_status: Literal["model_reviewed", "unverified", "not_needed"]
    issues: list[CandidateReviewIssue]


class CandidateReviewView(BaseModel):
    id: UUID
    created_at: datetime
    status: Literal["queued", "running", "completed", "failed", "cancelled"]
    total_count: int
    reviewed_count: int
    error_code: str | None
    candidates: list[ReviewedCandidate]
    results: list[CandidateReviewResult]
    prior_results: list[CandidateReviewResult] = Field(default_factory=list)


class ConversationView(BaseModel):
    generation_reviews: dict[str, CandidateGenerationReview] = Field(default_factory=dict)
    id: UUID
    space_id: UUID
    collection_id: UUID | None
    title: str
    status: str
    context: dict
    messages: list[ConversationMessageView]
    planning_case_links: list[dict] = Field(default_factory=list)
    test_briefs: list[WorkspaceTestBriefView] = Field(default_factory=list)
    candidates: list[WorkspaceCandidateView] = Field(default_factory=list)
    workflow_runs: list[ConversationWorkflowRunView] = Field(default_factory=list)
    operation_plan: ConversationOperationPlanView | None = None
    operation_history: list[ConversationOperationView] = Field(default_factory=list)
    candidate_history: list[WorkspaceCandidateView] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class ConversationSummaryView(BaseModel):
    id: UUID
    collection_id: UUID | None
    title: str
    collection_name: str | None
    phase: str
    last_message_preview: str
    created_at: datetime
    updated_at: datetime


class ConversationHistoryPage(BaseModel):
    items: list[ConversationSummaryView] = Field(default_factory=list)
    next_cursor: str | None = None


class ConversationTurnView(BaseModel):
    conversation_id: UUID
    user_message: ConversationMessageView
    assistant_message: ConversationMessageView | None = None
    intent: str
    intent_confidence: float
    requires_intent_confirmation: bool = False
    action: dict = Field(default_factory=dict)
    operation_plan: ConversationOperationPlanView | None = None


class ChangeSetApplyRequest(BaseModel):
    accepted_fields: dict[str, list[str]] = Field(default_factory=dict)
    review_refs: list[str] | None = None


class CaseChangeSetView(BaseModel):
    id: UUID
    conversation_id: UUID
    generation_job_id: UUID | None
    instruction: str
    scope: str
    status: str
    reference_binding: dict = Field(default_factory=dict)
    items: list[dict]
    created_at: datetime
    applied_at: datetime | None


class CaseChangeSetApplyView(BaseModel):
    change_set: CaseChangeSetView
    test_cases: list[TestCaseView] = Field(default_factory=list)
    candidate_snapshots: list[dict] = Field(default_factory=list)


class KnowledgeDocumentView(BaseModel):
    id: UUID
    source_id: UUID
    original_name: str
    mime_type: str
    size_bytes: int
    version: int
    status: str
    error_code: str | None
    expires_at: datetime | None
    created_at: datetime


class KnowledgeSourceView(BaseModel):
    id: UUID
    space_id: UUID
    name: str
    kind: str
    persistence: str
    status: str
    error_code: str | None
    document_count: int
    documents: list[KnowledgeDocumentView]
    created_at: datetime


class KnowledgeUploadView(BaseModel):
    source: KnowledgeSourceView
    document_ids: list[UUID]


class CandidateCreate(BaseModel):
    base_revision_id: UUID
    instruction: str = Field(min_length=1, max_length=2000)
    model_id: str = Field(
        default="auto",
        min_length=1,
        max_length=120,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )


class CandidateView(BaseModel):
    id: UUID
    test_case_id: UUID
    base_revision_id: UUID
    status: str
    proposed_snapshot: dict
    field_diff: list[dict]
    reason: str


class CandidateJobView(BaseModel):
    job_id: UUID


class ExecutionRecordUpdate(BaseModel):
    status: ExecutionStatus
    completed_step_ids: list[str] = Field(default_factory=list, max_length=100)
    actual_result: str = Field(default="", max_length=8000)
    defect_ref: str = Field(default="", max_length=160)
    base_updated_at: datetime | None = None


class ExecutionRecordReassign(BaseModel):
    assignee_id: UUID


class ExecutionRunCreate(BaseModel):
    description: str = Field(min_length=1, max_length=2000)
    assignee_ids: list[UUID] = Field(min_length=1, max_length=100)


class PlaylistExecutionRunCreate(ExecutionRunCreate):
    playlist_id: UUID


class ExecutionRunUpdate(BaseModel):
    status: str = Field(pattern=r"^(completed|aborted)$")
    allow_incomplete: bool = False


class ExecutionRecordView(BaseModel):
    id: UUID
    test_case: TestCaseView
    status: ExecutionStatus
    completed_step_ids: list[str]
    actual_result: str
    defect_ref: str
    assignee_id: UUID | None
    assignee_name: str | None
    can_edit: bool = False
    updated_by_name: str | None
    updated_at: datetime


class ExecutionRunSummaryView(BaseModel):
    can_manage: bool = False
    id: UUID
    collection_id: UUID | None
    collection_name: str | None
    playlist_id: UUID | None
    source_type: str
    source_name: str
    source_collection_count: int
    description: str
    status: str
    creator_name: str
    assignee_ids: list[UUID] = Field(default_factory=list)
    assignee_names: list[str] = Field(default_factory=list)
    contributor_names: list[str]
    created_at: datetime
    last_activity_at: datetime
    completed_at: datetime | None
    total_count: int
    not_run_count: int
    passed_count: int
    failed_count: int
    skipped_count: int
    blocked_count: int


class ExecutionRunView(BaseModel):
    id: UUID
    space_id: UUID
    collection_id: UUID | None
    collection_name: str | None
    playlist_id: UUID | None
    source_type: str
    source_name: str
    source_collection_count: int
    description: str
    status: str
    creator_name: str
    creator_id: UUID
    assignee_ids: list[UUID] = Field(default_factory=list)
    assignee_names: list[str] = Field(default_factory=list)
    can_manage: bool = False
    contributor_names: list[str]
    created_at: datetime
    last_activity_at: datetime
    completed_at: datetime | None
    records: list[ExecutionRecordView]


class TaskReviewDecisionUpdate(BaseModel):
    selected: list[int] = Field(default_factory=list, max_length=1000)
    ignored: list[int] = Field(default_factory=list, max_length=1000)
    keep_by_finding: dict[int, str] = Field(default_factory=dict)


class GenerationAssetConfirmRequest(BaseModel):
    test_point_ids: list[str] | None = Field(default=None, max_length=1000)
    version: int = Field(ge=1)
    case_ids: list[str] = Field(default_factory=list, max_length=500)
