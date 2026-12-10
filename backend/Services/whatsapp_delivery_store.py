"""Create and update WhatsApp ticket delivery records."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Dict, Optional

from sqlalchemy.orm import Session

from Models.whatsapp_delivery import (
    STATUS_DELIVERED,
    STATUS_FAILED,
    STATUS_PENDING,
    STATUS_PROCESSING,
    STATUS_QUEUED,
    STATUS_RANK,
    STATUS_READ,
    STATUS_RETRY_PENDING,
    STATUS_SENT,
    STATUS_UNKNOWN,
    TERMINAL_STATUSES,
    WhatsAppTicketDelivery,
)

logger = logging.getLogger("jod")

_WEBHOOK_TO_STATUS = {
    "sent": STATUS_SENT,
    "delivered": STATUS_DELIVERED,
    "read": STATUS_READ,
    "failed": STATUS_FAILED,
}


def create_delivery(
    db: Session,
    *,
    booking_id: Any,
    phone: str,
    provider: str,
    customer_id: Optional[str] = None,
    template_name: Optional[str] = None,
    pdf_url: Optional[str] = None,
    delivery_status: str = STATUS_PENDING,
) -> WhatsAppTicketDelivery:
    now = datetime.utcnow()
    row = WhatsAppTicketDelivery(
        booking_id=booking_id,
        customer_id=(customer_id or None),
        phone=(phone or "")[-32:],
        provider=(provider or "unknown")[:40],
        template_name=(template_name or None),
        pdf_url=(pdf_url or None),
        delivery_status=delivery_status,
        api_status="pending",
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.flush()
    return row


def mark_api_accepted(
    db: Session,
    row: WhatsAppTicketDelivery,
    *,
    provider_message_id: Optional[str],
    delivery_status: str,
    api_response_safe: str = "",
) -> WhatsAppTicketDelivery:
    now = datetime.utcnow()
    row.api_status = "accepted"
    row.provider_message_id = (provider_message_id or "")[:120] or None
    row.delivery_status = delivery_status
    row.api_response_safe = (api_response_safe or "")[:2000] or None
    row.updated_at = now
    if delivery_status == STATUS_QUEUED:
        row.queued_at = now
    elif delivery_status == STATUS_SENT:
        row.sent_at = now
    db.add(row)
    return row


def mark_api_failed(
    db: Session,
    row: WhatsAppTicketDelivery,
    *,
    failure_code: str = "",
    failure_reason: str = "",
    api_response_safe: str = "",
) -> WhatsAppTicketDelivery:
    now = datetime.utcnow()
    row.api_status = "error"
    row.delivery_status = STATUS_FAILED
    row.failure_code = (failure_code or "")[:64] or None
    row.failure_reason = (failure_reason or "")[:500] or None
    row.api_response_safe = (api_response_safe or "")[:2000] or None
    row.failed_at = now
    row.updated_at = now
    db.add(row)
    return row


def mark_processing(db: Session, row: WhatsAppTicketDelivery) -> WhatsAppTicketDelivery:
    row.delivery_status = STATUS_PROCESSING
    row.updated_at = datetime.utcnow()
    db.add(row)
    return row


def apply_webhook_status(
    db: Session,
    *,
    message_id: str,
    status: str,
    failure_code: str = "",
    failure_reason: str = "",
    booking_id: Optional[str] = None,
) -> Optional[WhatsAppTicketDelivery]:
    """Update delivery from Interakt webhook. Idempotent via status rank."""
    mid = (message_id or "").strip()
    mapped = _WEBHOOK_TO_STATUS.get((status or "").strip().lower())
    if not mapped:
        return None

    row: Optional[WhatsAppTicketDelivery] = None
    if mid:
        row = (
            db.query(WhatsAppTicketDelivery)
            .filter(WhatsAppTicketDelivery.provider_message_id == mid)
            .order_by(WhatsAppTicketDelivery.created_at.desc())
            .first()
        )
    if row is None and booking_id:
        row = (
            db.query(WhatsAppTicketDelivery)
            .filter(WhatsAppTicketDelivery.booking_id == booking_id)
            .order_by(WhatsAppTicketDelivery.created_at.desc())
            .first()
        )
        if row and mid and not row.provider_message_id:
            row.provider_message_id = mid[:120]

    if row is None:
        logger.info(
            "whatsapp_webhook_unknown_message_id mid=%s",
            mid[-12:] if mid else "",
        )
        return None

    current = (row.delivery_status or "").upper()
    new_rank = STATUS_RANK.get(mapped, 0)
    old_rank = STATUS_RANK.get(current, 0)
    # Never overwrite a stronger final status with an older/weaker one,
    # except FAILED may still move to SENT/DELIVERED/READ if Meta recovers (rare).
    if current in (STATUS_DELIVERED, STATUS_READ) and mapped == STATUS_FAILED:
        return row
    if new_rank and old_rank and new_rank < old_rank:
        return row
    if current == mapped:
        return row

    now = datetime.utcnow()
    row.delivery_status = mapped
    row.updated_at = now
    if mapped == STATUS_SENT:
        row.sent_at = row.sent_at or now
    elif mapped == STATUS_DELIVERED:
        row.delivered_at = row.delivered_at or now
        row.sent_at = row.sent_at or now
    elif mapped == STATUS_READ:
        row.read_at = row.read_at or now
        row.delivered_at = row.delivered_at or now
        row.sent_at = row.sent_at or now
    elif mapped == STATUS_FAILED:
        row.failed_at = now
        row.failure_code = (failure_code or row.failure_code or "")[:64] or None
        row.failure_reason = (failure_reason or row.failure_reason or "")[:500] or None
    db.add(row)
    return row


def serialize_delivery(row: WhatsAppTicketDelivery) -> Dict[str, Any]:
    return {
        "id": str(row.id),
        "booking_id": str(row.booking_id) if row.booking_id else "",
        "customer_id": row.customer_id or "",
        "phone": row.phone or "",
        "provider": row.provider or "",
        "template_name": row.template_name or "",
        "pdf_url": row.pdf_url or "",
        "provider_message_id": row.provider_message_id or "",
        "api_status": row.api_status or "",
        "delivery_status": row.delivery_status or "",
        "failure_code": row.failure_code or "",
        "failure_reason": row.failure_reason or "",
        "retry_count": int(row.retry_count or 0),
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else "",
        "updated_at": row.updated_at.isoformat() + "Z" if row.updated_at else "",
        "queued_at": row.queued_at.isoformat() + "Z" if row.queued_at else "",
        "sent_at": row.sent_at.isoformat() + "Z" if row.sent_at else "",
        "delivered_at": row.delivered_at.isoformat() + "Z" if row.delivered_at else "",
        "read_at": row.read_at.isoformat() + "Z" if row.read_at else "",
        "failed_at": row.failed_at.isoformat() + "Z" if row.failed_at else "",
    }


def delivery_allows_retry(row: WhatsAppTicketDelivery, *, max_attempts: int) -> bool:
    if (row.delivery_status or "").upper() not in (STATUS_FAILED, STATUS_RETRY_PENDING):
        return False
    if int(row.retry_count or 0) >= max(0, int(max_attempts)):
        return False
    code = (row.failure_code or "").strip().lower()
    reason = (row.failure_reason or "").strip().lower()
    permanent = (
        "1013",  # invalid WhatsApp user
        "invalid",
        "unapproved",
        "template",
        "authentication",
        "unauthorized",
        "forbidden",
    )
    blob = f"{code} {reason}"
    if any(p in blob for p in permanent) and "timeout" not in blob and "429" not in blob:
        # Allow media/temporary codes through; block clear permanent recipient/auth errors.
        if code in ("1013", "401", "403") or "not a valid whatsapp" in reason:
            return False
    return True
