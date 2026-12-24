"""Archive postcard batches without removing their attribution."""
from alembic import op
import sqlalchemy as sa

revision = "b01338b8d09e"
down_revision = "8a7a6bc3610d"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("postcard_batches", sa.Column("archived_at", sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column("postcard_batches", "archived_at")
