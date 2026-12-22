"""User-managed, space-bound credentials for external tools and applications."""

import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select, update

from casepilot_api.auth import (
    CurrentAccount,
    DbSession,
    require_space_membership,
    session_token_hash,
)
from casepilot_api.case_management import write_audit
from casepilot_api.models import Account, AssetAccessToken, SpaceMembership

router = APIRouter(prefix="/api/v1/spaces/{space_id}/access-tokens", tags=["access-tokens"])
bearer = HTTPBearer(
    scheme_name="CasePilotToken",
    description="Personal token for one workspace. Create it in the Open API panel.",
    auto_error=False,
)
Scope = Literal["assets:read", "cases:generate"]


class CreateAccessToken(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=80, pattern=r"^[^\x00-\x1f\x7f]+$")
    scopes: list[Scope] = Field(default_factory=lambda: ["assets:read"], min_length=1, max_length=2)
    expires_in_days: int = Field(default=30, ge=1, le=365, strict=True)

    @field_validator("scopes")
    @classmethod
    def validate_scopes(cls, values: list[Scope]) -> list[Scope]:
        if "assets:read" not in values or len(set(values)) != len(values):
            raise ValueError("Include assets:read and specify each scope only once")
        return values


class TokenView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    scopes: list[Scope]
    created_at: datetime
    expires_at: datetime
    last_used_at: datetime | None


class IssuedToken(TokenView):
    token: str = Field(repr=False, description="Shown only once. Store this as a secret.")


@router.get("", response_model=list[TokenView])
def list_tokens(space_id: UUID, account: CurrentAccount, db: DbSession, response: Response):
    """List the current user's active credentials. Requires a browser session."""
    member = require_space_membership(db, account.id, space_id)
    response.headers["Cache-Control"] = "no-store"
    return db.scalars(
        select(AssetAccessToken)
        .where(
            AssetAccessToken.membership_id == member.id,
            AssetAccessToken.expires_at > datetime.now(UTC),
        )
        .order_by(AssetAccessToken.created_at.desc(), AssetAccessToken.id)
    ).all()


@router.post("", status_code=201, response_model=IssuedToken)
def issue_token(
    space_id: UUID,
    payload: CreateAccessToken,
    account: CurrentAccount,
    db: DbSession,
    response: Response,
) -> IssuedToken:
    """Create a personal access token. Only this response includes the credential."""
    member = require_space_membership(db, account.id, space_id)
    secret = "cpat_" + secrets.token_urlsafe(32)
    token = AssetAccessToken(
        membership_id=member.id,
        token_hash=session_token_hash(secret),
        name=payload.name,
        scopes=payload.scopes,
        expires_at=datetime.now(UTC) + timedelta(days=payload.expires_in_days),
    )
    db.add(token)
    db.flush()
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="access_token.created",
        resource_type="access_token",
        resource_id=token.id,
        payload={"scopes": token.scopes, "expires_at": token.expires_at.isoformat()},
    )
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return IssuedToken(**TokenView.model_validate(token).model_dump(), token=secret)


@router.delete("/{token_id}", status_code=204)
def revoke_token(
    space_id: UUID, token_id: UUID, account: CurrentAccount, db: DbSession
) -> Response:
    """Revoke one credential belonging to this user and workspace."""
    member = require_space_membership(db, account.id, space_id)
    token = db.scalar(
        select(AssetAccessToken)
        .where(AssetAccessToken.id == token_id, AssetAccessToken.membership_id == member.id)
        .with_for_update()
    )
    if token is None:
        raise HTTPException(404, "access_token_not_found")
    db.delete(token)
    write_audit(
        db,
        space_id=space_id,
        actor_id=account.id,
        action="access_token.revoked",
        resource_type="access_token",
        resource_id=token.id,
    )
    db.commit()
    return Response(status_code=204)


@dataclass(frozen=True)
class WorkspaceAccess:
    token_id: UUID
    account: Account
    space_id: UUID
    scopes: tuple[Scope, ...]
    expires_at: datetime


def _unauthorized():
    return HTTPException(401, "invalid_access_token", headers={"WWW-Authenticate": "Bearer"})


def read_access(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
    db: DbSession,
    response: Response,
) -> WorkspaceAccess:
    """Resolve the caller exclusively from a live membership, never from request IDs."""
    if not credentials or not credentials.credentials.startswith("cpat_"):
        raise _unauthorized()
    now = datetime.now(UTC)
    row = db.execute(
        select(AssetAccessToken, SpaceMembership.space_id, Account)
        .select_from(AssetAccessToken)
        .join(SpaceMembership, AssetAccessToken.membership_id == SpaceMembership.id)
        .join(Account, SpaceMembership.account_id == Account.id)
        .where(
            AssetAccessToken.token_hash == session_token_hash(credentials.credentials),
            AssetAccessToken.expires_at > now,
            Account.is_active.is_(True),
        )
    ).one_or_none()
    if row is None:
        raise _unauthorized()
    token, space_id, account = row
    if "assets:read" not in token.scopes:
        raise HTTPException(403, "asset_read_scope_required")
    # A catalog client may paginate frequently. Limit activity writes to one per minute.
    cutoff = now - timedelta(minutes=1)
    if token.last_used_at is None or token.last_used_at < cutoff:
        db.execute(
            update(AssetAccessToken)
            .where(
                AssetAccessToken.id == token.id,
                (AssetAccessToken.last_used_at.is_(None))
                | (AssetAccessToken.last_used_at < cutoff),
            )
            .values(last_used_at=now)
            .execution_options(synchronize_session=False)
        )
        db.commit()
    response.headers["Cache-Control"] = "no-store"
    return WorkspaceAccess(token.id, account, space_id, tuple(token.scopes), token.expires_at)


ReadAccess = Annotated[WorkspaceAccess, Depends(read_access)]


def generation_access(access: ReadAccess) -> WorkspaceAccess:
    if "cases:generate" not in access.scopes:
        raise HTTPException(403, "case_generation_scope_required")
    return access


GenerationAccess = Annotated[WorkspaceAccess, Depends(generation_access)]
