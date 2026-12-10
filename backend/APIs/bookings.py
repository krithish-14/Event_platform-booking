"""
Booking routes — ticket bookings & event host tracking.
"""

import json
import re
from datetime import datetime
from typing import Any, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy.orm import Session, defer, joinedload

from Authentication.dependencies import get_current_user
from Models.base import get_db
from Models.booking import Booking
from Models.event import Event
from Models.user import User

router = APIRouter()


from sqlalchemy import String, cast, func, or_, text

from Models.ticket import Ticket
from Models.form_submissions import FormSubmission


class PendingPaymentResponse(BaseModel):
    event_id: Optional[str] = None
    event_title: Optional[str] = None
    event_venue: Optional[str] = None
    event_start_date: Optional[datetime] = None
    ticket_type: Optional[str] = None
    price: Optional[float] = None
    quantity: int = 1
    image_url: Optional[str] = None
    status: str = "PAYMENT_PENDING"
    order_kind: str = "pending"


class RegistrationStatusResponse(BaseModel):
    state: str
    booking_id: Optional[str] = None
    qr_token: Optional[str] = None
    ticket_id: Optional[str] = None
    ticket_type: Optional[str] = None
    price: Optional[float] = None
    event_title: Optional[str] = None
    venue: Optional[str] = None
    has_ticket: bool = False
    can_buy_again: bool = True


def _event_id_matches(event_id):
    candidates = [event_id, str(event_id)]
    try:
        parsed = UUID(str(event_id))
        candidates.append(parsed)
    except Exception:
        pass
    return candidates


def _event_id_keys(event_id):
    keys = set()
    for c in _event_id_matches(event_id):
        s = str(c or "").strip().lower()
        if not s:
            continue
        keys.add(s)
        keys.add(s.replace("-", ""))
    return keys


def _same_event_id(stored_id, event_id) -> bool:
    stored = str(stored_id or "").strip().lower()
    if not stored:
        return False
    keys = _event_id_keys(event_id)
    return stored in keys or stored.replace("-", "") in keys


def _norm_event_title(value) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()


def _titles_match(left, right) -> bool:
    try:
        from Utils.action360_registration import titles_are_same_event
        return titles_are_same_event(left or "", right or "")
    except Exception:
        a = _norm_event_title(left).replace(" ", "")
        b = _norm_event_title(right).replace(" ", "")
        if not a or not b:
            return False
        return a == b


def _safe_db_rollback(db: Session) -> None:
    try:
        db.rollback()
    except Exception:
        pass


def _as_str(value: Any, default: str = "") -> str:
    if value is None:
        return default
    return str(value)


