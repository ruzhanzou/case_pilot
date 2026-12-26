from datetime import UTC, datetime
from typing import Annotated, Literal
from unicodedata import normalize
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import ValidationError
from sqlalchemy import Text, and_, any_, cast, delete, func, literal_column, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from casepilot_api.auth import CurrentAccount, normalize_email, require_space_membership
from casepilot_api.database import get_db_session
from casepilot_api.field_constraints import PRIORITY_PATTERN
from casepilot_api.models import (
    Account,
    AuditEvent,
    CaseCollection,
    CaseProject,
    CollectionCaseMembership,
    Conversation,
    ExecutionRecord,
    ExecutionRun,
    ExecutionRunAssignee,
    ExecutionStatus,
    Playlist,
    PlaylistCaseMembership,
    PlaylistSourceCollection,
    SpaceMembership,
    TestCase,
    TestCaseRevision,
)
from casepilot_api.schemas import (
    AutomationCaseUpload,
    CaseCollectionCreate,
    CaseCollectionLifecycleStatus,
    CaseCollectionUpdate,
    CaseCollectionView,
    CaseFilterCondition,
    CaseSearchFilters,
    ExecutionRecordReassign,
    ExecutionRecordUpdate,
    ExecutionRecordView,
    ExecutionRunCreate,
    ExecutionRunSummaryView,
    ExecutionRunUpdate,
    ExecutionRunView,
    PlaylistCaseView,
    PlaylistExecutionRunCreate,
    PlaylistView,
    PlaylistWrite,
    SpaceMemberAdd,
    SpaceMemberView,
    TestCaseBatchCreate,
    TestCaseCreate,
    TestCaseUpdate,
    TestCaseView,
)

router = APIRouter(prefix="/api/v1", tags=["case-management"])
DbSession = Annotated[Session, Depends(get_db_session)]


def normalize_tags(tags: list[str]) -> list[str]:
    result: list[str] = []
    for tag in tags:
        normalized = tag.strip()[:32]
        if normalized and normalized not in result:
            result.append(normalized)
    return result


def normalize_steps(steps: list) -> list[dict[str, str]]:
    return [
        {
            "id": step.id or str(uuid4()),
            "action": step.action.strip(),
            "expected": step.expected.strip(),
        }
        for step in steps
    ]


def validate_execution_record_update(
    payload: ExecutionRecordUpdate,
    valid_step_ids: set[str],
) -> None:
    completed_step_ids = set(payload.completed_step_ids)
    if not completed_step_ids.issubset(valid_step_ids):
        raise HTTPException(status_code=422, detail="invalid_execution_step")


def create_test_case_record(
    db: Session,
    *,
    collection: CaseCollection,
    payload: TestCaseCreate,
    account: Account,
    case_key: str,
    position: int,
) -> TestCase:
    return _create_case_records(
        db, collection=collection, account=account, rows=[(case_key, payload)],
        start_position=position,
    )[0]


def _initial_revision(test_case: TestCase, payload: TestCaseCreate) -> TestCaseRevision:
    return TestCaseRevision(
        test_case_id=test_case.id,
        revision_number=1,
        title=payload.title.strip(),
        description=payload.description.strip(),
        module=payload.module.strip(),
        priority=payload.priority,
        case_type=payload.case_type.strip(),
        tags=normalize_tags(payload.tags),
        preconditions=[item.strip() for item in payload.preconditions if item.strip()],
        steps=normalize_steps(payload.steps),
        source_refs=(
            [item.model_dump(mode="json") for item in payload.source_refs]
            or [{"label": payload.source.strip(), "excerpt": ""}]
        ),
        execution_level=payload.execution_level,
        test_domains=normalize_tags(payload.test_domains),
        automation_type=payload.automation_type,
    )


def _create_case_records(
    db: Session,
    *,
    collection: CaseCollection,
    account: Account,
    rows: list[tuple[str, TestCaseCreate]],
    start_position: int,
) -> list[TestCase]:
    # Save in FK order, with one flush per dependency level for the entire batch.
    cases = [
        TestCase(space_id=collection.space_id, case_key=key, import_fields=payload.import_fields)
        for key, payload in rows
    ]
    db.add_all(cases)
    db.flush()
    revisions = [
        _initial_revision(case, payload)
        for case, (_, payload) in zip(cases, rows, strict=True)
    ]
    db.add_all(revisions)
    db.flush()
    for position, (test_case, revision) in enumerate(
        zip(cases, revisions, strict=True), start_position
    ):
        test_case.current_revision_id = revision.id
        db.add(
            CollectionCaseMembership(
                collection_id=collection.id,
                test_case_id=test_case.id,
                position=position,
            )
        )
        write_audit(
            db,
            space_id=collection.space_id,
            actor_id=account.id,
            action="test_case.created",
            resource_type="test_case",
            resource_id=test_case.id,
            payload={"case_key": test_case.case_key},
        )
    return cases


def write_audit(
    db: Session,
    *,
    space_id: UUID,
    actor_id: UUID,
    action: str,
    resource_type: str,
    resource_id: UUID,
    payload: dict | None = None,
) -> None:
    db.add(
        AuditEvent(
            space_id=space_id,
            actor_id=actor_id,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            payload=payload or {},
        )
    )


def ensure_collection(
    db: Session,
    account: Account,
    collection_id: UUID,
) -> CaseCollection:
    collection = db.scalar(
        select(CaseCollection).where(
            CaseCollection.id == collection_id,
            CaseCollection.deleted_at.is_(None),
        )
    )
    if collection is None:
        raise HTTPException(status_code=404, detail="collection_not_found")
    require_space_membership(db, account.id, collection.space_id)
    return collection


def require_space_owner(
    db: Session,
    account_id: UUID,
    space_id: UUID,
) -> SpaceMembership:
    membership = require_space_membership(db, account_id, space_id)
    if membership.role != "owner":
        raise HTTPException(status_code=403, detail="space_owner_required")
    return membership


def space_member_view(
    account: Account,
    membership: SpaceMembership,
) -> SpaceMemberView:
    return SpaceMemberView(
        account_id=account.id,
        email=account.email,
        display_name=account.display_name,
        role=membership.role,
        created_at=membership.created_at,
    )


@router.get("/spaces/{space_id}/members", response_model=list[SpaceMemberView])
def list_space_members(
    space_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> list[SpaceMemberView]:
    require_space_membership(db, account.id, space_id)
    rows = db.execute(
        select(Account, SpaceMembership)
        .join(SpaceMembership, SpaceMembership.account_id == Account.id)
        .where(SpaceMembership.space_id == space_id)
        .order_by(
            SpaceMembership.role.desc(),
            SpaceMembership.created_at,
            Account.display_name,
        )
    ).all()
    return [space_member_view(member, membership) for member, membership in rows]


@router.post(
    "/spaces/{space_id}/members",
    response_model=SpaceMemberView,
    status_code=201,
)
def add_space_member(
    space_id: UUID,
    payload: SpaceMemberAdd,
    account: CurrentAccount,
    db: DbSession,
) -> SpaceMemberView:
    require_space_owner(db, account.id, space_id)
    member = db.scalar(select(Account).where(Account.email == normalize_email(payload.email)))
    if member is None or not member.is_active:
        raise HTTPException(status_code=404, detail="registered_account_not_found")
    existing = db.scalar(
        select(SpaceMembership).where(
            SpaceMembership.space_id == space_id,
            SpaceMembership.account_id == member.id,
        )
    )
    if existing is not None:
        return space_member_view(member, existing)
    membership = SpaceMembership(
        space_id=space_id,
        account_id=member.id,
        role="member",
    )
    db.add(membership)
    db.flush()
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="space_member.added",
        resource_type="account",
        resource_id=member.id,
        payload={"email": member.email},
    )
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        existing = db.scalar(
            select(SpaceMembership).where(
                SpaceMembership.space_id == space_id,
                SpaceMembership.account_id == member.id,
            )
        )
        if existing is not None:
            return space_member_view(member, existing)
        raise HTTPException(status_code=409, detail="space_membership_conflict") from error
    db.refresh(membership)
    return space_member_view(member, membership)


@router.delete("/spaces/{space_id}/members/{member_id}", status_code=204)
def remove_space_member(
    space_id: UUID,
    member_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> Response:
    require_space_owner(db, account.id, space_id)
    membership = db.scalar(
        select(SpaceMembership).where(
            SpaceMembership.space_id == space_id,
            SpaceMembership.account_id == member_id,
        )
    )
    if membership is None:
        raise HTTPException(status_code=404, detail="space_member_not_found")
    if membership.role == "owner":
        raise HTTPException(status_code=409, detail="space_owner_cannot_be_removed")
    active_assignments = db.scalar(
        select(func.count(ExecutionRecord.id))
        .join(ExecutionRun, ExecutionRun.id == ExecutionRecord.run_id)
        .where(
            ExecutionRun.space_id == space_id,
            ExecutionRun.status == "active",
            ExecutionRecord.assignee_id == member_id,
        )
    )
    if active_assignments:
        raise HTTPException(status_code=409, detail="member_has_active_assignments")
    db.delete(membership)
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="space_member.removed",
        resource_type="account",
        resource_id=member_id,
    )
    db.commit()
    return Response(status_code=204)


