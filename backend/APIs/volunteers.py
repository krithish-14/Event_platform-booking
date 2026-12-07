"""
Volunteer invitations, event-scoped scanner access, and ticket check-in.
"""

from __future__ import annotations

import hashlib
import os
import secrets
from datetime import datetime
from html import escape as html_escape
from typing import List, Optional
from urllib.parse import urlparse
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import String, cast, func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from Authentication.dependencies import get_current_user, get_current_user_optional
from Models.base import get_db
from Models.event_entry_gates import EventEntryGate
from Models.event_management import EventManagement
from Models.event_volunteer import (
    EventVolunteer,
    VolunteerAuditLog,
    VolunteerCheckin,
    VolunteerInvitation,
    default_invite_expiry,
)
from Models.event_attendance_checkins import EventAttendanceCheckin
from Models.ticket import Ticket
from Models.user import User
from Services.email import send_email
from Services.runtime_env import is_production, public_app_url
from Services import event_sessions as session_svc

from APIs.tickets import (
    CANCELLED_TICKET_STATUSES,
    CHECKABLE_TICKET_STATUSES,
    CHECKED_IN_TICKET_STATUSES,
    _lookup_matching_tickets,
    _lookup_ticket,
    _serialize_ticket_success,
)

router = APIRouter()
compat_router = APIRouter()


# ── Schemas ───────────────────────────────────────────────────────────────────
class InviteVolunteerRequest(BaseModel):
    volunteer_name: str = Field(..., min_length=1, max_length=200)
    email: EmailStr
    role: str = "SCANNER"
    event_id: Optional[str] = None
    gate_id: Optional[str] = None
    # Empty / omitted = the volunteer may scan for every session of the event.
    session_ids: Optional[List[str]] = None


class VerifyTicketRequest(BaseModel):
    token: Optional[str] = None
    qr_token: Optional[str] = None
    event_id: Optional[str] = None
    session_id: Optional[str] = None
    method: Optional[str] = "QR"


# ── Helpers ───────────────────────────────────────────────────────────────────
def _hash_token(raw: str) -> str:
    return hashlib.sha256((raw or "").encode("utf-8")).hexdigest()


def _is_loopback_url(url: str) -> bool:
    try:
        host = (urlparse(url or "").hostname or "").lower()
    except Exception:
        return False
    return host in ("localhost", "127.0.0.1", "0.0.0.0", "::1")


def _trusted_frontend_origins() -> set[str]:
    origins = {"https://jodevents.com", "https://www.jodevents.com"}
    for raw in (os.getenv("ALLOWED_ORIGINS") or "").split(","):
        value = raw.strip().rstrip("/")
        if value and not _is_loopback_url(value):
            origins.add(value)
    configured = (public_app_url() or "").strip().rstrip("/")
    if configured and not _is_loopback_url(configured):
        origins.add(configured)
    return origins


def _origin_from_request(request: Optional[Request]) -> str:
    if request is None:
        return ""
    headers = getattr(request, "headers", {}) or {}
    origin = (headers.get("origin") or "").strip().rstrip("/")
    trusted = _trusted_frontend_origins()
    if origin in trusted:
        return origin
    referer = (headers.get("referer") or "").strip()
    if referer:
        try:
            parsed = urlparse(referer)
            candidate = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")
        except Exception:
            candidate = ""
        if candidate in trusted:
            return candidate
    return ""


def _frontend_base(request: Optional[Request] = None) -> str:
    """Live volunteer links must never point at localhost.

    PUBLIC_APP_URL is preferred when it is a public https origin. If live still
    has a leftover local URL, use the organizer's real site (jodevents.com) or
    the API host instead of emailing 127.0.0.1.
    """
    configured = (public_app_url() or "").strip().rstrip("/")
    request_origin = _origin_from_request(request)
    api_host = ""
    if request is not None:
        api_host = ((getattr(request, "headers", {}) or {}).get("host") or "").split(":")[0].lower()
    live_request = api_host in ("api.jodevents.com", "jodevents.com", "www.jodevents.com") or bool(request_origin)

    if configured and not _is_loopback_url(configured):
        return configured
    if request_origin:
        return request_origin
    if is_production() or live_request:
        return "https://jodevents.com"
    return configured or "http://127.0.0.1:5500"


def _invite_url(request: Optional[Request], raw_token: str) -> str:
    # Query string is required for email clients (many strip URL fragments).
    # The portal JS immediately moves the token into sessionStorage and strips it from the address bar.
    return f"{_frontend_base(request)}/volunteer-portal.html?token={raw_token}"


def _audit(db: Session, **kwargs) -> None:
    db.add(VolunteerAuditLog(**kwargs))


def _owned_event(db: Session, current_user: User, event_id: Optional[str]) -> EventManagement:
    query = db.query(EventManagement).filter(
        (EventManagement.customer_id == current_user.customer_id)
        | (EventManagement.organizer_email == (current_user.email or "").lower().strip())
    )
    event = None
    if event_id:
        try:
            event = query.filter(EventManagement.event_id == UUID(str(event_id))).first()
        except ValueError:
            event = None
    if not event:
        event = query.order_by(EventManagement.created_at.desc()).first()
    if not event:
        raise HTTPException(status_code=404, detail="No event found for this organizer.")
    return event


def _active_assignment(db: Session, current_user: User, event_id: Optional[str] = None) -> EventVolunteer:
    email = (current_user.email or "").lower().strip()
    rows = (
        db.query(EventVolunteer)
        .filter(EventVolunteer.status == "ACTIVE")
        .filter(
            (EventVolunteer.customer_id == current_user.customer_id)
            | (EventVolunteer.invited_email == email)
        )
        .all()
    )
    if not rows:
        raise HTTPException(status_code=403, detail="You do not have volunteer scanner access.")
    if event_id:
        try:
            eid = UUID(str(event_id))
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid event.")
        match = next((row for row in rows if row.event_id == eid), None)
        if not match:
            raise HTTPException(status_code=403, detail="You are not assigned to this event.")
        return match
    if len(rows) == 1:
        return rows[0]
    raise HTTPException(status_code=400, detail="Select an assigned event to continue.")


def _gate_payload(gate: Optional[EventEntryGate]) -> dict:
    if not gate:
        return {"gate_id": None, "gate_name": None, "gate_code": None}
    return {
        "gate_id": str(gate.gate_id),
        "gate_name": gate.gate_name,
        "gate_code": gate.gate_code or "",
    }