def _as_optional_str(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _as_float(value: Any, default: float = 0.0) -> float:
    try:
        if value is None:
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _as_optional_float(value: Any) -> Optional[float]:
    try:
        if value is None:
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _lookup_public_event(db: Session, event_id):
    eid = str(event_id or "").strip()
    if not eid:
        return None
    compact = eid.replace("-", "").lower()
    try:
        row = db.query(Event).filter(cast(Event.id, String) == eid).first()
        if row:
            return row
        return db.query(Event).filter(
            func.lower(func.replace(cast(Event.id, String), "-", "")) == compact
        ).first()
    except Exception:
        _safe_db_rollback(db)
        return None


def _pick_linked_host_event(db: Session, matches, event_id):
    """When several hosts link to the same catalog id, keep this event's host."""
    rows = [row for row in (matches or []) if row is not None]
    if not rows:
        return None
    if len(rows) == 1:
        return rows[0]
    try:
        from Utils.action360_registration import is_action360_title
    except Exception:
        is_action360_title = lambda _title: False  # noqa: E731
    public = _lookup_public_event(db, event_id)
    pub_title = getattr(public, "title", "") if public is not None else ""
    titled = [row for row in rows if _titles_match(getattr(row, "event_title", None), pub_title)]
    if titled:
        rows = titled
    if pub_title and is_action360_title(pub_title):
        a360 = [row for row in rows if is_action360_title(getattr(row, "event_title", None) or "")]
        if a360:
            rows = a360
    else:
        others = [row for row in rows if not is_action360_title(getattr(row, "event_title", None) or "")]
        if others:
            rows = others
    rows.sort(key=lambda row: getattr(row, "updated_at", None) or datetime.min, reverse=True)
    return rows[0]


def _lookup_host_event(db: Session, event_id):
    eid = str(event_id or "").strip()
    if not eid:
        return None
    compact = eid.replace("-", "").lower()
    try:
        from Models.event_management import EventManagement
        row = db.query(EventManagement).filter(cast(EventManagement.event_id, String) == eid).first()
        if row:
            return row
        row = db.query(EventManagement).filter(
            func.lower(func.replace(cast(EventManagement.event_id, String), "-", "")) == compact
        ).first()
        if row:
            return row
        # Public Event.id is often stored as linked_event_id on Hosting.
        # Several hosts can share a catalog id — never return another user's row.
        linked = db.query(EventManagement).filter(
            cast(EventManagement.linked_event_id, String) == eid
        ).all()
        if not linked:
            linked = db.query(EventManagement).filter(
                func.lower(func.replace(cast(EventManagement.linked_event_id, String), "-", ""))
                == compact
            ).all()
        return _pick_linked_host_event(db, linked, eid)
    except Exception:
        _safe_db_rollback(db)
        return None


def _related_event_id_keys(db: Session, event_id) -> set:
    keys = _event_id_keys(event_id)
    public_event = _lookup_public_event(db, event_id)
    host_event = _lookup_host_event(db, event_id)
    if public_event is not None:
        keys |= _event_id_keys(public_event.id)
        host_match = _lookup_host_event(db, public_event.id)
        if host_match is not None:
            keys |= _event_id_keys(host_match.event_id)
    if host_event is not None:
        keys |= _event_id_keys(host_event.event_id)
        keys |= _event_id_keys(getattr(host_event, "linked_event_id", None))
        public_match = _lookup_public_event(db, host_event.event_id)
        if public_match is not None:
            keys |= _event_id_keys(public_match.id)
        public_linked = _lookup_public_event(db, getattr(host_event, "linked_event_id", None))
        if public_linked is not None:
            keys |= _event_id_keys(public_linked.id)
    return keys


def _booking_matches_event(db: Session, booking, event_id) -> bool:
    if _same_event_id(getattr(booking, "event_id", None), event_id):
        return True
    related = _related_event_id_keys(db, event_id)
    stored = _event_id_keys(getattr(booking, "event_id", None))
    if stored & related:
        return True
    public_event = _lookup_public_event(db, event_id)
    host_event = _lookup_host_event(db, event_id)
    booking_title = getattr(getattr(booking, "event", None), "title", None)
    if public_event is not None and _titles_match(booking_title, public_event.title):
        return True
    if host_event is not None and _titles_match(booking_title, getattr(host_event, "event_title", None)):
        return True
    return False


def _stored_event_matches(db: Session, stored_id, event_id) -> bool:
    if _same_event_id(stored_id, event_id):
        return True
    return bool(_event_id_keys(stored_id) & _related_event_id_keys(db, event_id))


def _user_identity_keys(user) -> set:
    keys = set()
    if not user:
        return keys
    for val in (getattr(user, "customer_id", None), getattr(user, "id", None)):
        s = str(val or "").strip()
        if s:
            keys.add(s)
            keys.add(s.lower())
    return keys


CANCEL_REQUEST_STATUS = "CANCELLATION_REQUESTED"
CANCELLED_BOOKING_STATUSES = ("CANCELLED", "CANCELED", "REFUNDED")


def _booking_is_cancelled(booking) -> bool:
    return (getattr(booking, "status", None) or "").upper() in CANCELLED_BOOKING_STATUSES


def _booking_cancel_requested(booking) -> bool:
    return (getattr(booking, "status", None) or "").upper() == CANCEL_REQUEST_STATUS


def _booking_ticket_used(booking, db: Optional[Session] = None) -> bool:
    tickets = _booking_tickets(booking, db=db)
    for ticket in tickets:
        status_now = (getattr(ticket, "ticket_status", None) or "").upper()
        if status_now == "USED" or getattr(ticket, "used_at", None):
            return True
    return False


def _mark_form_cancelled_for_booking(db: Session, booking) -> None:
    """Free the attendee to buy again after the host confirms cancellation."""
    email = (getattr(booking, "receiver_email", None) or "").lower().strip()
    customer = getattr(booking, "customer", None)
    if not email and customer is not None:
        email = (getattr(customer, "email", None) or "").lower().strip()
    event_compact = str(getattr(booking, "event_id", None) or "").replace("-", "").lower()
    if not email:
        return
    try:
        rows = (
            db.query(FormSubmission)
            .filter(func.lower(FormSubmission.user_email) == email)
            .all()
        )
    except Exception:
        _safe_db_rollback(db)
        return
    for row in rows:
        stored = str(getattr(row, "event_id", None) or "").replace("-", "").lower()
        if event_compact and stored and stored != event_compact:
            continue
        try:
            db.execute(
                text("UPDATE form_submissions SET status = :st WHERE id = :id"),
                {"st": "cancelled", "id": row.id},
            )
            db.commit()
        except Exception:
            _safe_db_rollback(db)


def finalize_booking_cancellation(db: Session, booking) -> Booking:
    """Host-confirmed cancel: void tickets and let the attendee buy again."""
    setattr(booking, "status", "CANCELLED")
    try:
        db.query(Ticket).filter(Ticket.booking_id == booking.booking_id).update(
            {Ticket.ticket_status: "CANCELLED"}
        )
        db.commit()
    except Exception:
        _safe_db_rollback(db)
        db.query(Ticket).filter(Ticket.booking_id == booking.booking_id).update(
            {Ticket.ticket_status: "CANCELLED"}
        )
        db.commit()
    db.refresh(booking)
    _mark_form_cancelled_for_booking(db, booking)
    return booking


def _active_booking_for_event(db: Session, user, event_id):
    if not user or not event_id:
        return None
    id_keys = _user_identity_keys(user)
    email = (getattr(user, "email", None) or "").lower().strip()
    owner_filters = []
    if id_keys:
        owner_filters.append(Booking.customer_id.in_(list(id_keys)))
    if email:
        owner_filters.append(func.lower(Booking.receiver_email) == email)

    query = db.query(Booking).options(
        joinedload(Booking.event),
        joinedload(Booking.customer),
        joinedload(Booking.tickets),
    )
    if owner_filters:
        query = query.filter(or_(*owner_filters))
    bookings = query.order_by(Booking.booked_at.desc()).all()

    for booking in bookings:
        if _booking_is_cancelled(booking):
            continue
        if not _booking_matches_event(db, booking, event_id):
            continue
        owner = str(booking.customer_id or "").strip()
        recv = (booking.receiver_email or "").lower().strip()
        cust_email = ""
        if getattr(booking, "customer", None):
            cust_email = (booking.customer.email or "").lower().strip()
        if owner in id_keys or owner.lower() in id_keys:
            return booking
        if email and (recv == email or cust_email == email):
            return booking

    if id_keys:
        related = _related_event_id_keys(db, event_id)
        tickets = (
            db.query(Ticket)
            .filter(Ticket.customer_id.in_(list(id_keys)))
            .order_by(Ticket.created_at.desc())
            .all()
        )
        for ticket in tickets:
            if (ticket.ticket_status or "").upper() in ("CANCELLED", "CANCELED"):
                continue
            if not (_same_event_id(ticket.event_id, event_id) or (_event_id_keys(ticket.event_id) & related)):
                continue
            booking = _lookup_booking_row(db, ticket.booking_id)
            if booking and not _booking_is_cancelled(booking):
                return booking
    return None

# ── Schemas ───────────────────────────────────────────────────────────────────
class BookingCreateRequest(BaseModel):
    event_id: str
    ticket_type: Optional[str] = "Standard Access"
    quantity: int = 1
    total_price: Optional[float] = None
    payment_id: Optional[str] = None
    payment_mode: Optional[str] = "UPI / Card"
    seat_number: Optional[str] = None
    receiver_name: Optional[str] = None
    receiver_email: Optional[str] = None
    receiver_phone: Optional[str] = None


class BookingTicketSummary(BaseModel):
    ticket_id: str
    qr_token: str
    ticket_status: Optional[str] = None
    used_at: Optional[datetime] = None
    ticket_index: int = 0
    guest_label: Optional[str] = None
    is_primary: bool = False
    is_active: bool = False


class BookingResponse(BaseModel):
    booking_id: str
    ticket_id: Optional[str] = None
    qr_token: Optional[str] = None
    ticket_status: Optional[str] = "VALID"
    used_at: Optional[datetime] = None
    ticket_index: int = 0
    guest_label: Optional[str] = None
    booking_quantity: Optional[int] = None
    tickets: Optional[List[BookingTicketSummary]] = None
    customer_id: str
    user_name: Optional[str] = None
    user_email: Optional[str] = None
    user_city: Optional[str] = None
    event_id: str
    event_title: Optional[str] = None
    event_venue: Optional[str] = None
    event_start_date: Optional[datetime] = None
    event_is_cancelled: bool = False
    event_is_published: bool = True
    event_updated_at: Optional[datetime] = None
    ticket_type: str
    quantity: int
    total_price: float
    status: str
    payment_id: Optional[str] = None
    payment_mode: Optional[str] = "UPI / Card"
    gst_amount: float = 0.0
    seat_number: Optional[str] = "General Admission"
    receiver_name: Optional[str] = None
    receiver_email: Optional[str] = None
    receiver_phone: Optional[str] = None
    booked_at: datetime
    card_image: Optional[str] = None
    image_url: Optional[str] = None
    agenda: Optional[Any] = None
    event_end_date: Optional[datetime] = None
    event_start_display: Optional[str] = None
    event_end_display: Optional[str] = None
    event_start_time: Optional[str] = None
    event_end_time: Optional[str] = None
    language: Optional[str] = None
    event_format: Optional[str] = None
    has_qr: bool = False

    class Config:
        from_attributes = True


def _booking_event_images(b: Booking, db: Optional[Session] = None):
    """Resolve card + hero images for tickets; prefer card_image from catalog or design."""
    card_image = None
    hero_image = None
    if b.event:
        card_image = _as_optional_str(getattr(b.event, "card_image", None))
        hero_image = _as_optional_str(getattr(b.event, "image_url", None))
    event_id = getattr(b, "event_id", None)
    if not card_image and db is not None and event_id is not None:
        try:
            from Models.event_design import EventDesign
            design = db.query(EventDesign).filter(EventDesign.event_id == event_id).first()
            design_card = _as_optional_str(getattr(design, "card_image", None)) if design is not None else None
            if design_card:
                card_image = design_card
        except Exception:
            pass
    ticket_image = card_image or hero_image
    return ticket_image, card_image, hero_image


def _booking_event_agenda(event_id, db: Optional[Session] = None) -> list:
    if not event_id or db is None:
        return []
    try:
        from Models.event_management import EventManagement
        host = db.query(EventManagement).filter(EventManagement.event_id == event_id).first()
        if not host:
            try:
                host = db.query(EventManagement).filter(EventManagement.event_id == str(event_id)).first()
            except Exception:
                host = None
        raw = getattr(host, "agenda_json", None) if host else None
        if isinstance(raw, str):
            try:
                raw = json.loads(raw)
            except Exception:
                return []
        if not isinstance(raw, list):
            return []
        out = []
        for row in raw:
            if not isinstance(row, dict):
                continue
            title = str(row.get("title") or row.get("session") or row.get("name") or "").strip()
            if not title:
                continue
            out.append({
                "time": str(row.get("time") or row.get("slot") or "").strip(),
                "title": title,
                "speaker": str(row.get("speaker") or row.get("host") or "").strip(),
            })
        return out
    except Exception:
        return []


def _booking_tickets(b: Booking, db: Optional[Session] = None) -> List[Ticket]:
    """Return issued tickets only. Minting happens after payment verify (or admin Resend QR)."""
    tickets = list(getattr(b, "tickets", None) or [])
    if tickets:
        return tickets
    if db is None or not getattr(b, "booking_id", None):
        return []
    try:
        return db.query(Ticket).filter(Ticket.booking_id == b.booking_id).all()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        try:
            compact = str(b.booking_id).replace("-", "").lower()
            return db.query(Ticket).filter(
                func.lower(func.replace(cast(Ticket.booking_id, String), "-", "")) == compact
            ).all()
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass
        return []


def _event_schedule_display(db: Optional[Session], event_id, public_start, public_end):
    """Host Manage date/time is the ticket clock. Catalog UTC is only a fallback."""
    from Utils.datetimes import format_host_event_when, format_utc_naive_as_ist_when

    host = None
    if db is not None and event_id is not None:
        host = _lookup_host_event(db, event_id)
        if host is None:
            try:
                for key in _related_event_id_keys(db, event_id):
                    host = _lookup_host_event(db, key)
                    if host is not None:
                        break
            except Exception:
                _safe_db_rollback(db)
                host = None
    start_time = _as_optional_str(getattr(host, "event_start_time", None)) if host else None
    end_time = _as_optional_str(getattr(host, "event_end_time", None)) if host else None
    start_display = ""
    if host is not None and (getattr(host, "event_start_date", None) or start_time):
        start_display = format_host_event_when(host.event_start_date, start_time)
    if not start_display:
        start_display = format_utc_naive_as_ist_when(public_start)
    end_display = ""
    if host is not None and (getattr(host, "event_end_date", None) or end_time):
        end_src = host.event_end_date or host.event_start_date
        end_display = format_host_event_when(end_src, end_time)
    if not end_display:
        end_display = format_utc_naive_as_ist_when(public_end)
    return start_display or None, end_display or None, start_time, end_time


def _guest_label_for_index(index: int) -> str:
    from Services.ticket_pdf import guest_label_for_index

    return guest_label_for_index(index)


def _payment_family_key(txn: str) -> str:
    text = str(txn or "").strip()
    if not text:
        return ""
    parts = text.rsplit("-", 1)
    if len(parts) == 2 and parts[1].isdigit():
        return parts[0]
    return text


def _related_order_tickets(db: Optional[Session], booking: Booking) -> list:
    """Include youth/pre tickets issued on sibling bookings of the same Razorpay payment."""
    tickets = list(_booking_tickets(booking, db=db) or [])
    if db is None or booking is None:
        return tickets
    try:
        from Models.payment_proof import PaymentProof
    except Exception:
        return tickets
    try:
        proof = (
            db.query(PaymentProof)
            .filter(PaymentProof.booking_id == booking.booking_id)
            .order_by(PaymentProof.id.asc())
            .first()
        )
        if proof is None and getattr(booking, "payment_id", None):
            proof = (
                db.query(PaymentProof)
                .filter(PaymentProof.transaction_id == str(booking.payment_id))
                .order_by(PaymentProof.id.asc())
                .first()
            )
        family = _payment_family_key(getattr(proof, "transaction_id", None) or "")
        if not family:
            return tickets
        related = (
            db.query(PaymentProof)
            .filter(
                or_(
                    PaymentProof.transaction_id == family,
                    PaymentProof.transaction_id.like(family + "-%"),
                )
            )
            .order_by(PaymentProof.id.asc())
            .all()
        )
    except Exception:
        return tickets
    seen = {str(getattr(item, "qr_token", "") or "") for item in tickets}
    for row in related:
        bid = getattr(row, "booking_id", None)
        if not bid:
            continue
        try:
            sib = booking if str(bid) == str(booking.booking_id) else _lookup_booking_row(db, bid)
        except Exception:
            sib = None
        if sib is None:
            continue
        for item in _booking_tickets(sib, db=db) or []:
            token = str(getattr(item, "qr_token", "") or "")
            if token and token not in seen:
                tickets.append(item)
                seen.add(token)
    return tickets


def _serialize_ticket_rows(tickets: list, active_token: str = "") -> list:
    rows = []
    active = (active_token or "").strip()
    for index, ticket in enumerate(tickets or []):
        token = (getattr(ticket, "qr_token", None) or "").strip()
        if not token:
            continue
        rows.append({
            "ticket_id": str(getattr(ticket, "ticket_id", "")),
            "qr_token": token,
            "booking_id": str(getattr(ticket, "booking_id", "") or ""),
            "ticket_status": getattr(ticket, "ticket_status", None),
            "used_at": getattr(ticket, "used_at", None),
            "ticket_index": index,
            "guest_label": None,
            "ticket_type": (getattr(ticket, "ticket_type", None) or "").strip() or None,
            "attendee_name": (getattr(ticket, "attendee_name", None) or "").strip() or None,
            "attendee_email": (getattr(ticket, "attendee_email", None) or "").strip() or None,
            "attendee_phone": (getattr(ticket, "attendee_phone", None) or "").strip() or None,
            "is_primary": index == 0,
            "is_active": bool(active and token == active),
        })
    return rows


def _apply_active_ticket_fields(payload: dict, tickets: list, active_token: str = "") -> dict:
    """When viewing one QR from a multi-ticket booking, expose per-ticket pricing."""
    active = (active_token or "").strip()
    if not active or len(tickets or []) <= 1:
        return payload
    index = 0
    active_ticket = tickets[0]
    for i, ticket in enumerate(tickets):
        if (getattr(ticket, "qr_token", None) or "").strip() == active:
            index = i
            active_ticket = ticket
            break
    booking_qty = max(1, int(payload.get("quantity") or payload.get("booking_quantity") or 1))
    total = float(payload.get("total_price") or 0)
    gst = float(payload.get("gst_amount") or 0)
    divisor = max(len(tickets), booking_qty)
    payload["ticket_id"] = str(getattr(active_ticket, "ticket_id", ""))
    payload["qr_token"] = active
    payload["ticket_status"] = getattr(active_ticket, "ticket_status", None)
    payload["used_at"] = getattr(active_ticket, "used_at", None)
    payload["ticket_index"] = index
    payload["guest_label"] = None
    payload["attendee_name"] = (getattr(active_ticket, "attendee_name", None) or "").strip() or payload.get("receiver_name")
    payload["attendee_email"] = (getattr(active_ticket, "attendee_email", None) or "").strip() or payload.get("receiver_email")
    payload["attendee_phone"] = (getattr(active_ticket, "attendee_phone", None) or "").strip() or payload.get("receiver_phone")
    active_type = (getattr(active_ticket, "ticket_type", None) or "").strip()
    if active_type:
        payload["ticket_type"] = active_type
    if payload.get("attendee_name"):
        payload["receiver_name"] = payload["attendee_name"]
        payload["user_name"] = payload["attendee_name"]
    if payload.get("attendee_email"):
        payload["receiver_email"] = payload["attendee_email"]
        payload["user_email"] = payload["attendee_email"]
    if payload.get("attendee_phone"):
        payload["receiver_phone"] = payload["attendee_phone"]
    payload["quantity"] = 1
    payload["total_price"] = total / divisor if divisor else total
    payload["gst_amount"] = gst / divisor if divisor else gst
    return payload


def _form_submission_row_for_booking(db, booking):
    """Registration submission row linked to this booking, if any."""
    if db is None or booking is None:
        return None
    try:
        from Utils.form_submission_query import (
            fetch_form_submissions,
            form_submission_booking_id,
            form_submission_by_id,
            parse_answers_json,
        )
    except Exception:
        return None

    booking_id = str(getattr(booking, "booking_id", None) or "").strip()
    booking_key = booking_id.replace("-", "").lower()
    event_key = str(getattr(booking, "event_id", None) or "").replace("-", "").lower()
    customer_id = str(getattr(booking, "customer_id", None) or "").strip()
    receiver_email = (getattr(booking, "receiver_email", None) or "").strip().lower()
    customer = getattr(booking, "customer", None)
    customer_email = (getattr(customer, "email", None) or "").strip().lower() if customer else ""

    tickets = list(getattr(booking, "tickets", None) or [])
    if form_submission_by_id is not None:
        for ticket in tickets:
            sid = getattr(ticket, "form_submission_id", None)
            if sid is None:
                continue
            try:
                found = form_submission_by_id(db, int(sid))
            except Exception:
                found = None
            if found is not None:
                return found

    def _row_from_mapping(mapping):
        if not mapping:
            return None
        try:
            data = dict(mapping)
        except Exception:
            data = mapping
        from types import SimpleNamespace
        return SimpleNamespace(
            id=data.get("id"),
            form_id=data.get("form_id"),
            event_id=data.get("event_id"),
            customer_id=data.get("customer_id"),
            user_email=data.get("user_email"),
            answers_json=parse_answers_json(data.get("answers_json")),
            status=data.get("status"),
            booking_id=data.get("booking_id"),
        )

    # Fast path: direct SQL by booking_id (avoids scanning every submission).
    if booking_id:
        sql_variants = (
            """
            SELECT id, CAST(form_id AS TEXT) AS form_id, CAST(event_id AS TEXT) AS event_id,
                   CAST(customer_id AS TEXT) AS customer_id, user_email, status,
                   CAST(booking_id AS TEXT) AS booking_id,
                   CAST(answers_json AS TEXT) AS answers_json
            FROM form_submissions
            WHERE CAST(booking_id AS TEXT) = :bid
               OR REPLACE(LOWER(CAST(booking_id AS TEXT)), '-', '') = :bid_compact
            ORDER BY id DESC
            LIMIT 1
            """,
            """
            SELECT id, user_email, status, CAST(answers_json AS TEXT) AS answers_json
            FROM form_submissions
            WHERE booking_id = :bid
            ORDER BY id DESC
            LIMIT 1
            """,
        )
        for sql in sql_variants:
            try:
                row = db.execute(
                    text(sql),
                    {"bid": booking_id, "bid_compact": booking_key},
                ).mappings().first()
                found = _row_from_mapping(row)
                if found is not None:
                    return found
            except Exception:
                try:
                    db.rollback()
                except Exception:
                    pass

    # Fallback scan: booking_id link, then customer/event, then email/event.
    try:
        rows = fetch_form_submissions(db)
    except Exception:
        rows = []
    if booking_key:
        for candidate in rows:
            stored = form_submission_booking_id(db, getattr(candidate, "id", None)) or ""
            if str(stored).replace("-", "").lower() == booking_key:
                return candidate

    emails = {e for e in (receiver_email, customer_email) if e}
    customer_key = customer_id.replace("-", "").lower() if customer_id else ""
    for candidate in rows:
        stored_event = str(getattr(candidate, "event_id", None) or "").replace("-", "").lower()
        if event_key and stored_event and stored_event != event_key:
            continue
        row_customer = str(getattr(candidate, "customer_id", None) or "").replace("-", "").lower()
        if customer_key and row_customer and row_customer == customer_key:
            return candidate
        row_email = (getattr(candidate, "user_email", None) or "").strip().lower()
        if emails and row_email in emails:
            return candidate
    return None


def _coerce_answer_value(value) -> str:
    """Normalize a registration answer into a single display string."""
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        parts = [_coerce_answer_value(v) for v in value]
        return ", ".join(p for p in parts if p)
    if isinstance(value, dict):
        for key in ("value", "answer", "text", "label", "name"):
            if value.get(key) is not None and str(value.get(key)).strip():
                return _coerce_answer_value(value.get(key))
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "null", "[object object]"}:
        return ""
    return text


