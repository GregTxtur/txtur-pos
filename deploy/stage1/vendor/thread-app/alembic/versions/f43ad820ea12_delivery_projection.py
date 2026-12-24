"""Persist separate delivery dates, Reconnect state and internal audit history."""
from alembic import op
import sqlalchemy as sa

revision = 'f43ad820ea12'
down_revision = 'e74cc63f51d8'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('delivery_projections',
        sa.Column('order_id', sa.Integer(), sa.ForeignKey('orders.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('status', sa.String(40), nullable=False),
        sa.Column('scheduled_date', sa.Date()), sa.Column('scheduled_at', sa.String(40)), sa.Column('actual_date', sa.Date()),
        sa.Column('reconnect_due', sa.Date()),
        sa.Column('reconnect_started', sa.Boolean(), nullable=False),
        sa.Column('reconnect_state', sa.String(40), nullable=False),
        sa.Column('review_reason', sa.String(255)), sa.Column('source_records', sa.JSON(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False))
    op.create_table('delivery_audit',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('order_id', sa.Integer(), sa.ForeignKey('orders.id', ondelete='CASCADE'), nullable=False),
        sa.Column('occurred_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('source', sa.String(40), nullable=False),
        sa.Column('before', sa.JSON(), nullable=False), sa.Column('after', sa.JSON(), nullable=False))
    op.create_index('ix_delivery_audit_order_id', 'delivery_audit', ['order_id'])


def downgrade():
    op.drop_index('ix_delivery_audit_order_id', table_name='delivery_audit')
    op.drop_table('delivery_audit')
    op.drop_table('delivery_projections')