def _event_gate(db: Session, event: EventManagement, gate_id: Optional[str]) -> EventEntryGate:
    if not gate_id:
        raise HTTPException(status_code=400, detail="Save an entry gate first, then assign the volunteer to that gate.")
    try:
        gid = UUID(str(gate_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Select a valid entry gate.")
    gate = (
        db.query(EventEntryGate)
        .filter(EventEntryGate.gate_id == gid, EventEntryGate.event_id == event.event_id)
        .first()
    )
    if not gate:
        raise HTTPException(status_code=404, detail="That gate was not found for this event.")
    if (gate.status or "").strip().lower() not in ("active", ""):
        raise HTTPException(status_code=400, detail="Assign the volunteer to an active gate.")
    return gate


def _serialize_volunteer(row: EventVolunteer, checkin_count: int = 0, gate: Optional[EventEntryGate] = None) -> dict:
    gate = gate if gate is not None else getattr(row, "entry_gate", None)
    payload = {
        "id": str(row.id),
        "event_id": str(row.event_id),
        "name": row.volunteer_name,
        "email": row.invited_email,
        "role": row.role or "SCANNER",
        "status": row.status,
        "invited_at": row.invited_at.isoformat() if row.invited_at else None,
        "accepted_at": row.accepted_at.isoformat() if row.accepted_at else None,
        "revoked_at": row.revoked_at.isoformat() if row.revoked_at else None,
        "checkins": checkin_count,
        "session_ids": list(getattr(row, "session_ids", None) or []),
    }
    payload.update(_gate_payload(gate))
    return payload


def _compact_id(value) -> str:
    return str(value or "").replace("-", "").lower().strip()


def _ticket_belongs_to_assignment(db: Session, ticket: Ticket, assignment: EventVolunteer) -> bool:
    """Tickets store the public events.id; volunteers are keyed to event_management.event_id."""
    if not ticket:
        return False
    if _compact_id(ticket.event_id) == _compact_id(assignment.event_id):
        return True
    booking = getattr(ticket, "booking", None)
    if booking is not None and _compact_id(getattr(booking, "event_id", None)) == _compact_id(assignment.event_id):
        return True
    event = db.query(EventManagement).filter(EventManagement.event_id == assignment.event_id).first()
    if not event:
        return False
    try:
        from APIs.host_events_api import _event_public_ids
        for eid in _event_public_ids(db, event):
            if _compact_id(eid) == _compact_id(ticket.event_id):
                return True
            if booking is not None and _compact_id(eid) == _compact_id(getattr(booking, "event_id", None)):
                return True
    except Exception:
        return False


def _mirror_attendance_from_volunteer(
    db: Session,
    assignment: EventVolunteer,
    ticket: Ticket,
    staff_name: str,
    method: str,
    booking_label: str,
) -> None:
    """Copy a volunteer scan into the host Attendance table without failing the check-in."""
    from Utils.form_contact import ticket_holder_name

    email = ""
    if getattr(ticket, "attendee_email", None):
        email = (ticket.attendee_email or "").lower().strip()
    if not email and ticket.booking and ticket.booking.receiver_email:
        email = (ticket.booking.receiver_email or "").lower().strip()
    attendee = ticket_holder_name(ticket)
    note = f"Volunteer scan · {booking_label} · {ticket.ticket_type or 'Ticket'}"
    try:
        with db.begin_nested():
            existing = None
            if email:
                existing = (
                    db.query(EventAttendanceCheckin)
                    .filter(EventAttendanceCheckin.event_id == assignment.event_id)
                    .filter(EventAttendanceCheckin.attendee_email == email)
                    .filter(EventAttendanceCheckin.deleted_at.is_(None))
                    .first()
                )
            if existing:
                existing.status = "checked_in"
                existing.created_by = existing.created_by or staff_name
                existing.updated_at = datetime.utcnow()
                if not existing.notes:
                    existing.notes = note
                return
            db.add(
                EventAttendanceCheckin(
                    id=uuid4(),
                    event_id=assignment.event_id,
                    customer_id=assignment.customer_id or assignment.invited_by_customer_id,
                    created_by=staff_name,
                    attendee_name=attendee,
                    attendee_email=email or None,
                    scan_method=method,
                    status="checked_in",
                    notes=note,
                )
            )
            db.flush()
    except Exception:
        pass


def _booking_ref(ticket: Optional[Ticket]) -> Optional[str]:
    if not ticket or not ticket.booking_id:
        return None
    short = str(ticket.booking_id).replace("-", "")[:8].upper()
    return f"#JOD-{short}"


def _booking_ref_for_ticket_id(db: Session, ticket_id) -> Optional[str]:
    if not ticket_id:
        return None
    ticket = db.query(Ticket).filter(Ticket.ticket_id == ticket_id).first()
    return _booking_ref(ticket)


def _volunteer_ticket_extra(ticket: Optional[Ticket], **fields) -> dict:
    extra = {k: v for k, v in fields.items() if v is not None}
    if ticket:
        extra["ticket_id"] = str(ticket.ticket_id)
        extra["booking_id"] = str(ticket.booking_id)
        ref = _booking_ref(ticket)
        if ref:
            extra["booking_ref"] = ref
    extra.pop("qr_token", None)
    return extra


def _volunteer_verify_result(ticket: Ticket, message: str, staff_name: str, today_checkins: int) -> dict:
    result = _serialize_ticket_success(ticket, message=message)
    result.pop("qr_token", None)
    result.pop("customer_email", None)
    result["booking_ref"] = _booking_ref(ticket)
    result["verified_by"] = staff_name
    result["today_checkins"] = today_checkins
    return result


def _resolve_invite_bundle(db: Session, raw_token: str):
    invite = db.query(VolunteerInvitation).filter(VolunteerInvitation.token_hash == _hash_token(raw_token)).first()
    if not invite:
        raise HTTPException(status_code=404, detail="This invitation is invalid.")
    volunteer = (
        db.query(EventVolunteer)
        .options(joinedload(EventVolunteer.entry_gate))
        .filter(EventVolunteer.id == invite.volunteer_id)
        .first()
    )
    if not volunteer:
        raise HTTPException(status_code=404, detail="Invitation is no longer valid.")
    event = db.query(EventManagement).filter(EventManagement.event_id == invite.event_id).first()
    return invite, volunteer, event


def _assert_invite_usable(db: Session, invite: VolunteerInvitation, volunteer: EventVolunteer) -> None:
    if volunteer.status == "REVOKED" or invite.status in ("REVOKED", "REPLACED"):
        raise HTTPException(status_code=410, detail="This volunteer access has been revoked.")
    if invite.is_expired():
        invite.status = "EXPIRED"
        if volunteer.status == "PENDING":
            volunteer.status = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="This invitation has expired.")


def _invite_needs_accept(invite: VolunteerInvitation, volunteer: EventVolunteer) -> bool:
    return volunteer.status == "PENDING" or invite.status == "PENDING"


def _volunteer_with_gate(db: Session, volunteer: EventVolunteer) -> EventVolunteer:
    loaded = (
        db.query(EventVolunteer)
        .options(joinedload(EventVolunteer.entry_gate))
        .filter(EventVolunteer.id == volunteer.id)
        .first()
    )
    return loaded or volunteer


def _ensure_portal_access(
    db: Session,
    invite: VolunteerInvitation,
    volunteer: EventVolunteer,
    actor_customer_id: Optional[str] = None,
) -> EventVolunteer:
    _assert_invite_usable(db, invite, volunteer)
    if _invite_needs_accept(invite, volunteer):
        now = datetime.utcnow()
        volunteer.status = "ACTIVE"
        volunteer.accepted_at = now
        volunteer.updated_at = now
        invite.status = "ACCEPTED"
        invite.accepted_at = now
        if actor_customer_id and not volunteer.customer_id:
            volunteer.customer_id = actor_customer_id
        _audit(
            db,
            event_id=volunteer.event_id,
            volunteer_id=volunteer.id,
            actor_customer_id=actor_customer_id or volunteer.customer_id,
            action="invitation_accepted",
            detail=volunteer.invited_email,
        )
        db.commit()
        db.refresh(volunteer)
    if volunteer.status != "ACTIVE":
        raise HTTPException(status_code=403, detail="Volunteer access is not active.")
    return volunteer


def _activity_booking_ref(db: Session, ticket_code: Optional[str], ticket_id=None) -> Optional[str]:
    code = (ticket_code or "").strip()
    if code.startswith("#JOD-"):
        return code
    if ticket_id:
        ref = _booking_ref_for_ticket_id(db, ticket_id)
        if ref:
            return ref
    if code and not code.upper().startswith("JOD-TKT"):
        return code
    return None


def _assignment_recent(db: Session, volunteer_id) -> list:
    recent_checkins = (
        db.query(VolunteerCheckin)
        .filter(VolunteerCheckin.volunteer_id == volunteer_id)
        .order_by(VolunteerCheckin.created_at.desc())
        .limit(12)
        .all()
    )
    recent_audits = (
        db.query(VolunteerAuditLog)
        .filter(
            VolunteerAuditLog.volunteer_id == volunteer_id,
            VolunteerAuditLog.action.in_(("ticket_checked_in", "failed_verification")),
        )
        .order_by(VolunteerAuditLog.created_at.desc())
        .limit(12)
        .all()
    )
    merged = []
    seen = set()
    for audit in recent_audits:
        detail = (audit.detail or "")
        status_code = "failed"
        if audit.action == "ticket_checked_in":
            status_code = "checked_in"
        elif "ALREADY_USED" in detail:
            status_code = "already_checked_in"
        elif "WRONG_EVENT" in detail:
            status_code = "wrong_event"
        elif "CANCELLED" in detail:
            status_code = "cancelled"
        ticket_code = detail.split(":")[-1].strip() if ":" in detail and audit.action != "ticket_checked_in" else detail
        if audit.action == "ticket_checked_in":
            ticket_code = detail
        booking_ref = _activity_booking_ref(db, ticket_code, audit.ticket_id)
        key = f"{status_code}:{booking_ref or ticket_code}:{_iso(audit.created_at)}"
        if key in seen:
            continue
        seen.add(key)
        merged.append({
            "booking_ref": booking_ref,
            "status": status_code,
            "checked_in_at": _iso(audit.created_at),
            "sort": audit.created_at.timestamp() if audit.created_at else 0,
        })
    for checkin in recent_checkins:
        booking_ref = _activity_booking_ref(db, checkin.ticket_code, checkin.ticket_id)
        key = f"checked_in:{booking_ref or checkin.ticket_code}:{_iso(checkin.created_at)}"
        if key in seen:
            continue
        seen.add(key)
        merged.append({
            "attendee_name": checkin.attendee_name,
            "booking_ref": booking_ref,
            "status": checkin.status or "checked_in",
            "checked_in_at": _iso(checkin.created_at),
            "sort": checkin.created_at.timestamp() if checkin.created_at else 0,
        })
    merged.sort(key=lambda row: row.get("sort") or 0, reverse=True)
    for row in merged:
        row.pop("sort", None)
    return merged[:12]


def _portal_payload(db: Session, volunteer: EventVolunteer, event: Optional[EventManagement]) -> dict:
    today_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    today_count = (
        db.query(VolunteerCheckin)
        .filter(VolunteerCheckin.volunteer_id == volunteer.id, VolunteerCheckin.created_at >= today_start)
        .count()
    )
    return {
        "volunteer_name": volunteer.volunteer_name,
        "event_id": str(volunteer.event_id),
        "event_title": event.event_title if event else "Event",
        "venue": event.venue if event else None,
        "role": _role_label(volunteer.role),
        "gate_id": str(volunteer.gate_id) if volunteer.gate_id else None,
        "gate_name": volunteer.entry_gate.gate_name if volunteer.entry_gate else None,
        "today_checkins": today_count,
        "recent": _assignment_recent(db, volunteer.id),
        "status": volunteer.status,
        "organizer_name": event.organizer_name if event else None,
        "sessions": _volunteer_sessions(db, volunteer, event),
    }


def _volunteer_sessions(db: Session, volunteer: EventVolunteer, event: Optional[EventManagement]) -> list:
    """Sessions this volunteer may scan for, with counts only (no attendee details)."""
    if not event:
        return []
    try:
        allowed = session_svc.volunteer_allowed_session_ids(volunteer)
        sessions = [
            s for s in session_svc.bookable_sessions(db, event.event_id)
            if allowed is None or session_svc._compact(s.session_id) in allowed
        ]
        if not sessions:
            return []
        cards = session_svc.sessions_overview(db, event, sessions)["sessions"]
        keep = (
            "session_id", "session_name", "session_date", "time_label", "venue_name", "status",
            "eligible_count", "checked_in_count", "pending_count", "checkin_window",
        )
        return [{k: card.get(k) for k in keep} for card in cards]
    except Exception:
        db.rollback()
        return []


def _clean_session_scope(db: Session, event: EventManagement, session_ids: Optional[List[str]]) -> Optional[list]:
    wanted = [str(s).strip() for s in (session_ids or []) if str(s or "").strip()]
    if not wanted:
        return None
    sessions = {session_svc._compact(s.session_id): s for s in session_svc.event_sessions(db, event.event_id)}
    clean = []
    for sid in wanted:
        match = sessions.get(session_svc._compact(sid))
        if not match:
            raise HTTPException(status_code=404, detail="One of the selected sessions does not belong to this event.")
        if str(match.session_id) not in clean:
            clean.append(str(match.session_id))
    return clean


def _volunteer_checkin_for_ticket(db: Session, ticket_id) -> Optional[VolunteerCheckin]:
    """Find a prior check-in for this ticket, including CHAR vs UUID id storage on live."""
    if not ticket_id:
        return None
    try:
        from APIs.host_events_api import _id_text_match_clauses
        clauses = _id_text_match_clauses(VolunteerCheckin.ticket_id, ticket_id)
    except Exception:
        clauses = [VolunteerCheckin.ticket_id == ticket_id]
    if not clauses:
        return None
    try:
        return db.query(VolunteerCheckin).options(joinedload(VolunteerCheckin.volunteer)).filter(or_(*clauses)).first()
    except Exception:
        db.rollback()
        try:
            return db.query(VolunteerCheckin).options(joinedload(VolunteerCheckin.volunteer)).filter(VolunteerCheckin.ticket_id == ticket_id).first()
        except Exception:
            db.rollback()
            return None


def _ticket_is_checked_in(db: Session, ticket: Optional[Ticket]) -> tuple[bool, Optional[VolunteerCheckin]]:
    if not ticket:
        return False, None
    existing = _volunteer_checkin_for_ticket(db, ticket.ticket_id)
    if existing:
        return True, existing
    if (ticket.ticket_status or "").upper() in CHECKED_IN_TICKET_STATUSES:
        return True, None
    return False, None


def _duplicate_body(ticket: Optional[Ticket], existing: Optional[VolunteerCheckin] = None) -> dict:
    scanned_by = None
    used_at = None
    if ticket:
        scanned_by = ticket.scanned_by
        used_at = ticket.used_at
    if existing:
        scanned_by = scanned_by or (
            existing.volunteer.volunteer_name if existing.volunteer else None
        )
        used_at = used_at or existing.created_at
    return _volunteer_ticket_extra(
        ticket,
        customer_name=(ticket.booking.receiver_name if ticket and ticket.booking else None),
        ticket_type=ticket.ticket_type if ticket else None,
        used_at=_iso(used_at),
        scanned_by=scanned_by,
        already_checked_in=True,
        duplicate=True,
    )


def _volunteer_today_count(db: Session, volunteer_id) -> int:
    start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    legacy = (
        db.query(VolunteerCheckin)
        .filter(VolunteerCheckin.volunteer_id == volunteer_id, VolunteerCheckin.created_at >= start)
        .count()
    )
    try:
        from Models.event_session import EventSessionCheckin
        by_session = (
            db.query(EventSessionCheckin)
            .filter(EventSessionCheckin.volunteer_id == volunteer_id, EventSessionCheckin.checkin_time >= start)
            .count()
        )
    except Exception:
        db.rollback()
        by_session = 0
    return legacy + by_session


def _verify_for_session(
    db: Session,
    assignment: EventVolunteer,
    tickets: list,
    method: str,
    staff_name: str,
    actor_customer_id: Optional[str],
    session_id: Optional[str],
) -> Optional[dict]:
    """Session-aware check-in. None means the event has no sessions and the legacy flow applies."""
    event = db.query(EventManagement).filter(EventManagement.event_id == assignment.event_id).first()
    if not event:
        return None
    session, error = session_svc.resolve_scan_session(
        db, event, session_id, ticket=tickets[0] if tickets else None
    )
    if error is None and session is None:
        return None
    if error is None:
        result = session_svc.perform_session_checkin(
            db, event, session, tickets, checked_in_by=staff_name, method=method, volunteer=assignment
        )
    else:
        result = error
    ticket_id = None
    if result.get("attendee_id"):
        try:
            ticket_id = UUID(str(result["attendee_id"]))
        except ValueError:
            ticket_id = None
    _audit(
        db,
        event_id=assignment.event_id,
        volunteer_id=assignment.id,
        actor_customer_id=actor_customer_id,
        ticket_id=ticket_id,
        action="ticket_checked_in" if result.get("success") else "failed_verification",
        method=method,
        detail=(
            f"{result.get('attendee_ref') or ''} · {result.get('session_name') or ''}"
            if result.get("success")
            else f"{result.get('error_code')}: {result.get('message')}"
        )[:500],
    )
    db.commit()
    result["today_checkins"] = _volunteer_today_count(db, assignment.id)
    result["verified_by"] = staff_name
    result["method"] = method
    result.setdefault("booking_ref", result.get("attendee_ref"))
    if result.get("error_code") == "ALREADY_CHECKED_IN":
        result["status"] = "ALREADY_USED"
    elif result.get("error_code") in ("TICKET_CANCELLED",):
        result["status"] = "CANCELLED"
    elif result.get("error_code") == "WRONG_EVENT":
        result["status"] = "WRONG_EVENT"
    return result


def _verify_linked_ticket(
    db: Session,
    assignment: EventVolunteer,
    tickets: list,
    method: str,
    staff_name: str,
    actor_customer_id: Optional[str],
    session_id: Optional[str],
) -> Optional[dict]:
    """Tickets of a private event linked (and approved) to this event. None when not linked."""
    from Services import event_links as link_svc

    event = db.query(EventManagement).filter(EventManagement.event_id == assignment.event_id).first()
    if not event:
        return None
    ticket, source = None, None
    for row in tickets:
        source = link_svc.source_for_ticket(db, event, row)
        if source is not None:
            ticket = row
            break
    if ticket is None:
        return None

    session, error = session_svc.resolve_scan_session(
        db, event, session_id, ticket=tickets[0] if tickets else None
    )
    if error is None and session is not None:
        allowed = session_svc.volunteer_allowed_session_ids(assignment)
        if allowed is not None and session_svc._compact(session.session_id) not in allowed:
            error = session_svc._fail("SESSION_NOT_AUTHORIZED", "You are not assigned to check in attendees for this session.")
    result = error if error is not None else link_svc.perform_link_checkin(
        db, event, source, ticket, checked_in_by=staff_name, method=method, session=session,
    )
    _audit(
        db,
        event_id=assignment.event_id,
        volunteer_id=assignment.id,
        actor_customer_id=actor_customer_id,
        ticket_id=ticket.ticket_id,
        action="ticket_checked_in" if result.get("success") else "failed_verification",
        method=method,
        detail=(
            f"Linked event · {source.event_title or ''}"
            if result.get("success")
            else f"{result.get('error_code')}: {result.get('message')}"
        )[:500],
    )
    db.commit()
    result["today_checkins"] = _volunteer_today_count(db, assignment.id)
    result["verified_by"] = staff_name
    result["method"] = method
    result.update(_volunteer_ticket_extra(ticket))
    code = result.get("error_code")
    if code == "ALREADY_CHECKED_IN":
        result["status"] = "ALREADY_USED"
        result["check_in_type"] = "duplicate"
    elif code == "TICKET_CANCELLED":
        result["status"] = "CANCELLED"
    elif result.get("success"):
        result["status"] = "VALID"
    return result


def _verify_ticket_for_assignment(
    db: Session,
    assignment: EventVolunteer,
    token_str: str,
    method: str,
    staff_name: str,
    actor_customer_id: Optional[str] = None,
    session_id: Optional[str] = None,
):
    matched = _lookup_matching_tickets(db, token_str, None)

    def fail(code: str, message: str, extra: Optional[dict] = None, ticket: Optional[Ticket] = None):
        _audit(
            db,
            event_id=assignment.event_id,
            volunteer_id=assignment.id,
            actor_customer_id=actor_customer_id,
            ticket_id=ticket.ticket_id if ticket else None,
            action="failed_verification",
            method=method,
            detail=f"{code}: {message}",
        )
        db.commit()
        body = {"valid": False, "status": code, "message": message, "duplicate": code == "ALREADY_USED"}
        if extra:
            body.update(extra)
        return body

    if not matched:
        return fail("INVALID", "This ticket could not be verified.")

    scoped = [row for row in matched if _ticket_belongs_to_assignment(db, row, assignment)]
    if not scoped:
        linked = _verify_linked_ticket(db, assignment, matched, method, staff_name, actor_customer_id, session_id)
        if linked is not None:
            return linked
        return fail("WRONG_EVENT", "This ticket belongs to another event.", ticket=matched[0])

    session_result = _verify_for_session(db, assignment, scoped, method, staff_name, actor_customer_id, session_id)
    if session_result is not None:
        return session_result

    already = None
    already_checkin = None
    for row in scoped:
        is_used, existing = _ticket_is_checked_in(db, row)
        if is_used:
            already = row
            already_checkin = existing
            break
    if already:
        body = fail(
            "ALREADY_USED",
            f"Duplicate check-in — ticket {already.ticket_id} was already checked in.",
            _duplicate_body(already, already_checkin),
            ticket=already,
        )
        body["check_in_type"] = "duplicate"
        return body

    ticket = next(
        (
            row
            for row in scoped
            if (row.ticket_status or "").upper() in CHECKABLE_TICKET_STATUSES
            or not (row.ticket_status or "").strip()
        ),
        scoped[0],
    )

    booking_status = ((ticket.booking.status if ticket.booking else "") or "").upper()
    ticket_status = (ticket.ticket_status or "").upper()
    if booking_status in CANCELLED_TICKET_STATUSES or ticket_status in CANCELLED_TICKET_STATUSES:
        return fail("CANCELLED", "This ticket has been cancelled or refunded.", ticket=ticket)

    now_utc = datetime.utcnow()
    checkable = tuple(status for status in CHECKABLE_TICKET_STATUSES if status)
    status_u = func.upper(func.coalesce(Ticket.ticket_status, ""))
    rows_updated = (
        db.query(Ticket)
        .filter(Ticket.ticket_id == ticket.ticket_id)
        .filter(or_(status_u.in_(checkable), Ticket.ticket_status.is_(None), Ticket.ticket_status == ""))
        .update(
            {
                Ticket.ticket_status: "USED",
                Ticket.used_at: now_utc,
                Ticket.scanned_by: staff_name,
            },
            synchronize_session=False,
        )
    )
    if rows_updated != 1:
        db.rollback()
        ticket = _lookup_ticket(db, token_str, None)
        is_used, existing = _ticket_is_checked_in(db, ticket)
        if is_used or ticket:
            return fail(
                "ALREADY_USED",
                "Duplicate — this ticket was already checked in.",
                _duplicate_body(ticket, existing),
                ticket=ticket,
            )
        return fail("INVALID", "This ticket could not be verified.")

    from Utils.form_contact import ticket_holder_name

    attendee = ticket_holder_name(ticket)
    booking_label = _booking_ref(ticket) or attendee
    checkin = VolunteerCheckin(
        ticket_id=ticket.ticket_id,
        event_id=assignment.event_id,
        volunteer_id=assignment.id,
        volunteer_customer_id=actor_customer_id,
        attendee_name=attendee,
        ticket_code=booking_label,
        method=method,
        status="checked_in",
        created_at=now_utc,
    )
    db.add(checkin)
    try:
        with db.begin_nested():
            db.flush()
    except IntegrityError:
        db.rollback()
        ticket = _lookup_ticket(db, token_str, None)
        _existing = _volunteer_checkin_for_ticket(db, ticket.ticket_id if ticket else None)
        return fail(
            "ALREADY_USED",
            "Duplicate — this ticket was already checked in.",
            _duplicate_body(ticket, _existing),
            ticket=ticket,
        )
    except Exception:
        pass

    _mirror_attendance_from_volunteer(db, assignment, ticket, staff_name, method, booking_label)
    _audit(
        db,
        event_id=assignment.event_id,
        volunteer_id=assignment.id,
        actor_customer_id=actor_customer_id,
        ticket_id=ticket.ticket_id,
        action="ticket_checked_in",
        method=method,
        detail=booking_label,
    )
    db.commit()

    ticket = (
        db.query(Ticket)
        .options(joinedload(Ticket.booking), joinedload(Ticket.event), joinedload(Ticket.customer))
        .filter(Ticket.ticket_id == ticket.ticket_id)
        .first()
    )
    today_count = (
        db.query(VolunteerCheckin)
        .filter(
            VolunteerCheckin.volunteer_id == assignment.id,
            VolunteerCheckin.created_at >= datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0),
        )
        .count()
    )
    result = _volunteer_verify_result(
        ticket,
        f"New check-in — ticket {ticket.ticket_id} checked in successfully.",
        staff_name,
        today_count,
    )
    result["method"] = method
    result["check_in_type"] = "new"
    return result