def _form_schema_questions_for_event(db, event_id) -> list:
    """Host registration questions for an event (id + title)."""
    if db is None or not event_id:
        return []
    event_key = str(event_id).strip()
    questions = []
    try:
        from Models.event_registration_forms import EventRegistrationForm
        from Models.form_definitions import FormDefinition

        reg = None
        try:
            reg = (
                db.query(EventRegistrationForm)
                .filter(EventRegistrationForm.event_id == event_key)
                .first()
            )
        except Exception:
            reg = None
        raw = None
        if reg is not None:
            raw = getattr(reg, "questions_json", None)
            if not raw:
                form_json = getattr(reg, "form_json", None)
                if isinstance(form_json, dict):
                    raw = form_json.get("questions") or form_json.get("fields")
                elif isinstance(form_json, list):
                    raw = form_json
        if raw is not None:
            try:
                from Utils.form_schema import flatten_questions
                questions.extend([q for q in flatten_questions(raw) if isinstance(q, dict)])
            except Exception:
                if isinstance(raw, list):
                    questions.extend([q for q in raw if isinstance(q, dict)])

        if not questions:
            form_def = None
            try:
                form_def = (
                    db.query(FormDefinition)
                    .filter(FormDefinition.event_id == event_key)
                    .order_by(FormDefinition.id.desc())
                    .first()
                )
            except Exception:
                form_def = None
            schema = getattr(form_def, "schema_json", None) if form_def else None
            if schema is not None:
                try:
                    from Utils.form_schema import flatten_questions
                    questions.extend([q for q in flatten_questions(schema) if isinstance(q, dict)])
                except Exception:
                    if isinstance(schema, list):
                        questions.extend([q for q in schema if isinstance(q, dict)])
    except Exception:
        pass
    try:
        from Models.event import Event
        from Utils.action360_registration import TICKET_QUESTIONS, is_action360_title

        titles = []
        ev = db.query(Event).filter(Event.id == event_key).first()
        if ev is None:
            ev = db.query(Event).filter(cast(Event.id, String) == event_key).first()
        if ev is not None:
            titles.append(getattr(ev, "title", ""))
        try:
            host = _lookup_host_event(db, event_id)
            if host is not None:
                titles.append(getattr(host, "event_title", ""))
        except Exception:
            pass
        if any(is_action360_title(title) for title in titles):
            seen = {str(q.get("id") or "") for q in questions if isinstance(q, dict)}
            for item in TICKET_QUESTIONS:
                qid = str(item.get("id") or "")
                if qid and qid not in seen:
                    questions.append(dict(item))
                    seen.add(qid)
    except Exception:
        pass
    return questions


