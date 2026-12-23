"""Versioned design provenance, candidate revisions and private Context history."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = "20261223_0046"
down_revision = "20261222_0045"
branch_labels = depends_on = None


def upgrade():
    op.add_column("workspace_test_briefs", sa.Column("design", JSONB()))
    op.add_column("workspace_candidates", sa.Column("revisions", JSONB()))
    op.add_column("workspace_candidates", sa.Column("adoption", JSONB()))
    op.create_table(
        "context_editions",
        sa.Column(
            "collection_id",
            UUID(),
            sa.ForeignKey("case_collections.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "account_id", UUID(), sa.ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("project", sa.Text(), primary_key=True),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column(
            "conversation_id", UUID(), sa.ForeignKey("conversations.id", ondelete="SET NULL")
        ),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("data", JSONB(), nullable=False),
    )
    op.execute("""
        INSERT INTO context_editions
        SELECT p.collection_id, p.account_id, coalesce(p.data->>'internal_project_id',''),
               p.version, c.id, CASE WHEN p.data->>'status'='ready' THEN now() END, p.data
        FROM collection_context_packs p
        LEFT JOIN conversation_messages m ON m.id::text=p.data->>'origin'
        LEFT JOIN conversations c ON c.id=m.conversation_id AND c.account_id=p.account_id
              AND c.collection_id=p.collection_id
    """)


def downgrade():
    op.drop_table("context_editions")
    op.drop_column("workspace_candidates", "adoption")
    op.drop_column("workspace_candidates", "revisions")
    op.drop_column("workspace_test_briefs", "design")
