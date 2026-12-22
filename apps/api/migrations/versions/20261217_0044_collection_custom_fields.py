"""Store optional text fields on case collections."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261217_0044"
down_revision = "20261215_0043"
branch_labels = depends_on = None


def upgrade():
    op.add_column(
        "case_collections",
        sa.Column("custom_fields", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
    )


def downgrade():
    op.drop_column("case_collections", "custom_fields")
