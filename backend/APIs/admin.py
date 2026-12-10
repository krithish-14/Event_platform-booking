"""
Admin portal APIs — list form submissions and generate QR tickets.
"""

import logging
import os
import random
import secrets
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import threading
from types import SimpleNamespace

logger = logging.getLogger("jod")

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy import String, cast, func, text
from sqlalchemy.orm import Session, defer, joinedload

from Authentication.dependencies import get_current_admin
from Services.rate_limit import limit_admin
from Services.runtime_env import public_app_url
from Models.base import get_db
from Models.booking import Booking
from Models.event import Event
from Models.form_submissions import FormSubmission
from Models.payment_proof import PaymentProof
from Models.ticket import Ticket, unique_qr_token
from Models.user import User
from Services.auth_service import get_password_hash
from Services.email import send_email
from Services.whatsapp import (
    form_delivery_phones,
    send_booking_confirmation_whatsapp,
    send_whatsapp,
    should_send_ticket_whatsapp,
    whatsapp_delivery_status,
    whatsapp_template_configured,
)
from Services.ticket_pdf import (
    admin_ticket_pdf_filename,
    build_admin_mticket_pdf_from_booking,
    build_ticket_pdf_bytes,
)

from APIs.bookings import (
    _active_booking_for_event,
    _event_schedule_display,
    _mark_form_submission_paid,
    _same_event_id,
    _serialize_booking,
    _sql_set_booking_id,
    _ticket_from_answers,
)
from Utils.datetimes import json_datetime, utc_now
from Utils.form_submission_query import (
    fetch_form_submissions,
    form_submission_booking_id,
    form_submission_by_id,
    hydrate_customers,
    parse_answers_json,
)

try:
    from Utils.text_sanitize import pick_attendee_identity
except ImportError:
    def pick_attendee_identity(*, names=(), emails=(), phones=()):
        email = next((str(v).strip() for v in emails if v and "@" in str(v)), "")
        name = next((str(v).strip() for v in names if v), "") or (
            email.split("@")[0].replace(".", " ").title() if email else "Guest"
        )
        phone = next((str(v).strip() for v in phones if v), "")
        return name, email, phone

router = APIRouter(dependencies=[Depends(limit_admin)])

NAME_KEYS = (
    "full_name", "fullname", "name", "attendee_name", "attendee",
    "full name", "your name", "participant name", "first_name",
)
PHONE_KEYS = (
    "phone", "mobile", "whatsapp", "phone_number", "mobile_number",
    "whatsapp_number", "contact", "phone number", "mobile number",
    "whatsapp number",
)

HIDDEN_ADMIN_BOOKING_STATUSES = (
    "CANCELLED",
    "CANCELED",
    "REFUNDED",
    "CANCELLATION_REQUESTED",
)


def _public_app_url() -> str:
    return public_app_url() or "http://127.0.0.1:5500"


def qr_image_url(token: str) -> str:
    return f"https://api.qrserver.com/v1/create-qr-code/?size=280x280&margin=8&data={quote(token or '')}"


def public_ticket_url(token: str) -> str:
    return f"{_public_app_url()}/ticket-details.html?token={quote(token or '', safe='')}"


def public_orders_url() -> str:
    return f"{_public_app_url()}/orders"


def _norm_key(key: Any) -> str:
    return str(key or "").strip().lower().replace("-", "_")


def _answer_value(answers: Any, keys) -> str:
    if not isinstance(answers, dict):
        return ""
    wanted = {_norm_key(k) for k in keys}
    for key, value in answers.items():
        if str(key).startswith("_"):
            continue
        if _norm_key(key) in wanted:
            text = str(value or "").strip()
            if text:
                return text
    return ""


def _pretty_answers(answers: Any) -> Dict[str, Any]:
    if not isinstance(answers, dict):
        return {}
    out = {}
    for key, value in answers.items():
        if str(key).startswith("_"):
            continue
        out[str(key)] = value
    return out


def _db_safe_rollback(db: Session) -> None:
    try:
        db.rollback()
    except Exception:
        pass


def _text_or_none(value) -> Optional[str]:
    text_val = str(value or "").strip()
    if not text_val or text_val.lower() in ("none", "null"):
        return None
    return text_val


def _column_as_text(db: Session, table: str, pk_col: str, pk_val, col: str) -> Optional[str]:
    if pk_val is None:
        return None
    try:
        row = db.execute(
            text(f"SELECT CAST({col} AS TEXT) FROM {table} WHERE {pk_col} = :pk"),
            {"pk": pk_val},
        ).first()
        return _text_or_none(row[0] if row else None)
    except Exception:
        _db_safe_rollback(db)
        return None


def _lookup_event_management(db: Session, event_id) -> Optional[Any]:
    eid = _text_or_none(event_id)
    if not eid:
        return None
    compact = eid.replace("-", "").lower()
    try:
        from Models.event_management import EventManagement

        host = (
            db.query(EventManagement)
            .filter(cast(EventManagement.event_id, String) == eid)
            .first()
        )
        if host is not None:
            return host
        return (
            db.query(EventManagement)
            .filter(
                func.lower(func.replace(cast(EventManagement.event_id, String), "-", ""))
                == compact
            )
            .first()
        )
    except Exception:
        _db_safe_rollback(db)
        return None


def _is_admin_hosting_event(*, source: str = "", event_title: str = "", group_id: str = "") -> bool:
    """Admin Hosting / website-studio events get the (web) tag in the Event filter."""
    if str(source or "").strip().lower() in {"web", "website"}:
        return True
    group = str(group_id or "").strip().lower()
    if group.startswith("a360_"):
        return True
    title = str(event_title or "").strip().lower()
    if "action 360" in title or "action360" in title.replace(" ", ""):
        return True
    return False


def _event_filter_fields(
    db: Session,
    event: Optional[Event],
    event_id: Optional[str] = None,
    *,
    source: str = "",
    event_title: str = "",
    group_id: str = "",
) -> dict:
    """Start/end plus hosted/published date for month-wise admin Event filter."""
    eid = _text_or_none(event_id) or (
        str(getattr(event, "id", "") or "").strip() if event is not None else None
    )
    host = _lookup_event_management(db, eid) if eid else None
    published = None
    if host is not None:
        published = getattr(host, "published_at", None) or getattr(host, "created_at", None)
    if published is None and event is not None:
        published = getattr(event, "created_at", None) or getattr(event, "updated_at", None)
    title = event_title or (getattr(event, "title", None) if event is not None else "") or ""
    hosting = _is_admin_hosting_event(source=source, event_title=title, group_id=group_id)
    return {
        "event_start_date": json_datetime(getattr(event, "start_date", None) if event else None),
        "event_end_date": json_datetime(getattr(event, "end_date", None) if event else None),
        "event_published_at": json_datetime(published),
        "from_admin_hosting": hosting,
    }


def _hosted_event_filter_item(
    db: Session,
    *,
    event: Optional[Event] = None,
    host: Optional[Any] = None,
    source: str = "",
    event_title: Optional[str] = None,
) -> Optional[dict]:
    """Stub row so a hosted event appears in Attendees/Payment Event filters before any form fill."""
    title = (
        (event_title or "").strip()
        or (getattr(host, "event_title", None) or "").strip()
        or (getattr(event, "title", None) or "").strip()
        or "Event"
    )
    event_id = str(
        getattr(event, "id", None)
        or getattr(host, "linked_event_id", None)
        or getattr(host, "event_id", None)
        or ""
    ).strip()
    if not event_id and not title:
        return None
    hosting = _is_admin_hosting_event(source=source, event_title=title)
    if hosting and not source:
        source = "web"
    published = None
    if host is not None:
        published = getattr(host, "published_at", None) or getattr(host, "created_at", None)
    if published is None and event is not None:
        published = getattr(event, "created_at", None) or getattr(event, "updated_at", None)
    venue = (
        getattr(event, "venue", None)
        or getattr(event, "location", None)
        or getattr(host, "venue", None)
        or getattr(host, "address", None)
    )
    return {
        "kind": "hosted_event",
        "id": f"hosted:{event_id or title.lower()}",
        "event_id": event_id,
        "event_title": title,
        "source": source or None,
        "from_admin_hosting": hosting,
        "event_venue": venue,
        "event_start_date": json_datetime(getattr(event, "start_date", None) if event else getattr(host, "event_start_date", None)),
        "event_end_date": json_datetime(getattr(event, "end_date", None) if event else getattr(host, "event_end_date", None)),
        "event_published_at": json_datetime(published),
        "submitted_at": json_datetime(published),
        "attendee_name": "",
        "user_email": "",
        "attendee_phone": "",
        "has_qr": False,
        "status": "hosted",
    }