def _normalize_answer_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").strip().lower())


def _answers_from_linked_payment(db, booking) -> dict:
    """Action 360 (and similar) checkout answers stored on the payment proof."""
    if db is None or booking is None:
        return {}
    try:
        from sqlalchemy import String, cast
        from Models.payment_proof import PaymentProof
        from Utils.form_submission_query import parse_answers_json
    except Exception:
        return {}
    bid = str(getattr(booking, "booking_id", "") or "").strip()
    if not bid:
        return {}
    row = None
    try:
        row = (
            db.query(PaymentProof)
            .filter(cast(PaymentProof.booking_id, String) == bid)
            .order_by(PaymentProof.id.desc())
            .first()
        )
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        row = None
    if row is None:
        return {}
    raw = getattr(row, "answers_json", None)
    try:
        answers = parse_answers_json(raw) if raw else {}
    except Exception:
        answers = raw if isinstance(raw, dict) else {}
    if not isinstance(answers, dict):
        return {}
    out = {}
    for key, value in answers.items():
        text = _coerce_answer_value(value)
        if text:
            out[str(key)] = text
    return out


def _merged_answers_for_ticket_index(db, booking, ticket_index: int = 0) -> dict:
    """Shared once-form answers + that seat's repeat-section answers."""
    payment_answers = _answers_from_linked_payment(db, booking)
    buyer_row = _form_submission_row_for_booking(db, booking)
    if buyer_row is None:
        return payment_answers
    try:
        from Utils.form_submission_query import parse_answers_json, fetch_form_submissions
        buyer_answers = parse_answers_json(getattr(buyer_row, "answers_json", None))
    except Exception:
        buyer_answers = getattr(buyer_row, "answers_json", None) or {}
        fetch_form_submissions = None
    if not isinstance(buyer_answers, dict):
        buyer_answers = {}
    shared = buyer_answers.get("_shared_answers") if isinstance(buyer_answers.get("_shared_answers"), dict) else {}
    group_id = (getattr(buyer_row, "group_id", None) or buyer_answers.get("_group_id") or "").strip()
    attendee_answers = {}
    if group_id and fetch_form_submissions is not None:
        try:
            for row in fetch_form_submissions(db):
                rid = (getattr(row, "group_id", None) or "").strip()
                ans = parse_answers_json(getattr(row, "answers_json", None))
                if not rid:
                    rid = str((ans or {}).get("_group_id") or "").strip()
                if rid != group_id:
                    continue
                try:
                    idx = int(getattr(row, "attendee_index", None) if getattr(row, "attendee_index", None) is not None else (ans or {}).get("_attendee_index") or 0)
                except Exception:
                    idx = 0
                if idx == int(ticket_index or 0):
                    if isinstance((ans or {}).get("_attendee_answers"), dict):
                        attendee_answers = ans["_attendee_answers"]
                    else:
                        attendee_answers = {k: v for k, v in (ans or {}).items() if not str(k).startswith("_")}
                    break
        except Exception:
            attendee_answers = {}
    if not attendee_answers and isinstance(buyer_answers.get("_attendee_answers"), dict):
        attendee_answers = buyer_answers["_attendee_answers"]
    merged = dict(shared or {})
    if attendee_answers:
        merged.update(attendee_answers)
    else:
        # Legacy single submission: use flat answers excluding meta.
        for k, v in buyer_answers.items():
            if str(k).startswith("_"):
                continue
            merged[k] = v
    if payment_answers:
        for key, value in payment_answers.items():
            if key not in merged and value:
                merged[key] = value
    return merged


