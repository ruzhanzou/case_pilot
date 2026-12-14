"""Private collection context with optimistic version checks."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "20261214_0042"
down_revision = "20261214_0041"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "collection_context_packs",
        sa.Column(
            "collection_id",
            UUID(),
            sa.ForeignKey("case_collections.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "account_id", UUID(), sa.ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("data", JSONB(), nullable=False),
    )


def downgrade():
    op.drop_table("collection_context_packs")