def _list_hosted_events_for_filter(db: Session) -> List[dict]:
    """Published/hosted events for the admin Event dropdown even with zero attendees/payments."""
    items: List[dict] = []
    seen = set()

    def _add(item: Optional[dict]) -> None:
        if not item:
            return
        eid = str(item.get("event_id") or "").replace("-", "").lower()
        title = str(item.get("event_title") or "").strip().lower()
        source = str(item.get("source") or "").strip().lower()
        key = f"id:{eid}:{source}" if eid else f"title:{title}:{source}"
        if key in seen:
            return
        seen.add(key)
        items.append(item)

    try:
        event_rows = (
            db.query(Event)
            .filter(Event.is_published.is_(True))
            .filter((Event.is_cancelled.is_(False)) | (Event.is_cancelled.is_(None)))
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        event_rows = []
    for event in event_rows:
        host = _lookup_event_management(db, getattr(event, "id", None))
        title = getattr(event, "title", None) or "Event"
        source = "web" if _is_admin_hosting_event(event_title=title) else ""
        _add(_hosted_event_filter_item(db, event=event, host=host, source=source, event_title=title))

    try:
        from Models.event_management import EventManagement

        host_rows = (
            db.query(EventManagement)
            .filter(func.lower(EventManagement.event_status) == "published")
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        host_rows = []
    for host in host_rows:
        event = None
        for cand in (getattr(host, "linked_event_id", None), getattr(host, "event_id", None)):
            if not cand:
                continue
            event = _lookup_event(db, cand)
            if event is not None:
                break
        title = getattr(host, "event_title", None) or getattr(event, "title", None) or "Event"
        source = "web" if _is_admin_hosting_event(event_title=title) else ""
        _add(_hosted_event_filter_item(db, event=event, host=host, source=source, event_title=title))

    # Admin website-studio pages that are published should always appear (Action 360, etc.).
    try:
        from Models.admin_landing_page import AdminLandingPage

        landing_rows = (
            db.query(AdminLandingPage)
            .filter(AdminLandingPage.published_json.isnot(None))
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        landing_rows = []
    for landing in landing_rows:
        slug = str(getattr(landing, "slug", "") or "").strip().lower()
        title = (
            "Action 360 Conference"
            if "action" in slug or slug == "action-360"
            else (slug.replace("-", " ").title() or "Website event")
        )
        event = None
        host = None
        try:
            if "action" in slug:
                from APIs.admin_landing import _find_a360_event, _find_a360_host_event

                event = _find_a360_event(db)
                a360_host = _find_a360_host_event(db)
                if a360_host is not None:
                    host = a360_host
                    if event is None:
                        event = _lookup_event(
                            db,
                            getattr(a360_host, "linked_event_id", None) or getattr(a360_host, "event_id", None),
                        )
        except Exception:
            _db_safe_rollback(db)
            event = None
            host = None
        if host is None and event is not None:
            host = _lookup_event_management(db, getattr(event, "id", None))
        item = _hosted_event_filter_item(
            db,
            event=event,
            host=host,
            source="web",
            event_title=getattr(event, "title", None) or title,
        )
        if item is not None and getattr(landing, "published_at", None) is not None:
            item["event_published_at"] = json_datetime(landing.published_at)
            item["submitted_at"] = json_datetime(landing.published_at)
        _add(item)

    return items


def _lookup_event(db: Session, event_id) -> Optional[Event]:
    eid = _text_or_none(event_id)
    if not eid:
        return None
    compact = eid.replace("-", "").lower()
    try:
        row = db.query(Event).filter(cast(Event.id, String) == eid).first()
        if row:
            return row
        row = (
            db.query(Event)
            .filter(func.lower(func.replace(cast(Event.id, String), "-", "")) == compact)
            .first()
        )
        if row:
            return row
    except Exception:
        _db_safe_rollback(db)

    # Host EventManagement.event_id may differ slightly — resolve to public Event.
    try:
        from Models.event_management import EventManagement
        from APIs.bookings import _related_event_id_keys

        host = (
            db.query(EventManagement)
            .filter(cast(EventManagement.event_id, String) == eid)
            .first()
        )
        if host is None:
            host = (
                db.query(EventManagement)
                .filter(
                    func.lower(func.replace(cast(EventManagement.event_id, String), "-", ""))
                    == compact
                )
                .first()
            )
        if host is not None:
            for key in _related_event_id_keys(db, host.event_id):
                if not key:
                    continue
                found = db.query(Event).filter(
                    func.lower(func.replace(cast(Event.id, String), "-", "")) == str(key).replace("-", "").lower()
                ).first()
                if found:
                    return found
            found = db.query(Event).filter(cast(Event.id, String) == str(host.event_id)).first()
            if found:
                return found
    except Exception:
        _db_safe_rollback(db)
    return None


def _unique_customer_id(db: Session) -> str:
    while True:
        cid = f"CUST-{random.randint(100000, 999999)}"
        if not db.query(User).filter(User.customer_id == cid).first():
            return cid


def _unique_username(db: Session, email: str) -> str:
    base = (email.split("@")[0] or "attendee").replace(".", "_")[:40]
    candidate = base
    n = 0
    while db.query(User).filter(func.lower(User.username) == candidate.lower()).first():
        n += 1
        candidate = f"{base}_{n}"
    return candidate


def _ensure_attendee_user(db: Session, email: str, name: str, customer_id: Optional[str]) -> User:
    user = None
    if customer_id:
        user = db.query(User).filter(User.customer_id == str(customer_id)).first()
    if not user and email:
        user = db.query(User).filter(func.lower(User.email) == email.lower()).first()
    if user:
        if name and not (user.full_name or "").strip():
            user.full_name = name
            db.commit()
            db.refresh(user)
        return user

    user = User(
        customer_id=_unique_customer_id(db),
        email=email,
        username=_unique_username(db, email),
        full_name=name or email.split("@")[0],
        hashed_password=get_password_hash(secrets.token_urlsafe(18)),
        is_active=True,
        is_admin=False,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _reload_booking(db: Session, booking_id) -> Optional[Booking]:
    bid = _text_or_none(booking_id)
    if not bid:
        return None
    try:
        return (
            db.query(Booking)
            .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
            .filter(cast(Booking.booking_id, String) == bid)
            .first()
        )
    except Exception:
        _db_safe_rollback(db)
        try:
            return db.query(Booking).filter(cast(Booking.booking_id, String) == bid).first()
        except Exception:
            _db_safe_rollback(db)
            return None


def payment_already_has_issued_qr(db: Session, row: Optional[PaymentProof] = None) -> bool:
    """True when this payment already has a minted QR ticket (idempotent re-issue)."""
    if row is None:
        return False
    bid = getattr(row, "booking_id", None)
    if not bid:
        bid = _column_as_text(db, "payment_proofs", "id", getattr(row, "id", None), "booking_id")
    booking = _reload_booking(db, bid)
    tickets = getattr(booking, "tickets", None) or []
    return any((getattr(ticket, "qr_token", None) or "").strip() for ticket in tickets)


def _group_submission_rows(db: Session, buyer_row) -> list:
    """All attendee rows in a multi-ticket registration group (ordered by index)."""
    if buyer_row is None:
        return []
    group_id = (getattr(buyer_row, "group_id", None) or "").strip()
    if not group_id:
        answers = parse_answers_json(getattr(buyer_row, "answers_json", None))
        group_id = str(answers.get("_group_id") or "").strip()
    if not group_id:
        return [buyer_row]
    rows = []
    for row in fetch_form_submissions(db):
        rid = (getattr(row, "group_id", None) or "").strip()
        if not rid:
            ans = parse_answers_json(getattr(row, "answers_json", None))
            rid = str(ans.get("_group_id") or "").strip()
        if rid != group_id:
            continue
        rows.append(row)
    if not rows:
        return [buyer_row]
    def _idx(r):
        try:
            return int(getattr(r, "attendee_index", None) or 0)
        except Exception:
            return 0
    rows.sort(key=_idx)
    return rows


def _stamp_ticket_attendees(db: Session, booking: Booking, tickets: list, buyer_submission=None) -> None:
    """Copy per-seat name/email/phone from group form rows onto Ticket rows.

    Ticket face name/phone come from the repeat (additional) attendee form first.
    Buyer/once-form answers only fill gaps (e.g. delivery email on the proof).
    """
    if not tickets:
        return
    from Utils.form_contact import first_filled, pick_attendee_email, pick_attendee_name, pick_attendee_phone

    group_rows = _group_submission_rows(db, buyer_submission) if buyer_submission is not None else []
    buyer_answers = parse_answers_json(getattr(buyer_submission, "answers_json", None)) if buyer_submission else {}
    shared = buyer_answers.get("_shared_answers") if isinstance(buyer_answers.get("_shared_answers"), dict) else {}
    changed = False
    for index, ticket in enumerate(tickets):
        row = group_rows[index] if index < len(group_rows) else (group_rows[0] if group_rows else None)
        answers = parse_answers_json(getattr(row, "answers_json", None)) if row is not None else {}
        attendee_only = answers.get("_attendee_answers") if isinstance(answers.get("_attendee_answers"), dict) else {}
        if not attendee_only and answers:
            # Prefer non-meta keys when _attendee_answers was not stored.
            attendee_only = {k: v for k, v in answers.items() if not str(k).startswith("_")}
            for key in list(shared.keys()):
                if key in attendee_only and shared.get(key) == attendee_only.get(key):
                    # Keep shared-only identity off the "attendee" set when values match buyer.
                    pass
        # Name MUST come from additional/repeat ticket answers when present.
        form_name = (pick_attendee_name(attendee_only) or "").strip()
        if not form_name:
            form_name = (pick_attendee_name(answers) or "").strip()
        form_email = (
            pick_attendee_email(attendee_only)
            or pick_attendee_email(shared)
            or pick_attendee_email(answers)
            or ""
        ).strip().lower()
        form_phone = (
            pick_attendee_phone(attendee_only)
            or pick_attendee_phone(shared)
            or pick_attendee_phone(answers)
            or ""
        ).strip()
        # Payment-QR issue often has no form_row at stamp time. Never blank a
        # ticket with empty picks — keep booking/proof receiver identity.
        name = first_filled(form_name, getattr(ticket, "attendee_name", None), getattr(booking, "receiver_name", None))
        email = first_filled(
            form_email,
            getattr(ticket, "attendee_email", None),
            getattr(booking, "receiver_email", None),
        ).lower()
        phone = first_filled(
            form_phone,
            getattr(ticket, "attendee_phone", None),
            getattr(booking, "receiver_phone", None),
        )
        if hasattr(ticket, "attendee_name") and name and getattr(ticket, "attendee_name", None) != name:
            ticket.attendee_name = name
            changed = True
        if hasattr(ticket, "attendee_email") and email and getattr(ticket, "attendee_email", None) != email:
            ticket.attendee_email = email
            changed = True
        if hasattr(ticket, "attendee_phone") and phone and getattr(ticket, "attendee_phone", None) != phone:
            ticket.attendee_phone = phone
            changed = True
        if hasattr(ticket, "attendee_index") and getattr(ticket, "attendee_index", None) != index:
            ticket.attendee_index = index
            changed = True
        if hasattr(ticket, "form_submission_id") and row is not None and getattr(row, "id", None) is not None:
            try:
                sid = int(row.id)
            except Exception:
                sid = None
            if sid is not None and getattr(ticket, "form_submission_id", None) != sid:
                ticket.form_submission_id = sid
                changed = True
    if changed:
        try:
            db.commit()
        except Exception:
            _db_safe_rollback(db)


def _mint_unique_tickets(db: Session, booking: Booking, qty: int, ticket_type: str) -> list:
    existing = db.query(Ticket).filter(Ticket.booking_id == booking.booking_id).all()
    needed = max(1, int(qty or 1)) - len(existing)
    used = [t.qr_token for t in existing]
    created = []
    for _ in range(max(0, needed)):
        token = unique_qr_token(db, extra_used=used)
        used.append(token)
        ticket = Ticket(
            booking_id=booking.booking_id,
            event_id=booking.event_id,
            customer_id=booking.customer_id,
            ticket_type=ticket_type or booking.ticket_type or "Standard Access",
            qr_token=token,
            ticket_status="VALID",
        )
        db.add(ticket)
        created.append(ticket)
    if created:
        db.commit()
    return db.query(Ticket).filter(Ticket.booking_id == booking.booking_id).order_by(Ticket.created_at.asc()).all()


def _matching_payment(db: Session, email: str, event_id) -> Optional[PaymentProof]:
    email_clean = (email or "").strip().lower()
    if not email_clean:
        return None
    rows = (
        db.query(PaymentProof)
        .filter(func.lower(PaymentProof.attendee_email) == email_clean)
        .order_by(PaymentProof.created_at.desc())
        .all()
    )
    for row in rows:
        if event_id and row.event_id and not _same_event_id(row.event_id, event_id):
            continue
        return row
    return None


def _payment_by_booking_id(db: Session, booking_id) -> Optional[PaymentProof]:
    bid = _text_or_none(booking_id)
    if not bid:
        return None
    try:
        found = db.execute(
            text("SELECT id FROM payment_proofs WHERE CAST(booking_id AS TEXT) = :b ORDER BY id DESC LIMIT 1"),
            {"b": bid},
        ).first()
        if found and found[0] is not None:
            return db.query(PaymentProof).filter(PaymentProof.id == int(found[0])).first()
    except Exception:
        _db_safe_rollback(db)
    return None


def _form_payment_txn_ids(submission_id: int) -> tuple:
    sid = int(submission_id)
    return (f"FREE-FORM-{sid}", f"FORM-{sid}", f"HOST-FORM-{sid}")


def _preferred_form_payment_txn(submission_id: int, *, is_free: bool) -> str:
    sid = int(submission_id)
    return f"FREE-FORM-{sid}" if is_free else f"FORM-{sid}"


def _is_form_placeholder_txn(txn: Optional[str]) -> bool:
    text = (txn or "").strip().upper()
    return text.startswith("FORM-") or text.startswith("FREE-FORM-") or text.startswith("HOST-FORM-")


def _is_gateway_txn(txn: Optional[str]) -> bool:
    text = (txn or "").strip().lower()
    return text.startswith("pay_") or text.startswith("order_")


def _is_paid_gateway_txn(txn: Optional[str]) -> bool:
    return (txn or "").strip().lower().startswith("pay_")


def _is_checkout_order_txn(txn: Optional[str]) -> bool:
    return (txn or "").strip().lower().startswith("order_")


def _collapse_checkout_order_stubs(
    db: Session,
    *,
    keep: PaymentProof,
    razorpay_order_id: Optional[str] = None,
    attendee_email: Optional[str] = None,
    event_id: Optional[str] = None,
) -> None:
    """Delete leftover order_* Pending checkout rows after a real pay_* is recorded."""
    if keep is None or getattr(keep, "id", None) is None:
        return
    if not _is_paid_gateway_txn(getattr(keep, "transaction_id", None)):
        return
    victims = []
    order_key = (razorpay_order_id or "").strip()
    if order_key:
        try:
            victims.extend(
                db.query(PaymentProof)
                .filter(PaymentProof.transaction_id == order_key)
                .all()
            )
        except Exception:
            _db_safe_rollback(db)
    email = (attendee_email or getattr(keep, "attendee_email", None) or "").strip().lower()
    event_key = str(event_id or getattr(keep, "event_id", "") or "").strip()
    if email:
        try:
            candidates = (
                db.query(PaymentProof)
                .filter(func.lower(PaymentProof.attendee_email) == email)
                .all()
            )
        except Exception:
            _db_safe_rollback(db)
            candidates = []
        for row in candidates:
            if row.id == keep.id:
                continue
            if not _is_checkout_order_txn(row.transaction_id):
                continue
            row_event = str(getattr(row, "event_id", "") or "").strip()
            if event_key and row_event and row_event != event_key:
                continue
            name = str(getattr(row, "attendee_name", "") or "").strip().lower()
            status_val = str(getattr(row, "status", "") or "").strip().lower()
            if name == "pending checkout" or status_val in ("checkout_reserved", "payment_pending", "pending", ""):
                victims.append(row)
    keep_bid = _column_as_text(db, "payment_proofs", "id", keep.id, "booking_id")
    if keep_bid:
        try:
            all_rows = db.query(PaymentProof).all()
        except Exception:
            _db_safe_rollback(db)
            all_rows = []
        for row in all_rows:
            if row.id == keep.id:
                continue
            if not _is_checkout_order_txn(row.transaction_id):
                continue
            bid = _column_as_text(db, "payment_proofs", "id", row.id, "booking_id")
            if bid and str(bid) == str(keep_bid):
                victims.append(row)
    seen = set()
    for row in victims:
        if row.id in seen or row.id == keep.id:
            continue
        seen.add(row.id)
        try:
            db.delete(row)
        except Exception:
            _db_safe_rollback(db)
    if seen:
        try:
            db.commit()
        except Exception:
            _db_safe_rollback(db)


def _payment_by_booking_id(db: Session, booking_id) -> Optional[PaymentProof]:
    """Prefer the real gateway payment over a FORM-* placeholder for the same booking."""
    bid = _text_or_none(booking_id)
    if not bid:
        return None
    try:
        rows = (
            db.query(PaymentProof)
            .order_by(PaymentProof.created_at.desc())
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        return None
    matched = []
    for row in rows:
        proof_bid = _column_as_text(db, "payment_proofs", "id", row.id, "booking_id")
        if proof_bid and str(proof_bid) == str(bid):
            matched.append(row)
    if not matched:
        return None
    for row in matched:
        if _is_gateway_txn(row.transaction_id):
            return row
    for row in matched:
        if not _is_form_placeholder_txn(row.transaction_id):
            return row
    return matched[0]


def _payment_by_form_submission_id(db: Session, submission_id: int) -> Optional[PaymentProof]:
    """Find the Payment Data row for this host-form submission.

    After Razorpay verify, the FORM-{id} txn is rewritten to pay_*, so also resolve
    via the form's booking_id. Prefer the gateway row when a FORM-* stub also exists.
    """
    try:
        sid = int(submission_id)
    except (TypeError, ValueError):
        return None

    form_txn_row = None
    for txn in _form_payment_txn_ids(sid):
        try:
            row = (
                db.query(PaymentProof)
                .filter(PaymentProof.transaction_id == txn)
                .order_by(PaymentProof.id.desc())
                .first()
            )
        except Exception:
            _db_safe_rollback(db)
            row = None
        if row is not None:
            form_txn_row = row
            break

    bid = form_submission_booking_id(db, sid)
    by_booking = _payment_by_booking_id(db, bid)
    if by_booking is not None and _is_gateway_txn(by_booking.transaction_id):
        return by_booking
    if form_txn_row is not None:
        return form_txn_row
    return by_booking


def _collapse_duplicate_form_payments(db: Session, keep: PaymentProof, submission_id: Optional[int] = None) -> None:
    """Remove FORM-* placeholders once a real Razorpay/free payment exists for the same form/booking."""
    if keep is None or getattr(keep, "id", None) is None:
        return
    victims = []
    if submission_id is not None:
        for txn in _form_payment_txn_ids(submission_id):
            try:
                rows = (
                    db.query(PaymentProof)
                    .filter(PaymentProof.transaction_id == txn)
                    .all()
                )
            except Exception:
                _db_safe_rollback(db)
                rows = []
            for row in rows:
                if row.id != keep.id:
                    victims.append(row)
    keep_bid = _column_as_text(db, "payment_proofs", "id", keep.id, "booking_id")
    if keep_bid:
        try:
            all_rows = db.query(PaymentProof).all()
        except Exception:
            _db_safe_rollback(db)
            all_rows = []
        for row in all_rows:
            if row.id == keep.id:
                continue
            if not _is_form_placeholder_txn(row.transaction_id):
                continue
            bid = _column_as_text(db, "payment_proofs", "id", row.id, "booking_id")
            if bid and str(bid) == str(keep_bid):
                victims.append(row)
    seen = set()
    for row in victims:
        if row.id in seen:
            continue
        seen.add(row.id)
        try:
            db.delete(row)
        except Exception:
            _db_safe_rollback(db)
    if seen:
        try:
            db.commit()
        except Exception:
            _db_safe_rollback(db)


def _ensure_payment_proof_for_submission(
    db: Session,
    row: FormSubmission,
    *,
    buyer_customer_id: Optional[str] = None,
) -> PaymentProof:
    """One host-form submission => one Payment Data row (never share by login email)."""
    if getattr(row, "id", None) is None:
        raise HTTPException(status_code=400, detail="Form submission is missing an id.")
    answers = parse_answers_json(getattr(row, "answers_json", None))
    form_name, form_email, form_phone = _require_host_form_guest(answers)
    ticket_type, price = _ticket_from_answers(answers)
    if not ticket_type:
        ticket_type = row.ticket_type or "General Admission"
    if price is None and row.ticket_price is not None:
        try:
            price = float(row.ticket_price)
        except (TypeError, ValueError):
            price = None
    event = _lookup_event(db, row.event_id)
    if price is None:
        try:
            price = float(getattr(event, "price", 0) or 0) if event is not None else 0.0
        except (TypeError, ValueError):
            price = 0.0
    price = float(price or 0)
    event_key = str(getattr(event, "id", None) or row.event_id or "")
    if not event_key:
        raise HTTPException(status_code=400, detail="This registration is not linked to a published event.")

    name = form_name
    phone = form_phone
    is_free = price <= 0.009
    booking_id_text = form_submission_booking_id(db, getattr(row, "id", None))
    preferred_txn = _preferred_form_payment_txn(row.id, is_free=is_free)
    owner_cid = (buyer_customer_id or row.customer_id or "").strip() or None

    # Only reuse the payment that already belongs to THIS form (FORM-* or booking link).
    proof = _payment_by_form_submission_id(db, row.id)

    if proof is None:
        proof = PaymentProof(
            customer_id=owner_cid,
            event_id=event_key,
            ticket_type=ticket_type,
            amount=price,
            quantity=1,
            attendee_name=name,
            attendee_email=form_email,
            attendee_phone=phone,
            bank_name="Free" if is_free else "Host form",
            transaction_id=preferred_txn,
            screenshot_file_id=None,
            status="qr_ready" if booking_id_text else "payment_submitted",
            created_at=getattr(row, "submission_time", None) or utc_now(),
        )
        db.add(proof)
        db.commit()
        db.refresh(proof)
        if booking_id_text:
            _sql_set_booking_id(db, "payment_proofs", "id", proof.id, booking_id_text)
            try:
                db.execute(
                    text("UPDATE payment_proofs SET status = :st WHERE id = :id"),
                    {"st": "qr_ready", "id": proof.id},
                )
                db.commit()
            except Exception:
                _db_safe_rollback(db)
        _collapse_duplicate_form_payments(db, proof, submission_id=row.id)
        return proof

    proof.attendee_name = name
    proof.attendee_email = form_email
    proof.attendee_phone = phone
    proof.ticket_type = ticket_type
    proof.amount = price
    proof.customer_id = owner_cid or proof.customer_id
    proof.event_id = event_key or proof.event_id
    # Never rewrite a real Razorpay/order txn back to FORM-*.
    if _is_form_placeholder_txn(proof.transaction_id) or not (proof.transaction_id or "").strip():
        proof.transaction_id = preferred_txn
    if _is_gateway_txn(proof.transaction_id):
        proof.bank_name = "Razorpay"
    elif is_free and (proof.bank_name or "").strip().lower() not in ("razorpay",):
        proof.bank_name = "Free"
    try:
        db.commit()
        db.refresh(proof)
    except Exception:
        _db_safe_rollback(db)
    _collapse_duplicate_form_payments(db, proof, submission_id=row.id)

    if booking_id_text:
        existing_bid = _column_as_text(db, "payment_proofs", "id", proof.id, "booking_id")
        if not existing_bid:
            _sql_set_booking_id(db, "payment_proofs", "id", proof.id, booking_id_text)
        try:
            db.execute(
                text("UPDATE payment_proofs SET status = :st WHERE id = :id"),
                {"st": "qr_ready", "id": proof.id},
            )
            db.commit()
            db.refresh(proof)
        except Exception:
            _db_safe_rollback(db)
    return proof


def _backfill_payment_data_from_forms(db: Session, form_rows) -> int:
    """Create missing Payment Data rows for host-form attendees (fixes multi-guest buys).

    Never create a FORM-* stub when a Razorpay/free payment already covers the form.
    """
    created = 0
    for form_row in form_rows or []:
        try:
            sid = getattr(form_row, "id", None)
            if sid is None:
                continue
            status_val = (getattr(form_row, "status", None) or "").strip().lower()
            bid = form_submission_booking_id(db, sid)
            answers = parse_answers_json(getattr(form_row, "answers_json", None))
            _ticket, price = _ticket_from_answers(answers)
            if price is None and getattr(form_row, "ticket_price", None) is not None:
                try:
                    price = float(form_row.ticket_price)
                except (TypeError, ValueError):
                    price = None
            is_free = float(price or 0) <= 0.009
            # Convert any ticketed / free / paid host form into Payment Data.
            if not (bid or status_val in ("paid", "qr_ready") or is_free):
                continue
            existing = _payment_by_form_submission_id(db, sid)
            if existing is not None:
                # Keep the real Razorpay row; drop any leftover FORM-* duplicate.
                _collapse_duplicate_form_payments(db, existing, submission_id=sid)
                continue
            proof = _ensure_payment_proof_for_submission(db, form_row)
            if proof is not None:
                created += 1
        except Exception:
            _db_safe_rollback(db)
            continue
    return created


def _dedupe_payment_list_items(items: list) -> list:
    """Hide FORM-* and leftover order_* Pending checkout rows when a real pay_* exists."""
    pay_rows = [i for i in items if i.get("kind") == "payment"]
    others = [i for i in items if i.get("kind") != "payment"]

    covered_bookings = set()
    paid_emails = set()
    paid_email_events = set()
    for item in pay_rows:
        txn = str(item.get("transaction_id") or "")
        if not _is_paid_gateway_txn(txn):
            continue
        bid = str(item.get("booking_id") or "").strip()
        if bid:
            covered_bookings.add(bid)
        email = str(item.get("user_email") or item.get("attendee_email") or "").strip().lower()
        event_id = str(item.get("event_id") or "").strip()
        if email:
            paid_emails.add(email)
            if event_id:
                paid_email_events.add((email, event_id))

    # Also treat gateway rows that already have QR as covering their booking.
    for item in pay_rows:
        txn = str(item.get("transaction_id") or "")
        if _is_gateway_txn(txn) and item.get("has_qr"):
            bid = str(item.get("booking_id") or "").strip()
            if bid:
                covered_bookings.add(bid)

    cleaned = []
    for item in pay_rows:
        txn = str(item.get("transaction_id") or "")
        bid = str(item.get("booking_id") or "").strip()
        email = str(item.get("user_email") or item.get("attendee_email") or "").strip().lower()
        event_id = str(item.get("event_id") or "").strip()
        name = str(item.get("attendee_name") or "").strip().lower()
        if _is_form_placeholder_txn(txn):
            if bid and bid in covered_bookings:
                continue
            if email and (
                (email, event_id) in paid_email_events
                or (not event_id and email in paid_emails)
            ):
                continue
        if _is_checkout_order_txn(txn) or name == "pending checkout":
            if item.get("has_qr"):
                cleaned.append(item)
                continue
            if bid and bid in covered_bookings:
                continue
            if email and (
                (email, event_id) in paid_email_events
                or (not event_id and email in paid_emails)
            ):
                continue
        cleaned.append(item)
    return cleaned + others


def _apply_form_identity_to_proof(
    db: Session,
    proof: PaymentProof,
    *,
    submission: Optional[FormSubmission] = None,
    submission_id: Optional[int] = None,
) -> Optional[int]:
    """Overwrite proof from host-form guest fields only (never profile)."""
    form_row = submission
    if form_row is None and submission_id is not None:
        form_row = form_submission_by_id(db, submission_id)
    if form_row is None:
        return None
    answers = parse_answers_json(getattr(form_row, "answers_json", None))
    form_name, form_email, form_phone = _require_host_form_guest(answers)
    proof.attendee_name = form_name
    proof.attendee_email = form_email
    proof.attendee_phone = form_phone
    try:
        db.commit()
        db.refresh(proof)
    except Exception:
        _db_safe_rollback(db)
    return getattr(form_row, "id", None)


def _user_by_email(db: Session, email: str) -> Optional[User]:
    clean = (email or "").strip().lower()
    if not clean:
        return None
    try:
        return db.query(User).filter(func.lower(User.email) == clean).first()
    except Exception:
        _db_safe_rollback(db)
        return None


def _resolve_attendee_identity(
    db: Session,
    *,
    booking=None,
    user=None,
    form_name: str = "",
    form_email: str = "",
    form_phone: str = "",
    prefer_form: bool = True,
):
    """Resolve display identity. Name/email never come from the login profile."""
    booking_name = getattr(booking, "receiver_name", None) if booking is not None else None
    booking_email = getattr(booking, "receiver_email", None) if booking is not None else None
    booking_phone = getattr(booking, "receiver_phone", None) if booking is not None else None
    # Profile name, email, and phone are excluded — tickets use the host form only.
    if prefer_form:
        names = (form_name, booking_name)
        emails = (form_email, booking_email)
        phones = (form_phone, booking_phone)
    else:
        names = (booking_name, form_name)
        emails = (booking_email, form_email)
        phones = (booking_phone, form_phone)
    return pick_attendee_identity(names=names, emails=emails, phones=phones)


EMAIL_KEYS = (
    "email",
    "email_address",
    "email address",
    "e_mail",
    "e mail",
    "e-mail",
    "attendee_email",
    "attendee email",
    "your email",
    "mail",
    "mail id",
    "mailid",
    "email id",
    "emailid",
    "official email",
    "work email",
    "personal email",
)


def _form_guest_identity(answers: Any, fallback_email: str = "") -> tuple:
    """Name/email/phone from host-form answers only (never login profile)."""
    from APIs.forms import _pick_answer
    from Utils.text_sanitize import looks_like_email, looks_like_person_name

    from Utils.form_contact import pick_attendee_email, pick_attendee_name, pick_attendee_phone

    answers = answers if isinstance(answers, dict) else {}
    name = pick_attendee_name(answers)
    email = pick_attendee_email(answers) or _answer_value(answers, EMAIL_KEYS) or _pick_answer(
        answers, "email", "e-mail", "mail id", "mailid", "email id"
    )
    if not email:
        for key, val in answers.items():
            if str(key).startswith("_"):
                continue
            text = str(val or "").strip()
            if looks_like_email(text):
                email = text
                break
    if not name:
        for key, val in answers.items():
            if str(key).startswith("_"):
                continue
            label = str(key or "").strip().lower()
            if "name" not in label or any(tok in label for tok in ("user", "bank", "file", "org")):
                continue
            text = str(val or "").strip()
            if looks_like_person_name(text):
                name = text
                break
    _ = fallback_email
    phone = pick_attendee_phone(answers) or _answer_value(answers, PHONE_KEYS) or _pick_answer(
        answers, "phone", "mobile", "whatsapp", "contact number"
    )
    return name, email, phone


def _require_host_form_guest(answers: Any) -> tuple:
    """Strict host-form name + email for ticket PDF / email delivery."""
    from Utils.text_sanitize import looks_like_email, looks_like_person_name

    name, email, phone = _form_guest_identity(answers, fallback_email="")
    name = (name or "").strip()
    email = (email or "").strip().lower()
    if not name or not looks_like_person_name(name):
        raise HTTPException(
            status_code=400,
            detail="Host form must include the attendee name. Profile name is not used for tickets.",
        )
    if not email or not looks_like_email(email):
        raise HTTPException(
            status_code=400,
            detail="Host form must include the attendee email. Profile email is not used for tickets.",
        )
    return name, email, (phone or "").strip() or "N/A"


def _booking_status_value(booking) -> str:
    return str(getattr(booking, "status", None) or "").strip().upper()


def _record_source(answers: Any, extra: Any = None) -> str:
    blob = answers if isinstance(answers, dict) else {}
    extra_blob = extra if isinstance(extra, dict) else {}
    text = str(
        blob.get("_source")
        or blob.get("Source")
        or extra_blob.get("_source")
        or extra_blob.get("Source")
        or ""
    ).strip().lower()
    if text in {"web", "website"}:
        return "web"
    group_id = str(blob.get("_group_id") or extra_blob.get("group_id") or extra_blob.get("_group_id") or "")
    if group_id.lower().startswith("a360_"):
        return "web"
    if blob.get("a360_name") or extra_blob.get("a360_name"):
        return "web"
    return ""


def _hide_from_admin_lists(item: dict) -> bool:
    """Keep pending cancels in the Cancellation request tab only.

    Do not hide a new host/payment form just because an old cancelled booking
    is still linked — that is how a second buy disappeared from the portal.
    """
    booking_status = str(item.get("booking_status") or "").upper()
    row_status = str(item.get("form_status") or "").lower()
    kind = str(item.get("kind") or "form")
    if kind == "form":
        if booking_status == "CANCELLATION_REQUESTED":
            return True
        if row_status in ("cancelled", "canceled", "refunded"):
            return True
        return False
    if booking_status == "CANCELLATION_REQUESTED":
        return True
    in_progress = row_status in (
        "payment_pending",
        "payment_submitted",
        "submitted",
        "pending",
        "",
    )
    if kind == "payment":
        pay_status = str(item.get("form_status") or item.get("status") or "").lower()
        if pay_status in ("payment_submitted", "payment_pending", "submitted"):
            return False
        if pay_status == "qr_ready" and booking_status in ("CANCELLED", "CANCELED", "REFUNDED"):
            return True
        return False
    if in_progress:
        return False
    if booking_status in ("CANCELLED", "CANCELED", "REFUNDED"):
        return True
    if row_status in ("cancelled", "canceled", "refunded"):
        return True
    return False


def _event_id_compact(value) -> str:
    return str(value or "").replace("-", "").lower()


def _form_submission_for_booking(db: Session, booking) -> Optional[FormSubmission]:
    email = (getattr(booking, "receiver_email", None) or "").lower().strip()
    customer = getattr(booking, "customer", None)
    if not email and customer is not None:
        email = (getattr(customer, "email", None) or "").lower().strip()
    if not email:
        return None
    compact = _event_id_compact(getattr(booking, "event_id", None))
    try:
        rows = fetch_form_submissions(db)
    except Exception:
        _db_safe_rollback(db)
        rows = []
    email_l = email
    for row in rows:
        row_email = (getattr(row, "user_email", None) or "").lower().strip()
        if row_email != email_l:
            continue
        stored = _event_id_compact(getattr(row, "event_id", None))
        if compact and stored and stored != compact:
            continue
        return row
    return None


def _payment_proof_for_booking(db: Session, booking) -> Optional[PaymentProof]:
    email = (getattr(booking, "receiver_email", None) or "").lower().strip()
    customer = getattr(booking, "customer", None)
    if not email and customer is not None:
        email = (getattr(customer, "email", None) or "").lower().strip()
    if not email:
        return None
    compact = _event_id_compact(getattr(booking, "event_id", None))
    try:
        rows = (
            db.query(PaymentProof)
            .options(defer(PaymentProof.booking_id), defer(PaymentProof.screenshot_file_id))
            .filter(func.lower(PaymentProof.attendee_email) == email)
            .order_by(PaymentProof.created_at.desc())
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        rows = []
    for row in rows:
        stored = _event_id_compact(getattr(row, "event_id", None))
        if compact and stored and stored != compact:
            continue
        return row
    return None


def _serialize_admin_cancellation(db: Session, booking: Booking) -> dict:
    event = getattr(booking, "event", None) or _lookup_event(db, booking.event_id)
    form_row = _form_submission_for_booking(db, booking)
    proof_row = _payment_proof_for_booking(db, booking)
    form_answers = form_row.answers_json if form_row and isinstance(form_row.answers_json, dict) else {}
    if not isinstance(form_answers, dict):
        form_answers = parse_answers_json(form_answers)
    form_name, form_email, form_phone = _form_guest_identity(
        form_answers,
        fallback_email=(getattr(form_row, "user_email", None) if form_row else "")
        or (getattr(proof_row, "attendee_email", None) or ""),
    )
    if not form_name and proof_row is not None:
        form_name = getattr(proof_row, "attendee_name", None) or ""
    if not form_phone and proof_row is not None:
        form_phone = getattr(proof_row, "attendee_phone", None) or ""
    name, email, phone = _resolve_attendee_identity(
        db,
        booking=booking,
        user=getattr(booking, "customer", None),
        form_name=form_name,
        form_email=form_email or (getattr(proof_row, "attendee_email", None) or ""),
        form_phone=form_phone,
        prefer_form=True,
    )
    attendee_answers = {
        "Name": name,
        "Email": email,
        "Phone": phone or "—",
        "Form status": getattr(form_row, "status", None) or "—",
        "Submitted": form_row.submission_time.isoformat() if form_row and form_row.submission_time else None,
    }
    attendee_answers.update(_pretty_answers(form_answers))
    shot_id = None
    if proof_row is not None:
        shot_id = _column_as_text(db, "payment_proofs", "id", proof_row.id, "screenshot_file_id")
    shot = _screenshot_url(shot_id)
    payment_answers = {
        "Name": name,
        "Email": email,
        "Phone": phone or getattr(proof_row, "attendee_phone", None) or "—",
        "Ticket": booking.ticket_type,
        "Quantity": booking.quantity,
        "Amount": booking.total_price,
        "GST": getattr(booking, "gst_amount", None),
        "Payment mode": getattr(booking, "payment_mode", None),
        "Payment ID": getattr(booking, "payment_id", None),
        "Bank name": getattr(proof_row, "bank_name", None) if proof_row is not None else None,
        "Transaction ID": getattr(proof_row, "transaction_id", None) if proof_row is not None else None,
        "Proof status": getattr(proof_row, "status", None) if proof_row is not None else None,
        "Booked at": booking.booked_at.isoformat() if booking.booked_at else None,
    }
    if shot:
        payment_answers["Screenshot"] = shot
    return {
        "kind": "cancel",
        "id": str(booking.booking_id),
        "booking_id": str(booking.booking_id),
        "event_id": str(booking.event_id or ""),
        "event_title": getattr(event, "title", None) or "Event",
        "event_venue": getattr(event, "venue", None) or getattr(event, "location", None),
        **_event_filter_fields(
            db,
            event,
            str(booking.event_id or ""),
            event_title=getattr(event, "title", None) or "Event",
        ),
        "user_email": email,
        "attendee_name": name,
        "attendee_email": email,
        "attendee_phone": phone,
        "ticket_type": booking.ticket_type or "Ticket",
        "ticket_price": float(booking.total_price or 0),
        "quantity": booking.quantity or 1,
        "status": "cancellation_requested",
        "booking_status": _booking_status_value(booking),
        "submitted_at": booking.booked_at.isoformat() if booking.booked_at else None,
        "answers": attendee_answers,
        "payment_answers": payment_answers,
        "screenshot_url": shot,
        "has_qr": False,
    }


def _serialize_submission(db: Session, row: FormSubmission, booking_id_text: Optional[str] = None) -> dict:
    answers = parse_answers_json(getattr(row, "answers_json", None))
    ticket_type, price = _ticket_from_answers(answers)
    if not ticket_type:
        ticket_type = row.ticket_type or "General Admission"
    if price is None:
        price = row.ticket_price
    event = _lookup_event(db, row.event_id)
    source = _record_source(answers, {"group_id": getattr(row, "group_id", "")})
    event_title = getattr(event, "title", None) or "Event"
    if source == "web":
        event_title = "Action 360 Conference"
    event_id_out = str(getattr(event, "id", None) or row.event_id or "")
    if booking_id_text is None:
        booking_id_text = form_submission_booking_id(db, getattr(row, "id", None))
    booking = _reload_booking(db, booking_id_text)
    status_val = (row.status or "payment_pending").lower()
    if booking and _booking_status_value(booking) in HIDDEN_ADMIN_BOOKING_STATUSES and status_val not in ("paid", "qr_ready"):
        booking = None
    form_name, form_email, form_phone = _form_guest_identity(answers, fallback_email=row.user_email or "")
    name, email, phone = _resolve_attendee_identity(
        db,
        booking=booking,
        user=getattr(row, "customer", None),
        form_name=form_name,
        form_email=form_email,
        form_phone=form_phone,
        prefer_form=True,
    )
    tickets = []
    if booking:
        tickets = [
            {
                "ticket_id": str(t.ticket_id),
                "qr_token": t.qr_token,
                "ticket_status": t.ticket_status,
                "qr_image_url": qr_image_url(t.qr_token),
                "ticket_url": public_ticket_url(t.qr_token),
            }
            for t in (booking.tickets or [])
        ]
    primary = tickets[0] if tickets else None
    has_qr = bool(primary)
    return {
        "kind": "form",
        "id": row.id,
        "submission_id": row.id,
        "event_id": event_id_out,
        "event_title": event_title,
        "source": source or None,
        "event_venue": getattr(event, "venue", None) or getattr(event, "location", None),
        **_event_filter_fields(
            db,
            event,
            event_id_out,
            source=source or "",
            event_title=event_title,
            group_id=str(getattr(row, "group_id", "") or ""),
        ),
        "user_email": email or form_email or row.user_email,
        "attendee_name": name or form_name,
        "attendee_phone": phone or form_phone,
        "ticket_type": ticket_type,
        "ticket_price": float(price) if price is not None else float(getattr(event, "price", 0) or 0),
        "status": "qr_ready" if has_qr else status_val,
        "form_status": status_val,
        "booking_status": _booking_status_value(booking) if booking else "",
        "submitted_at": json_datetime(row.submission_time),
        "answers": _pretty_answers(answers),
        "booking_id": str(booking.booking_id) if booking else booking_id_text,
        "has_qr": has_qr,
        "qr_token": primary["qr_token"] if primary else None,
        "qr_image_url": primary["qr_image_url"] if primary else None,
        "ticket_url": primary["ticket_url"] if primary else None,
        "tickets": tickets,
    }


def _issue_tickets(db: Session, row: FormSubmission) -> Booking:
    """Turn a host-form attendee row into Payment Data + QR using form guest identity."""
    if not (row.user_email or "").strip() and not parse_answers_json(getattr(row, "answers_json", None)):
        raise HTTPException(status_code=400, detail="This form has no attendee email.")
    event = _lookup_event(db, row.event_id)
    if not event:
        raise HTTPException(status_code=400, detail="This registration is not linked to a published event.")
    proof = _ensure_payment_proof_for_submission(db, row)
    return _issue_tickets_from_payment(db, proof, submission_id=getattr(row, "id", None))


def _screenshot_url(file_id) -> Optional[str]:
    if not file_id:
        return None
    return f"/api/media/private/{file_id}"


def _serialize_payment_proof(db: Session, row: PaymentProof, booking_id_text: Optional[str] = None, screenshot_id_text: Optional[str] = None) -> dict:
    event = _lookup_event(db, row.event_id)
    tickets = []
    booking = _reload_booking(db, booking_id_text if booking_id_text is not None else getattr(row, "booking_id", None))
    proof_status = (row.status or "payment_submitted").lower()
    if booking and _booking_status_value(booking) in HIDDEN_ADMIN_BOOKING_STATUSES and proof_status != "qr_ready":
        booking = None
    if booking:
        tickets = [
            {
                "ticket_id": str(t.ticket_id),
                "qr_token": t.qr_token,
                "ticket_status": t.ticket_status,
                "qr_image_url": qr_image_url(t.qr_token),
                "ticket_url": public_ticket_url(t.qr_token),
            }
            for t in (booking.tickets or [])
        ]
    primary = tickets[0] if tickets else None
    has_qr = bool(primary)
    shot = _screenshot_url(screenshot_id_text if screenshot_id_text is not None else getattr(row, "screenshot_file_id", None))
    name, email, phone = _resolve_attendee_identity(
        db,
        booking=booking,
        form_name=row.attendee_name or "",
        form_email=row.attendee_email or "",
        form_phone=row.attendee_phone or "",
        prefer_form=True,
    )
    answers = {
        "Name": name,
        "Email": email,
        "Number": phone,
        "Bank name": row.bank_name,
        "Transaction ID": row.transaction_id,
    }
    proof_answers = parse_answers_json(getattr(row, "answers_json", None))
    if isinstance(proof_answers, dict):
        for key in ("Club", "Position", "Food preference", "Name", "Source"):
            extra_val = str(proof_answers.get(key) or "").strip()
            if extra_val and not str(answers.get(key) or "").strip():
                answers[key] = extra_val
    source = _record_source(proof_answers, answers)
    if source == "web" and not answers.get("Source"):
        answers["Source"] = "Web"
    event_title = getattr(event, "title", None) or "Event"
    if source == "web":
        event_title = "Action 360 Conference"
    event_id_out = str(getattr(event, "id", None) or row.event_id or "")
    if shot:
        answers["Screenshot"] = shot
    return {
        "kind": "payment",
        "id": row.id,
        "submission_id": row.id,
        "event_id": event_id_out,
        "event_title": event_title,
        "source": source or None,
        "event_venue": getattr(event, "venue", None) or getattr(event, "location", None),
        **_event_filter_fields(
            db,
            event,
            event_id_out,
            source=source or "",
            event_title=event_title,
        ),
        "user_email": email or row.attendee_email,
        "attendee_name": name,
        "attendee_phone": phone,
        "ticket_type": row.ticket_type or "General Admission",
        "ticket_price": float(row.amount or 0),
        "status": "qr_ready" if has_qr else (row.status or "payment_submitted"),
        "form_status": (row.status or "payment_submitted"),
        "booking_status": _booking_status_value(booking) if booking else "",
        "submitted_at": json_datetime(row.created_at),
        "answers": answers,
        "screenshot_url": shot,
        "bank_name": row.bank_name,
        "transaction_id": row.transaction_id,
        "booking_id": str(booking.booking_id) if booking else booking_id_text,
        "has_qr": has_qr,
        "qr_token": primary["qr_token"] if primary else None,
        "qr_image_url": primary["qr_image_url"] if primary else None,
        "ticket_url": primary["ticket_url"] if primary else None,
        "tickets": tickets,
    }


def _issue_tickets_from_payment(
    db: Session,
    row: PaymentProof,
    *,
    submission_id: Optional[int] = None,
) -> Booking:
    event = _lookup_event(db, row.event_id)
    if not event:
        # Host management event ids sometimes differ from public Event.id — try related lookup.
        try:
            from APIs.bookings import _lookup_public_event
            event = _lookup_public_event(db, row.event_id)
        except Exception:
            _db_safe_rollback(db)
            event = None
    if not event:
        raise HTTPException(status_code=400, detail="This payment is not linked to a published event.")
    # Normalize payment event_id to the public Event.id required by bookings FK.
    try:
        public_eid = str(event.id)
        if str(row.event_id or "") != public_eid:
            row.event_id = public_eid
            db.commit()
            db.refresh(row)
    except Exception:
        _db_safe_rollback(db)

    ticket_type = row.ticket_type or "General Admission"
    price = float(row.amount if row.amount is not None else (event.price or 0))
    from Services.ticket_pricing import seat_count_for_proof
    qty = seat_count_for_proof(db, row, event.id, ticket_type)
    if hasattr(row, "attendee_count"):
        row.attendee_count = qty
    linked_submission_id = submission_id

    from Utils.text_sanitize import looks_like_email, looks_like_person_name

    # Prefer identity already saved on the payment proof (from host form at checkout).
    name = (row.attendee_name or "").strip()
    email = (row.attendee_email or "").strip().lower()
    phone = (row.attendee_phone or "").strip() or "N/A"
    form_row = None

    try:
        if linked_submission_id is not None:
            form_row = form_submission_by_id(db, linked_submission_id)
        if form_row is None and row.customer_id and (not name or not email):
            from APIs.payments import _attendee_from_host_form
            owner = db.query(User).filter(User.customer_id == str(row.customer_id)).first()
            if owner is not None:
                form_name, form_email, form_phone, _login, form_sub = _attendee_from_host_form(
                    db,
                    owner,
                    event_id=str(row.event_id or event.id),
                    ticket_type=ticket_type,
                    unpaid_only=True,
                    require_form=False,
                )
                form_row = form_sub
                if form_name:
                    name = form_name
                if form_email:
                    email = form_email
                if form_phone and form_phone != "N/A":
                    phone = form_phone
        if form_row is not None:
            linked_submission_id = getattr(form_row, "id", None)
            try:
                form_answers = parse_answers_json(getattr(form_row, "answers_json", None))
                # Account / delivery identity from once-section (shared) only.
                shared = form_answers.get("_shared_answers") if isinstance(form_answers.get("_shared_answers"), dict) else None
                identity_source = shared if shared else form_answers
                form_name, form_email, form_phone = _require_host_form_guest(identity_source)
                name, email, phone = form_name, form_email, form_phone
            except HTTPException:
                # Keep proof identity if form answers are incomplete.
                pass
            if name and email:
                row.attendee_name = name
                row.attendee_email = email
                row.attendee_phone = phone
                try:
                    db.commit()
                except Exception:
                    _db_safe_rollback(db)
    except HTTPException:
        raise
    except Exception:
        _db_safe_rollback(db)

    if not name or not looks_like_person_name(name) or not email or not looks_like_email(email):
        raise HTTPException(
            status_code=400,
            detail="Host form name and email are required for tickets. Profile data is not used.",
        )

    # Keep booking under the buyer account; receiver_* stay host-form guest fields.
    buyer = None
    if row.customer_id:
        buyer = db.query(User).filter(User.customer_id == str(row.customer_id)).first()
    if buyer is None:
        # Last resort: attach buyer by payment owner email only for FK — ticket still uses form receiver_*.
        email_owner = (row.attendee_email or "").strip().lower()
        if email_owner:
            buyer = db.query(User).filter(func.lower(User.email) == email_owner).first()
    if buyer is None:
        raise HTTPException(
            status_code=400,
            detail="Payment is not linked to a buyer account. Cannot issue ticket.",
        )
    user = buyer
    if not row.customer_id:
        row.customer_id = user.customer_id
        try:
            db.commit()
        except Exception:
            _db_safe_rollback(db)

    # Never reuse another purchase's booking — only the booking already on this proof.
    booking = _reload_booking(db, _column_as_text(db, "payment_proofs", "id", row.id, "booking_id"))
    if not booking:
        booking = Booking(
            customer_id=user.customer_id,
            event_id=event.id,
            ticket_type=ticket_type or "Standard Access",
            quantity=qty,
            total_price=price,
            status="CONFIRMED",
            payment_id=row.transaction_id or f"PAY-ADMIN-{secrets.token_hex(4).upper()}",
            payment_mode=(
                "Free"
                if (row.bank_name or "").strip().lower() in ("free", "complimentary")
                else (
                    "Razorpay"
                    if (row.bank_name or "").strip().lower() == "razorpay"
                    else "UPI / Card"
                )
            ),
            gst_amount=0.0 if float(price or 0) <= 0 else round(price * 0.18, 2),
            receiver_name=name,
            receiver_email=email,
            receiver_phone=phone or None,
        )
        db.add(booking)
        db.commit()
        db.refresh(booking)
    else:
        booking.receiver_name = name
        booking.receiver_email = email
        booking.receiver_phone = phone or None
        booking.quantity = qty
        if ticket_type and not (booking.ticket_type or "").strip():
            booking.ticket_type = ticket_type
        db.commit()

    minted = _mint_unique_tickets(db, booking, qty, booking.ticket_type or ticket_type)
    try:
        form_for_stamp = form_row
        if form_for_stamp is None and linked_submission_id is not None:
            form_for_stamp = form_submission_by_id(db, linked_submission_id)
        if form_for_stamp is None:
            try:
                form_for_stamp = (
                    db.query(FormSubmission)
                    .filter(FormSubmission.booking_id == booking.booking_id)
                    .order_by(FormSubmission.submission_time.desc())
                    .first()
                )
            except Exception:
                _db_safe_rollback(db)
                form_for_stamp = None
        _stamp_ticket_attendees(db, booking, minted, buyer_submission=form_for_stamp)
    except Exception:
        logger.exception("stamp_ticket_attendees_failed booking=%s", getattr(booking, "booking_id", None))
        _db_safe_rollback(db)
    try:
        db.execute(
            text("UPDATE payment_proofs SET status = :st WHERE id = :id"),
            {"st": "qr_ready", "id": row.id},
        )
        db.commit()
    except Exception:
        _db_safe_rollback(db)
        try:
            row.status = "qr_ready"
            db.commit()
        except Exception:
            _db_safe_rollback(db)
    _sql_set_booking_id(db, "payment_proofs", "id", row.id, booking.booking_id)
    try:
        _mark_form_submission_paid(
            db,
            event.id,
            user,
            booking_id=booking.booking_id,
            submission_id=linked_submission_id,
        )
        # Mark sibling group rows paid with the same booking.
        if form_row is not None:
            for sibling in _group_submission_rows(db, form_row):
                sid = getattr(sibling, "id", None)
                if sid is None or (linked_submission_id is not None and int(sid) == int(linked_submission_id)):
                    continue
                try:
                    _mark_form_submission_paid(
                        db,
                        event.id,
                        user,
                        booking_id=booking.booking_id,
                        submission_id=int(sid),
                    )
                except Exception:
                    _db_safe_rollback(db)
    except Exception:
        _db_safe_rollback(db)
    issued = _reload_booking(db, booking.booking_id)
    if not issued or not (issued.tickets or []):
        raise HTTPException(status_code=500, detail="Could not create a unique QR ticket.")
    return issued


def _apply_registration_form_identity(db: Session, booking: Booking, proof=None) -> bool:
    """Copy name, email, and phone from the registration form onto the booking.

    Profile full name, login email, and profile phone are not read.
    """
    try:
        from APIs.bookings import _form_attendee_for_booking
        name, email, phone = _form_attendee_for_booking(db, booking)
    except Exception:
        return False
    name = (name or "").strip()
    email = (email or "").strip()
    phone = (phone or "").strip()
    changed = False

    def _set(obj, attr: str, value: str) -> None:
        nonlocal changed
        if not value or obj is None or not hasattr(obj, attr):
            return
        current = str(getattr(obj, attr, None) or "").strip()
        if current == value:
            return
        setattr(obj, attr, value)
        changed = True

    _set(booking, "receiver_name", name)
    _set(booking, "receiver_email", email)
    if phone and phone.upper() != "N/A":
        _set(booking, "receiver_phone", phone)
    _set(proof, "attendee_name", name)
    _set(proof, "attendee_email", email)
    if phone and phone.upper() != "N/A":
        _set(proof, "attendee_phone", phone)
    return changed


def ensure_booking_ticket_seats(db: Session, booking: Optional[Booking]) -> Optional[Booking]:
    """Mint one QR per person in a group package when an older booking only has one."""
    if booking is None or db is None:
        return booking
    from Services.ticket_pricing import seat_count_for_proof

    proof = _payment_by_booking_id(db, booking.booking_id)
    if proof is not None:
        target = seat_count_for_proof(db, proof, booking.event_id, booking.ticket_type or "")
    else:
        target = seat_count_for_proof(db, booking, booking.event_id, booking.ticket_type or "")
    target = max(1, int(target or 1))
    try:
        db.query(Booking).filter(Booking.booking_id == booking.booking_id).with_for_update().first()
    except Exception:
        _db_safe_rollback(db)
    existing_count = (
        db.query(Ticket)
        .filter(Ticket.booking_id == booking.booking_id)
        .count()
    )
    changed = _apply_registration_form_identity(db, booking, proof)
    if target > int(existing_count or 0):
        _mint_unique_tickets(db, booking, target, booking.ticket_type or "General Admission")
        changed = True
    if int(getattr(booking, "quantity", 1) or 1) != target:
        booking.quantity = target
        changed = True
    if proof is not None and target > 1 and int(getattr(proof, "attendee_count", 0) or 0) != target:
        proof.attendee_count = target
        changed = True
    if changed:
        try:
            db.commit()
        except Exception:
            _db_safe_rollback(db)
        return _reload_booking(db, booking.booking_id) or booking
    return booking


def issued_ticket_pdf_response(db: Session, booking: Booking) -> Response:
    """One combined PDF for every issued ticket on this booking. Issuance is idempotent."""
    booking = ensure_booking_ticket_seats(db, booking) or booking
    from Services.ticket_pdf import build_combined_mticket_pdf_from_booking, ticket_pdf_filename

    tickets = [
        ticket for ticket in (getattr(booking, "tickets", None) or [])
        if (getattr(ticket, "qr_token", None) or "").strip()
    ]
    if not tickets:
        booking = _reload_booking(db, booking.booking_id) or booking
        tickets = [
            ticket for ticket in (getattr(booking, "tickets", None) or [])
            if (getattr(ticket, "qr_token", None) or "").strip()
        ]
    if not tickets:
        raise HTTPException(status_code=400, detail="QR ticket is not ready yet.")
    pdf = build_combined_mticket_pdf_from_booking(booking, db=db, include_qr=True)
    if not pdf:
        raise HTTPException(status_code=500, detail="Could not generate the ticket PDF.")
    filename = ticket_pdf_filename(
        booking.booking_id,
        ticket_index=-1 if len(tickets) > 1 else 0,
    )
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


def _deliver_ticket(
    booking: Booking,
    phone: str,
    db: Optional[Session] = None,
    also_emails: Optional[List[str]] = None,
    notify_emails: Optional[List[str]] = None,
    send_whatsapp: bool = True,
) -> dict:
    if db is not None:
        booking = ensure_booking_ticket_seats(db, booking) or booking
    tickets = [t for t in (booking.tickets or []) if (t.qr_token or "").strip()]
    if not tickets:
        raise HTTPException(status_code=500, detail="No unique QR ticket was issued for this attendee.")
    ticket = tickets[0]
    token = ticket.qr_token
    event_title = booking.event.title if booking.event else "your event"
    event_when = "TBA"
    public_start = booking.event.start_date if booking.event else None
    if db is not None:
        try:
            start_display, _, _, _ = _event_schedule_display(
                db, booking.event_id, public_start, booking.event.end_date if booking.event else None
            )
            event_when = start_display or event_when
        except Exception:
            event_when = "TBA"
    if event_when == "TBA":
        try:
            from Utils.datetimes import format_utc_naive_as_ist_when
            event_when = format_utc_naive_as_ist_when(public_start) or "TBA"
        except Exception:
            event_when = str(public_start) if public_start else "TBA"
    ticket_link = public_ticket_url(token)
    image = qr_image_url(token)
    form_name = ""
    form_email = ""
    _form_phone = ""
    if db is not None:
        try:
            from APIs.bookings import _form_attendee_for_booking
            form_name, form_email, _form_phone = _form_attendee_for_booking(db, booking)
        except Exception:
            form_name, form_email = "", ""
    from Services.ticket_pdf import registration_contact
    attendee, email_addr, _phone = registration_contact(
        form_name,
        form_email,
        _form_phone,
        booking.receiver_name,
        booking.receiver_email,
        booking.receiver_phone,
    )
    if attendee == "Guest":
        attendee = "there"
    extra_links = ""
    extra_text = ""
    if len(tickets) > 1:
        extra_text = "\n".join(
            f"Ticket {idx}: {public_ticket_url(t.qr_token)} (token {t.qr_token})"
            for idx, t in enumerate(tickets, start=1)
        )
        extra_links = "<ol>" + "".join(
            f'<li><a href="{public_ticket_url(t.qr_token)}">{t.qr_token}</a></li>'
            for t in tickets
        ) + "</ol>"
    orders_link = public_orders_url()

    text_body = (
        f"Hi {attendee},\n\n"
        f"Your JOD Events ticket for {event_title} is ready.\n"
        f"Booking ID: JOD-{(str(booking.booking_id).replace('-', '')[:8] or '00000000').upper()}\n"
        f"Event date: {event_when}\n"
        f"Ticket type: {booking.ticket_type or 'General Admission'}\n"
        f"{'Your ticket PDF is attached with ' + str(len(tickets)) + ' tickets.' if len(tickets) > 1 else 'Your ticket PDF is attached.'} Open your e-ticket: {ticket_link}\n"
        f"View all tickets in Your Orders: {orders_link}\n"
        f"{extra_text + chr(10) if extra_text else ''}"
        f"Show the QR code at the gate. Token: {token}\n"
        "This QR is unique to you. Do not share it."
    )
    html_body = f"""
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#201d19;">
      <h2 style="color:#FF7508;">Your ticket is ready</h2>
      <p>Hi {attendee},</p>
      <p>Your unique QR ticket{'s' if len(tickets) > 1 else ''} for <strong>{event_title}</strong> ({booking.ticket_type or "General Admission"}) {'are' if len(tickets) > 1 else 'is'} ready. {'One PDF with a page for each ticket is attached. The first page uses your name. The other pages use your name with (Guest).' if len(tickets) > 1 else 'A PDF with booking ID, event date, and QR is attached.'}</p>
      <p style="text-align:center;margin:24px 0;">
        <img src="{image}" alt="Ticket QR" width="220" height="220" style="border:8px solid #fff8f0;border-radius:12px;" />
      </p>
      <p style="text-align:center;">
        <a href="{ticket_link}" style="background:#FF7508;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:700;">View ticket on website</a>
      </p>
      <p style="text-align:center;margin:8px 0 24px;">
        <a href="{orders_link}" style="color:#FF7508;font-weight:700;">Open Your Orders</a>
      </p>
      {extra_links}
      <p style="font-size:13px;color:#64748b;">Booking ID: JOD-{(str(booking.booking_id).replace('-', '')[:8] or '00000000').upper()} · Gate token: {token}</p>
    </div>
    """
    attachments = []
    pdf = None
    pdf_name = "ticket.pdf"
    try:
        from Services.ticket_pdf import build_combined_mticket_pdf_from_booking, ticket_pdf_filename

        pdf = build_combined_mticket_pdf_from_booking(booking, db=db, include_qr=True)
        if pdf:
            pdf_name = ticket_pdf_filename(
                booking.booking_id,
                ticket_index=-1 if len(tickets) > 1 else 0,
            )
            attachments = [(pdf_name, pdf, "application/pdf")]
    except Exception:
        attachments = []
        pdf = None
    emailed_to: List[str] = []
    email_sent = False
    attendee_email = (email_addr or "").strip()
    recipients: List[str] = []
    seen_dest = set()

    profile_email = (getattr(getattr(booking, "customer", None), "email", None) or "").strip().lower()
    form_delivery_email = (form_email or "").strip().lower()

    def _add_recipient(raw: Any) -> None:
        dest = str(raw or "").strip()
        if not dest or "@" not in dest:
            return
        key = dest.lower()
        if key in seen_dest:
            return
        if (
            profile_email
            and key == profile_email
            and form_delivery_email
            and form_delivery_email != profile_email
        ):
            return
        seen_dest.add(key)
        recipients.append(dest)

    if notify_emails:
        for raw in notify_emails:
            _add_recipient(raw)
    else:
        _add_recipient(attendee_email)
        for raw in also_emails or []:
            _add_recipient(raw)

    for dest in recipients:
        is_copy = bool(attendee_email) and dest.lower() != attendee_email.lower()
        if is_copy:
            copy_text = (
                f"This is a copy of the additional ticket for {attendee}.\n"
                f"The same ticket was also sent to {attendee_email or 'the attendee'}.\n\n"
                + text_body
            )
            copy_html = html_body.replace(
                f"<p>Hi {attendee},</p>",
                (
                    f"<p>This is a copy of the additional ticket for <strong>{attendee}</strong>. "
                    f"The same ticket was also sent to {attendee_email or 'the attendee'}.</p>"
                    f"<p>Hi {attendee},</p>"
                ),
                1,
            )
            copy_sent = send_email(
                dest,
                f"Additional ticket for {attendee} — {event_title}",
                copy_text,
                copy_html,
                attachments=attachments or None,
            )
        else:
            copy_sent = send_email(
                dest,
                f"Your QR ticket — {event_title}",
                text_body,
                html_body,
                attachments=attachments or None,
            )
        if copy_sent:
            email_sent = True
            emailed_to.append(dest)

    wa_text = (
        f"Hi {attendee}, your JOD Events ticket for {event_title} is ready.\n"
        f"This QR is unique to you.\n"
        f"View on website: {ticket_link}\n"
        f"Your Orders: {orders_link}\n"
        f"QR: {image}"
    )
    if extra_text:
        wa_text = f"{wa_text}\n{extra_text}"

    wa_sent = False
    wa_channel = ""
    wa_link = ""
    wa_message_id = None
    wa_to_sent: List[str] = []
    destinations = form_delivery_phones(
        form_phone=_form_phone,
        ticket_phone=getattr(ticket, "attendee_phone", None),
        receiver_phone=_phone,
        passed_phone=phone,
        profile_phone=getattr(getattr(booking, "customer", None), "phone", None),
    )
    if not send_whatsapp:
        destinations = []
        wa_channel = "skipped-already-issued"
    elif not destinations:
        wa_channel = "skipped-no-form-phone"
    for dest in destinations:
        dest_sent = False
        dest_channel = ""
        dest_link = ""
        dest_mid = None
        delivery_row = None
        if db is not None:
            try:
                from Services.whatsapp_delivery_store import create_delivery, mark_processing
                from Services.whatsapp import ticket_whatsapp_provider
                from Services.interakt import interakt_template_name

                delivery_row = create_delivery(
                    db,
                    booking_id=booking.booking_id,
                    phone=dest,
                    provider=ticket_whatsapp_provider(),
                    customer_id=getattr(booking, "customer_id", None),
                    template_name=interakt_template_name() or None,
                )
                mark_processing(db, delivery_row)
            except Exception:
                delivery_row = None
        if whatsapp_template_configured():
            dest_sent, dest_channel, dest_link, dest_mid = send_booking_confirmation_whatsapp(
                dest,
                name=attendee if attendee != "there" else "Guest",
                event_name=event_title,
                event_date=event_when,
                ticket_type=booking.ticket_type or "General Admission",
                booking_id=booking.booking_id,
                ticket_url=ticket_link,
                attachment_bytes=pdf,
                attachment_filename=pdf_name,
            )
            if not dest_sent:
                dest_sent, dest_channel, dest_link = send_whatsapp(dest, wa_text, image_url=image)
                dest_mid = None
        else:
            dest_sent, dest_channel, dest_link = send_whatsapp(dest, wa_text, image_url=image)
        if db is not None and delivery_row is not None:
            try:
                from Services.whatsapp_delivery_store import mark_api_accepted, mark_api_failed
                from Models.whatsapp_delivery import STATUS_QUEUED, STATUS_SENT
                from Services.whatsapp import public_ticket_pdf_url

                if dest_sent:
                    status = STATUS_QUEUED if "interakt" in (dest_channel or "").lower() else STATUS_SENT
                    delivery_row.provider = (dest_channel or delivery_row.provider or "")[:40]
                    try:
                        delivery_row.pdf_url = public_ticket_pdf_url(token) or delivery_row.pdf_url
                    except Exception:
                        pass
                    mark_api_accepted(
                        db,
                        delivery_row,
                        provider_message_id=dest_mid,
                        delivery_status=status,
                        api_response_safe=f"channel={dest_channel}",
                    )
                else:
                    mark_api_failed(
                        db,
                        delivery_row,
                        failure_code="send_failed",
                        failure_reason=f"channel={dest_channel or 'none'}",
                    )
                db.commit()
            except Exception:
                try:
                    db.rollback()
                except Exception:
                    pass
        if dest_sent:
            wa_sent = True
            wa_channel = dest_channel
            wa_link = dest_link
            wa_message_id = dest_mid
            wa_to_sent.append(dest)
        elif not wa_sent:
            wa_channel = dest_channel
            wa_link = dest_link

    wa_status = whatsapp_delivery_status(sent=wa_sent, channel=wa_channel)
    return {
        "website": True,
        "ticket_url": ticket_link,
        "qr_image_url": image,
        "qr_token": token,
        "ticket_count": len(tickets),
        "email_sent": bool(email_sent),
        "email_to": ", ".join(emailed_to) if emailed_to else email_addr,
        "whatsapp_sent": bool(wa_sent),
        "whatsapp_status": wa_status,
        "whatsapp_channel": wa_channel,
        "whatsapp_url": wa_link,
        "whatsapp_to": ", ".join(wa_to_sent) if wa_to_sent else (phone or None),
        "whatsapp_message_id": wa_message_id,
    }


class GenerateQrRequest(BaseModel):
    resend: bool = False


@router.get("/me")
def admin_me(current_admin: User = Depends(get_current_admin)):
    from APIs.admin_access import A360_LANDING_SLUG, can_use_website_studio, is_super_admin, website_studio_slug
    from APIs.admin_landing import _public_page_urls

    studio = can_use_website_studio(current_admin)
    slug = website_studio_slug(current_admin) if studio else ""
    page_url, register_url = _public_page_urls(slug) if slug else ("", "")
    return {
        "email": current_admin.email,
        "full_name": current_admin.full_name,
        "is_admin": True,
        "is_super_admin": is_super_admin(current_admin),
        "website_studio": studio,
        "website_studio_slug": slug or None,
        "website_page_url": page_url or None,
        "website_register_url": register_url or None,
        "is_action_360_host": slug == A360_LANDING_SLUG,
        "customer_id": current_admin.customer_id,
    }


@router.get("/whatsapp-deliveries")
def list_whatsapp_deliveries(
    status: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Admin log of ticket WhatsApp notifications (Interakt/Zoho)."""
    del current_admin
    from Models.whatsapp_delivery import WhatsAppTicketDelivery
    from Services.whatsapp_delivery_store import serialize_delivery

    q = db.query(WhatsAppTicketDelivery)
    status_key = (status or "").strip().upper()
    if status_key:
        q = q.filter(WhatsAppTicketDelivery.delivery_status == status_key)
    rows = q.order_by(WhatsAppTicketDelivery.created_at.desc()).limit(limit).all()
    counts = dict(
        db.query(WhatsAppTicketDelivery.delivery_status, func.count(WhatsAppTicketDelivery.id))
        .group_by(WhatsAppTicketDelivery.delivery_status)
        .all()
    )
    return {
        "counts": {str(k): int(v) for k, v in counts.items()},
        "items": [serialize_delivery(row) for row in rows],
    }


@router.get("/whatsapp-deliveries/{delivery_id}")
def get_whatsapp_delivery(
    delivery_id: str,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    del current_admin
    from Models.whatsapp_delivery import WhatsAppTicketDelivery
    from Services.whatsapp_delivery_store import serialize_delivery

    row = db.query(WhatsAppTicketDelivery).filter(WhatsAppTicketDelivery.id == delivery_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    return serialize_delivery(row)


class WhatsAppRetryRequest(BaseModel):
    confirm: bool = False


@router.post("/whatsapp-deliveries/{delivery_id}/retry")
def retry_whatsapp_delivery(
    delivery_id: str,
    body: WhatsAppRetryRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Manual retry for eligible FAILED deliveries only (requires confirm=true)."""
    del current_admin
    if not body.confirm:
        raise HTTPException(status_code=400, detail="Set confirm=true to retry.")
    from Models.whatsapp_delivery import STATUS_RETRY_PENDING, WhatsAppTicketDelivery
    from Models.booking import Booking
    from Services.whatsapp_delivery_store import delivery_allows_retry, mark_processing
    from Services.whatsapp import should_send_ticket_whatsapp

    row = db.query(WhatsAppTicketDelivery).filter(WhatsAppTicketDelivery.id == delivery_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Delivery not found.")
    max_attempts = 3
    try:
        max_attempts = max(0, int((os.getenv("WHATSAPP_RETRY_MAX_ATTEMPTS") or "3").strip()))
    except ValueError:
        max_attempts = 3
    if not delivery_allows_retry(row, max_attempts=max_attempts):
        raise HTTPException(status_code=400, detail="Delivery is not eligible for retry.")
    booking = db.query(Booking).filter(Booking.booking_id == row.booking_id).first()
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found.")
    row.retry_count = int(row.retry_count or 0) + 1
    row.delivery_status = STATUS_RETRY_PENDING
    mark_processing(db, row)
    db.commit()
    delivery = _deliver_ticket(
        booking,
        row.phone or "",
        db=db,
        send_whatsapp=should_send_ticket_whatsapp(already_issued=True, resend=True),
    )
    return {"ok": True, "delivery": delivery}


@router.get("/submissions")
def list_form_submissions(
    q: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    pay_rows = []
    form_rows = []
    try:
        form_rows = fetch_form_submissions(db)
    except Exception:
        _db_safe_rollback(db)
        form_rows = []
    try:
        hydrate_customers(db, form_rows)
    except Exception:
        _db_safe_rollback(db)

    # Attendees without Payment Data (multi-guest / free forms) get a payment row each.
    try:
        _backfill_payment_data_from_forms(db, form_rows)
    except Exception:
        _db_safe_rollback(db)

    try:
        pay_rows = (
            db.query(PaymentProof)
            .options(defer(PaymentProof.booking_id), defer(PaymentProof.screenshot_file_id))
            .order_by(PaymentProof.created_at.desc())
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        try:
            pay_rows = db.query(PaymentProof).order_by(PaymentProof.created_at.desc()).all()
        except Exception:
            _db_safe_rollback(db)
            pay_rows = []

    items = []
    for row in pay_rows:
        try:
            items.append(
                _serialize_payment_proof(
                    db,
                    row,
                    booking_id_text=_column_as_text(db, "payment_proofs", "id", row.id, "booking_id"),
                    screenshot_id_text=_column_as_text(db, "payment_proofs", "id", row.id, "screenshot_file_id"),
                )
            )
        except Exception:
            _db_safe_rollback(db)
            _fb_answers = parse_answers_json(getattr(row, "answers_json", None))
            _fb_source = _record_source(_fb_answers)
            items.append({
                "kind": "payment",
                "id": row.id,
                "submission_id": row.id,
                "event_id": str(getattr(row, "event_id", "") or ""),
                "event_title": "Action 360 Conference" if _fb_source == "web" else "Event",
                "source": _fb_source or None,
                "event_venue": None,
                "event_start_date": None,
                "event_end_date": None,
                "event_published_at": None,
                "from_admin_hosting": _fb_source == "web",
                "user_email": getattr(row, "attendee_email", "") or "",
                "attendee_name": getattr(row, "attendee_name", None) or getattr(row, "attendee_email", "") or "Attendee",
                "attendee_phone": getattr(row, "attendee_phone", "") or "",
                "ticket_type": getattr(row, "ticket_type", None) or "General Admission",
                "ticket_price": float(getattr(row, "amount", 0) or 0),
                "status": getattr(row, "status", None) or "payment_submitted",
                "submitted_at": json_datetime(getattr(row, "created_at", None)),
                "answers": {
                    "Name": getattr(row, "attendee_name", None),
                    "Email": getattr(row, "attendee_email", None),
                    "Number": getattr(row, "attendee_phone", None),
                    "Bank name": getattr(row, "bank_name", None),
                    "Transaction ID": getattr(row, "transaction_id", None),
                },
                "screenshot_url": None,
                "bank_name": getattr(row, "bank_name", None),
                "transaction_id": getattr(row, "transaction_id", None),
                "booking_id": None,
                "has_qr": False,
                "qr_token": None,
                "qr_image_url": None,
                "ticket_url": None,
                "tickets": [],
            })
    for row in form_rows:
        try:
            items.append(
                _serialize_submission(
                    db,
                    row,
                    booking_id_text=form_submission_booking_id(db, row.id),
                )
            )
        except Exception:
            _db_safe_rollback(db)
            answers = parse_answers_json(getattr(row, "answers_json", None))
            _fb_source = _record_source(answers, {"group_id": getattr(row, "group_id", "")})
            items.append({
                "kind": "form",
                "id": row.id,
                "submission_id": row.id,
                "event_id": str(getattr(row, "event_id", "") or ""),
                "event_title": "Action 360 Conference" if _fb_source == "web" else "Event",
                "source": _fb_source or None,
                "event_venue": None,
                "event_start_date": None,
                "event_end_date": None,
                "event_published_at": None,
                "from_admin_hosting": _fb_source == "web",
                "user_email": getattr(row, "user_email", "") or "",
                "attendee_name": getattr(row, "user_email", "") or "Attendee",
                "attendee_phone": "",
                "ticket_type": getattr(row, "ticket_type", None) or "General Admission",
                "ticket_price": float(getattr(row, "ticket_price", 0) or 0),
                "status": getattr(row, "status", None) or "payment_pending",
                "form_status": getattr(row, "status", None) or "payment_pending",
                "booking_status": "",
                "submitted_at": json_datetime(getattr(row, "submission_time", None)),
                "answers": _pretty_answers(answers),
                "booking_id": None,
                "has_qr": False,
                "qr_token": None,
                "qr_image_url": None,
                "ticket_url": None,
                "tickets": [],
            })
    needle = (q or "").strip().lower()
    if needle:
        items = [
            item for item in items
            if needle in str(item.get("attendee_name") or "").lower()
            or needle in str(item.get("user_email") or "").lower()
            or needle in str(item.get("attendee_phone") or "").lower()
            or needle in str(item.get("event_title") or "").lower()
            or needle in str(item.get("bank_name") or "").lower()
            or needle in str(item.get("transaction_id") or "").lower()
        ]
    items = [item for item in items if not _hide_from_admin_lists(item)]
    items = _dedupe_payment_list_items(items)
    pay_items = [item for item in items if item.get("kind") == "payment"]
    ready = sum(1 for item in pay_items if item.get("has_qr"))
    hosted_events = []
    try:
        hosted_events = _list_hosted_events_for_filter(db)
    except Exception:
        _db_safe_rollback(db)
        hosted_events = []
    return {
        "total": len(pay_items),
        "pending_qr": max(0, len(pay_items) - ready),
        "qr_ready": ready,
        "submissions": items,
        "hosted_events": hosted_events,
    }


@router.post("/submissions/{submission_id}/generate-qr")
def generate_submission_qr(
    submission_id: int,
    payload: Optional[GenerateQrRequest] = None,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Create Payment Data from this host form (if needed), issue QR, email the form guest."""
    row = form_submission_by_id(db, submission_id)
    if not row:
        raise HTTPException(status_code=404, detail="Form submission not found.")
    hydrate_customers(db, [row])

    proof = _ensure_payment_proof_for_submission(db, row)
    already_issued = payment_already_has_issued_qr(db, proof)
    booking = _issue_tickets_from_payment(db, proof, submission_id=row.id)
    if not booking:
        raise HTTPException(status_code=500, detail="Could not create the QR ticket.")

    try:
        db.refresh(row)
        db.refresh(proof)
    except Exception:
        _db_safe_rollback(db)
    phone = (
        proof.attendee_phone
        or booking.receiver_phone
        or _answer_value(parse_answers_json(getattr(row, "answers_json", None)), PHONE_KEYS)
    )
    delivery = _deliver_ticket(
        booking,
        phone,
        db=db,
        send_whatsapp=should_send_ticket_whatsapp(
            already_issued=already_issued,
            resend=bool(payload.resend) if payload is not None else False,
        ),
    )
    item = _serialize_payment_proof(
        db,
        proof,
        booking_id_text=_column_as_text(db, "payment_proofs", "id", proof.id, "booking_id"),
        screenshot_id_text=_column_as_text(db, "payment_proofs", "id", proof.id, "screenshot_file_id"),
    )
    item["delivery"] = delivery
    item["booking"] = _serialize_booking(booking, db=db)
    item["form_submission_id"] = row.id
    return item


@router.post("/payments/{payment_id}/generate-qr")
def generate_payment_qr(
    payment_id: int,
    payload: Optional[GenerateQrRequest] = None,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    row = db.query(PaymentProof).filter(PaymentProof.id == payment_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Payment form not found.")
    already_issued = payment_already_has_issued_qr(db, row)
    booking = _issue_tickets_from_payment(db, row)
    if not booking:
        raise HTTPException(status_code=500, detail="Could not create the QR ticket.")
    try:
        db.refresh(row)
    except Exception:
        _db_safe_rollback(db)
    delivery = _deliver_ticket(
        booking,
        row.attendee_phone,
        db=db,
        send_whatsapp=should_send_ticket_whatsapp(
            already_issued=already_issued,
            resend=bool(payload.resend) if payload is not None else False,
        ),
    )
    item = _serialize_payment_proof(db, row)
    item["delivery"] = delivery
    item["booking"] = _serialize_booking(booking, db=db)
    return item


@router.get("/payments/{payment_id}/ticket-pdf")
def download_admin_payment_ticket_pdf(
    payment_id: int,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Staff ticket PDF for admin: 85x130mm card with attendee name + logo (no price)."""
    row = db.query(PaymentProof).filter(PaymentProof.id == payment_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Payment form not found.")
    booking = _reload_booking(db, getattr(row, "booking_id", None))
    if not booking:
        raise HTTPException(
            status_code=400,
            detail="No ticket booking yet for this payment. Resend QR first.",
        )
    tickets = list(getattr(booking, "tickets", None) or [])
    if not tickets:
        raise HTTPException(
            status_code=400,
            detail="QR ticket is not ready yet. Resend QR first, then download.",
        )
    return issued_ticket_pdf_response(db, booking)


@router.get("/submissions/{submission_id}/ticket-pdf")
def download_admin_submission_ticket_pdf(
    submission_id: int,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Staff ticket PDF from an Attendees form row (same layout as Payment Data download)."""
    row = form_submission_by_id(db, submission_id)
    if not row:
        raise HTTPException(status_code=404, detail="Form submission not found.")
    booking_id = form_submission_booking_id(db, submission_id)
    booking = _reload_booking(db, booking_id)
    if not booking:
        raise HTTPException(
            status_code=400,
            detail="No ticket booking yet for this attendee. Generate QR first.",
        )
    return issued_ticket_pdf_response(db, booking)


@router.get("/cancellation-requests")
def list_cancellation_requests(
    q: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Pending attendee cancellation requests across all events."""
    rows = []
    try:
        rows = (
            db.query(Booking)
            .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
            .filter(func.upper(Booking.status) == "CANCELLATION_REQUESTED")
            .order_by(Booking.booked_at.desc())
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        try:
            rows = (
                db.query(Booking)
                .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
                .order_by(Booking.booked_at.desc())
                .all()
            )
            rows = [b for b in rows if _booking_status_value(b) == "CANCELLATION_REQUESTED"]
        except Exception:
            _db_safe_rollback(db)
            rows = []
    items = []
    for booking in rows:
        try:
            items.append(_serialize_admin_cancellation(db, booking))
        except Exception:
            _db_safe_rollback(db)
    needle = (q or "").strip().lower()
    if needle:
        items = [
            item for item in items
            if needle in str(item.get("attendee_name") or "").lower()
            or needle in str(item.get("user_email") or "").lower()
            or needle in str(item.get("attendee_phone") or "").lower()
            or needle in str(item.get("event_title") or "").lower()
        ]
    return {"total": len(items), "requests": items}


@router.post("/bookings/{booking_id}/accept-cancellation")
def admin_accept_cancellation(
    booking_id: str,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Staff accepts a cancellation request and voids the ticket."""
    from APIs.bookings import (
        _booking_is_cancelled,
        _booking_ticket_used,
        _lookup_booking_row,
        _serialize_booking,
        finalize_booking_cancellation,
    )
    booking = _lookup_booking_row(db, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found.")
    if _booking_is_cancelled(booking):
        return {
            "status": "success",
            "message": "Ticket already cancelled.",
            "booking": _serialize_booking(booking, db=db),
        }
    if _booking_ticket_used(booking, db=db):
        raise HTTPException(
            status_code=400,
            detail="This ticket is already checked in and cannot be cancelled.",
        )
    booking = finalize_booking_cancellation(db, booking)
    refreshed = _lookup_booking_row(db, booking.booking_id) or booking
    return {
        "status": "success",
        "message": "Cancellation accepted. The attendee can buy again.",
        "booking": _serialize_booking(refreshed, db=db),
    }


# ── Help & Support tickets (THP- IDs) ─────────────────────────


class SupportResolveRequest(BaseModel):
    resolution_note: Optional[str] = None


def _ensure_support_ticket_columns(db: Session) -> None:
    from Models.support_ticket import ensure_support_ticket_columns

    ensure_support_ticket_columns(db)


def _serialize_support_ticket(row) -> dict:
    return {
        "id": str(row.id),
        "ticket_code": row.ticket_code,
        "name": row.name,
        "email": row.email,
        "phone": getattr(row, "phone", None) or "",
        "category": row.category,
        "priority": row.priority,
        "subject": row.subject,
        "message": row.message,
        "status": row.status,
        "resolution_note": getattr(row, "resolution_note", None),
        "resolved_at": json_datetime(getattr(row, "resolved_at", None)),
        "created_at": json_datetime(row.created_at),
        "updated_at": json_datetime(row.updated_at),
        "event_id": getattr(row, "event_id", None),
        "event_title": getattr(row, "event_title", None),
        "decision": getattr(row, "decision", None),
        "decided_at": json_datetime(getattr(row, "decided_at", None)),
    }


def _ticket_email_snapshot(ticket) -> SimpleNamespace:
    """Detach mail fields from the ORM row so background tasks stay safe after the request."""
    return SimpleNamespace(
        email=getattr(ticket, "email", None),
        name=getattr(ticket, "name", None),
        ticket_code=getattr(ticket, "ticket_code", None),
        event_title=getattr(ticket, "event_title", None),
        subject=getattr(ticket, "subject", None),
        resolution_note=getattr(ticket, "resolution_note", None),
    )


def _notify_cancellation_decision(ticket, approved: bool) -> bool:
    import html as _html

    email_addr = (ticket.email or "").strip()
    if not email_addr:
        return False
    code = ticket.ticket_code
    title = ticket.event_title or "your event"
    note = (getattr(ticket, "resolution_note", None) or "").strip()
    if approved:
        subject = f"Cancellation approved for {title} ({code}) — JOD Events"
        lead = (
            f"Your request to cancel {title} has been approved. "
            "Open your host dashboard, go to Help & Support (or Settings), and confirm the cancellation with the email OTP."
        )
    else:
        subject = f"Cancellation request {code} was not approved — JOD Events"
        lead = f"Your request to cancel {title} was not approved, so the event stays live."
    text_body = f"Hi {ticket.name},\n\n{lead}\n" + (f"\nTeam note:\n{note}\n" if note else "") + "\n— JOD Events Support\n"
    html_body = (
        f"<p>Hi {_html.escape(ticket.name or '')},</p><p>{_html.escape(lead)}</p>"
        + (f"<p><strong>Team note:</strong><br>{_html.escape(note)}</p>" if note else "")
        + "<p><a href=\"https://jodevents.com/organizer-dashboard.html?tab=support\">Open Help &amp; Support</a></p>"
        "<p>— JOD Events Support</p>"
    )
    return bool(send_email(email_addr, subject, text_body, html_body=html_body))


def _notify_cancellation_decision_safe(ticket, approved: bool) -> None:
    try:
        _notify_cancellation_decision(ticket, approved)
    except Exception:
        pass


def _spawn_email(fn, *args) -> None:
    """Run notify off the request thread.

    Starlette BaseHTTPMiddleware (CSRF) can delay BackgroundTasks until the
    task finishes — that made Approve hang until the proxy dropped the socket
    and the admin UI showed Failed to fetch.
    """
    try:
        threading.Thread(target=fn, args=args, daemon=True).start()
    except Exception:
        try:
            fn(*args)
        except Exception:
            pass


def _notify_support_resolved(ticket) -> bool:
    email_addr = (ticket.email or "").strip()
    if not email_addr:
        return False
    code = ticket.ticket_code
    subject = f"Your support ticket {code} is solved — JOD Events"
    note = (getattr(ticket, "resolution_note", None) or "").strip()
    note_block = f"\n\nTeam note:\n{note}\n" if note else "\n"
    text_body = (
        f"Hi {ticket.name},\n\n"
        f"Good news — your Help & Support ticket {code} has been marked as solved.\n\n"
        f"Subject: {ticket.subject}\n"
        f"{note_block}"
        f"If you still need help, reply to this email or open a new ticket on jodevents.com/help "
        f"with a new THP- ID.\n\n"
        f"— JOD Events Support\n"
    )
    html_body = (
        f"<p>Hi {ticket.name},</p>"
        f"<p>Good news — your Help &amp; Support ticket <strong>{code}</strong> has been "
        f"<strong>marked as solved</strong>.</p>"
        f"<p><strong>Subject:</strong> {ticket.subject}</p>"
        + (f"<p><strong>Team note:</strong><br>{note}</p>" if note else "")
        + "<p>If you still need help, open a new ticket at "
        "<a href=\"https://jodevents.com/help\">jodevents.com/help</a>.</p>"
        "<p>— JOD Events Support</p>"
    )
    return bool(send_email(email_addr, subject, text_body, html_body=html_body))


def _notify_support_resolved_safe(ticket) -> None:
    try:
        _notify_support_resolved(ticket)
    except Exception:
        pass


@router.get("/support-tickets")
def admin_list_support_tickets(
    q: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    from Models.support_ticket import SupportTicket

    _ensure_support_ticket_columns(db)
    try:
        query = db.query(SupportTicket).order_by(SupportTicket.created_at.desc())
        rows = query.limit(200).all()
    except Exception:
        _db_safe_rollback(db)
        rows = []
    items = [_serialize_support_ticket(row) for row in rows]
    needle = (q or "").strip().lower()
    if needle:
        items = [
            item for item in items
            if needle in str(item.get("ticket_code") or "").lower()
            or needle in str(item.get("name") or "").lower()
            or needle in str(item.get("email") or "").lower()
            or needle in str(item.get("phone") or "").lower()
            or needle in str(item.get("subject") or "").lower()
            or needle in str(item.get("message") or "").lower()
            or needle in str(item.get("category") or "").lower()
        ]
    wanted = (status_filter or "").strip().lower()
    if wanted in ("open", "in_progress", "resolved"):
        items = [item for item in items if str(item.get("status") or "").lower() == wanted]
    open_count = sum(
        1 for item in items if str(item.get("status") or "").lower() != "resolved"
    )
    return {"total": len(items), "open": open_count, "tickets": items}


@router.patch("/support-tickets/{ticket_code}")
def admin_update_support_ticket(
    ticket_code: str,
    payload: SupportResolveRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Mark a Help & Support ticket resolved and email the customer."""
    from Models.support_ticket import SupportTicket
    from Utils.datetimes import utc_now

    _ensure_support_ticket_columns(db)
    code = str(ticket_code or "").strip().upper()
    if not code.startswith("THP-"):
        raise HTTPException(status_code=400, detail="Help tickets use THP- IDs (for example THP-1232).")
    row = db.query(SupportTicket).filter(SupportTicket.ticket_code == code).first()
    if not row:
        raise HTTPException(status_code=404, detail="Support ticket not found.")
    if row.category == "event_cancellation" and (getattr(row, "decision", None) or "pending") == "pending":
        raise HTTPException(
            status_code=400,
            detail="Approve or reject this event cancellation request instead of marking it solved.",
        )
    note = (payload.resolution_note or "").strip() or None
    row.status = "resolved"
    row.resolution_note = note
    row.resolved_at = utc_now()
    row.updated_at = utc_now()
    db.add(row)
    db.commit()
    db.refresh(row)
    _spawn_email(_notify_support_resolved_safe, _ticket_email_snapshot(row))
    return {
        "status": "success",
        "message": "Ticket marked as solved. Customer email will send shortly.",
        "email_sent": True,
        "ticket": _serialize_support_ticket(row),
    }


class CancellationDecisionRequest(BaseModel):
    action: str  # approve | reject
    note: Optional[str] = None


@router.post("/support-tickets/{ticket_code}/decision")
def admin_decide_event_cancellation(
    ticket_code: str,
    payload: CancellationDecisionRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Approve or reject a host's event cancellation request and email the host."""
    from Models.support_ticket import SupportTicket
    from Services.event_cancellation import CANCEL_CATEGORY, DECISION_APPROVED, DECISION_REJECTED
    from Utils.datetimes import utc_now

    # Do NOT run ALTER TABLE here — a waiting ACCESS EXCLUSIVE lock made Approve
    # hang until nginx/Cloudflare dropped the socket ("Failed to fetch").
    # Columns already exist in production; list/GET already uses them.
    log = logging.getLogger("uvicorn.error")
    log.warning(
        "[SUPPORT-DECISION] start code=%r action=%r",
        ticket_code,
        getattr(payload, "action", None),
    )
    try:
        action = (payload.action or "").strip().lower()
        if action not in ("approve", "reject"):
            raise HTTPException(status_code=400, detail="Choose approve or reject.")
        code = str(ticket_code or "").strip().upper()
        row = db.query(SupportTicket).filter(SupportTicket.ticket_code == code).first()
        if not row:
            raise HTTPException(status_code=404, detail="Support ticket not found.")
        if row.category != CANCEL_CATEGORY or not row.event_id:
            raise HTTPException(status_code=400, detail="Only event cancellation requests need a decision.")
        current = (row.decision or "pending").lower()
        if current != "pending":
            raise HTTPException(status_code=409, detail=f"This request was already {current}.")
        note = (payload.note or "").strip() or None
        if action == "reject" and not note:
            raise HTTPException(status_code=400, detail="Add a short note so the host knows why it was rejected.")
        now = utc_now()
        row.decision = DECISION_APPROVED if action == "approve" else DECISION_REJECTED
        row.decided_at = now
        row.status = "resolved"
        row.resolution_note = note
        row.resolved_at = now
        row.updated_at = now
        db.add(row)
        db.commit()
        db.refresh(row)
        approved = action == "approve"
        _spawn_email(_notify_cancellation_decision_safe, _ticket_email_snapshot(row), approved)
        verb = "approved" if approved else "rejected"
        log.warning("[SUPPORT-DECISION] done code=%s decision=%s", code, row.decision)
        return {
            "status": "success",
            "message": f"Cancellation {verb}. Host email will send shortly.",
            "email_sent": True,
            "ticket": _serialize_support_ticket(row),
            "deploy_marker": "decision-no-alter-v3",
        }
    except HTTPException:
        raise
    except Exception as exc:
        _db_safe_rollback(db)
        log.exception("[SUPPORT-DECISION] failed code=%r err=%s", ticket_code, exc)
        raise HTTPException(status_code=500, detail=f"Decision save failed: {type(exc).__name__}: {exc}") from exc


class HostReviewRequest(BaseModel):
    action: str  # approve | reject | restrict | unrestrict
    rejection_reason: Optional[str] = None


def _serialize_host_application(app) -> Dict[str, Any]:
    status = (app.status or "pending").lower().strip()
    # Map application status to UI-friendly verification labels.
    verification = {
        "pending": "PENDING",
        "approved": "VERIFIED",
        "rejected": "REJECTED",
        "restricted": "RESTRICTED",
    }.get(status, status.upper())
    return {
        "id": str(app.id),
        "application_id": str(app.id),
        "organizer_account_id": str(app.organizer_account_id) if app.organizer_account_id else None,
        "email": app.email,
        "org_name": app.org_name,
        "host_id": app.host_id,
        "customer_id": app.customer_id,
        "contact_full_name": app.contact_full_name,
        "contact_email": app.contact_email,
        "contact_mobile": app.contact_mobile,
        "pan_number": app.pan_number,
        "org_address": app.org_address,
        "has_gstin": app.has_gstin,
        "gstin_number": app.gstin_number,
        "state": app.state,
        "beneficiary_name": app.beneficiary_name,
        "account_type": app.account_type,
        "bank_name": app.bank_name,
        "account_number": app.account_number,
        "bank_ifsc": app.bank_ifsc,
        "pan_card_url": app.pan_card_url,
        "cancelled_cheque_url": app.cancelled_cheque_url,
        "accepted_agreement": bool(app.accepted_agreement),
        "status": status,
        "action": app.action,
        "verification_status": verification,
        "rejection_reason": app.review_reason,
        "review_reason": app.review_reason,
        "reviewed_by": app.reviewed_by,
        "reviewed_at": json_datetime(app.reviewed_at) if app.reviewed_at else None,
        "submitted_at": json_datetime(app.submitted_at) if app.submitted_at else None,
        "created_at": json_datetime(app.created_at) if app.created_at else None,
        "dashboard_access": status == "approved",
        "can_approve": status == "pending",
        "can_reject": status == "pending",
        "can_restrict": status == "approved",
        "can_unrestrict": status == "restricted",
    }


def _backfill_host_applications(db: Session) -> None:
    """Seed application rows for organizer accounts that have no history yet."""
    from Models.organizer_accounts import OrganizerAccount
    from Models.host_application import HostApplication
    from APIs.organizers import is_setup_complete, snapshot_host_application
    from sqlalchemy import func

    try:
        accounted = {
            str(row[0]).lower()
            for row in db.query(func.lower(HostApplication.email)).distinct().all()
            if row and row[0]
        }
    except Exception:
        _db_safe_rollback(db)
        return

    rows = db.query(OrganizerAccount).all()
    created = 0
    for acc in rows:
        email = (acc.email or "").lower().strip()
        if not email or email in accounted:
            continue
        st = (acc.status or "").lower().strip()
        if st not in ("submitted", "verified", "rejected", "restricted") and not is_setup_complete(acc):
            continue
        if st == "verified":
            app_status, action = "approved", "approve"
        elif st == "rejected":
            app_status, action = "rejected", "reject"
        elif st == "restricted":
            app_status, action = "restricted", "restrict"
        else:
            app_status, action = "pending", "submit"
        row = snapshot_host_application(
            acc,
            status=app_status,
            action=action,
            review_reason=acc.rejection_reason,
            reviewed_by="system-backfill" if app_status != "pending" else None,
        )
        if acc.submitted_at:
            row.submitted_at = acc.submitted_at
        if acc.verified_at and app_status == "approved":
            row.reviewed_at = acc.verified_at
        db.add(row)
        created += 1
    if created:
        try:
            db.commit()
        except Exception:
            _db_safe_rollback(db)


def _notify_host_review(acc, *, approved: bool = False, restricted: bool = False, unrestricted: bool = False) -> bool:
    email_addr = (acc.contact_email or acc.email or "").strip()
    if not email_addr or "@" not in email_addr:
        return False
    name = (acc.contact_full_name or acc.org_name or "Host").strip()
    if approved or unrestricted:
        subject = (
            "Your JOD Events host restriction was revoked"
            if unrestricted
            else "Your JOD Events host account is approved"
        )
        lead = (
            "Your Host Dashboard restriction has been revoked. You can access the Host Dashboard again."
            if unrestricted
            else "Your host account setup has been verified. You can now open the Host Dashboard and start creating events."
        )
        text_body = (
            f"Hi {name},\n\n"
            f"{lead}\n\n"
            "Sign in at jodevents.com and go to Host Your Event.\n\n"
            "— JOD Events\n"
        )
        html_body = (
            f"<p>Hi {name},</p>"
            f"<p>{lead}</p>"
            "<p>Sign in at <a href=\"https://jodevents.com\">jodevents.com</a> "
            "and go to Host Your Event.</p>"
            "<p>— JOD Events</p>"
        )
    elif restricted:
        reason = (acc.rejection_reason or "").strip() or "Access was restricted by JOD Events Authority."
        subject = "Your JOD Events host dashboard access was restricted"
        text_body = (
            f"Hi {name},\n\n"
            "Your Host Dashboard access has been restricted by JOD Events Authority.\n\n"
            f"Reason: {reason}\n\n"
            "You can raise a Help & Support ticket if you need this reviewed.\n\n"
            "— JOD Events\n"
        )
        html_body = (
            f"<p>Hi {name},</p>"
            "<p>Your Host Dashboard access has been <strong>restricted</strong> by JOD Events Authority.</p>"
            f"<p><strong>Reason:</strong> {reason}</p>"
            "<p>You can raise a Help &amp; Support ticket at "
            "<a href=\"https://jodevents.com/help\">jodevents.com/help</a> if you need this reviewed.</p>"
            "<p>— JOD Events</p>"
        )
    else:
        reason = (acc.rejection_reason or "").strip() or "Please update your details and resubmit."
        subject = "Update needed on your JOD Events host application"
        text_body = (
            f"Hi {name},\n\n"
            "We could not approve your host account yet.\n\n"
            f"Reason: {reason}\n\n"
            "Please sign in, update your account setup, and resubmit for review.\n\n"
            "— JOD Events\n"
        )
        html_body = (
            f"<p>Hi {name},</p>"
            "<p>We could not approve your host account yet.</p>"
            f"<p><strong>Reason:</strong> {reason}</p>"
            "<p>Please sign in, update your account setup, and resubmit for review.</p>"
            "<p>— JOD Events</p>"
        )
    return bool(send_email(email_addr, subject, text_body, html_body=html_body))


@router.get("/hosts")
def admin_list_hosts(
    q: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """List host application history (each resubmit is a new entry)."""
    from Models.host_application import HostApplication

    _backfill_host_applications(db)
    try:
        rows = (
            db.query(HostApplication)
            .order_by(
                HostApplication.submitted_at.desc().nullslast(),
                HostApplication.created_at.desc().nullslast(),
            )
            .limit(500)
            .all()
        )
    except Exception:
        _db_safe_rollback(db)
        rows = []

    items = [_serialize_host_application(row) for row in rows]
    needle = (q or "").strip().lower()
    if needle:
        items = [
            item for item in items
            if needle in str(item.get("email") or "").lower()
            or needle in str(item.get("org_name") or "").lower()
            or needle in str(item.get("contact_full_name") or "").lower()
            or needle in str(item.get("host_id") or "").lower()
            or needle in str(item.get("customer_id") or "").lower()
            or needle in str(item.get("contact_mobile") or "").lower()
            or needle in str(item.get("status") or "").lower()
        ]
    wanted = (status_filter or "").strip().lower()
    if wanted in ("pending", "submitted", "approved", "verified", "rejected", "restricted"):
        if wanted in ("submitted",):
            wanted = "pending"
        if wanted in ("verified",):
            wanted = "approved"
        items = [item for item in items if str(item.get("status") or "").lower() == wanted]
    pending_count = sum(1 for item in items if str(item.get("status") or "").lower() == "pending")
    return {"total": len(items), "pending": pending_count, "hosts": items}


@router.patch("/hosts/{host_key}")
def admin_review_host(
    host_key: str,
    payload: HostReviewRequest,
    db: Session = Depends(get_db),
    current_admin: User = Depends(get_current_admin),
):
    """Approve, reject, or restrict a host application entry."""
    from datetime import datetime
    from Models.organizer_accounts import OrganizerAccount
    from Models.host_application import HostApplication
    from APIs.organizers import is_setup_complete, snapshot_host_application

    action = (payload.action or "").strip().lower()
    if action in ("revoke", "revoke_restriction", "unrestrict"):
        action = "unrestrict"
    if action not in ("approve", "reject", "restrict", "unrestrict", "verified", "rejected"):
        raise HTTPException(status_code=400, detail="action must be approve, reject, restrict, or unrestrict.")
    if action == "verified":
        action = "approve"
    if action == "rejected":
        action = "reject"

    key = str(host_key or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="Application id is required.")

    app = None
    try:
        import uuid as _uuid
        app = db.query(HostApplication).filter(HostApplication.id == _uuid.UUID(key)).first()
    except Exception:
        app = None

    org_acc = None
    if app and app.organizer_account_id:
        org_acc = db.query(OrganizerAccount).filter(OrganizerAccount.id == app.organizer_account_id).first()
    if not org_acc and app and app.email:
        org_acc = db.query(OrganizerAccount).filter(OrganizerAccount.email == app.email.lower()).first()

    # Legacy fallback: key may still be email / host_id / organizer id.
    if not app:
        if "@" in key:
            org_acc = db.query(OrganizerAccount).filter(OrganizerAccount.email == key.lower()).first()
        if not org_acc:
            org_acc = db.query(OrganizerAccount).filter(OrganizerAccount.host_id == key).first()
        if not org_acc:
            try:
                import uuid as _uuid
                org_acc = db.query(OrganizerAccount).filter(OrganizerAccount.id == _uuid.UUID(key)).first()
            except Exception:
                org_acc = None
        if org_acc:
            app = (
                db.query(HostApplication)
                .filter(
                    (HostApplication.organizer_account_id == org_acc.id)
                    | (HostApplication.email == org_acc.email)
                )
                .order_by(HostApplication.submitted_at.desc().nullslast())
                .first()
            )

    if not org_acc:
        raise HTTPException(status_code=404, detail="Host account not found.")

    admin_email = (current_admin.email or "").strip() or "admin"
    now = datetime.utcnow()
    reason = (payload.rejection_reason or "").strip() or None

    if action == "approve":
        if not is_setup_complete(org_acc):
            raise HTTPException(status_code=400, detail="Host has not completed account setup yet.")
        if app and (app.status or "").lower() not in ("pending",):
            raise HTTPException(status_code=400, detail="Only pending applications can be approved.")
        org_acc.status = "verified"
        org_acc.verified_at = now
        org_acc.rejection_reason = None
        if app:
            app.status = "approved"
            app.action = "approve"
            app.review_reason = None
            app.reviewed_by = admin_email
            app.reviewed_at = now
            db.add(app)
        else:
            db.add(snapshot_host_application(org_acc, status="approved", action="approve", reviewed_by=admin_email))
        emailed = _notify_host_review(org_acc, approved=True)
        msg = "Host approved."
    elif action == "reject":
        if not reason:
            raise HTTPException(status_code=400, detail="rejection_reason is required when rejecting.")
        if app and (app.status or "").lower() not in ("pending",):
            raise HTTPException(status_code=400, detail="Only pending applications can be rejected.")
        org_acc.status = "rejected"
        org_acc.rejection_reason = reason
        org_acc.verified_at = None
        if app:
            app.status = "rejected"
            app.action = "reject"
            app.review_reason = reason
            app.reviewed_by = admin_email
            app.reviewed_at = now
            db.add(app)
        else:
            db.add(snapshot_host_application(
                org_acc, status="rejected", action="reject", review_reason=reason, reviewed_by=admin_email
            ))
        emailed = _notify_host_review(org_acc, approved=False)
        msg = "Host rejected."
    elif action == "restrict":
        if not reason:
            raise HTTPException(status_code=400, detail="rejection_reason is required when restricting access.")
        if (org_acc.status or "").lower() != "verified" and not (app and (app.status or "").lower() == "approved"):
            raise HTTPException(status_code=400, detail="Only approved hosts can be restricted.")
        org_acc.status = "restricted"
        org_acc.rejection_reason = reason
        org_acc.verified_at = None
        # Keep the approved history row; add a new restricted entry.
        db.add(snapshot_host_application(
            org_acc, status="restricted", action="restrict", review_reason=reason, reviewed_by=admin_email
        ))
        emailed = _notify_host_review(org_acc, restricted=True)
        msg = "Host access restricted."
    else:  # unrestrict / revoke restriction
        if (org_acc.status or "").lower() != "restricted" and not (app and (app.status or "").lower() == "restricted"):
            raise HTTPException(status_code=400, detail="Only restricted hosts can have restriction revoked.")
        if not is_setup_complete(org_acc):
            raise HTTPException(status_code=400, detail="Host setup is incomplete; cannot restore dashboard access.")
        note = reason or "Restriction revoked after review."
        org_acc.status = "verified"
        org_acc.verified_at = now
        org_acc.rejection_reason = None
        # Keep the restricted history row; add a new accepted entry for the revoke.
        db.add(snapshot_host_application(
            org_acc,
            status="approved",
            action="unrestrict",
            review_reason=note,
            reviewed_by=admin_email,
        ))
        emailed = _notify_host_review(org_acc, unrestricted=True)
        msg = "Host restriction revoked."

    db.add(org_acc)
    db.commit()
    db.refresh(org_acc)

    # Prefer returning the application that was acted on / newest for this host.
    latest = (
        db.query(HostApplication)
        .filter(
            (HostApplication.organizer_account_id == org_acc.id)
            | (HostApplication.email == org_acc.email)
        )
        .order_by(HostApplication.submitted_at.desc().nullslast())
        .first()
    )
    return {
        "status": "success",
        "message": msg + (" Email sent." if emailed else " Email could not be sent (check SMTP)."),
        "email_sent": emailed,
        "host": _serialize_host_application(latest) if latest else None,
    }

