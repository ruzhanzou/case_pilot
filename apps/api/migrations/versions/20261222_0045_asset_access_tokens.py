"""Personal API tokens belong to a particular workspace membership."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "20261222_0045"
down_revision = "20261217_0044"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "asset_access_tokens",
        sa.Column("id", UUID(), primary_key=True),
        sa.Column(
            "membership_id",
            UUID(),
            sa.ForeignKey("space_memberships.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        ),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("scopes", JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True)),
    )


def downgrade():
    op.drop_table("asset_access_tokens")