def ensure_case(db: Session, account: Account, case_id: UUID) -> TestCase:
    test_case = db.scalar(
        select(TestCase).where(
            TestCase.id == case_id,
            TestCase.deleted_at.is_(None),
        )
    )
    if test_case is None:
        raise HTTPException(status_code=404, detail="test_case_not_found")
    require_space_membership(db, account.id, test_case.space_id)
    return test_case


def ensure_playlist(db: Session, account: Account, playlist_id: UUID) -> Playlist:
    playlist = db.scalar(
        select(Playlist).where(
            Playlist.id == playlist_id,
            Playlist.deleted_at.is_(None),
        )
    )
    if playlist is None:
        raise HTTPException(status_code=404, detail="playlist_not_found")
    require_space_membership(db, account.id, playlist.space_id)
    return playlist


def collection_to_view(db: Session, collection: CaseCollection) -> CaseCollectionView:
    case_count = db.scalar(
        select(func.count(CollectionCaseMembership.id))
        .join(TestCase, TestCase.id == CollectionCaseMembership.test_case_id)
        .where(
            CollectionCaseMembership.collection_id == collection.id,
            TestCase.deleted_at.is_(None),
        )
    )
    project = db.scalar(select(CaseProject).where(CaseProject.collection_id == collection.id))
    creator_id = db.scalar(
        select(AuditEvent.actor_id)
        .where(
            AuditEvent.resource_type == "case_collection",
            AuditEvent.resource_id == collection.id,
            AuditEvent.action == "collection.created",
            AuditEvent.actor_id.is_not(None),
        )
        .order_by(AuditEvent.created_at, AuditEvent.id)
        .limit(1)
    )
    if creator_id is None and project is not None:
        creator_id = project.account_id
    creator = db.get(Account, creator_id) if creator_id else None
    latest_workspace_context = db.scalar(
        select(Conversation.context)
        .where(
            Conversation.collection_id == collection.id,
            Conversation.status == "active",
        )
        .order_by(Conversation.updated_at.desc())
        .limit(1)
    )
    return _collection_view(collection, case_count or 0, project, creator, latest_workspace_context)


def _collection_view(collection, case_count, project, creator, latest_workspace_context):
    return CaseCollectionView(
        id=collection.id,
        space_id=collection.space_id,
        name=collection.name,
        description=collection.description,
        custom_fields=collection.custom_fields or {},
        mind_map_notes=collection.mind_map_notes or [],
        case_count=case_count or 0,
        lifecycle_status=collection_lifecycle_status(
            latest_workspace_context,
            case_count or 0,
        ),
        creator=(
            {
                "id": creator.id,
                "display_name": creator.display_name,
                "email": creator.email,
            }
            if creator
            else None
        ),
        test_target=(
            {
                "source_system": project.source_system,
                "target_type": project.target_type,
                "target_id": project.target_id,
                "target_key": project.target_key,
                "title": project.title,
                "linked_fr_ids": list(project.linked_fr_ids),
                "linked_qpm_ids": list(project.linked_qpm_ids),
            }
            if project
            else None
        ),
        created_at=collection.created_at,
    )


def collection_lifecycle_status(
    workspace_context: dict | None,
    case_count: int,
) -> CaseCollectionLifecycleStatus:
    phase = str((workspace_context or {}).get("phase", "idle"))
    phase_statuses = {
        "brief_drafting": CaseCollectionLifecycleStatus.BRIEF_DRAFTING,
        "brief_review": CaseCollectionLifecycleStatus.BRIEF_REVIEW,
        "design_review": CaseCollectionLifecycleStatus.BRIEF_REVIEW,
        "generating": CaseCollectionLifecycleStatus.GENERATING,
        "candidate_review": CaseCollectionLifecycleStatus.CANDIDATE_REVIEW,
    }
    return phase_statuses.get(
        phase,
        (
            CaseCollectionLifecycleStatus.MAINTENANCE
            if case_count
            else CaseCollectionLifecycleStatus.EMPTY
        ),
    )


def matches_collection_search(item: CaseCollectionView, query: str) -> bool:
    target_values = (
        [
            item.test_target.source_system,
            item.test_target.target_type,
            str(item.test_target.target_id),
            item.test_target.target_key,
            item.test_target.title,
            *(str(value) for value in item.test_target.linked_fr_ids),
            *(str(value) for value in item.test_target.linked_qpm_ids),
        ]
        if item.test_target
        else []
    )
    creator_values = (
        [str(item.creator.id), item.creator.display_name, item.creator.email]
        if item.creator
        else []
    )
    document = " ".join(
        [item.name, item.description, *item.custom_fields.values(), *creator_values, *target_values]
    ).casefold()
    return all(term in document for term in query.strip().casefold().split())


def case_to_view(
    db: Session,
    test_case: TestCase,
    revision_id: UUID | None = None,
    *,
    prepared: (
        tuple[TestCaseRevision | None, list[UUID], list[CaseProject], Account | None] | None
    ) = None,
) -> TestCaseView:
    resolved_revision_id = revision_id or test_case.current_revision_id
    if resolved_revision_id is None:
        raise HTTPException(status_code=409, detail="test_case_has_no_revision")
    revision = (
        prepared[0]
        if prepared
        else db.scalar(
            select(TestCaseRevision).where(
                TestCaseRevision.id == resolved_revision_id,
                TestCaseRevision.test_case_id == test_case.id,
            )
        )
    )
    if revision is None:
        raise HTTPException(status_code=409, detail="test_case_revision_not_found")
    collection_ids = (
        prepared[1]
        if prepared
        else list(
            db.scalars(
                select(CollectionCaseMembership.collection_id).where(
                    CollectionCaseMembership.test_case_id == test_case.id
                )
            )
        )
    )
    projects = (
        prepared[2]
        if prepared
        else list(
            db.scalars(
                select(CaseProject)
                .where(CaseProject.collection_id.in_(collection_ids))
                .order_by(CaseProject.created_at, CaseProject.id)
            )
        )
    )
    creator_id = (
        None
        if prepared
        else db.scalar(
            select(AuditEvent.actor_id)
            .where(
                AuditEvent.resource_type == "test_case",
                AuditEvent.resource_id == test_case.id,
                AuditEvent.action == "test_case.created",
                AuditEvent.actor_id.is_not(None),
            )
            .order_by(AuditEvent.created_at, AuditEvent.id)
            .limit(1)
        )
    )
    if prepared is None and creator_id is None and projects:
        creator_id = projects[0].account_id
    creator = prepared[3] if prepared else db.get(Account, creator_id) if creator_id else None
    source = ""
    if revision.source_refs:
        source = str(revision.source_refs[0].get("label", ""))
    return TestCaseView(
        id=test_case.id,
        case_key=test_case.case_key,
        import_fields=test_case.import_fields or {},
        collection_ids=collection_ids,
        current_revision_id=revision.id,
        revision_number=revision.revision_number,
        title=revision.title,
        description=revision.description or "",
        module=revision.module,
        priority=revision.priority,
        case_type=revision.case_type,
        tags=list(revision.tags),
        preconditions=list(revision.preconditions),
        steps=list(revision.steps),
        source=source,
        source_refs=list(revision.source_refs),
        execution_level=revision.execution_level,
        test_domains=list(revision.test_domains),
        automation_type=revision.automation_type,
        automation_cases=list(revision.automation_cases),
        creator=(
            {
                "id": creator.id,
                "display_name": creator.display_name,
                "email": creator.email,
            }
            if creator
            else None
        ),
        test_targets=[
            {
                "source_system": project.source_system,
                "target_type": project.target_type,
                "target_id": project.target_id,
                "target_key": project.target_key,
                "title": project.title,
                "linked_fr_ids": list(project.linked_fr_ids),
                "linked_qpm_ids": list(project.linked_qpm_ids),
            }
            for project in projects
        ],
        created_at=test_case.created_at,
    )


def matches_case_search(item: TestCaseView, query: str) -> bool:
    """Match every query term against searchable case-asset metadata."""
    target_values = [
        value
        for target in item.test_targets
        for value in (
            target.source_system,
            target.target_type,
            str(target.target_id),
            target.target_key,
            target.title,
            *(str(value) for value in target.linked_fr_ids),
            *(str(value) for value in target.linked_qpm_ids),
        )
    ]
    creator_values = (
        [str(item.creator.id), item.creator.display_name, item.creator.email]
        if item.creator
        else []
    )
    document = " ".join(
        [
            item.case_key,
            item.title,
            item.module,
            item.case_type,
            item.priority,
            item.source,
            *item.import_fields.values(),
            *item.tags,
            *item.test_domains,
            *creator_values,
            *target_values,
        ]
    ).casefold()
    return all(term in document for term in query.strip().casefold().split())