def _form_answers_for_booking(db, booking, ticket_index: int = 0) -> dict:
    """Flat registration answers for ticket canvas form fields.

    Published forms store answers under question titles. Ticket canvas fields
    look up by form_question_id and form_label — alias both directions.
    Merges shared once-section answers with the selected ticket's attendee answers.
    """
    answers = _merged_answers_for_ticket_index(db, booking, ticket_index=ticket_index)
    if not isinstance(answers, dict):
        return {}

    flat = {}
    for key, value in answers.items():
        text = _coerce_answer_value(value)
        if str(key).startswith("_"):
            if text:
                flat[str(key)] = text
            continue
        if text:
            flat[str(key)] = text
            norm = _normalize_answer_key(key)
            if norm and norm not in flat:
                flat[norm] = text

    # Title <-> id aliases so canvas form_question_id lookups resolve.
    for q in _form_schema_questions_for_event(db, getattr(booking, "event_id", None)):
        qid = str(q.get("id") or "").strip()
        title = str(q.get("title") or q.get("label") or q.get("name") or "").strip()
        smart_name = str(q.get("smart_column_name") or "").strip()
        if not qid and not title and not smart_name:
            continue
        value = ""
        candidates = [
            qid,
            title,
            title.lower() if title else "",
            _normalize_answer_key(title),
            smart_name,
            smart_name.lower() if smart_name else "",
            _normalize_answer_key(smart_name),
        ]
        # Also try titles without parenthetical suffixes: "Club Name (Club ID)" -> "Club Name"
        for raw in (title, smart_name):
            if not raw:
                continue
            no_paren = re.sub(r"\([^)]*\)", " ", raw)
            no_paren = re.sub(r"\s+", " ", no_paren).strip()
            if no_paren and no_paren != raw:
                candidates.extend([no_paren, no_paren.lower(), _normalize_answer_key(no_paren)])
        for key in candidates:
            if not key:
                continue
            hit = _coerce_answer_value(flat.get(key))
            if hit and hit.lower() not in {"sample", "your text", "field", "__other__"}:
                value = hit
                break
        if not value:
            title_norms = {
                _normalize_answer_key(x)
                for x in (title, smart_name)
                if x
            }
            for raw in (title, smart_name):
                if not raw:
                    continue
                no_paren = re.sub(r"\s+", " ", re.sub(r"\([^)]*\)", " ", raw)).strip()
                if no_paren:
                    title_norms.add(_normalize_answer_key(no_paren))
            for existing_key, existing_val in list(flat.items()):
                if str(existing_key).startswith("_"):
                    continue
                existing_norm = _normalize_answer_key(existing_key)
                hit = _coerce_answer_value(existing_val)
                if not hit or hit.lower() in {"sample", "your text", "field", "__other__"}:
                    continue
                if existing_norm in title_norms:
                    value = hit
                    break
                for tn in title_norms:
                    if tn and existing_norm and (
                        (len(tn) >= 5 and existing_norm.startswith(tn))
                        or (len(existing_norm) >= 5 and tn.startswith(existing_norm))
                    ):
                        value = hit
                        break
                if value:
                    break
        if not value:
            continue
        aliases = [
            qid,
            title,
            title.lower() if title else "",
            _normalize_answer_key(title),
            smart_name,
            smart_name.lower() if smart_name else "",
            _normalize_answer_key(smart_name),
        ]
        for raw in (title, smart_name):
            if not raw:
                continue
            no_paren = re.sub(r"\s+", " ", re.sub(r"\([^)]*\)", " ", raw)).strip()
            if no_paren:
                aliases.extend([no_paren, no_paren.lower(), _normalize_answer_key(no_paren)])
        for alias in aliases:
            if alias and not _coerce_answer_value(flat.get(alias)):
                flat[alias] = value
    try:
        from Utils.action360_registration import enrich_ticket_answers

        ticket_name = ""
        tickets = list(getattr(booking, "tickets", None) or [])
        if tickets and 0 <= int(ticket_index or 0) < len(tickets):
            ticket_name = (getattr(tickets[int(ticket_index or 0)], "attendee_name", None) or "").strip()
        issued_type = ""
        if tickets and 0 <= int(ticket_index or 0) < len(tickets):
            issued_type = (getattr(tickets[int(ticket_index or 0)], "ticket_type", None) or "").strip()
        issued_type = issued_type or (getattr(booking, "ticket_type", None) or "")
        flat = enrich_ticket_answers(
            flat,
            name=ticket_name or (getattr(booking, "receiver_name", None) or ""),
            email=getattr(booking, "receiver_email", None) or "",
            phone=getattr(booking, "receiver_phone", None) or "",
            ticket_type=issued_type,
        )
    except Exception:
        pass
    return flat


def _form_attendee_for_booking(db, booking) -> tuple:
    """Name, email, and phone from the host form for this booking.

    Profile full name, username, and login email are never returned.
    """
    if db is None or booking is None:
        return "", "", ""
    try:
        from APIs.admin import _form_guest_identity
    except Exception:
        return "", "", ""

    answers = _form_answers_for_booking(db, booking)
    if not answers:
        return "", "", ""
    name, email, phone = _form_guest_identity(answers, fallback_email="")
    return (name or "").strip(), (email or "").strip(), (phone or "").strip()