def _create_invitation(db: Session, volunteer: EventVolunteer) -> tuple[VolunteerInvitation, str]:
    (
        db.query(VolunteerInvitation)
        .filter(VolunteerInvitation.volunteer_id == volunteer.id)
        .filter(VolunteerInvitation.status == "PENDING")
        .update({VolunteerInvitation.status: "REPLACED"}, synchronize_session=False)
    )
    raw = secrets.token_urlsafe(32)
    invite = VolunteerInvitation(
        volunteer_id=volunteer.id,
        event_id=volunteer.event_id,
        invited_email=volunteer.invited_email,
        token_hash=_hash_token(raw),
        status="PENDING",
        expires_at=default_invite_expiry(),
    )
    db.add(invite)
    return invite, raw


def _send_invite_email(event: EventManagement, volunteer: EventVolunteer, invite: VolunteerInvitation, url: str, gate: Optional[EventEntryGate] = None) -> bool:
    expires = invite.expires_at.strftime("%d %b %Y, %I:%M %p UTC") if invite.expires_at else "soon"
    organizer = event.organizer_name or event.organizer_email or "the organizer"
    gate_name = (gate.gate_name if gate else None) or "Assigned gate"
    title = event.event_title or "JOD Events"
    subject = f"You're invited to help check in guests at {title}"
    safe_title = html_escape(title)
    safe_organizer = html_escape(str(organizer))
    safe_gate = html_escape(str(gate_name))
    safe_url = html_escape(url, quote=True)
    text = (
        f"You're invited to help manage event check-ins.\n\n"
        f"Event: {title}\n"
        f"Organizer: {organizer}\n"
        f"Role: Scanner Volunteer\n"
        f"Assigned Gate: {gate_name}\n\n"
        f"Accept Volunteer Invitation:\n{url}\n\n"
        f"This invitation expires on {expires}.\n"
        f"Open this link on your phone — it works on jodevents.com, not on localhost.\n"
    )
    html = f"""
    <div style="font-family:Arial,sans-serif;max-width:520px;line-height:1.5;color:#0f172a">
      <h2 style="margin:0 0 12px">You're invited to help manage event check-ins.</h2>
      <p><strong>Event:</strong> {safe_title}<br/>
      <strong>Organizer:</strong> {safe_organizer}<br/>
      <strong>Role:</strong> Scanner Volunteer<br/>
      <strong>Assigned Gate:</strong> {safe_gate}</p>
      <p>You have been invited to verify attendee tickets during event day.</p>
      <p><a href="{safe_url}" style="display:inline-block;background:#2563eb;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:700">Accept Volunteer Invitation</a></p>
      <p style="color:#64748b;font-size:13px">This invitation expires on {html_escape(expires)}.</p>
    </div>
    """
    try:
        return bool(send_email(volunteer.invited_email, subject, text, html))
    except Exception:
        return False


