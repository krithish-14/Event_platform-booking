"""
Interakt WhatsApp webhook verification and event parsing.

Signature rules from Interakt's official docs:
https://www.interakt.shop/resource-center/interakts-webhooks/

- Header: Interakt-Signature
- Algorithm: HMAC-SHA256 over the raw request body
- Encoding: lowercase hex, prefixed with sha256=
"""

from __future__ import annotations

import hmac
import logging
import os
import re
from collections import OrderedDict
from hashlib import sha256
from threading import Lock
from typing import Any, Dict, Optional, Tuple

logger = logging.getLogger("jod")

SIGNATURE_HEADER = "Interakt-Signature"
SIGNATURE_PREFIX = "sha256="
MAX_BODY_BYTES = 256 * 1024
ENV_SECRET = "INTERAKT_WEBHOOK_SECRET"

STATUS_RANK = {
    "sent": 1,
    "failed": 2,
    "delivered": 3,
    "read": 4,
}

API_STATUS_EVENTS = {
    "message_api_sent": "sent",
    "message_api_delivered": "delivered",
    "message_api_read": "read",
    "message_api_failed": "failed",
}
CAMPAIGN_STATUS_EVENTS = {
    "message_campaign_sent": "sent",
    "message_campaign_delivered": "delivered",
    "message_campaign_read": "read",
    "message_campaign_failed": "failed",
}
STATUS_EVENTS = {**API_STATUS_EVENTS, **CAMPAIGN_STATUS_EVENTS}
KNOWN_EVENTS = set(STATUS_EVENTS) | {
    "message_api_clicked",
    "message_received",
}

_SEEN: "OrderedDict[str, int]" = OrderedDict()
_SEEN_LOCK = Lock()
_SEEN_LIMIT = 20_000


def reset_seen_events() -> None:
    with _SEEN_LOCK:
        _SEEN.clear()


_UUID_RE = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
_BOOKING_REF_RE = re.compile(r"\bJOD-([0-9A-F]{8})\b", re.IGNORECASE)


def webhook_secret() -> str:
    return (os.getenv(ENV_SECRET) or "").strip()


def generate_signature(secret_key: str, payload: bytes | str | None) -> str:
    """HMAC-SHA256 hex digest prefixed with sha256=, per Interakt's sample."""
    if payload is None:
        body = b""
    elif isinstance(payload, str):
        body = payload.encode("utf-8")
    else:
        body = payload
    digest = hmac.new(secret_key.encode("utf-8"), body, sha256).hexdigest()
    return SIGNATURE_PREFIX + digest


def signatures_match(secret_key: str, payload: bytes | str | None, signature: str) -> bool:
    received = (signature or "").strip()
    expected = generate_signature(secret_key, payload)
    if not received or len(received) != len(expected):
        return False
    return hmac.compare_digest(expected, received)


def event_status(event_type: str) -> Optional[str]:
    return STATUS_EVENTS.get(event_type)


def status_rank(status: Optional[str]) -> int:
    if not status:
        return 0
    return STATUS_RANK.get(status.lower(), 0)


def parse_callback_ids(callback_data: str) -> Tuple[Optional[str], Optional[str]]:
    text = (callback_data or "").strip()
    if not text:
        return None, None
    ref_match = _BOOKING_REF_RE.search(text)
    booking_ref = f"JOD-{ref_match.group(1).upper()}" if ref_match else None
    uuid_match = _UUID_RE.search(text)
    booking_id = uuid_match.group(0).lower() if uuid_match else None
    return booking_id, booking_ref


def extract_event(payload: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(payload, dict):
        return None
    event_type = str(payload.get("type") or "").strip()
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    customer = data.get("customer") if isinstance(data.get("customer"), dict) else {}
    message = data.get("message") if isinstance(data.get("message"), dict) else {}
    meta = message.get("meta_data") if isinstance(message.get("meta_data"), dict) else {}
    source_data = meta.get("source_data") if isinstance(meta.get("source_data"), dict) else {}
    callback = str(
        source_data.get("callback_data")
        or meta.get("callback_data")
        or payload.get("callbackData")
        or ""
    ).strip()[:512]
    raw_status = str(message.get("message_status") or "").strip().lower()
    mapped = event_status(event_type)
    status = mapped or (raw_status if raw_status in STATUS_RANK else None)
    booking_id, booking_ref = parse_callback_ids(callback)
    return {
        "type": event_type,
        "message_id": str(message.get("id") or "").strip(),
        "status": status,
        "phone": str(customer.get("channel_phone_number") or "").strip(),
        "callback_data": callback,
        "booking_id": booking_id,
        "booking_ref": booking_ref,
        "failure_reason": str(message.get("channel_failure_reason") or "").strip()[:240],
        "error_code": str(message.get("channel_error_code") or "").strip()[:40],
        "known": event_type in KNOWN_EVENTS,
        "is_status": event_type in STATUS_EVENTS,
    }


def remember_event(message_id: str, event_type: str, rank: int) -> bool:
    """
    Return True if this event should be processed.
    Duplicate (message_id, type) or a lower/equal rank for the same message is skipped.
    """
    if not message_id:
        return True
    type_key = f"{message_id}:{event_type}"
    rank_key = f"{message_id}:rank"
    with _SEEN_LOCK:
        if type_key in _SEEN:
            return False
        previous = _SEEN.get(rank_key, 0)
        if rank and previous and rank <= previous:
            return False
        _SEEN[type_key] = 1
        if rank:
            _SEEN[rank_key] = rank
        while len(_SEEN) > _SEEN_LIMIT:
            _SEEN.popitem(last=False)
    return True


def find_booking_id(db: Any, event: Dict[str, Any]) -> Optional[str]:
    if event.get("booking_id"):
        return str(event["booking_id"])
    if db is None:
        return None
    try:
        from Models.booking import Booking
        from Services.whatsapp import normalize_whatsapp_number

        phone = normalize_whatsapp_number(event.get("phone") or "")
        last10 = phone[-10:] if len(phone) >= 10 else ""
        if not last10:
            return None
        rows = (
            db.query(Booking.booking_id)
            .filter(Booking.receiver_phone.contains(last10))
            .limit(5)
            .all()
        )
        hits = [str(row[0]) for row in rows]
        if len(hits) == 1:
            return hits[0]
    except Exception:
        logger.exception("interakt_booking_lookup_failed", extra={"endpoint": "/api/webhooks/interakt"})
    return None
