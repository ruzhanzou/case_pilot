"""Collection-scoped native Codex thread cursor. No conversation transcript."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20261224_0047"
down_revision = "20261223_0046"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "collection_codex_threads",
        sa.Column("collection_id", UUID(), sa.ForeignKey("case_collections.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("reset_at", sa.DateTime(timezone=True)),
        sa.Column("thread_id", sa.Text(), unique=True),
        sa.Column("last_turn_id", sa.Text()),
        sa.Column("last_run_id", UUID(), sa.ForeignKey("workbench_runs.id", ondelete="SET NULL")),
        sa.Column("scope_hash", sa.String(64)),
        sa.Column("state_hash", sa.String(64)),
        sa.Column("private_conversation_id", UUID()),
    )


def downgrade():
    op.drop_table("collection_codex_threads")