@router.get(
    "/spaces/{space_id}/collections",
    response_model=list[CaseCollectionView],
)
def list_collections(
    space_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    q: str = "",
) -> list[CaseCollectionView]:
    require_space_membership(db, account.id, space_id)
    collections = list(
        db.scalars(
            select(CaseCollection)
            .where(
                CaseCollection.space_id == space_id,
                CaseCollection.deleted_at.is_(None),
            )
            .order_by(CaseCollection.created_at)
        )
    )
    # Fetch list metadata in bounded queries rather than four extra queries per
    # collection. Workbench startup must not get slower with every past session.
    ids = [collection.id for collection in collections]
    if not ids:
        return []
    counts = dict(
        db.execute(
            select(CollectionCaseMembership.collection_id, func.count(CollectionCaseMembership.id))
            .join(TestCase, TestCase.id == CollectionCaseMembership.test_case_id)
            .where(CollectionCaseMembership.collection_id.in_(ids), TestCase.deleted_at.is_(None))
            .group_by(CollectionCaseMembership.collection_id)
        ).all()
    )
    projects = {
        item.collection_id: item
        for item in db.scalars(select(CaseProject).where(CaseProject.collection_id.in_(ids)))
    }
    creator_ids = dict(
        db.execute(
            select(AuditEvent.resource_id, AuditEvent.actor_id)
            .where(
                AuditEvent.resource_type == "case_collection",
                AuditEvent.resource_id.in_(ids),
                AuditEvent.action == "collection.created",
                AuditEvent.actor_id.is_not(None),
            )
            .distinct(AuditEvent.resource_id)
            .order_by(AuditEvent.resource_id, AuditEvent.created_at, AuditEvent.id)
        ).all()
    )
    for collection_id, project in projects.items():
        creator_ids.setdefault(collection_id, project.account_id)
    creators = {
        item.id: item
        for item in db.scalars(select(Account).where(Account.id.in_(set(creator_ids.values()))))
    }
    contexts = dict(
        db.execute(
            select(Conversation.collection_id, Conversation.context)
            .where(Conversation.collection_id.in_(ids), Conversation.status == "active")
            .distinct(Conversation.collection_id)
            .order_by(
                Conversation.collection_id, Conversation.updated_at.desc(), Conversation.id.desc()
            )
        ).all()
    )
    views = [
        _collection_view(
            collection,
            counts.get(collection.id, 0),
            projects.get(collection.id),
            creators.get(creator_ids.get(collection.id)),
            contexts.get(collection.id),
        )
        for collection in collections
    ]
    return [item for item in views if matches_collection_search(item, q)] if q.strip() else views


@router.post(
    "/spaces/{space_id}/collections",
    response_model=CaseCollectionView,
    status_code=201,
)
def create_collection(
    space_id: UUID,
    payload: CaseCollectionCreate,
    account: CurrentAccount,
    db: DbSession,
) -> CaseCollectionView:
    require_space_membership(db, account.id, space_id)
    collection = CaseCollection(
        space_id=space_id,
        name=payload.name.strip(),
        description=payload.description.strip(),
        custom_fields=payload.custom_fields,
    )
    db.add(collection)
    db.flush()
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="collection.created",
        resource_type="case_collection",
        resource_id=collection.id,
    )
    db.commit()
    db.refresh(collection)
    return collection_to_view(db, collection)


