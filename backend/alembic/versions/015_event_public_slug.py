"""Public event URL slug from title.

Revision ID: 015_event_public_slug
Revises: 014_multi_ticket_attendee
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "015_event_public_slug"
down_revision: Union[str, None] = "014_multi_ticket_attendee"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    cols = {c["name"] for c in inspector.get_columns("events")}
    if "slug" not in cols:
        op.add_column("events", sa.Column("slug", sa.String(length=120), nullable=True))
    indexes = {idx["name"] for idx in inspector.get_indexes("events")}
    if "ix_events_slug" not in indexes:
        op.create_index("ix_events_slug", "events", ["slug"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_events_slug", table_name="events")
    op.drop_column("events", "slug")
