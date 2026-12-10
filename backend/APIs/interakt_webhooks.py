"""
Public Interakt WhatsApp webhook.

POST /api/webhooks/interakt
Docs: https://www.interakt.shop/resource-center/interakts-webhooks/
"""

from __future__ import annotations

import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from Models.base import get_db
from Services.interakt_webhook import (
    ENV_SECRET,
    MAX_BODY_BYTES,
    SIGNATURE_HEADER,
    extract_event,
    find_booking_id,
    remember_event,
    signatures_match,
    status_rank,
    webhook_secret,
)

router = APIRouter()
logger = logging.getLogger("jod")


def _reject(status_code: int, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"detail": detail})


@router.post("/interakt")
async def receive_interakt_webhook(request: Request, db: Session = Depends(get_db)):
    secret = webhook_secret()
    if not secret:
        logger.error(
            "interakt_webhook_secret_missing",
            extra={"endpoint": "/api/webhooks/interakt", "env": ENV_SECRET},
        )
        return _reject(503, "Webhook is not configured.")

    content_length = request.headers.get("content-length")
    try:
        if content_length is not None and int(content_length) > MAX_BODY_BYTES:
            return _reject(413, "Payload too large.")
    except ValueError:
        return _reject(400, "Invalid request.")

    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        return _reject(413, "Payload too large.")

    signature = request.headers.get(SIGNATURE_HEADER) or request.headers.get("interakt-signature") or ""
    if not signature.strip():
        return _reject(401, "Missing signature.")
    if not signatures_match(secret, raw, signature):
        logger.warning(
            "interakt_webhook_invalid_signature",
            extra={"endpoint": "/api/webhooks/interakt"},
        )
        return _reject(401, "Invalid signature.")

    try:
        payload: Any = json.loads(raw.decode("utf-8") or "null")
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        logger.warning(
            "interakt_webhook_malformed_json",
            extra={"endpoint": "/api/webhooks/interakt"},
        )
        return JSONResponse(status_code=200, content={"ok": True, "ignored": True})

    event = extract_event(payload)
    if not event or not event.get("type"):
        return JSONResponse(status_code=200, content={"ok": True, "ignored": True})

    rank = status_rank(event.get("status"))
    should_process = remember_event(event.get("message_id") or "", event["type"], rank)
    booking_id: Optional[str] = None
    updated = False
    if should_process and event.get("is_status"):
        try:
            booking_id = find_booking_id(db, event)
        except Exception:
            logger.exception(
                "interakt_webhook_lookup_error",
                extra={"endpoint": "/api/webhooks/interakt"},
            )
            booking_id = None
        try:
            from Services.whatsapp_delivery_store import apply_webhook_status

            row = apply_webhook_status(
                db,
                message_id=str(event.get("message_id") or ""),
                status=str(event.get("status") or ""),
                failure_code=str(event.get("error_code") or ""),
                failure_reason=str(event.get("failure_reason") or ""),
                booking_id=booking_id,
            )
            if row is not None:
                updated = True
                booking_id = booking_id or str(row.booking_id)
                db.commit()
        except Exception:
            logger.exception(
                "interakt_webhook_persist_error",
                extra={"endpoint": "/api/webhooks/interakt"},
            )
            try:
                db.rollback()
            except Exception:
                pass

    # Put diagnostics in the message string — JsonLogFormatter drops unknown extras.
    logger.info(
        "interakt_webhook type=%s status=%s mid=%s booking=%s updated=%s duplicate=%s",
        event.get("type") or "",
        event.get("status") or "",
        (event.get("message_id") or "")[:36],
        booking_id or "",
        updated,
        not should_process,
        extra={"endpoint": "/api/webhooks/interakt"},
    )
    return JSONResponse(
        status_code=200,
        content={
            "ok": True,
            "type": event["type"],
            "duplicate": not should_process,
            "updated": updated,
        },
    )
