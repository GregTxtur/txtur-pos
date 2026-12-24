"""Durable homeowner consultation requests."""
from alembic import op
import sqlalchemy as sa

revision = "c0147eac9821"
down_revision = "b01338b8d09e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "homeowner_requests",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("dedupe_key", sa.String(64), nullable=False, unique=True),
        sa.Column("card_id", sa.String(32), sa.ForeignKey("postcard_cards.id")),
        sa.Column("visit_ref", sa.String(80)),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("zip_code", sa.String(5), nullable=False),
        sa.Column("shopping", sa.String(1000), nullable=False),
        sa.Column("preference", sa.String(20), nullable=False),
        sa.Column("market", sa.String(20)),
        sa.Column("state", sa.String(60), nullable=False),
        sa.Column("contact_id", sa.Integer, sa.ForeignKey("contacts.id", ondelete="SET NULL")),
        sa.Column("deal_id", sa.Integer, sa.ForeignKey("deals.id", ondelete="SET NULL")),
        sa.Column("appointment", sa.JSON, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_homeowner_requests_card_id", "homeowner_requests", ["card_id"])


def downgrade():
    op.drop_index("ix_homeowner_requests_card_id", table_name="homeowner_requests")
    op.drop_table("homeowner_requests")
