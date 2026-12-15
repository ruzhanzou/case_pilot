"""Keep original spreadsheet values on the case across revisions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20261215_0043"
down_revision = "20261214_0042"
branch_labels = depends_on = None


def upgrade():
    op.add_column(
        "test_cases",
        sa.Column("import_fields", JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")),
    )


def downgrade():
    op.drop_column("test_cases", "import_fields")
