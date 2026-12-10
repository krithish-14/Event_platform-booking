"""WhatsApp ticket delivery tracking for Interakt/Zoho.

Revision ID: 016_whatsapp_ticket_deliveries
Revises: 015_event_public_slug
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "016_whatsapp_ticket_deliveries"
down_revision: Union[str, None] = "015_event_public_slug"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "whatsapp_ticket_deliveries" in inspector.get_table_names():
        return
    op.create_table(
        "whatsapp_ticket_deliveries",
        sa.Column("id", sa.CHAR(length=36), nullable=False),
        sa.Column("booking_id", sa.CHAR(length=36), nullable=False),
        sa.Column("customer_id", sa.String(length=100), nullable=True),
        sa.Column("phone", sa.String(length=32), nullable=False),
        sa.Column("provider", sa.String(length=40), nullable=False),
        sa.Column("template_name", sa.String(length=120), nullable=True),
        sa.Column("pdf_url", sa.String(length=1024), nullable=True),
        sa.Column("provider_message_id", sa.String(length=120), nullable=True),
        sa.Column("api_status", sa.String(length=40), nullable=True),
        sa.Column("delivery_status", sa.String(length=40), nullable=False),
        sa.Column("failure_code", sa.String(length=64), nullable=True),
        sa.Column("failure_reason", sa.String(length=500), nullable=True),
        sa.Column("retry_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_retry_at", sa.DateTime(), nullable=True),
        sa.Column("api_response_safe", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("queued_at", sa.DateTime(), nullable=True),
        sa.Column("sent_at", sa.DateTime(), nullable=True),
        sa.Column("delivered_at", sa.DateTime(), nullable=True),
        sa.Column("read_at", sa.DateTime(), nullable=True),
        sa.Column("failed_at", sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_wa_deliv_booking_id", "whatsapp_ticket_deliveries", ["booking_id"])
    op.create_index("ix_wa_deliv_customer_id", "whatsapp_ticket_deliveries", ["customer_id"])
    op.create_index("ix_wa_deliv_phone", "whatsapp_ticket_deliveries", ["phone"])
    op.create_index("ix_wa_deliv_provider", "whatsapp_ticket_deliveries", ["provider"])
    op.create_index("ix_wa_deliv_message_id", "whatsapp_ticket_deliveries", ["provider_message_id"])
    op.create_index("ix_wa_deliv_status", "whatsapp_ticket_deliveries", ["delivery_status"])
    op.create_index(
        "ix_wa_deliv_booking_created",
        "whatsapp_ticket_deliveries",
        ["booking_id", "created_at"],
    )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "whatsapp_ticket_deliveries" not in inspector.get_table_names():
        return
    op.drop_index("ix_wa_deliv_booking_created", table_name="whatsapp_ticket_deliveries")
    op.drop_index("ix_wa_deliv_status", table_name="whatsapp_ticket_deliveries")
    op.drop_index("ix_wa_deliv_message_id", table_name="whatsapp_ticket_deliveries")
    op.drop_index("ix_wa_deliv_provider", table_name="whatsapp_ticket_deliveries")
    op.drop_index("ix_wa_deliv_phone", table_name="whatsapp_ticket_deliveries")
    op.drop_index("ix_wa_deliv_customer_id", table_name="whatsapp_ticket_deliveries")
    op.drop_index("ix_wa_deliv_booking_id", table_name="whatsapp_ticket_deliveries")
    op.drop_table("whatsapp_ticket_deliveries")
