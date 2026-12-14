"""Pin agent-created Playlist membership to reviewed case revisions."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import UUID

revision = "20261214_0041"
down_revision = "20261101_0040"
branch_labels = depends_on = None


def upgrade():
    op.add_column("playlist_case_memberships", sa.Column("revision_id", UUID(), nullable=True))
    op.create_foreign_key(
        "fk_playlist_membership_revision", "playlist_case_memberships", "test_case_revisions",
        ["revision_id"], ["id"], ondelete="RESTRICT",
    )


def downgrade():
    # Older builds treat memberships as live references. Never silently turn a
    # reviewed frozen Playlist into different executable cases during rollback.
    pinned = op.get_bind().scalar(sa.text(
        "SELECT EXISTS (SELECT 1 FROM playlist_case_memberships WHERE revision_id IS NOT NULL)"
    ))
    if pinned:
        raise RuntimeError("playlist_revision_pins_require_manual_migration")
    op.drop_constraint("fk_playlist_membership_revision", "playlist_case_memberships",
                       type_="foreignkey")
    op.drop_column("playlist_case_memberships", "revision_id")