def _role_label(role: str) -> str:
    return "Scanner Volunteer" if (role or "SCANNER").upper() == "SCANNER" else (role or "Volunteer").title()


def _iso(value) -> Optional[str]:
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


# ── Host: invite / list / resend / revoke ─────────────────────────────────────
@router.post("", status_code=status.HTTP_201_CREATED)
def invite_volunteer(
    payload: InviteVolunteerRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    event = _owned_event(db, current_user, payload.event_id)
    gate = _event_gate(db, event, payload.gate_id)
    session_scope = _clean_session_scope(db, event, payload.session_ids)
    email = payload.email.lower().strip()
    name = payload.volunteer_name.strip()
    role = (payload.role or "SCANNER").strip().upper() or "SCANNER"
    if role != "SCANNER":
        role = "SCANNER"

    existing = (
        db.query(EventVolunteer)
        .filter(EventVolunteer.event_id == event.event_id)
        .filter(EventVolunteer.invited_email == email)
        .order_by(EventVolunteer.created_at.desc())
        .first()
    )
    if existing and existing.status == "ACTIVE":
        raise HTTPException(status_code=409, detail="This volunteer is already assigned to this event.")
    if existing and existing.status == "PENDING":
        raise HTTPException(status_code=409, detail="An invitation is already pending for this email. Resend it instead.")

    if existing and existing.status in ("REVOKED", "EXPIRED"):
        volunteer = existing
        volunteer.volunteer_name = name
        volunteer.role = role
        volunteer.gate_id = gate.gate_id
        volunteer.session_ids = session_scope
        volunteer.status = "PENDING"
        volunteer.revoked_at = None
        volunteer.accepted_at = None
        volunteer.customer_id = None
        volunteer.invited_by_customer_id = current_user.customer_id
        volunteer.invited_at = datetime.utcnow()
        volunteer.updated_at = datetime.utcnow()
    else:
        volunteer = EventVolunteer(
            event_id=event.event_id,
            invited_email=email,
            volunteer_name=name,
            gate_id=gate.gate_id,
            session_ids=session_scope,
            role=role,
            status="PENDING",
            invited_by_customer_id=current_user.customer_id,
            invited_at=datetime.utcnow(),
        )
        db.add(volunteer)
        db.flush()

    invite, raw = _create_invitation(db, volunteer)
    url = _invite_url(request, raw)
    _audit(
        db,
        event_id=event.event_id,
        volunteer_id=volunteer.id,
        actor_customer_id=current_user.customer_id,
        action="volunteer_invited",
        detail=f"Invited {email} as {role} at {gate.gate_name}",
    )
    db.commit()
    db.refresh(volunteer)
    db.refresh(invite)
    email_sent = _send_invite_email(event, volunteer, invite, url, gate)
    return {
        "status": "success",
        "volunteer": _serialize_volunteer(volunteer, gate=gate),
        "invite_url": url,
        "email_sent": bool(email_sent),
        "expires_at": invite.expires_at.isoformat() if invite.expires_at else None,
    }


@router.get("")
def list_volunteers(
    event_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    event = _owned_event(db, current_user, event_id)
    rows = (
        db.query(EventVolunteer)
        .options(joinedload(EventVolunteer.entry_gate))
        .filter(EventVolunteer.event_id == event.event_id)
        .order_by(EventVolunteer.invited_at.desc())
        .all()
    )
    counts = {}
    if rows:
        ids = [row.id for row in rows]
        from sqlalchemy import func
        tallies = (
            db.query(VolunteerCheckin.volunteer_id, func.count(VolunteerCheckin.id))
            .filter(VolunteerCheckin.volunteer_id.in_(ids))
            .group_by(VolunteerCheckin.volunteer_id)
            .all()
        )
        counts = {vid: n for vid, n in tallies}
    return {
        "event_id": str(event.event_id),
        "event_title": event.event_title,
        "volunteers": [_serialize_volunteer(row, counts.get(row.id, 0)) for row in rows],
    }


@router.post("/{volunteer_id}/resend")
def resend_invitation(
    volunteer_id: str,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        vid = UUID(str(volunteer_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid volunteer.")
    volunteer = db.query(EventVolunteer).filter(EventVolunteer.id == vid).first()
    if not volunteer:
        raise HTTPException(status_code=404, detail="Volunteer not found.")
    event = _owned_event(db, current_user, str(volunteer.event_id))
    if volunteer.event_id != event.event_id:
        raise HTTPException(status_code=403, detail="Not authorized.")
    if volunteer.status == "REVOKED":
        raise HTTPException(status_code=400, detail="This volunteer was revoked. Invite them again.")
    if volunteer.status == "ACTIVE":
        raise HTTPException(status_code=400, detail="This volunteer already accepted the invitation.")

    volunteer.status = "PENDING"
    volunteer.invited_at = datetime.utcnow()
    invite, raw = _create_invitation(db, volunteer)
    url = _invite_url(request, raw)
    _audit(
        db,
        event_id=event.event_id,
        volunteer_id=volunteer.id,
        actor_customer_id=current_user.customer_id,
        action="invitation_resent",
        detail=volunteer.invited_email,
    )
    db.commit()
    gate = volunteer.entry_gate
    email_sent = _send_invite_email(event, volunteer, invite, url, gate)
    return {
        "status": "success",
        "invite_url": url,
        "email_sent": bool(email_sent),
        "expires_at": invite.expires_at.isoformat(),
    }


@router.post("/{volunteer_id}/revoke")
def revoke_volunteer(
    volunteer_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        vid = UUID(str(volunteer_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid volunteer.")
    volunteer = db.query(EventVolunteer).filter(EventVolunteer.id == vid).first()
    if not volunteer:
        raise HTTPException(status_code=404, detail="Volunteer not found.")
    event = _owned_event(db, current_user, str(volunteer.event_id))
    if volunteer.event_id != event.event_id:
        raise HTTPException(status_code=403, detail="Not authorized.")

    volunteer.status = "REVOKED"
    volunteer.revoked_at = datetime.utcnow()
    volunteer.updated_at = datetime.utcnow()
    (
        db.query(VolunteerInvitation)
        .filter(VolunteerInvitation.volunteer_id == volunteer.id)
        .filter(VolunteerInvitation.status == "PENDING")
        .update({VolunteerInvitation.status: "REVOKED"}, synchronize_session=False)
    )
    _audit(
        db,
        event_id=event.event_id,
        volunteer_id=volunteer.id,
        actor_customer_id=current_user.customer_id,
        action="volunteer_revoked",
        detail=volunteer.invited_email,
    )
    db.commit()
    return {"status": "success", "volunteer": _serialize_volunteer(volunteer)}


@router.get("/event-day-stats")
def event_day_stats(
    event_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    event = _owned_event(db, current_user, event_id)
    from APIs.host_events_api import compute_live_event_stats

    live = compute_live_event_stats(db, event)
    sold = int(live.get("tickets_sold") or 0)
    checked = int(live.get("checked_in") or 0)
    remaining = max(0, sold - checked)
    rate = round((checked / sold * 100), 1) if sold else 0.0
    active_volunteers = (
        db.query(EventVolunteer)
        .filter(EventVolunteer.event_id == event.event_id, EventVolunteer.status == "ACTIVE")
        .count()
    )
    from sqlalchemy import func

    method_rows = (
        db.query(VolunteerCheckin.method, func.count(VolunteerCheckin.id))
        .filter(VolunteerCheckin.event_id == event.event_id)
        .group_by(VolunteerCheckin.method)
        .all()
    )
    qr_count = 0
    code_count = 0
    for method, count in method_rows:
        if (method or "").upper() == "QR":
            qr_count += int(count or 0)
        else:
            code_count += int(count or 0)

    volunteer_rows = (
        db.query(
            EventVolunteer.id,
            EventVolunteer.volunteer_name,
            EventVolunteer.invited_email,
            func.count(VolunteerCheckin.id),
        )
        .outerjoin(VolunteerCheckin, VolunteerCheckin.volunteer_id == EventVolunteer.id)
        .filter(EventVolunteer.event_id == event.event_id, EventVolunteer.status == "ACTIVE")
        .group_by(EventVolunteer.id, EventVolunteer.volunteer_name, EventVolunteer.invited_email)
        .all()
    )
    by_volunteer = [
        {
            "volunteer_id": str(vid),
            "name": name,
            "email": email,
            "checkins": int(count or 0),
        }
        for vid, name, email, count in volunteer_rows
    ]

    recent = (
        db.query(VolunteerCheckin, EventVolunteer)
        .outerjoin(EventVolunteer, EventVolunteer.id == VolunteerCheckin.volunteer_id)
        .filter(VolunteerCheckin.event_id == event.event_id)
        .order_by(VolunteerCheckin.created_at.desc())
        .limit(20)
        .all()
    )
    return {
        "event_id": str(event.event_id),
        "total_tickets": sold,
        "checked_in": checked,
        "not_checked_in": remaining,
        "checkin_rate": rate,
        "active_volunteers": active_volunteers,
        "qr_checkins": qr_count,
        "code_checkins": code_count,
        "checkins_by_volunteer": by_volunteer,
        "recent_checkins": [
            {
                "attendee_name": row.attendee_name,
                "booking_ref": _activity_booking_ref(db, row.ticket_code, row.ticket_id),
                "method": row.method,
                "volunteer_name": volunteer.volunteer_name if volunteer else None,
                "checked_in_at": _iso(row.created_at),
            }
            for row, volunteer in recent
        ],
    }


def _portal_view(db: Session, token: str) -> dict:
    invite, volunteer, event = _resolve_invite_bundle(db, token)
    _assert_invite_usable(db, invite, volunteer)
    volunteer = _volunteer_with_gate(db, volunteer)
    payload = _portal_payload(db, volunteer, event)
    payload["needs_accept"] = _invite_needs_accept(invite, volunteer)
    payload["invite_status"] = invite.status
    return payload


def _accept_portal_view(
    db: Session,
    token: str,
    current_user: Optional[User] = None,
) -> dict:
    invite, volunteer, event = _resolve_invite_bundle(db, token)
    volunteer = _ensure_portal_access(
        db,
        invite,
        volunteer,
        actor_customer_id=current_user.customer_id if current_user else None,
    )
    volunteer = _volunteer_with_gate(db, volunteer)
    payload = _portal_payload(db, volunteer, event)
    payload["needs_accept"] = False
    payload["invite_status"] = invite.status
    return payload


# ── Invitation peek / accept ──────────────────────────────────────────────────
@router.get("/portal/{token}")
@compat_router.get("/portal/{token}")
def volunteer_portal(token: str, db: Session = Depends(get_db)):
    return _portal_view(db, token)


@router.post("/portal/{token}/accept")
@compat_router.post("/portal/{token}/accept")
def accept_portal_invite(
    token: str,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    return _accept_portal_view(db, token, current_user)


@router.post("/portal/{token}/verify-ticket")
@compat_router.post("/portal/{token}/verify-ticket")
def portal_verify_ticket(
    token: str,
    payload: VerifyTicketRequest,
    db: Session = Depends(get_db),
):
    invite, volunteer, _event = _resolve_invite_bundle(db, token)
    volunteer = _ensure_portal_access(db, invite, volunteer)
    token_str = (payload.qr_token or payload.token or "").strip()
    if not token_str:
        raise HTTPException(status_code=400, detail="Enter a ticket code or scan a QR code.")
    method = (payload.method or "TICKET_CODE").strip().upper()
    if method not in ("QR", "TICKET_CODE"):
        method = "TICKET_CODE"
    return _verify_ticket_for_assignment(
        db,
        volunteer,
        token_str,
        method,
        staff_name=volunteer.volunteer_name,
        actor_customer_id=volunteer.customer_id,
        session_id=payload.session_id,
    )


@router.get("/invite/{token}")
def peek_invitation(token: str, db: Session = Depends(get_db)):
    invite = db.query(VolunteerInvitation).filter(VolunteerInvitation.token_hash == _hash_token(token)).first()
    if not invite:
        raise HTTPException(status_code=404, detail="This invitation is invalid.")
    volunteer = (
        db.query(EventVolunteer)
        .options(joinedload(EventVolunteer.entry_gate))
        .filter(EventVolunteer.id == invite.volunteer_id)
        .first()
    )
    event = db.query(EventManagement).filter(EventManagement.event_id == invite.event_id).first()
    gate_name = volunteer.entry_gate.gate_name if volunteer and volunteer.entry_gate else None
    volunteer_name = volunteer.volunteer_name if volunteer else None
    if invite.status == "ACCEPTED":
        return {
            "status": "already_accepted",
            "event_title": event.event_title if event else "Event",
            "organizer_name": (event.organizer_name if event else None),
            "role": _role_label(volunteer.role if volunteer else "SCANNER"),
            "gate_name": gate_name,
            "volunteer_name": volunteer_name,
        }
    if invite.status in ("REVOKED", "REPLACED") or (volunteer and volunteer.status == "REVOKED"):
        raise HTTPException(status_code=410, detail="This invitation has been revoked.")
    if invite.is_expired():
        invite.status = "EXPIRED"
        if volunteer and volunteer.status == "PENDING":
            volunteer.status = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="This invitation has expired.")
    return {
        "status": "pending",
        "event_title": event.event_title if event else "Event",
        "organizer_name": (event.organizer_name if event else None),
        "role": _role_label(volunteer.role if volunteer else "SCANNER"),
        "gate_name": gate_name,
        "volunteer_name": volunteer_name,
        "expires_at": invite.expires_at.isoformat() if invite.expires_at else None,
    }


@router.post("/invite/{token}/accept")
def accept_invitation(
    token: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    invite = db.query(VolunteerInvitation).filter(VolunteerInvitation.token_hash == _hash_token(token)).first()
    if not invite:
        raise HTTPException(status_code=404, detail="This invitation is invalid.")
    volunteer = db.query(EventVolunteer).filter(EventVolunteer.id == invite.volunteer_id).first()
    if not volunteer:
        raise HTTPException(status_code=404, detail="Invitation is no longer valid.")
    if volunteer.status == "REVOKED" or invite.status in ("REVOKED", "REPLACED"):
        raise HTTPException(status_code=410, detail="This invitation has been revoked.")
    if invite.is_expired():
        invite.status = "EXPIRED"
        volunteer.status = "EXPIRED"
        db.commit()
        raise HTTPException(status_code=410, detail="This invitation has expired.")

    user_email = (current_user.email or "").lower().strip()
    if user_email != (invite.invited_email or "").lower().strip():
        raise HTTPException(
            status_code=403,
            detail=f"Sign in with {invite.invited_email} to accept this invitation.",
        )

    if invite.status == "ACCEPTED" and volunteer.status == "ACTIVE":
        volunteer.customer_id = current_user.customer_id
        db.commit()
        return {"status": "already_accepted", "event_id": str(volunteer.event_id)}

    now = datetime.utcnow()
    volunteer.status = "ACTIVE"
    volunteer.customer_id = current_user.customer_id
    volunteer.accepted_at = now
    volunteer.updated_at = now
    invite.status = "ACCEPTED"
    invite.accepted_at = now
    _audit(
        db,
        event_id=volunteer.event_id,
        volunteer_id=volunteer.id,
        actor_customer_id=current_user.customer_id,
        action="invitation_accepted",
        detail=user_email,
    )
    db.commit()
    return {"status": "accepted", "event_id": str(volunteer.event_id)}


# ── Volunteer self ────────────────────────────────────────────────────────────
@router.get("/me")
def my_assignments(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    email = (current_user.email or "").lower().strip()
    rows = (
        db.query(EventVolunteer)
        .options(joinedload(EventVolunteer.entry_gate))
        .filter(EventVolunteer.status == "ACTIVE")
        .filter(
            (EventVolunteer.customer_id == current_user.customer_id)
            | (EventVolunteer.invited_email == email)
        )
        .all()
    )
    items = []
    today_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    for row in rows:
        event = db.query(EventManagement).filter(EventManagement.event_id == row.event_id).first()
        today_count = (
            db.query(VolunteerCheckin)
            .filter(VolunteerCheckin.volunteer_id == row.id, VolunteerCheckin.created_at >= today_start)
            .count()
        )
        items.append({
            "id": str(row.id),
            "event_id": str(row.event_id),
            "event_title": event.event_title if event else "Event",
            "venue": event.venue if event else None,
            "role": _role_label(row.role),
            "volunteer_name": row.volunteer_name,
            "gate_id": str(row.gate_id) if row.gate_id else None,
            "gate_name": row.entry_gate.gate_name if row.entry_gate else None,
            "today_checkins": today_count,
            "recent": _assignment_recent(db, row.id),
        })
    display_name = rows[0].volunteer_name if len(rows) == 1 else (current_user.full_name or current_user.username)
    return {
        "volunteer_name": display_name,
        "email": current_user.email,
        "assignments": items,
    }


@router.get("/checkins")
def volunteer_checkins(
    event_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    assignment = _active_assignment(db, current_user, event_id)
    rows = (
        db.query(VolunteerCheckin)
        .filter(
            VolunteerCheckin.event_id == assignment.event_id,
            VolunteerCheckin.volunteer_id == assignment.id,
        )
        .order_by(VolunteerCheckin.created_at.desc())
        .limit(50)
        .all()
    )
    today_start = datetime.utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    today_count = (
        db.query(VolunteerCheckin)
        .filter(
            VolunteerCheckin.volunteer_id == assignment.id,
            VolunteerCheckin.created_at >= today_start,
        )
        .count()
    )
    return {
        "event_id": str(assignment.event_id),
        "today_checkins": today_count,
        "checkins": [
            {
                "attendee_name": row.attendee_name,
                "booking_ref": _activity_booking_ref(db, row.ticket_code, row.ticket_id),
                "method": row.method,
                "status": row.status,
                "checked_in_at": _iso(row.created_at),
            }
            for row in rows
        ],
    }


@router.post("/verify-ticket")
def volunteer_verify_ticket(
    payload: VerifyTicketRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    assignment = _active_assignment(db, current_user, payload.event_id)
    token_str = (payload.qr_token or payload.token or "").strip()
    if not token_str:
        raise HTTPException(status_code=400, detail="Enter a ticket code or scan a QR code.")
    method = (payload.method or "TICKET_CODE").strip().upper()
    if method not in ("QR", "TICKET_CODE"):
        method = "TICKET_CODE"
    staff_name = assignment.volunteer_name or current_user.full_name or current_user.username
    return _verify_ticket_for_assignment(
        db,
        assignment,
        token_str,
        method,
        staff_name,
        current_user.customer_id,
        session_id=payload.session_id,
    )