def _serialize_booking(b: Booking, db: Optional[Session] = None, *, active_qr_token: str = "") -> dict:
    event_title = b.event.title if b.event else "Event"
    event_venue = (b.event.venue or b.event.location) if b.event else None
    event_start = b.event.start_date if b.event else None
    tickets = _related_order_tickets(db, b) if db is not None else _booking_tickets(b, db=db)
    active_token = (active_qr_token or "").strip()
    active_ticket = None
    active_index = 0
    if active_token:
        for index, ticket in enumerate(tickets):
            if (getattr(ticket, "qr_token", None) or "").strip() == active_token:
                active_ticket = ticket
                active_index = index
                break
    primary_ticket = active_ticket or (tickets[0] if tickets else None)
    form_name, form_email, form_phone = _form_attendee_for_booking(db, b)
    from Services.ticket_pdf import registration_contact
    # Prefer per-ticket stamped identity when viewing a specific seat.
    ticket_name = (getattr(primary_ticket, "attendee_name", None) or "").strip() if primary_ticket else ""
    ticket_email = (getattr(primary_ticket, "attendee_email", None) or "").strip() if primary_ticket else ""
    ticket_phone = (getattr(primary_ticket, "attendee_phone", None) or "").strip() if primary_ticket else ""
    user_name, user_email, user_phone = registration_contact(
        ticket_name or form_name,
        ticket_email or form_email,
        ticket_phone or form_phone,
        b.receiver_name if not ticket_name else ticket_name,
        b.receiver_email if not ticket_email else ticket_email,
        b.receiver_phone if not ticket_phone else ticket_phone,
    )
    user_city = b.customer.city if b.customer else None

    pid = getattr(b, "payment_id", None)
    pmode = getattr(b, "payment_mode", None) or "UPI"
    gst = _as_float(getattr(b, "gst_amount", None))
    seat = getattr(b, "seat_number", None) or ""

    ticket_id = str(primary_ticket.ticket_id) if primary_ticket else None
    qr_token = primary_ticket.qr_token if primary_ticket else None
    ticket_status = primary_ticket.ticket_status if primary_ticket else (b.status or None)
    used_at = primary_ticket.used_at if primary_ticket else None
    guest_label = None
    tickets_payload = _serialize_ticket_rows(tickets, active_token=active_token or (qr_token or ""))
    ticket_image, card_image, hero_image = _booking_event_images(b, db=db)
    start_display, end_display, start_time, end_time = _event_schedule_display(
        db, b.event_id, event_start, b.event.end_date if b.event else None
    )
    ticket_layout = None
    if db is not None and b.event_id is not None:
        try:
            from Services.ticket_pdf import _published_ticket_layout_for_event

            ticket_layout = _published_ticket_layout_for_event(db, b.event_id)
        except Exception:
            ticket_layout = None
    form_answers = {}
    if db is not None:
        try:
            form_answers = _form_answers_for_booking(db, b, ticket_index=active_index) or {}
        except Exception:
            form_answers = {}

    payload = {
        "booking_id": str(b.booking_id),
        "ticket_id": ticket_id,
        "qr_token": qr_token,
        "has_qr": bool(qr_token),
        "ticket_status": ticket_status,
        "used_at": used_at,
        "customer_id": str(b.customer_id),
        "user_name": user_name,
        "user_email": user_email,
        "user_city": user_city,
        "event_id": str(b.event_id),
        "event_title": event_title,
        "event_venue": event_venue,
        "event_start_date": event_start,
        "event_start_display": start_display,
        "event_end_display": end_display,
        "event_start_time": start_time,
        "event_end_time": end_time,
        "event_is_cancelled": bool(getattr(b.event, "is_cancelled", False)) if b.event else False,
        "event_is_published": bool(getattr(b.event, "is_published", True)) if b.event else True,
        "event_updated_at": getattr(b.event, "updated_at", None) if b.event else None,
        "ticket_type": _as_optional_str(getattr(b, "ticket_type", None)) or "Standard Access",
        "quantity": b.quantity,
        "booking_quantity": b.quantity,
        "ticket_index": active_index if primary_ticket else 0,
        "guest_label": guest_label,
        "tickets": tickets_payload,
        "total_price": _as_float(getattr(b, "total_price", None)),
        "status": b.status or "CONFIRMED",
        "payment_id": pid,
        "payment_mode": pmode,
        "gst_amount": gst,
        "seat_number": seat,
        "attendee_name": user_name,
        "receiver_name": user_name,
        "receiver_email": user_email,
        "receiver_phone": user_phone,
        "booked_at": b.booked_at,
        "card_image": card_image or ticket_image,
        "image_url": ticket_image or hero_image,
        "ticket_layout": ticket_layout,
        "form_answers": form_answers,
        "agenda": _booking_event_agenda(b.event_id, db),
        "event_end_date": b.event.end_date if b.event else None,
        "language": getattr(b.event, "language", None) if b.event else None,
        "event_format": getattr(b.event, "event_format", None) if b.event else None,
    }
    if active_token and len(tickets) > 1:
        payload = _apply_active_ticket_fields(payload, tickets, active_token)
    elif len(tickets) > 1 and max(1, int(b.quantity or 1)) > 1:
        payload = _apply_active_ticket_fields(payload, tickets, qr_token or "")
    return payload