@router.get("/collections/{collection_id}", response_model=CaseCollectionView)
def get_collection(
    collection_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> CaseCollectionView:
    return collection_to_view(db, ensure_collection(db, account, collection_id))


@router.patch(
    "/collections/{collection_id}",
    response_model=CaseCollectionView,
)
def update_collection(
    collection_id: UUID,
    payload: CaseCollectionUpdate,
    account: CurrentAccount,
    db: DbSession,
) -> CaseCollectionView:
    collection = ensure_collection(db, account, collection_id)
    if payload.name is not None:
        collection.name = payload.name.strip()
    if payload.description is not None:
        collection.description = payload.description.strip()
    if payload.custom_fields is not None:
        collection.custom_fields = payload.custom_fields
    if payload.mind_map_notes is not None:
        collection.mind_map_notes = [note.model_dump() for note in payload.mind_map_notes]
    write_audit(
        db,
        space_id=collection.space_id,
        actor_id=account.id,
        action="collection.updated",
        resource_type="case_collection",
        resource_id=collection.id,
    )
    db.commit()
    db.refresh(collection)
    return collection_to_view(db, collection)


@router.delete("/collections/{collection_id}", status_code=204)
def delete_collection(
    collection_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> Response:
    collection = ensure_collection(db, account, collection_id)
    collection.deleted_at = datetime.now(UTC)
    db.execute(
        update(Conversation)
        .where(Conversation.collection_id == collection.id)
        .values(collection_id=None, updated_at=datetime.now(UTC))
    )
    write_audit(
        db,
        space_id=collection.space_id,
        actor_id=account.id,
        action="collection.deleted",
        resource_type="case_collection",
        resource_id=collection.id,
    )
    db.commit()
    return Response(status_code=204)


@router.get(
    "/collections/{collection_id}/test-cases",
    response_model=list[TestCaseView],
)
def list_test_cases(
    collection_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    q: str = "",
) -> list[TestCaseView]:
    ensure_collection(db, account, collection_id)
    cases = list(
        db.scalars(
            select(TestCase)
            .join(
                CollectionCaseMembership,
                CollectionCaseMembership.test_case_id == TestCase.id,
            )
            .where(
                CollectionCaseMembership.collection_id == collection_id,
                TestCase.deleted_at.is_(None),
            )
            .order_by(CollectionCaseMembership.position, TestCase.created_at)
        )
    )
    views = cases_to_views(db, cases)
    return [item for item in views if matches_case_search(item, q)] if q.strip() else views


def cases_to_views(
    db: Session,
    cases: list[TestCase],
    *,
    revision_ids: dict[UUID, UUID] | None = None,
) -> list[TestCaseView]:
    """Load case metadata once per batch, using frozen revisions when supplied."""
    if not cases:
        return []
    case_ids = [test_case.id for test_case in cases]
    overrides = revision_ids or {}
    resolved = {case.id: overrides.get(case.id, case.current_revision_id) for case in cases}
    revisions = {
        (revision.test_case_id, revision.id): revision
        for revision in db.scalars(
            select(TestCaseRevision).where(
                TestCaseRevision.id == any_([value for value in resolved.values() if value])
            )
        )
    }
    memberships: dict[UUID, list[UUID]] = {case_id: [] for case_id in case_ids}
    for case_id, member_collection_id in db.execute(
        select(CollectionCaseMembership.test_case_id, CollectionCaseMembership.collection_id).where(
            CollectionCaseMembership.test_case_id == any_(case_ids)
        )
    ):
        memberships[case_id].append(member_collection_id)
    all_collection_ids = {value for values in memberships.values() for value in values}
    projects_by_collection: dict[UUID, list[CaseProject]] = {}
    if all_collection_ids:
        for project in db.scalars(
            select(CaseProject)
            .where(CaseProject.collection_id == any_(list(all_collection_ids)))
            .order_by(CaseProject.created_at, CaseProject.id)
        ):
            projects_by_collection.setdefault(project.collection_id, []).append(project)
    creator_ids: dict[UUID, UUID] = {}
    for resource_id, actor_id in db.execute(
        select(AuditEvent.resource_id, AuditEvent.actor_id)
        .where(
            AuditEvent.resource_type == "test_case",
            AuditEvent.resource_id == any_(case_ids),
            AuditEvent.action == "test_case.created",
            AuditEvent.actor_id.is_not(None),
        )
        .order_by(AuditEvent.created_at, AuditEvent.id)
    ):
        creator_ids.setdefault(resource_id, actor_id)
    projects_by_case = {
        case_id: sorted(
            (
                project
                for member_id in memberships[case_id]
                for project in projects_by_collection.get(member_id, [])
            ),
            key=lambda project: (project.created_at, project.id),
        )
        for case_id in case_ids
    }
    for case_id, projects in projects_by_case.items():
        if case_id not in creator_ids and projects:
            creator_ids[case_id] = projects[0].account_id
    accounts = (
        {
            account.id: account
            for account in db.scalars(
                select(Account).where(Account.id == any_(list(set(creator_ids.values()))))
            )
        }
        if creator_ids
        else {}
    )
    views = [
        case_to_view(
            db,
            test_case,
            revision_id=resolved[test_case.id],
            prepared=(
                revisions.get((test_case.id, resolved[test_case.id])),
                memberships[test_case.id],
                projects_by_case[test_case.id],
                accounts.get(creator_ids.get(test_case.id)),
            ),
        )
        for test_case in cases
    ]
    return views


# PostgreSQL btrim defaults to space only. Use the same set as JS String.trim().
_TRIM_CHARS = (
    " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007"
    "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def _case_filter_match(condition: CaseFilterCondition, value: str):
    """Mirror case-filters.ts, including per-element comparison for array fields."""

    def matches(column):
        text = func.lower(func.btrim(func.normalize(column, literal_column("NFKC")), _TRIM_CHARS))
        if condition.operator in ("equals", "not_equals"):
            return text == value
        return func.strpos(text, value) > 0

    field = condition.field
    if field in ("action", "expected"):
        steps = func.jsonb_array_elements(TestCaseRevision.steps).table_valued("value")
        entry = func.jsonb_extract_path_text(steps.c.value, field)
        found = select(1).select_from(steps).where(matches(entry)).exists()
    elif field in ("tags", "preconditions"):
        column = getattr(TestCaseRevision, field)
        items = func.jsonb_array_elements_text(column).table_valued("value")
        found = select(1).select_from(items).where(matches(items.c.value)).exists()
    else:
        column = TestCase.case_key if field == "case_key" else getattr(TestCaseRevision, field)
        found = matches(column)
    # A negative condition must exclude the whole case if any element matches.
    return ~found if condition.operator in ("not_contains", "not_equals") else found


@router.get(
    "/spaces/{space_id}/test-cases",
    response_model=list[TestCaseView],
)
def search_space_test_cases(
    space_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    q: str = "",
    limit: Annotated[int, Query(ge=1, le=100)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    collection_id: UUID | None = None,
    priority: Annotated[str | None, Query(pattern=PRIORITY_PATTERN)] = None,
    automation: Literal["automated", "manual"] | None = None,
    filters: Annotated[str | None, Query(description="JSON-encoded CaseSearchFilters")] = None,
) -> list[TestCaseView]:
    require_space_membership(db, account.id, space_id)
    statement = (
        select(TestCase)
        .join(
            TestCaseRevision,
            TestCaseRevision.id == TestCase.current_revision_id,
        )
        .where(
            TestCase.space_id == space_id,
            TestCase.deleted_at.is_(None),
        )
    )
    if collection_id is not None:
        members = (
            select(CollectionCaseMembership.test_case_id)
            .join(CaseCollection, CaseCollection.id == CollectionCaseMembership.collection_id)
            .where(
                CaseCollection.id == collection_id,
                CaseCollection.space_id == space_id,
                CaseCollection.deleted_at.is_(None),
            )
        )
        statement = statement.where(TestCase.id.in_(members))
    if priority:
        statement = statement.where(TestCaseRevision.priority == priority)
    if automation:
        imported = func.coalesce(TestCase.import_fields["automation_info"].astext, "")
        automated = or_(
            TestCaseRevision.automation_type == "automated",
            func.jsonb_array_length(TestCaseRevision.automation_cases) > 0,
            func.btrim(imported, _TRIM_CHARS) != "",
        )
        statement = statement.where(automated if automation == "automated" else ~automated)
    if filters is not None:
        try:
            parsed = CaseSearchFilters.model_validate_json(filters)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail="invalid_case_filters") from exc
        conditions = [
            _case_filter_match(condition, value)
            for condition in parsed.conditions
            if (value := normalize("NFKC", condition.value).strip(_TRIM_CHARS).lower())
        ]
        if conditions:
            combine = and_ if parsed.mode == "and" else or_
            statement = statement.where(combine(*conditions))
    if q.strip():
        # Keep metadata matching in SQL; hydrate only the requested page.
        # Earliest audit creator, or earliest project owner, matches case_to_view.
        audit_creator = (
            select(AuditEvent.actor_id)
            .where(
                AuditEvent.resource_type == "test_case",
                AuditEvent.resource_id == TestCase.id,
                AuditEvent.action == "test_case.created",
                AuditEvent.actor_id.is_not(None),
            )
            .order_by(AuditEvent.created_at, AuditEvent.id)
            .limit(1)
            .correlate(TestCase)
            .scalar_subquery()
        )
        project_creator = (
            select(CaseProject.account_id)
            .join(
                CollectionCaseMembership,
                CollectionCaseMembership.collection_id == CaseProject.collection_id,
            )
            .where(CollectionCaseMembership.test_case_id == TestCase.id)
            .order_by(
                CaseProject.created_at,
                CaseProject.id,
            )
            .limit(1)
            .correlate(TestCase)
            .scalar_subquery()
        )
        for term in q.strip().lower().split():
            # Literal substring search: %, _ and backslash are not wildcards.
            pattern = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"

            def contains(column, pattern=pattern):
                return column.ilike(pattern, escape="\\")

            def array_match(column):
                values = func.jsonb_array_elements_text(column).table_valued("value")
                return select(1).select_from(values).where(contains(values.c.value)).exists()

            target_cases = (
                select(CollectionCaseMembership.test_case_id)
                .join(
                    CaseProject,
                    CaseProject.collection_id == CollectionCaseMembership.collection_id,
                )
                .join(CaseCollection, CaseCollection.id == CaseProject.collection_id)
                .where(
                    CaseCollection.space_id == space_id,
                    or_(
                        contains(
                            func.concat_ws(
                                " ",
                                CaseProject.source_system,
                                CaseProject.target_type,
                                cast(CaseProject.target_id, Text),
                                CaseProject.target_key,
                                CaseProject.title,
                            )
                        ),
                        array_match(CaseProject.linked_fr_ids),
                        array_match(CaseProject.linked_qpm_ids),
                    ),
                )
            )
            named_collection_cases = (
                select(CollectionCaseMembership.test_case_id)
                .join(
                    CaseCollection,
                    CaseCollection.id == CollectionCaseMembership.collection_id,
                )
                .where(CaseCollection.space_id == space_id, contains(CaseCollection.name))
            )
            creator_ids = list(
                db.scalars(
                    select(Account.id).where(
                        contains(
                            func.concat_ws(
                                " ", cast(Account.id, Text), Account.display_name, Account.email
                            )
                        )
                    )
                )
            )
            revision_match = contains(TestCaseRevision.management_search_text)
            if any(character in term for character in '[]"\\'):
                # JSON punctuation is serialization, not a searchable tag.
                revision_match = or_(
                    contains(TestCaseRevision.title),
                    contains(TestCaseRevision.module),
                    contains(TestCaseRevision.case_type),
                    contains(TestCaseRevision.priority),
                    contains(TestCaseRevision.source_refs[0]["label"].astext),
                    array_match(TestCaseRevision.tags),
                    array_match(TestCaseRevision.test_domains),
                )
            # One round trip for independent existence checks. Broad searches
            # must not pay a network round trip for each optional field.
            revision_hit, key_hit, target_hit, collection_hit = db.execute(
                select(
                    select(TestCaseRevision.id)
                    .join(TestCase, TestCase.current_revision_id == TestCaseRevision.id)
                    .where(
                        TestCase.space_id == space_id, TestCase.deleted_at.is_(None), revision_match
                    )
                    .exists(),
                    select(TestCase.id)
                    .where(
                        TestCase.space_id == space_id,
                        TestCase.deleted_at.is_(None),
                        contains(TestCase.case_key),
                    )
                    .exists(),
                    target_cases.exists(),
                    named_collection_cases.exists(),
                )
            ).one()
            predicates = []
            if revision_hit:
                predicates.append(revision_match)
            if key_hit:
                predicates.append(contains(TestCase.case_key))
            if target_hit:
                predicates.append(TestCase.id.in_(target_cases))
            if collection_hit:
                predicates.append(TestCase.id.in_(named_collection_cases))
            if creator_ids:
                creator_candidates = (
                    select(AuditEvent.resource_id)
                    .where(
                        AuditEvent.space_id == space_id,
                        AuditEvent.resource_type == "test_case",
                        AuditEvent.action == "test_case.created",
                        AuditEvent.actor_id.in_(creator_ids),
                    )
                    .union_all(
                        select(CollectionCaseMembership.test_case_id)
                        .join(
                            CaseProject,
                            CaseProject.collection_id == CollectionCaseMembership.collection_id,
                        )
                        .join(CaseCollection, CaseCollection.id == CaseProject.collection_id)
                        .where(
                            CaseCollection.space_id == space_id,
                            CaseProject.account_id.in_(creator_ids),
                        )
                    )
                )
                if db.execute(creator_candidates.limit(1)).first():
                    predicates.append(
                        func.coalesce(audit_creator, project_creator).in_(creator_ids)
                    )
            if not predicates:
                return []
            statement = statement.where(or_(*predicates))
    cases = list(
        db.scalars(statement.order_by(TestCase.created_at, TestCase.id).offset(offset).limit(limit))
    )
    return cases_to_views(db, cases)


def playlist_to_view(db: Session, playlist: Playlist) -> PlaylistView:
    return playlists_to_views(db, [playlist])[0]


def playlists_to_views(db: Session, playlists: list[Playlist]) -> list[PlaylistView]:
    if not playlists:
        return []
    playlist_ids = [item.id for item in playlists]
    source_links = list(
        db.scalars(
            select(PlaylistSourceCollection)
            .where(PlaylistSourceCollection.playlist_id.in_(playlist_ids))
            .order_by(PlaylistSourceCollection.position, PlaylistSourceCollection.id)
        )
    )
    collection_ids = {link.collection_id for link in source_links}
    collections = (
        {
            item.id: item
            for item in db.scalars(
                select(CaseCollection).where(CaseCollection.id.in_(collection_ids))
            )
        }
        if collection_ids
        else {}
    )
    case_links = list(
        db.scalars(
            select(PlaylistCaseMembership)
            .where(PlaylistCaseMembership.playlist_id.in_(playlist_ids))
            .order_by(PlaylistCaseMembership.position, PlaylistCaseMembership.id)
        )
    )
    case_ids = {link.test_case_id for link in case_links}
    test_cases = (
        {item.id: item for item in db.scalars(select(TestCase).where(TestCase.id.in_(case_ids)))}
        if case_ids
        else {}
    )
    sources_by_playlist: dict[UUID, list[PlaylistSourceCollection]] = {}
    cases_by_playlist: dict[UUID, list[PlaylistCaseMembership]] = {}
    for source_link in source_links:
        sources_by_playlist.setdefault(source_link.playlist_id, []).append(source_link)
    for case_link in case_links:
        cases_by_playlist.setdefault(case_link.playlist_id, []).append(case_link)
    available_cases = {
        item.id: item
        for playlist in playlists
        for link in cases_by_playlist.get(playlist.id, [])
        if (item := test_cases.get(link.test_case_id)) is not None
        and item.space_id == playlist.space_id
        and item.deleted_at is None
        and item.current_revision_id is not None
    }
    case_views = {item.id: item for item in cases_to_views(db, list(available_cases.values()))}
    views = []
    for playlist in playlists:
        sources = sources_by_playlist.get(playlist.id, [])
        cases = []
        for link in cases_by_playlist.get(playlist.id, []):
            test_case = available_cases.get(link.test_case_id)
            available = test_case is not None and test_case.space_id == playlist.space_id
            cases.append(
                PlaylistCaseView(
                    case_id=link.test_case_id,
                    position=link.position,
                    available=available,
                    test_case=(
                        case_to_view(db, test_case, revision_id=link.revision_id)
                        if available and link.revision_id
                        else case_views.get(link.test_case_id) if available else None
                    ),
                )
            )
        views.append(
            PlaylistView(
                id=playlist.id,
                space_id=playlist.space_id,
                name=playlist.name,
                source_collection_ids=[link.collection_id for link in sources],
                source_collection_names=[
                    collections[link.collection_id].name
                    if link.collection_id in collections
                    else "已删除集合"
                    for link in sources
                ],
                cases=cases,
                case_count=len(cases),
                unavailable_case_ids=[item.case_id for item in cases if not item.available],
                created_at=playlist.created_at,
                updated_at=playlist.updated_at,
            )
        )
    return views


def validate_playlist_write(
    db: Session,
    *,
    space_id: UUID,
    payload: PlaylistWrite,
) -> tuple[list[UUID], list[UUID]]:
    case_ids = list(dict.fromkeys(payload.case_ids))
    source_collection_ids = list(dict.fromkeys(payload.source_collection_ids))
    cases = list(db.scalars(select(TestCase).where(TestCase.id.in_(case_ids))))
    valid_case_ids = {
        item.id
        for item in cases
        if item.space_id == space_id
        and item.deleted_at is None
        and item.current_revision_id is not None
    }
    if valid_case_ids != set(case_ids):
        raise HTTPException(status_code=422, detail="playlist_contains_invalid_cases")
    if source_collection_ids:
        collections = list(
            db.scalars(
                select(CaseCollection).where(
                    CaseCollection.id.in_(source_collection_ids),
                    CaseCollection.space_id == space_id,
                    CaseCollection.deleted_at.is_(None),
                )
            )
        )
        if len(collections) != len(source_collection_ids):
            raise HTTPException(
                status_code=422,
                detail="playlist_contains_invalid_source_collections",
            )
    return case_ids, source_collection_ids


def replace_playlist_memberships(
    db: Session,
    *,
    playlist: Playlist,
    case_ids: list[UUID],
    source_collection_ids: list[UUID],
) -> None:
    revision_pins = dict(db.execute(select(
        PlaylistCaseMembership.test_case_id, PlaylistCaseMembership.revision_id,
    ).where(PlaylistCaseMembership.playlist_id == playlist.id)).all())
    db.execute(
        delete(PlaylistCaseMembership).where(PlaylistCaseMembership.playlist_id == playlist.id)
    )
    db.execute(
        delete(PlaylistSourceCollection).where(PlaylistSourceCollection.playlist_id == playlist.id)
    )
    for position, case_id in enumerate(case_ids):
        db.add(
            PlaylistCaseMembership(
                playlist_id=playlist.id,
                test_case_id=case_id,
                position=position,
                revision_id=revision_pins.get(case_id),
            )
        )
    for position, collection_id in enumerate(source_collection_ids):
        db.add(
            PlaylistSourceCollection(
                playlist_id=playlist.id,
                collection_id=collection_id,
                position=position,
            )
        )


def available_playlist_name(db: Session, space_id: UUID, preferred: str) -> str:
    base = preferred.strip()
    existing = set(
        db.scalars(
            select(Playlist.name).where(
                Playlist.space_id == space_id,
                Playlist.deleted_at.is_(None),
            )
        )
    )
    if base not in existing:
        return base
    suffix = 2
    while f"{base} ({suffix})" in existing:
        suffix += 1
    return f"{base} ({suffix})"


@router.get("/spaces/{space_id}/playlists", response_model=list[PlaylistView])
def list_playlists(
    space_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> list[PlaylistView]:
    require_space_membership(db, account.id, space_id)
    playlists = list(
        db.scalars(
            select(Playlist)
            .where(Playlist.space_id == space_id, Playlist.deleted_at.is_(None))
            .order_by(Playlist.updated_at.desc(), Playlist.created_at.desc())
        )
    )
    return playlists_to_views(db, playlists)


@router.post(
    "/spaces/{space_id}/playlists",
    response_model=PlaylistView,
    status_code=201,
)
def create_playlist(
    space_id: UUID,
    payload: PlaylistWrite,
    account: CurrentAccount,
    db: DbSession,
) -> PlaylistView:
    require_space_membership(db, account.id, space_id)
    case_ids, source_collection_ids = validate_playlist_write(
        db, space_id=space_id, payload=payload
    )
    playlist = Playlist(
        space_id=space_id,
        creator_id=account.id,
        name=available_playlist_name(db, space_id, payload.name),
    )
    db.add(playlist)
    db.flush()
    replace_playlist_memberships(
        db,
        playlist=playlist,
        case_ids=case_ids,
        source_collection_ids=source_collection_ids,
    )
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="playlist.created",
        resource_type="playlist",
        resource_id=playlist.id,
        payload={"name": playlist.name, "case_count": len(case_ids)},
    )
    db.commit()
    db.refresh(playlist)
    return playlist_to_view(db, playlist)


@router.get("/playlists/{playlist_id}", response_model=PlaylistView)
def get_playlist(
    playlist_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> PlaylistView:
    return playlist_to_view(db, ensure_playlist(db, account, playlist_id))


@router.patch("/playlists/{playlist_id}", response_model=PlaylistView)
def update_playlist(
    playlist_id: UUID,
    payload: PlaylistWrite,
    account: CurrentAccount,
    db: DbSession,
) -> PlaylistView:
    playlist = ensure_playlist(db, account, playlist_id)
    case_ids, source_collection_ids = validate_playlist_write(
        db, space_id=playlist.space_id, payload=payload
    )
    playlist.name = payload.name.strip()
    playlist.updated_at = datetime.now(UTC)
    replace_playlist_memberships(
        db,
        playlist=playlist,
        case_ids=case_ids,
        source_collection_ids=source_collection_ids,
    )
    write_audit(
        db,
        space_id=playlist.space_id,
        actor_id=account.id,
        action="playlist.updated",
        resource_type="playlist",
        resource_id=playlist.id,
        payload={"name": playlist.name, "case_count": len(case_ids)},
    )
    db.commit()
    db.refresh(playlist)
    return playlist_to_view(db, playlist)


@router.delete("/playlists/{playlist_id}", status_code=204)
def delete_playlist(
    playlist_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> Response:
    playlist = ensure_playlist(db, account, playlist_id)
    playlist.deleted_at = datetime.now(UTC)
    playlist.updated_at = datetime.now(UTC)
    write_audit(
        db,
        space_id=playlist.space_id,
        actor_id=account.id,
        action="playlist.deleted",
        resource_type="playlist",
        resource_id=playlist.id,
        payload={"name": playlist.name},
    )
    db.commit()
    return Response(status_code=204)


@router.get("/test-cases/{case_id}", response_model=TestCaseView)
def get_test_case(
    case_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> TestCaseView:
    return case_to_view(db, ensure_case(db, account, case_id))


@router.post(
    "/test-cases/{case_id}/automation-cases/upload",
    response_model=TestCaseView,
    summary="上传并绑定自动化用例",
    description=(
        "请求体为自动化用例数组。一条测试用例可绑定多条自动化用例。"
        "每次上传完整替换现有绑定；传入空数组可清除绑定。"
        "非空数组将 automation_type 标记为 automated，空数组标记为 manual。"
    ),
    responses={
        401: {"description": "未登录或会话无效"},
        403: {"description": "无权访问用例所在空间"},
        404: {"description": "用例不存在或已删除"},
        409: {"description": "用例当前 Revision 不存在"},
        422: {"description": "请求字段无效或自动化用例重复"},
    },
)
def upload_automation_cases(
    case_id: UUID,
    payload: AutomationCaseUpload,
    account: CurrentAccount,
    db: DbSession,
) -> TestCaseView:
    test_case = ensure_case(db, account, case_id)
    db.refresh(test_case, with_for_update=True)
    current_revision = db.scalar(
        select(TestCaseRevision).where(
            TestCaseRevision.id == test_case.current_revision_id,
            TestCaseRevision.test_case_id == test_case.id,
        )
    )
    if current_revision is None:
        raise HTTPException(status_code=409, detail="test_case_revision_not_found")
    bindings = [item.model_dump(mode="json") for item in payload.root]
    identities = [(item["git"], item["branch"], item["case_name"]) for item in bindings]
    if len(identities) != len(set(identities)):
        raise HTTPException(status_code=422, detail="duplicate_automation_case")
    expected_type = "automated" if bindings else "manual"
    if (
        bindings == current_revision.automation_cases
        and current_revision.automation_type == expected_type
    ):
        return case_to_view(db, test_case)

    revision = TestCaseRevision(
        test_case_id=test_case.id,
        revision_number=current_revision.revision_number + 1,
        title=current_revision.title,
        description=current_revision.description or "",
        module=current_revision.module,
        priority=current_revision.priority,
        case_type=current_revision.case_type,
        tags=list(current_revision.tags),
        preconditions=list(current_revision.preconditions),
        steps=list(current_revision.steps),
        source_refs=list(current_revision.source_refs),
        execution_level=current_revision.execution_level,
        test_domains=list(current_revision.test_domains),
        automation_type=expected_type,
        automation_cases=bindings,
    )
    db.add(revision)
    db.flush()
    test_case.current_revision_id = revision.id
    write_audit(
        db,
        space_id=test_case.space_id,
        actor_id=account.id,
        action="test_case.automation_cases_uploaded",
        resource_type="test_case",
        resource_id=test_case.id,
        payload={"revision_number": revision.revision_number, "binding_count": len(bindings)},
    )
    db.commit()
    db.refresh(test_case)
    return case_to_view(db, test_case)


@router.post(
    "/collections/{collection_id}/test-cases",
    response_model=TestCaseView,
    status_code=201,
)
def create_test_case(
    collection_id: UUID,
    payload: TestCaseCreate,
    account: CurrentAccount,
    db: DbSession,
) -> TestCaseView:
    collection = ensure_collection(db, account, collection_id)
    case_key = (payload.case_key or f"CASE-{uuid4().hex[:6]}").strip().upper()
    existing = db.scalar(
        select(TestCase.id).where(
            TestCase.space_id == collection.space_id,
            TestCase.case_key == case_key,
        )
    )
    if existing is not None:
        raise HTTPException(status_code=409, detail="case_key_already_exists")

    test_case = create_test_case_record(
        db,
        collection=collection,
        payload=payload,
        account=account,
        case_key=case_key,
        position=collection_to_view(db, collection).case_count,
    )
    db.commit()
    db.refresh(test_case)
    return case_to_view(db, test_case)


@router.post(
    "/collections/{collection_id}/test-cases/batch",
    response_model=list[TestCaseView],
    status_code=201,
)
def create_test_cases_batch(
    collection_id: UUID,
    payload: TestCaseBatchCreate,
    account: CurrentAccount,
    db: DbSession,
) -> list[TestCaseView]:
    collection = ensure_collection(db, account, collection_id)
    case_keys = [
        (item.case_key or f"CASE-{uuid4().hex[:6]}").strip().upper() for item in payload.cases
    ]
    if len(case_keys) != len(set(case_keys)):
        raise HTTPException(status_code=409, detail="duplicate_case_key_in_batch")
    existing = db.scalar(
        select(TestCase.id).where(
            TestCase.space_id == collection.space_id,
            TestCase.case_key.in_(case_keys),
        )
    )
    if existing is not None:
        raise HTTPException(status_code=409, detail="case_key_already_exists")

    start_position = collection_to_view(db, collection).case_count
    try:
        created = _create_case_records(
            db,
            collection=collection,
            account=account,
            rows=list(zip(case_keys, payload.cases, strict=True)),
            start_position=start_position,
        )
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="case_key_already_exists",
        ) from error
    return cases_to_views(db, created)


@router.patch("/test-cases/{case_id}", response_model=TestCaseView)
def update_test_case(
    case_id: UUID,
    payload: TestCaseUpdate,
    account: CurrentAccount,
    db: DbSession,
) -> TestCaseView:
    test_case = ensure_case(db, account, case_id)
    # The revision check and pointer update must share the same row lock. Without
    # this, two editors can both pass the base revision check and race to create
    # the same next revision number.
    db.refresh(test_case, with_for_update=True)
    if test_case.current_revision_id != payload.base_revision_id:
        raise HTTPException(status_code=409, detail="revision_conflict")
    current_revision = db.scalar(
        select(TestCaseRevision).where(
            TestCaseRevision.id == test_case.current_revision_id,
            TestCaseRevision.test_case_id == test_case.id,
        )
    )
    if current_revision is None:
        raise HTTPException(status_code=409, detail="test_case_revision_not_found")
    latest_number = db.scalar(
        select(func.max(TestCaseRevision.revision_number)).where(
            TestCaseRevision.test_case_id == test_case.id
        )
    )
    source_refs = (
        [item.model_dump(mode="json") for item in payload.source_refs]
        if payload.source_refs is not None
        else [dict(item) for item in current_revision.source_refs]
    )
    source_label = payload.source.strip()
    if source_refs:
        source_refs[0] = {**source_refs[0], "label": source_label}
    elif source_label:
        source_refs = [{"label": source_label, "locator": "", "excerpt": ""}]
    revision = TestCaseRevision(
        test_case_id=test_case.id,
        revision_number=(latest_number or 0) + 1,
        title=payload.title.strip(),
        description=(
            payload.description.strip()
            if payload.description is not None
            else current_revision.description or ""
        ),
        module=payload.module.strip(),
        priority=payload.priority,
        case_type=payload.case_type.strip(),
        tags=normalize_tags(payload.tags),
        preconditions=[item.strip() for item in payload.preconditions if item.strip()],
        steps=normalize_steps(payload.steps),
        source_refs=source_refs,
        execution_level=payload.execution_level or current_revision.execution_level,
        test_domains=(
            normalize_tags(payload.test_domains)
            if payload.test_domains is not None
            else list(current_revision.test_domains)
        ),
        automation_type=(
            "automated"
            if current_revision.automation_cases
            else payload.automation_type or current_revision.automation_type
        ),
        automation_cases=list(current_revision.automation_cases),
    )
    db.add(revision)
    db.flush()
    test_case.current_revision_id = revision.id
    write_audit(
        db,
        space_id=test_case.space_id,
        actor_id=account.id,
        action="test_case.revised",
        resource_type="test_case",
        resource_id=test_case.id,
        payload={"revision_number": revision.revision_number},
    )
    db.commit()
    db.refresh(test_case)
    return case_to_view(db, test_case)


@router.delete("/test-cases/{case_id}", status_code=204)
def delete_test_case(
    case_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> Response:
    test_case = ensure_case(db, account, case_id)
    test_case.deleted_at = datetime.now(UTC)
    write_audit(
        db,
        space_id=test_case.space_id,
        actor_id=account.id,
        action="test_case.deleted",
        resource_type="test_case",
        resource_id=test_case.id,
    )
    db.commit()
    return Response(status_code=204)


def _execution_run_assignees(
    db: Session, run_ids: list[UUID]
) -> dict[UUID, list[tuple[UUID, str]]]:
    assignees: dict[UUID, list[tuple[UUID, str]]] = {run_id: [] for run_id in run_ids}
    for run_id, account_id, name in db.execute(
        select(ExecutionRunAssignee.run_id, Account.id, Account.display_name)
        .join(Account, ExecutionRunAssignee.account_id == Account.id)
        .where(ExecutionRunAssignee.run_id == any_(run_ids))
        .order_by(ExecutionRunAssignee.created_at, Account.display_name)
    ):
        assignees[run_id].append((account_id, name))
    return assignees


def _execution_run_contributors(db: Session, run_ids: list[UUID]) -> dict[UUID, list[str]]:
    # Preserve earlier contributors after a reassignment and subsequent save.
    contributors = (
        select(ExecutionRun.id.label("run_id"), ExecutionRun.executor_id.label("account_id"))
        .where(ExecutionRun.id == any_(run_ids))
        .union_all(
            select(ExecutionRecord.run_id, ExecutionRecord.updated_by_id).where(
                ExecutionRecord.run_id == any_(run_ids), ExecutionRecord.updated_by_id.is_not(None)
            ),
            select(ExecutionRecord.run_id, AuditEvent.actor_id)
            .join(AuditEvent, AuditEvent.resource_id == ExecutionRecord.id)
            .where(
                ExecutionRecord.run_id == any_(run_ids),
                AuditEvent.action == "execution_record.updated",
                AuditEvent.actor_id.is_not(None),
            ),
        )
        .subquery()
    )
    names: dict[UUID, list[str]] = {run_id: [] for run_id in run_ids}
    for run_id, name in db.execute(
        select(contributors.c.run_id, Account.display_name)
        .join(Account, Account.id == contributors.c.account_id)
        .distinct()
        .order_by(Account.display_name)
    ):
        names[run_id].append(name)
    return names


def can_manage_execution_run(
    db: Session,
    run: ExecutionRun,
    account_id: UUID,
) -> bool:
    if run.executor_id == account_id:
        return True
    membership = db.scalar(
        select(SpaceMembership).where(
            SpaceMembership.space_id == run.space_id,
            SpaceMembership.account_id == account_id,
        )
    )
    return bool(membership and membership.role == "owner")


def _execution_record_view(
    record: ExecutionRecord,
    run: ExecutionRun,
    viewer_id: UUID | None,
    case_view: TestCaseView,
    assignee_name: str | None,
    updater_name: str | None,
) -> ExecutionRecordView:
    return ExecutionRecordView(
        id=record.id,
        test_case=case_view,
        status=record.status,
        completed_step_ids=list(record.completed_step_ids),
        actual_result=record.actual_result,
        defect_ref=record.defect_ref,
        assignee_id=record.assignee_id,
        assignee_name=assignee_name,
        can_edit=(
            viewer_id is not None and record.assignee_id == viewer_id and run.status == "active"
        ),
        updated_by_name=updater_name,
        updated_at=record.updated_at,
    )


def execution_run_to_view(
    db: Session,
    run: ExecutionRun,
    viewer_id: UUID | None = None,
) -> ExecutionRunView:
    collection = db.get(CaseCollection, run.collection_id) if run.collection_id else None
    creator = db.get(Account, run.executor_id)
    rows = db.execute(
        select(ExecutionRecord, TestCase)
        .join(TestCase, TestCase.id == ExecutionRecord.test_case_id)
        .where(ExecutionRecord.run_id == run.id)
        .order_by(ExecutionRecord.created_at)
        .execution_options(populate_existing=True)
    ).all()
    case_views = cases_to_views(
        db,
        [case for _, case in rows],
        revision_ids={record.test_case_id: record.revision_id for record, _ in rows},
    )
    account_ids = {
        account_id
        for record, _ in rows
        for account_id in (record.assignee_id, record.updated_by_id)
        if account_id is not None
    }
    names = dict(
        db.execute(
            select(Account.id, Account.display_name).where(Account.id == any_(list(account_ids)))
        ).all()
    )
    record_views = [
        _execution_record_view(
            record,
            run,
            viewer_id,
            case_view,
            names.get(record.assignee_id),
            names.get(record.updated_by_id),
        )
        for (record, _), case_view in zip(rows, case_views, strict=True)
    ]
    contributors = _execution_run_contributors(db, [run.id])[run.id]
    activity_times = [run.created_at, *(record.updated_at for record in record_views)]
    if run.completed_at is not None:
        activity_times.append(run.completed_at)
    last_activity_at = max(activity_times)
    assignees = _execution_run_assignees(db, [run.id])[run.id]
    return ExecutionRunView(
        id=run.id,
        space_id=run.space_id,
        collection_id=run.collection_id,
        collection_name=collection.name if collection else None,
        playlist_id=run.playlist_id,
        source_type=run.source_type,
        source_name=run.source_name,
        source_collection_count=run.source_collection_count,
        description=run.description,
        status=run.status,
        creator_name=creator.display_name if creator else "未知成员",
        creator_id=run.executor_id,
        assignee_ids=[account_id for account_id, _ in assignees],
        assignee_names=[name for _, name in assignees],
        can_manage=bool(viewer_id is not None and can_manage_execution_run(db, run, viewer_id)),
        contributor_names=contributors,
        created_at=run.created_at,
        last_activity_at=last_activity_at,
        completed_at=run.completed_at,
        records=record_views,
    )


def _list_execution_runs(
    db: Session,
    space_id: UUID,
    viewer_id: UUID,
    *,
    collection_id: UUID | None = None,
    limit: int | None,
    offset: int,
) -> list[ExecutionRunSummaryView]:
    query = (
        select(ExecutionRun, CaseCollection.name, Account.display_name, SpaceMembership.role)
        .outerjoin(CaseCollection, CaseCollection.id == ExecutionRun.collection_id)
        .join(Account, Account.id == ExecutionRun.executor_id)
        .join(
            SpaceMembership,
            and_(
                SpaceMembership.space_id == ExecutionRun.space_id,
                SpaceMembership.account_id == viewer_id,
            ),
        )
        .where(ExecutionRun.space_id == space_id)
        .order_by(ExecutionRun.created_at.desc(), ExecutionRun.id.desc())
        .limit(limit)
        .offset(offset)
        .execution_options(populate_existing=True)
    )
    if collection_id is not None:
        query = query.where(ExecutionRun.collection_id == collection_id)
    rows = db.execute(query).all()
    if not rows:
        return []

    run_ids = [run.id for run, *_ in rows]
    assignees = _execution_run_assignees(db, run_ids)
    contributors = _execution_run_contributors(db, run_ids)
    counts: dict[UUID, dict[ExecutionStatus, int]] = {run_id: {} for run_id in run_ids}
    latest = {run.id: max(run.created_at, run.completed_at or run.created_at) for run, *_ in rows}
    for run_id, status, count, updated_at in db.execute(
        select(
            ExecutionRecord.run_id,
            ExecutionRecord.status,
            func.count(),
            func.max(ExecutionRecord.updated_at),
        )
        .where(ExecutionRecord.run_id == any_(run_ids))
        .group_by(ExecutionRecord.run_id, ExecutionRecord.status)
    ):
        counts[run_id][status] = count
        latest[run_id] = max(latest[run_id], updated_at)

    return [
        ExecutionRunSummaryView(
            can_manage=run.executor_id == viewer_id or role == "owner",
            id=run.id,
            collection_id=run.collection_id,
            collection_name=collection_name,
            playlist_id=run.playlist_id,
            source_type=run.source_type,
            source_name=run.source_name,
            source_collection_count=run.source_collection_count,
            description=run.description,
            status=run.status,
            creator_name=creator_name,
            assignee_ids=[account_id for account_id, _ in assignees[run.id]],
            assignee_names=[name for _, name in assignees[run.id]],
            contributor_names=contributors[run.id],
            created_at=run.created_at,
            last_activity_at=latest[run.id],
            completed_at=run.completed_at,
            total_count=sum(counts[run.id].values()),
            not_run_count=counts[run.id].get(ExecutionStatus.NOT_RUN, 0),
            passed_count=counts[run.id].get(ExecutionStatus.PASSED, 0),
            failed_count=counts[run.id].get(ExecutionStatus.FAILED, 0),
            skipped_count=counts[run.id].get(ExecutionStatus.SKIPPED, 0),
            blocked_count=counts[run.id].get(ExecutionStatus.BLOCKED, 0),
        )
        for run, collection_name, creator_name, role in rows
    ]


@router.get(
    "/spaces/{space_id}/execution-runs",
    response_model=list[ExecutionRunSummaryView],
)
def list_space_execution_runs(
    space_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    limit: Annotated[int | None, Query(ge=1, le=100)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[ExecutionRunSummaryView]:
    require_space_membership(db, account.id, space_id)
    return _list_execution_runs(db, space_id, account.id, limit=limit, offset=offset)


@router.get(
    "/collections/{collection_id}/execution-runs",
    response_model=list[ExecutionRunSummaryView],
)
def list_execution_runs(
    collection_id: UUID,
    account: CurrentAccount,
    db: DbSession,
    limit: Annotated[int | None, Query(ge=1, le=100)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[ExecutionRunSummaryView]:
    collection = ensure_collection(db, account, collection_id)
    return _list_execution_runs(
        db,
        collection.space_id,
        account.id,
        collection_id=collection.id,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/execution-runs/{run_id}",
    response_model=ExecutionRunView,
)
def get_execution_run(
    run_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> ExecutionRunView:
    run = db.get(ExecutionRun, run_id, populate_existing=True)
    if run is None:
        raise HTTPException(status_code=404, detail="execution_run_not_found")
    require_space_membership(db, account.id, run.space_id)
    return execution_run_to_view(db, run, account.id)


@router.post(
    "/collections/{collection_id}/execution-runs",
    response_model=ExecutionRunView,
)
def create_execution_run(
    collection_id: UUID,
    payload: ExecutionRunCreate,
    account: CurrentAccount,
    db: DbSession,
) -> ExecutionRunView:
    collection = ensure_collection(db, account, collection_id)
    cases = list(
        db.scalars(
            select(TestCase)
            .join(
                CollectionCaseMembership,
                CollectionCaseMembership.test_case_id == TestCase.id,
            )
            .where(
                CollectionCaseMembership.collection_id == collection.id,
                TestCase.deleted_at.is_(None),
            )
            .order_by(CollectionCaseMembership.position, TestCase.id)
        )
    )
    cases = [item for item in cases if item.current_revision_id is not None]
    if not cases:
        raise HTTPException(status_code=409, detail="empty_collection_cannot_execute")
    return create_execution_run_from_cases(
        db,
        account=account,
        payload=payload,
        space_id=collection.space_id,
        cases=cases,
        collection_id=collection.id,
        playlist_id=None,
        source_type="collection",
        source_name=collection.name,
        source_collection_count=1,
    )


def create_execution_run_from_cases(
    db: Session,
    *,
    account: Account,
    payload: ExecutionRunCreate,
    space_id: UUID,
    cases: list[TestCase],
    collection_id: UUID | None,
    playlist_id: UUID | None,
    source_type: str,
    source_name: str,
    source_collection_count: int,
    revision_ids: dict[UUID, UUID] | None = None,
    commit: bool = True,
    creation_only: bool = False,
) -> ExecutionRunView:
    assignee_ids = list(dict.fromkeys(payload.assignee_ids))
    memberships = list(
        db.scalars(
            select(SpaceMembership).where(
                SpaceMembership.space_id == space_id,
                SpaceMembership.account_id.in_(assignee_ids),
            )
        )
    )
    if len(memberships) != len(assignee_ids):
        raise HTTPException(status_code=422, detail="execution_assignee_not_space_member")
    run = ExecutionRun(
        space_id=space_id,
        collection_id=collection_id,
        playlist_id=playlist_id,
        source_type=source_type,
        source_name=source_name,
        source_collection_count=source_collection_count,
        executor_id=account.id,
        description=payload.description.strip(),
        status="active",
    )
    db.add(run)
    db.flush()
    for assignee_id in assignee_ids:
        db.add(
            ExecutionRunAssignee(
                run_id=run.id,
                account_id=assignee_id,
            )
        )
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="execution_task.created" if creation_only else "execution_run.started",
        resource_type="execution_run",
        resource_id=run.id,
        payload={
            "description": run.description,
            "assignee_ids": [str(item) for item in assignee_ids],
            "source_type": source_type,
            "source_name": source_name,
        },
    )
    for index, test_case in enumerate(cases):
        db.add(
            ExecutionRecord(
                run_id=run.id,
                test_case_id=test_case.id,
                revision_id=(revision_ids or {}).get(test_case.id, test_case.current_revision_id),
                assignee_id=assignee_ids[index % len(assignee_ids)],
                status=ExecutionStatus.NOT_RUN,
                completed_step_ids=[],
                actual_result="",
                defect_ref="",
            )
        )
    db.flush()
    if commit:
        db.commit()
        db.refresh(run)
    return execution_run_to_view(db, run, account.id)


@router.post(
    "/spaces/{space_id}/execution-runs",
    response_model=ExecutionRunView,
)
def create_playlist_execution_run(
    space_id: UUID,
    payload: PlaylistExecutionRunCreate,
    account: CurrentAccount,
    db: DbSession,
) -> ExecutionRunView:
    require_space_membership(db, account.id, space_id)
    playlist = ensure_playlist(db, account, payload.playlist_id)
    if playlist.space_id != space_id:
        raise HTTPException(status_code=404, detail="playlist_not_found")
    links = list(
        db.scalars(
            select(PlaylistCaseMembership)
            .where(PlaylistCaseMembership.playlist_id == playlist.id)
            .order_by(PlaylistCaseMembership.position, PlaylistCaseMembership.id)
        )
    )
    cases = [db.get(TestCase, link.test_case_id) for link in links]
    if not cases:
        raise HTTPException(status_code=409, detail="empty_playlist_cannot_execute")
    if any(
        test_case is None
        or test_case.space_id != space_id
        or test_case.deleted_at is not None
        or test_case.current_revision_id is None
        for test_case in cases
    ):
        raise HTTPException(status_code=409, detail="playlist_contains_unavailable_cases")
    source_collection_count = db.scalar(
        select(func.count(PlaylistSourceCollection.id)).where(
            PlaylistSourceCollection.playlist_id == playlist.id
        )
    )
    return create_execution_run_from_cases(
        db,
        account=account,
        payload=payload,
        space_id=space_id,
        cases=[item for item in cases if item is not None],
        collection_id=None,
        playlist_id=playlist.id,
        source_type="playlist",
        source_name=playlist.name,
        source_collection_count=source_collection_count or 0,
        revision_ids={link.test_case_id: link.revision_id for link in links if link.revision_id},
    )


def _lock_execution_run(db: Session, run_id: UUID, *, shared: bool = False) -> ExecutionRun:
    # Lock the run first. Saves can share it, while closing, deleting and changing
    # assignments need an exclusive lock until the transaction ends.
    run = db.get(
        ExecutionRun,
        run_id,
        with_for_update={"read": shared},
        populate_existing=True,
    )
    if run is None:
        raise HTTPException(status_code=404, detail="execution_run_not_found")
    return run


def _lock_execution_record(
    db: Session, record_id: UUID, *, reassign: bool = False
) -> tuple[ExecutionRun, ExecutionRecord]:
    # Only use the first lookup to locate the parent. The assignee and version
    # may change while waiting for either lock, even if we have a cached object.
    initial = db.get(ExecutionRecord, record_id)
    if initial is None:
        raise HTTPException(status_code=404, detail="execution_record_not_found")
    run = _lock_execution_run(db, initial.run_id, shared=not reassign)
    record = db.scalar(
        select(ExecutionRecord)
        .where(ExecutionRecord.id == record_id, ExecutionRecord.run_id == run.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if record is None:
        raise HTTPException(status_code=404, detail="execution_record_not_found")
    return run, record


@router.delete("/execution-runs/{run_id}", status_code=204)
def delete_execution_run(
    run_id: UUID,
    account: CurrentAccount,
    db: DbSession,
) -> Response:
    run = _lock_execution_run(db, run_id)
    require_space_membership(db, account.id, run.space_id)
    if not can_manage_execution_run(db, run, account.id):
        raise HTTPException(status_code=403, detail="execution_run_manager_required")
    write_audit(
        db,
        space_id=run.space_id,
        actor_id=account.id,
        action="execution_run.deleted",
        resource_type="execution_run",
        resource_id=run.id,
    )
    db.delete(run)
    db.commit()
    return Response(status_code=204)


@router.patch(
    "/execution-runs/{run_id}",
    response_model=ExecutionRunView,
)
def update_execution_run(
    run_id: UUID,
    payload: ExecutionRunUpdate,
    account: CurrentAccount,
    db: DbSession,
) -> ExecutionRunView:
    run = _lock_execution_run(db, run_id)
    require_space_membership(db, account.id, run.space_id)
    if not can_manage_execution_run(db, run, account.id):
        raise HTTPException(status_code=403, detail="execution_run_manager_required")
    if run.status != "active":
        raise HTTPException(status_code=409, detail="execution_run_already_closed")
    if payload.status == "completed" and not payload.allow_incomplete:
        remaining = db.scalar(
            select(func.count(ExecutionRecord.id)).where(
                ExecutionRecord.run_id == run.id,
                ExecutionRecord.status == ExecutionStatus.NOT_RUN,
            )
        )
        if remaining:
            raise HTTPException(status_code=409, detail="execution_run_incomplete")
    run.status = payload.status
    run.completed_at = datetime.now(UTC)
    write_audit(
        db,
        space_id=run.space_id,
        actor_id=account.id,
        action=f"execution_run.{payload.status}",
        resource_type="execution_run",
        resource_id=run.id,
    )
    db.flush()
    view = execution_run_to_view(db, run, account.id)
    db.commit()
    return view


def _commit_execution_record(
    db: Session, run: ExecutionRun, record: ExecutionRecord, viewer_id: UUID
) -> ExecutionRecordView:
    # Capture the saved version while we still hold both locks. Refreshing after
    # commit could mix another writer's result with this writer's permissions.
    db.flush()
    test_case = db.get(TestCase, record.test_case_id)
    if test_case is None:
        raise HTTPException(status_code=409, detail="test_case_not_found")
    assignee = db.get(Account, record.assignee_id) if record.assignee_id else None
    updater = db.get(Account, record.updated_by_id) if record.updated_by_id else None
    view = _execution_record_view(
        record,
        run,
        viewer_id,
        case_to_view(db, test_case, record.revision_id),
        assignee.display_name if assignee else None,
        updater.display_name if updater else None,
    )
    db.commit()
    return view


@router.patch(
    "/execution-records/{record_id}",
    response_model=ExecutionRecordView,
)
def update_execution_record(
    record_id: UUID,
    payload: ExecutionRecordUpdate,
    account: CurrentAccount,
    db: DbSession,
) -> ExecutionRecordView:
    run, record = _lock_execution_record(db, record_id)
    require_space_membership(db, account.id, run.space_id)
    if record.assignee_id != account.id:
        raise HTTPException(status_code=403, detail="execution_record_assignee_required")
    if run.status != "active":
        raise HTTPException(status_code=409, detail="execution_run_closed")
    if payload.base_updated_at is not None and record.updated_at != payload.base_updated_at:
        raise HTTPException(status_code=409, detail="execution_record_changed")
    revision = db.get(TestCaseRevision, record.revision_id)
    if revision is None:
        raise HTTPException(status_code=409, detail="test_case_revision_not_found")
    valid_step_ids = {str(step.get("id", "")) for step in revision.steps if str(step.get("id", ""))}
    validate_execution_record_update(payload, valid_step_ids)
    actual_result = payload.actual_result.strip()
    record.status = ExecutionStatus(payload.status.value)
    record.completed_step_ids = payload.completed_step_ids
    record.actual_result = actual_result
    record.defect_ref = payload.defect_ref.strip()
    record.updated_by_id = account.id
    record.updated_at = datetime.now(UTC)
    write_audit(
        db,
        space_id=run.space_id,
        actor_id=account.id,
        action="execution_record.updated",
        resource_type="execution_record",
        resource_id=record.id,
        payload={"status": record.status.value},
    )
    return _commit_execution_record(db, run, record, account.id)


@router.patch(
    "/execution-records/{record_id}/assignee",
    response_model=ExecutionRecordView,
)
def reassign_execution_record(
    record_id: UUID,
    payload: ExecutionRecordReassign,
    account: CurrentAccount,
    db: DbSession,
) -> ExecutionRecordView:
    run, record = _lock_execution_record(db, record_id, reassign=True)
    require_space_membership(db, account.id, run.space_id)
    if not can_manage_execution_run(db, run, account.id):
        raise HTTPException(status_code=403, detail="execution_run_manager_required")
    if run.status != "active":
        raise HTTPException(status_code=409, detail="execution_run_closed")
    new_membership = db.scalar(
        select(SpaceMembership).where(
            SpaceMembership.space_id == run.space_id,
            SpaceMembership.account_id == payload.assignee_id,
        )
    )
    if new_membership is None:
        raise HTTPException(status_code=422, detail="execution_assignee_not_space_member")
    old_assignee_id = record.assignee_id
    record.assignee_id = payload.assignee_id
    existing = db.scalar(
        select(ExecutionRunAssignee).where(
            ExecutionRunAssignee.run_id == run.id,
            ExecutionRunAssignee.account_id == payload.assignee_id,
        )
    )
    if existing is None:
        db.add(
            ExecutionRunAssignee(
                run_id=run.id,
                account_id=payload.assignee_id,
            )
        )
    write_audit(
        db,
        space_id=run.space_id,
        actor_id=account.id,
        action="execution_record.reassigned",
        resource_type="execution_record",
        resource_id=record.id,
        payload={
            "from": str(old_assignee_id) if old_assignee_id else None,
            "to": str(payload.assignee_id),
            "result_preserved": True,
        },
    )
    return _commit_execution_record(db, run, record, account.id)
