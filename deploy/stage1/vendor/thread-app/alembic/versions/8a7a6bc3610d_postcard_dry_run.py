"""Add staging intake and source evidence for postcard dry runs."""
from alembic import op
import sqlalchemy as sa

revision = "8a7a6bc3610d"
down_revision = "7f203c4aac71"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("postcard_sales", sa.Column("source_url", sa.String(500)))
    op.create_table(
        "postcard_intake",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False, unique=True),
        sa.Column("filename", sa.String(160), nullable=False),
        sa.Column("sender", sa.String(255), nullable=False),
        sa.Column("closing_month", sa.Date()),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column("accepted", sa.Integer(), nullable=False),
        sa.Column("held", sa.Integer(), nullable=False),
        sa.Column("rejected", sa.Integer(), nullable=False),
        sa.Column("issues", sa.JSON(), nullable=False),
        sa.Column("messages", sa.JSON(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table("postcard_intake")
    op.drop_column("postcard_sales", "source_url")
