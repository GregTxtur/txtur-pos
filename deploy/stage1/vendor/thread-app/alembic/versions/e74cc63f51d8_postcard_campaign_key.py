"""Keep parallel postcard campaigns in one showroom separate."""
from alembic import op
import sqlalchemy as sa

revision = 'e74cc63f51d8'
down_revision = 'c0147eac9821'
branch_labels = None
depends_on = None


def upgrade():
    naming = {'uq': 'uq_%(table_name)s_%(column_0_name)s'}
    with op.batch_alter_table('postcard_batches', naming_convention=naming) as batch:
        batch.add_column(sa.Column('campaign_key', sa.String(40), nullable=False, server_default='legacy'))
        batch.drop_constraint('uq_postcard_batches_market', type_='unique')
        batch.create_unique_constraint('uq_postcard_batch_campaign', ['market', 'closing_month', 'source_snapshot', 'campaign_key'])
    op.execute("UPDATE postcard_batches SET campaign_key = lower(market) WHERE source_snapshot = 'CSV dry run'")


def downgrade():
    with op.batch_alter_table('postcard_batches') as batch:
        batch.drop_constraint('uq_postcard_batch_campaign', type_='unique')
        batch.create_unique_constraint('uq_postcard_batches_market', ['market', 'closing_month', 'source_snapshot'])
        batch.drop_column('campaign_key')
