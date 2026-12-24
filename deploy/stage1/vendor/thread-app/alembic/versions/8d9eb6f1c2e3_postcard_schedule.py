"""Store the planned postcard release date."""
from alembic import op
import sqlalchemy as sa

revision = "8d9eb6f1c2e3"
down_revision = "f43ad820ea12"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("postcard_batches", sa.Column("scheduled_on", sa.Date(), nullable=True))


def downgrade():
    op.drop_column("postcard_batches", "scheduled_on")
