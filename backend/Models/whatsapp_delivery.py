"""Persistent WhatsApp ticket delivery tracking (Interakt / Zoho)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import Column, DateTime, Integer, String, Text

from Models.base import Base, GUID


# Lifecycle values stored in delivery_status
STATUS_PENDING = "PENDING"
STATUS_PROCESSING = "PROCESSING"
STATUS_QUEUED = "QUEUED"
STATUS_SENT = "SENT"
STATUS_DELIVERED = "DELIVERED"
STATUS_READ = "READ"
STATUS_FAILED = "FAILED"
STATUS_RETRY_PENDING = "RETRY_PENDING"
STATUS_UNKNOWN = "UNKNOWN"

STATUS_RANK = {
    STATUS_PENDING: 1,
    STATUS_PROCESSING: 2,
    STATUS_QUEUED: 3,
    STATUS_UNKNOWN: 3,
    STATUS_SENT: 4,
    STATUS_FAILED: 5,
    STATUS_RETRY_PENDING: 5,
    STATUS_DELIVERED: 6,
    STATUS_READ: 7,
}

TERMINAL_STATUSES = frozenset({STATUS_DELIVERED, STATUS_READ, STATUS_FAILED})


class WhatsAppTicketDelivery(Base):
    __tablename__ = "whatsapp_ticket_deliveries"

    id = Column(GUID, primary_key=True, default=uuid.uuid4)
    booking_id = Column(GUID, nullable=False, index=True)
    customer_id = Column(String(100), nullable=True, index=True)
    phone = Column(String(32), nullable=False, index=True)
    provider = Column(String(40), nullable=False, index=True)  # interakt | zepto-template | …
    template_name = Column(String(120), nullable=True)
    pdf_url = Column(String(1024), nullable=True)
    provider_message_id = Column(String(120), nullable=True, index=True)
    api_status = Column(String(40), nullable=True)  # accepted | error | skipped
    delivery_status = Column(String(40), nullable=False, default=STATUS_PENDING, index=True)
    failure_code = Column(String(64), nullable=True)
    failure_reason = Column(String(500), nullable=True)
    retry_count = Column(Integer, nullable=False, default=0)
    last_retry_at = Column(DateTime, nullable=True)
    api_response_safe = Column(Text, nullable=True)
    created_at = Column(DateTime, nullable=False, default=datetime.utcnow)
    updated_at = Column(DateTime, nullable=False, default=datetime.utcnow, onupdate=datetime.utcnow)
    queued_at = Column(DateTime, nullable=True)
    sent_at = Column(DateTime, nullable=True)
    delivered_at = Column(DateTime, nullable=True)
    read_at = Column(DateTime, nullable=True)
    failed_at = Column(DateTime, nullable=True)

    def __repr__(self) -> str:
        return (
            f"<WhatsAppTicketDelivery(id={self.id}, booking_id={self.booking_id}, "
            f"provider={self.provider}, status={self.delivery_status})>"
        )