# ── Routes ────────────────────────────────────────────────────────────────────
@router.post("", response_model=BookingResponse, status_code=status.HTTP_201_CREATED)
@router.post("/", response_model=BookingResponse, status_code=status.HTTP_201_CREATED, include_in_schema=False)
def create_ticket_booking(
    payload: BookingCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Public self-booking is disabled. Tickets are issued after verified payment (or admin Resend QR)."""
    existing = None
    try:
        existing = _active_booking_for_event(db, current_user, payload.event_id)
    except Exception:
        existing = None
    if existing and _booking_tickets(existing, db=db):
        return _serialize_booking(existing, db=db)
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="Tickets are issued by JOD Events admin after payment verification. Complete the registration form and UPI payment, then wait for Generate QR.",
    )


@router.get("/my-bookings", response_model=List[BookingResponse])
def get_my_bookings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Fetch issued QR tickets for the currently authenticated user."""
    email = (current_user.email or "").lower().strip()
    owner_filters = [Booking.customer_id == current_user.customer_id]
    if email:
        owner_filters.append(func.lower(Booking.receiver_email) == email)
    bookings = (
        db.query(Booking)
        .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
        .filter(or_(*owner_filters))
        .order_by(Booking.booked_at.desc())
        .all()
    )
    issued = []
    seen = set()
    for b in bookings:
        key = str(b.booking_id)
        if key in seen:
            continue
        seen.add(key)
        data = _serialize_booking(b, db=db)
        if data.get("qr_token") or data.get("ticket_id"):
            issued.append(data)
    return issued


@router.get("/my-pending", response_model=List[PendingPaymentResponse])
def get_my_pending_payments(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Form submitted but payment / QR ticket not yet generated."""
    email = (current_user.email or "").lower().strip()
    customer_id = str(current_user.customer_id or "").strip()
    owner_filters = [func.lower(FormSubmission.user_email) == email]
    if customer_id:
        owner_filters.append(FormSubmission.customer_id == customer_id)
    rows = (
        db.query(FormSubmission)
        .filter(or_(*owner_filters))
        .order_by(FormSubmission.submission_time.desc())
        .all()
    )
    seen_events = set()
    pending = []
    for row in rows:
        status_val = (row.status or "").lower()
        if status_val == "paid":
            continue
        if status_val not in ("payment_pending", "completed", "pending", "submitted", ""):
            continue
        event_id = str(row.event_id or "").strip()
        if not event_id:
            continue
        event_key = event_id.lower().replace("-", "")
        if event_key in seen_events:
            continue
        if _active_booking_for_event(db, current_user, event_id):
            continue
        seen_events.add(event_key)
        event_row = _lookup_public_event(db, event_id)
        ticket, price = _ticket_from_answers(row.answers_json)
        ticket_name = _as_optional_str(ticket) or _as_optional_str(getattr(row, "ticket_type", None)) or "General Admission"
        price_val = _as_optional_float(price)
        if price_val is None:
            price_val = _as_optional_float(getattr(row, "ticket_price", None))
        if price_val is None:
            price_val = _as_float(getattr(event_row, "price", None) if event_row is not None else None)
        pending.append(PendingPaymentResponse(
            event_id=event_id,
            event_title=getattr(event_row, "title", None),
            event_venue=getattr(event_row, "venue", None) or getattr(event_row, "location", None),
            event_start_date=getattr(event_row, "start_date", None),
            ticket_type=ticket_name,
            price=price_val,
            quantity=1,
            image_url=getattr(event_row, "image_url", None),
            status="PAYMENT_PENDING",
            order_kind="pending",
        ))
    return pending


def _sql_set_booking_id(db: Session, table: str, id_col: str, row_id, booking_id) -> bool:
    """Set booking_id without GUID VARCHAR binds into a live UUID column."""
    if row_id is None or booking_id is None:
        return False
    if table not in ("form_submissions", "payment_proofs") or id_col not in ("id",):
        return False
    bid = str(booking_id)
    for sql in (
        f"UPDATE {table} SET booking_id = CAST(:bid AS uuid) WHERE {id_col} = :id",
        f"UPDATE {table} SET booking_id = CAST(:bid AS varchar) WHERE {id_col} = :id",
    ):
        try:
            db.execute(text(sql), {"bid": bid, "id": row_id})
            db.commit()
            return True
        except Exception:
            _safe_db_rollback(db)
    return False


def _mark_form_submission_paid(db: Session, event_id, user, booking_id=None, submission_id=None) -> None:
    if not event_id or not user:
        return
    email = (getattr(user, "email", None) or "").lower().strip()
    customer_id = str(getattr(user, "customer_id", None) or "").strip()
    target = None
    if submission_id is not None:
        try:
            target = (
                db.query(FormSubmission)
                .options(defer(FormSubmission.booking_id))  # type: ignore[arg-type]
                .filter(FormSubmission.id == int(submission_id))
                .first()
            )
        except Exception:
            _safe_db_rollback(db)
            target = None
        if target is not None:
            status_val = (target.status or "").strip().lower()
            if status_val in ("cancelled", "canceled", "refunded"):
                target = None
    if target is None:
        owner_filters = []
        if email:
            owner_filters.append(func.lower(FormSubmission.user_email) == email)
        if customer_id:
            owner_filters.append(FormSubmission.customer_id == customer_id)
        if not owner_filters:
            return
        try:
            rows = (
                db.query(FormSubmission)
                .options(defer(FormSubmission.booking_id))  # type: ignore[arg-type]
                .filter(or_(*owner_filters))
                .order_by(FormSubmission.submission_time.desc())
                .all()
            )
        except Exception:
            _safe_db_rollback(db)
            return
        # Mark only the latest unpaid form for this event (supports multi-ticket buys).
        for row in rows:
            if not _stored_event_matches(db, row.event_id, event_id):
                continue
            status_val = (row.status or "").strip().lower()
            if status_val in ("cancelled", "canceled", "refunded", "paid"):
                continue
            target = row
            break
    if target is None:
        return
    params = {"st": "paid", "id": target.id}
    status_sql = "UPDATE form_submissions SET status = :st WHERE id = :id"
    if customer_id:
        status_sql = (
            "UPDATE form_submissions SET status = :st, "
            "customer_id = COALESCE(customer_id, :cid) WHERE id = :id"
        )
        params["cid"] = customer_id
    try:
        db.execute(text(status_sql), params)
        db.commit()
    except Exception:
        _safe_db_rollback(db)
    if booking_id is not None:
        _sql_set_booking_id(db, "form_submissions", "id", target.id, booking_id)


def _ticket_from_answers(answers: Any) -> tuple:
    if not isinstance(answers, dict):
        return "", None
    ticket = (
        answers.get("_ticket_type")
        or answers.get("ticket_type")
        or answers.get("Ticket")
        or answers.get("Ticket Type")
        or ""
    )
    generic = {
        "general admission", "general pass", "general", "ga",
        "standard access", "standard access pass", "standard", "access pass", "ticket",
    }
    ticket_text = str(ticket or "").strip()
    if not ticket_text or ticket_text.lower() in generic:
        for key, val in answers.items():
            label = str(key or "").strip().lower()
            if any(skip in label for skip in ("price", "qty", "quantity", "amount", "passport", "password")):
                continue
            if "ticket" in label or re.search(r"\bpass(es)?\b", label):
                text = str(val or "").strip()
                if text and text.lower() not in generic:
                    ticket_text = text
                    break
    price = answers.get("_ticket_price")
    if price is None:
        price = answers.get("ticket_price")
    try:
        price_val = float(price) if price is not None and str(price).strip() != "" else None
    except (TypeError, ValueError):
        price_val = None
    return ticket_text, price_val


@router.get("/registration-status", response_model=RegistrationStatusResponse)
def get_registration_status(
    event_id: str = Query(..., description="Public event UUID"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return ticket ownership and any open payment-pending registration for this event.

    Attendees may buy again after holding a ticket. `has_ticket` drives View Ticket /
    View Agenda; `state=payment_pending` resumes an unfinished second purchase.
    """
    ticket_booking = _active_booking_for_event(db, current_user, event_id)
    ticket_meta = {
        "booking_id": None,
        "qr_token": None,
        "ticket_id": None,
        "ticket_type": None,
        "price": None,
        "event_title": None,
        "venue": None,
        "has_ticket": False,
    }
    if ticket_booking and _booking_tickets(ticket_booking, db=db):
        event = getattr(ticket_booking, "event", None)
        tickets = _booking_tickets(ticket_booking, db=db)
        qr_token = getattr(tickets[0], "qr_token", None) if tickets else None
        ticket_id = str(getattr(tickets[0], "ticket_id", None) or "") if tickets else None
        ticket_meta = {
            "booking_id": str(ticket_booking.booking_id),
            "qr_token": qr_token,
            "ticket_id": ticket_id or None,
            "ticket_type": _as_optional_str(getattr(ticket_booking, "ticket_type", None)),
            "price": _as_float(getattr(ticket_booking, "total_price", None)),
            "event_title": getattr(event, "title", None),
            "venue": getattr(event, "venue", None) or getattr(event, "location", None),
            "has_ticket": True,
        }

    email = (current_user.email or "").lower().strip()
    customer_id = str(current_user.customer_id or "").strip()
    owner_filters = [func.lower(FormSubmission.user_email) == email]
    if customer_id:
        owner_filters.append(FormSubmission.customer_id == customer_id)
    submissions = (
        db.query(FormSubmission)
        .filter(or_(*owner_filters))
        .order_by(FormSubmission.submission_time.desc())
        .all()
    )
    pending = None
    related = _related_event_id_keys(db, event_id)
    for row in submissions:
        if not (_same_event_id(row.event_id, event_id) or (_event_id_keys(row.event_id) & related)):
            continue
        status_val = (row.status or "").lower()
        if status_val == "paid":
            continue
        if status_val in ("payment_pending", "completed", "pending", "submitted", ""):
            pending = row
            break
    if pending:
        ticket, price = _ticket_from_answers(pending.answers_json)
        ticket_name = _as_optional_str(ticket) or _as_optional_str(getattr(pending, "ticket_type", None))
        price_val = _as_optional_float(price)
        if price_val is None:
            price_val = _as_optional_float(getattr(pending, "ticket_price", None))
        event_row = _lookup_public_event(db, event_id)
        if price_val is None and event_row is not None:
            price_val = _as_optional_float(getattr(event_row, "price", None))
        return RegistrationStatusResponse(
            state="payment_pending",
            booking_id=ticket_meta["booking_id"],
            qr_token=ticket_meta["qr_token"],
            ticket_id=ticket_meta["ticket_id"],
            ticket_type=ticket_name,
            price=price_val,
            event_title=getattr(event_row, "title", None) or ticket_meta["event_title"],
            venue=(getattr(event_row, "venue", None) or getattr(event_row, "location", None) or ticket_meta["venue"]),
            has_ticket=ticket_meta["has_ticket"],
            can_buy_again=True,
        )

    if ticket_meta["has_ticket"]:
        return RegistrationStatusResponse(
            state="ticket",
            booking_id=ticket_meta["booking_id"],
            qr_token=ticket_meta["qr_token"],
            ticket_id=ticket_meta["ticket_id"],
            ticket_type=ticket_meta["ticket_type"],
            price=ticket_meta["price"],
            event_title=ticket_meta["event_title"],
            venue=ticket_meta["venue"],
            has_ticket=True,
            can_buy_again=True,
        )

    return RegistrationStatusResponse(state="new", has_ticket=False, can_buy_again=True)


@router.get("/host/tracking", response_model=List[BookingResponse])
def get_host_tracking_analytics(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Bookings for events owned by the authenticated host — never the global booking list."""
    owned_event_ids = db.query(Event.id).filter(
        or_(
            Event.customer_id == current_user.customer_id,
            Event.organizer_id == current_user.id,
        )
    )
    bookings = (
        db.query(Booking)
        .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
        .filter(Booking.event_id.in_(owned_event_ids))
        .order_by(Booking.booked_at.desc())
        .all()
    )
    return [_serialize_booking(b, db=db) for b in bookings]


def _assert_booking_owner(booking: Booking, current_user: User) -> None:
    if str(booking.customer_id) == str(current_user.customer_id):
        return
    email = (getattr(current_user, "email", None) or "").lower().strip()
    if email and (booking.receiver_email or "").lower().strip() == email:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="You can only access your own bookings.",
    )


def _lookup_booking_row(db: Session, booking_id) -> Optional[Booking]:
    bid = str(booking_id or "").strip()
    if not bid:
        return None
    compact = bid.replace("-", "").lower()
    try:
        row = (
            db.query(Booking)
            .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
            .filter(cast(Booking.booking_id, String) == bid)
            .first()
        )
        if row:
            return row
        return (
            db.query(Booking)
            .options(joinedload(Booking.event), joinedload(Booking.customer), joinedload(Booking.tickets))
            .filter(func.lower(func.replace(cast(Booking.booking_id, String), "-", "")) == compact)
            .first()
        )
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return None


@router.get("/{booking_id}", response_model=BookingResponse)
def get_single_booking(
    booking_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Get details for an individual booking owned by the authenticated user."""
    b = _lookup_booking_row(db, booking_id)
    if not b:
        raise HTTPException(status_code=404, detail="Booking not found.")
    _assert_booking_owner(b, current_user)
    try:
        from APIs.admin import ensure_booking_ticket_seats
        b = ensure_booking_ticket_seats(db, b) or b
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
    return _serialize_booking(b, db=db)


def _ticket_pdf_http_response(
    booking: Booking,
    db: Session,
    qr_token: str = "",
    kind: str = "ticket",
    *,
    combined: bool = False,
    public: bool = False,
):
    from Services.ticket_pdf import (
        _resolve_per_ticket_context,
        build_combined_mticket_pdf_from_booking,
        build_mticket_pdf_from_booking,
        ticket_pdf_filename,
    )

    kind_key = "invoice" if str(kind or "").strip().lower() == "invoice" else "ticket"
    include_qr = kind_key != "invoice"
    if kind_key == "ticket":
        try:
            from APIs.admin import ensure_booking_ticket_seats
            booking = ensure_booking_ticket_seats(db, booking) or booking
        except Exception:
            try:
                db.rollback()
            except Exception:
                pass
    issued = [
        item for item in _booking_tickets(booking, db=db)
        if (getattr(item, "qr_token", None) or "").strip()
    ]
    token = (qr_token or "").strip()
    pdf = b""
    ticket_index = 0
    if public and token:
        try:
            from Services.ticket_pdf_cache import load_ticket_pdf

            pdf = load_ticket_pdf(token)
        except Exception:
            pdf = b""
    use_combined = bool(combined) and kind_key == "ticket" and len(issued) > 1
    if not pdf:
        if use_combined:
            pdf = build_combined_mticket_pdf_from_booking(booking, db=db, include_qr=include_qr)
            ticket_index = -1
        else:
            ctx = _resolve_per_ticket_context(booking, qr_token=qr_token, db=db)
            pdf = build_mticket_pdf_from_booking(
                booking, qr_token=ctx.get("qr_token") or qr_token, db=db, include_qr=include_qr
            )
            ticket_index = int(ctx.get("ticket_index") or 0) if kind_key == "ticket" else 0
        if public and token and pdf:
            try:
                from Services.ticket_pdf_cache import store_ticket_pdf

                store_ticket_pdf(token, pdf)
            except Exception:
                pass
    elif use_combined:
        ticket_index = -1
    if not pdf or not isinstance(pdf, bytes):
        raise HTTPException(status_code=500, detail="Could not generate the ticket PDF.")
    filename = ticket_pdf_filename(booking.booking_id, kind=kind_key, ticket_index=ticket_index)
    disposition = "inline" if public else "attachment"
    cache_control = "public, max-age=3600" if public else "private, no-store"
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'{disposition}; filename="{filename}"',
            "Cache-Control": cache_control,
        },
    )


@router.get("/{booking_id}/pdf")
def download_booking_ticket_pdf(
    booking_id: str,
    kind: str = "ticket",
    token: str = "",
    qr_token: str = "",
    combined: bool = False,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Same rounded M-ticket card PDF that is emailed after Generate QR. Use kind=invoice to omit the QR."""
    booking = _lookup_booking_row(db, booking_id)
    if not booking:
        raise HTTPException(status_code=404, detail="Booking not found.")
    _assert_booking_owner(booking, current_user)
    tickets = _booking_tickets(booking, db=db)
    chosen = (token or qr_token or "").strip()
    if not chosen and tickets:
        chosen = (getattr(tickets[0], "qr_token", None) or "").strip()
    kind_key = "invoice" if str(kind or "").strip().lower() == "invoice" else "ticket"
    want_combined = bool(combined) and kind_key == "ticket"
    if kind_key == "ticket" and not chosen and not want_combined:
        raise HTTPException(status_code=404, detail="QR ticket is not ready yet.")
    if want_combined and not tickets:
        raise HTTPException(status_code=404, detail="QR ticket is not ready yet.")
    return _ticket_pdf_http_response(
        booking,
        db,
        chosen,
        kind=kind_key,
        combined=want_combined,
    )


@router.post("/{booking_id}/cancel", response_model=BookingResponse)
def cancel_booking(
    booking_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Attendee cancellation request. The host must confirm before the ticket is voided."""
    b = _lookup_booking_row(db, booking_id)
    if not b:
        raise HTTPException(status_code=404, detail="Booking not found.")
    _assert_booking_owner(b, current_user)

    if _booking_is_cancelled(b) or _booking_cancel_requested(b):
        return _serialize_booking(b, db=db)

    if _booking_ticket_used(b, db=db):
        raise HTTPException(
            status_code=400,
            detail="This ticket is already checked in and cannot be cancelled.",
        )

    setattr(b, "status", CANCEL_REQUEST_STATUS)
    db.commit()
    db.refresh(b)
    b_full = _lookup_booking_row(db, b.booking_id)
    return _serialize_booking(b_full or b, db=db)


