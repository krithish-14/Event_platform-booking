"""
API endpoints for Host Event Creation Workflow — Live Auto-Save & UPSERT for:
1. EventManagement (Manage Event page)
2. EventDesign (Design Event page)
3. EventRegistrationForm (Registration Form Builder)
"""

import os
import re
import secrets
import uuid
import uuid as uuid_mod
from datetime import datetime, date, timedelta, timezone
from typing import Optional, List, Dict, Any, Tuple
from fastapi import APIRouter, Depends, HTTPException, status, Query, UploadFile, File, Form
from fastapi.responses import Response
from sqlalchemy import or_, and_, String, cast, func, text
from sqlalchemy.orm import Session, joinedload
from pydantic import BaseModel, Field

from Models import (
    get_db,
    User,
    OrganizerAccount,
    EventManagement,
    EventDesign,
    EventRegistrationForm,
    EventRegistrationSetting as EventRegistrationSettings,
    EventRegistrationTicket,
    EventRegistration,
    EventCommunication,
    EventAttendanceCheckin,
    Exhibitor,
    VolunteerCheckin,
    EventEntryGate,
    EventStaffScanner,
    EventVolunteer,
)
from APIs.organizers import to_public_verification_status, is_organizer_verified
from Authentication.dependencies import get_current_user
from Utils.id_generator import generate_customer_id, generate_host_id_from_customer_id
from Utils.categories import (
    CANONICAL_CATEGORIES,
    INVALID_IMAGE_MESSAGE,
    INVALID_IMAGE_TYPE_MESSAGE,
    INVALID_IMAGE_SIZE_MESSAGE,
    ASSET_FILE_LIMITS,
    MAX_IMAGE_BYTES,
    is_allowed_image_bytes,
    is_allowed_image_filename,
    normalize_category,
)
from Utils.text_sanitize import sanitize_text, sanitize_rich_text
from Utils.form_schema import questions_count as form_questions_count
from Services.geo_validation import parse_venue_coords, sanitize_place_id, sanitize_venue_address
from Services.ticket_templates import list_templates_public
from Services.history_report_pdf import build_history_report_pdf_bytes, history_report_pdf_filename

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

router = APIRouter()

# Set ORGANIZER_VERIFICATION_REQUIRED=true in .env when admin KYC portal is live.
ORGANIZER_VERIFICATION_REQUIRED = os.getenv("ORGANIZER_VERIFICATION_REQUIRED", "false").lower() in ("1", "true", "yes")


def _bound_email(email: Optional[str], current_user: Optional[User] = None) -> str:
    """Bind host actions to the authenticated JWT principal. Client emails are ignored."""
    if not current_user or not getattr(current_user, "email", None):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )
    return current_user.email.lower().strip()

ACTIVE_EVENT_BLOCK_MESSAGE = (
    "You already have an active event. You can create and publish a new event "
    "only after your current event has ended."
)
ACTIVE_LIFECYCLE_STATES = ("published", "live")
ENDED_DASHBOARD_GRACE = timedelta(hours=24)
IST = timezone(timedelta(hours=5, minutes=30))
UTC = timezone.utc


# ── Helper to resolve Customer ID & Host ID for an email ─────────────────────
def resolve_host_identifiers(db: Session, email: str, current_user: Optional[User] = None):
    email_clean = _bound_email(email, current_user)
    user = current_user if (current_user and current_user.email and current_user.email.lower() == email_clean) else None
    if not user:
        user = db.query(User).filter(User.email == email_clean).first()

    org_acc = db.query(OrganizerAccount).filter(OrganizerAccount.email == email_clean).first()

    customer_id = (user.customer_id if user and user.customer_id else None) or (org_acc.customer_id if org_acc and org_acc.customer_id else None)
    if not customer_id:
        customer_id = generate_customer_id()
        if user:
            user.customer_id = customer_id
        if org_acc:
            org_acc.customer_id = customer_id

    host_id = (org_acc.host_id if org_acc and org_acc.host_id else None) or generate_host_id_from_customer_id(customer_id)
    if org_acc and not org_acc.host_id:
        org_acc.host_id = host_id

    db.commit()
    return customer_id, host_id


def _organizer_is_premium(db: Session, email_clean: str, customer_id: Optional[str] = None, host_id: Optional[str] = None) -> bool:
    from Services.ticket_templates import is_premium_tier
    org = db.query(OrganizerAccount).filter(OrganizerAccount.email == email_clean).first()
    if not org and (customer_id or host_id):
        clauses = []
        if customer_id:
            clauses.append(OrganizerAccount.customer_id == customer_id)
        if host_id:
            clauses.append(OrganizerAccount.host_id == host_id)
        if clauses:
            org = db.query(OrganizerAccount).filter(or_(*clauses)).first()
    return is_premium_tier(getattr(org, "subscription_tier", None) if org else None)


def _organizer_subscription_tier(db: Session, email_clean: str, customer_id: Optional[str] = None, host_id: Optional[str] = None) -> str:
    org = db.query(OrganizerAccount).filter(OrganizerAccount.email == email_clean).first()
    if not org and (customer_id or host_id):
        clauses = []
        if customer_id:
            clauses.append(OrganizerAccount.customer_id == customer_id)
        if host_id:
            clauses.append(OrganizerAccount.host_id == host_id)
        if clauses:
            org = db.query(OrganizerAccount).filter(or_(*clauses)).first()
    tier = str(getattr(org, "subscription_tier", None) or "free").strip().lower() or "free"
    return tier


def _host_events_query(db: Session, email_clean: str, customer_id: Optional[str], host_id: Optional[str]):
    """List only this host's events.

    A single shared customer_id or host_id must not pull in another organizer's
    rows. Email is the primary key; both IDs together are a fallback for older
    rows whose organizer_email was blank or later changed.
    """
    clauses = [func.lower(EventManagement.organizer_email) == email_clean]
    if customer_id and host_id:
        clauses.append(and_(
            EventManagement.customer_id == customer_id,
            EventManagement.host_id == host_id,
        ))
    elif customer_id:
        clauses.append(EventManagement.customer_id == customer_id)
    return db.query(EventManagement).filter(or_(*clauses))


def _event_owned(
    event: EventManagement,
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
    current_user: Optional[User] = None,
) -> bool:
    event_email = (event.organizer_email or "").lower().strip()
    if event_email and event_email == email_clean:
        return True
    if current_user:
        user_email = (current_user.email or "").lower().strip()
        if event_email and event_email == user_email:
            return True
    # Dual identity only — a colliding customer_id or host_id alone is not enough.
    if customer_id and host_id and event.customer_id == customer_id and event.host_id == host_id:
        return True
    return False


def _event_design_row(db: Session, event: EventManagement) -> Optional[EventDesign]:
    """Return the design row for this event only — never another host's event."""
    rows = db.query(EventDesign).filter(EventDesign.event_id == event.event_id).all()
    if not rows:
        return None
    if len(rows) == 1:
        return rows[0]
    host_id = getattr(event, "host_id", None)
    if host_id:
        owned = [row for row in rows if row.host_id == host_id]
        if owned:
            rows = owned
    return max(rows, key=lambda row: row.updated_at or datetime.min)


def _catalog_slug_for_event(db: Session, event_id) -> Optional[str]:
    if not event_id:
        return None
    try:
        from Models.event import Event
        from Utils.event_slug import ensure_event_slug

        row = db.query(Event).filter(Event.id == event_id).first()
        if row is None:
            return None
        return ensure_event_slug(db, row) or getattr(row, "slug", None)
    except Exception:
        db.rollback()
        return None


def _reject_foreign_event(
    event: Optional[EventManagement],
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
    current_user: Optional[User],
) -> Optional[EventManagement]:
    if event is None:
        return None
    if not _event_owned(event, email_clean, customer_id, host_id, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not own this event.",
        )
    return event


def _require_owned_event(db: Session, event_id, current_user: User) -> EventManagement:
    if not current_user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
    event = db.query(EventManagement).filter(EventManagement.event_id == event_id).first()
    if not event:
        raise HTTPException(status_code=404, detail="Event not found")
    email_clean = (current_user.email or "").lower().strip()
    if not _event_owned(event, email_clean, current_user.customer_id, None, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not own this event.",
        )
    return event


def _lookup_event_by_id(db: Session, event_id: Optional[str]) -> Optional[EventManagement]:
    if not event_id:
        return None
    for clause in _id_text_match_clauses(EventManagement.event_id, event_id):
        try:
            row = db.query(EventManagement).filter(clause).first()
            if row:
                return row
        except Exception:
            db.rollback()
    return None


def resolve_or_create_event(
    db: Session,
    email: str,
    event_id: Optional[str] = None,
    current_user: Optional[User] = None,
    create_if_missing: bool = True,
):
    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    event = _lookup_event_by_id(db, event_id)
    if event and not _event_owned(event, email_clean, customer_id, host_id, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not own this event.",
        )
    if event and is_cleared_host_event(event):
        event = None

    if not event:
        event = find_working_event(db, email_clean, customer_id, host_id)

    if not event and create_if_missing:
        event = EventManagement(
            event_id=uuid.uuid4(),
            organizer_email=email_clean,
            customer_id=customer_id,
            host_id=host_id,
            event_title="My New Event",
            event_status="draft",
        )
        db.add(event)
        db.commit()
        db.refresh(event)

    return event, customer_id, host_id


def _parse_incoming_datetime(value):
    """Parse host datetime into naive IST wall-clock for DB storage."""
    if isinstance(value, datetime):
        dt = value
    else:
        s = str(value).strip()
        if "T" in s and "+" not in s and not s.endswith("Z"):
            s = s + "+05:30"
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        return dt.replace(microsecond=0)
    return dt.astimezone(IST).replace(tzinfo=None, microsecond=0)


def _parse_time_components(time_str):
    """Parse HH:MM, HH:MM:SS, or h:mm AM/PM into (hour, minute)."""
    import re
    if not time_str:
        return None
    t = str(time_str).strip().upper()
    m = re.match(r"^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$", t)
    if not m:
        return None
    hour, minute = int(m.group(1)), int(m.group(2))
    meridiem = m.group(3)
    if meridiem == "PM" and hour < 12:
        hour += 12
    elif meridiem == "AM" and hour == 12:
        hour = 0
    return hour, minute


def _aware_ist(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=IST)
    return dt.astimezone(IST)


def _to_naive_utc(dt: datetime) -> datetime:
    return _aware_ist(dt).astimezone(UTC).replace(tzinfo=None, microsecond=0)


def _resolve_event_start_datetime(event_mgt: EventManagement):
    """Combine host date/time as Asia/Kolkata and return naive UTC. Never uses wall-clock now."""
    if not event_mgt.event_start_date:
        return None

    try:
        raw = event_mgt.event_start_date
        if isinstance(raw, datetime):
            dt = raw
        else:
            s = str(raw).strip()
            if "T" in s and "+" not in s and not s.endswith("Z"):
                if len(s) == 16:
                    s = s + ":00+05:30"
                else:
                    s = s + "+05:30"
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))

        dt = _aware_ist(dt)
        tc = _parse_time_components(getattr(event_mgt, "event_start_time", None))
        if tc:
            dt = dt.replace(hour=tc[0], minute=tc[1], second=0, microsecond=0)
        return _to_naive_utc(dt)
    except Exception:
        raw = event_mgt.event_start_date
        if isinstance(raw, datetime):
            return _to_naive_utc(raw)
        return None


def _resolve_event_end_datetime(event_mgt: EventManagement):
    if not event_mgt.event_end_date:
        return None
    try:
        raw = event_mgt.event_end_date
        if isinstance(raw, datetime):
            dt = raw
        else:
            s = str(raw).strip()
            if "T" in s and "+" not in s and not s.endswith("Z"):
                s = s + ("+05:30" if len(s) <= 16 else "+05:30")
            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=IST)
        tc = _parse_time_components(getattr(event_mgt, "event_end_time", None))
        if tc:
            dt = dt.replace(hour=tc[0], minute=tc[1], second=0, microsecond=0)
        return dt.astimezone(UTC).replace(tzinfo=None)
    except Exception:
        return None


def _effective_end_datetime(event: EventManagement):
    """End datetime used for one-event and lifecycle checks (UTC naive).

    Never invent a short +4h end — that made live events look "ended" too early.
    Missing end means the event stays open until an explicit end is saved.
    End-before-start is invalid and is ignored so a future event is not marked ended.
    """
    end = _resolve_event_end_datetime(event)
    start = _resolve_event_start_datetime(event)
    if end and start and end <= start:
        return None
    return end


def apply_host_schedule_to_public_events(db: Session, events) -> None:
    """Overwrite public catalog start/end with the host's saved datetime (source of truth)."""
    if not events:
        return
    event_list = events if isinstance(events, list) else [events]
    ids = [e.id for e in event_list if e is not None]
    if not ids:
        return
    rows = db.query(EventManagement).filter(EventManagement.event_id.in_(ids)).all()
    by_id = {str(r.event_id): r for r in rows}
    changed = False
    for public_event in event_list:
        host = by_id.get(str(public_event.id))
        if not host or not host.event_start_date:
            continue
        start = _resolve_event_start_datetime(host)
        end = _effective_end_datetime(host)
        if start and public_event.start_date != start:
            public_event.start_date = start
            changed = True
        if end is not None:
            if public_event.end_date != end:
                public_event.end_date = end
                changed = True
        elif public_event.end_date is not None:
            # Missing or invalid host end (end-before-start). A stale past
            # catalog end hides upcoming events from Home / banner / cards.
            public_event.end_date = None
            changed = True
    if changed:
        try:
            db.commit()
        except Exception:
            db.rollback()


def _to_datetime_local_ist(stored: Optional[datetime]) -> Optional[str]:
    """Format stored host datetime for <input type=datetime-local> (IST wall clock)."""
    if not stored:
        return None
    if stored.tzinfo is not None:
        stored = stored.astimezone(IST).replace(tzinfo=None)
    return stored.strftime("%Y-%m-%dT%H:%M")


def compute_event_lifecycle(event: EventManagement) -> str:
    """Backend-owned lifecycle. DB may still store draft/published/cancelled."""
    stored = (event.event_status or "draft").lower()
    if stored in ("cancelled", "unpublished"):
        return stored
    now = datetime.utcnow()
    if stored == "published":
        start = _resolve_event_start_datetime(event)
        end = _effective_end_datetime(event)
        if start and now < start:
            return "published"
        if end and now >= end:
            return "ended"
        if start and now >= start:
            return "live"
        return "published"
    title = (event.event_title or "").strip()
    if (
        title
        and title not in ("My New Event", "My New Event 2026", "My Published Event")
        and event.event_category
        and event.event_start_date
        and event.venue
    ):
        return "ready_to_publish"
    return "draft"


def is_overview_lifecycle(event: EventManagement) -> bool:
    """Overview / public catalog only after OTP publish (or live / ended)."""
    return compute_event_lifecycle(event) in ("published", "live", "ended")


def is_event_active(event: EventManagement) -> bool:
    return compute_event_lifecycle(event) in ACTIVE_LIFECYCLE_STATES


def is_ended_dashboard_expired(event: Optional[EventManagement], now=None) -> bool:
    """True when an ended event should leave the host dashboard (24 hours after end)."""
    if not event:
        return False
    if compute_event_lifecycle(event) != "ended":
        return False
    end = _effective_end_datetime(event)
    if not end:
        return True
    now = now or datetime.utcnow()
    return now >= end + ENDED_DASHBOARD_GRACE


def is_cleared_host_event(event: Optional[EventManagement]) -> bool:
    """Cancelled/unpublished events, and ended events older than 24 hours, leave the dashboard."""
    if not event:
        return True
    if compute_event_lifecycle(event) in ("cancelled", "unpublished"):
        return True
    return is_ended_dashboard_expired(event)


def resolve_working_host_event(
    db: Session,
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
    event_id: Optional[str] = None,
    current_user: Optional[User] = None,
) -> Optional[EventManagement]:
    """Resolve the event the host is working on, never a cancelled one."""
    event = None
    if event_id:
        event = _lookup_event_by_id(db, event_id)
        if event:
            event = _reject_foreign_event(event, email_clean, customer_id, host_id, current_user)
        if event and is_cleared_host_event(event):
            event = None
    if not event:
        event = find_working_event(db, email_clean, customer_id, host_id)
    if event and is_cleared_host_event(event):
        return None
    return event


def empty_dashboard_summary(customer_id: Optional[str], host_id: Optional[str]) -> dict:
    return {
        "has_event": False,
        "overview_ready": False,
        "event_id": None,
        "event_title": None,
        "slug": None,
        "event_status": None,
        "lifecycle": None,
        "customer_id": customer_id,
        "host_id": host_id,
        "total_sales": 0.0,
        "total_registrations": 0,
        "pending_registrations": 0,
        "days_to_event": 0,
        "tickets_sold": 0,
        "tickets_available": 0,
        "ticket_capacity": 0,
        "checked_in": 0,
        "yet_to_checkin": 0,
        "attendees_count": 0,
        "attendees": [],
        "speakers_count": 0,
        "sponsors_count": 0,
        "exhibitors_count": 0,
        "exhibitors_confirmed": 0,
        "exhibitors_pending": 0,
        "registration_trend": [],
        "venue": None,
        "banner_image": None,
        "image_url": None,
    }


def find_blocking_active_event(
    db: Session,
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
    exclude_event_id=None,
) -> Optional[EventManagement]:
    events = _host_events_query(db, email_clean, customer_id, host_id).order_by(
        EventManagement.created_at.desc()
    ).all()
    exclude = str(exclude_event_id) if exclude_event_id else None
    for ev in events:
        if exclude and str(ev.event_id) == exclude:
            continue
        if is_event_active(ev):
            return ev
    return None


def find_working_event(
    db: Session,
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
) -> Optional[EventManagement]:
    """Prefer live/published, then draft/ready, then ended (24h). Skip cancelled."""
    events = _host_events_query(db, email_clean, customer_id, host_id).order_by(
        EventManagement.created_at.desc()
    ).all()
    usable = [
        ev for ev in events
        if compute_event_lifecycle(ev) not in ("cancelled", "unpublished")
        and not is_cleared_host_event(ev)
    ]
    if not usable:
        return None
    for ev in usable:
        if is_event_active(ev):
            return ev
    for ev in usable:
        if compute_event_lifecycle(ev) in ("draft", "ready_to_publish"):
            return ev
    for ev in usable:
        if compute_event_lifecycle(ev) == "ended":
            return ev
    return usable[0]


def find_registrations_display_event(
    db: Session,
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
) -> Optional[EventManagement]:
    """Event whose registrations appear in Submissions & Analytics.

    Prefer published/live. Keep the last ended event for 24 hours so the host
    dashboard still shows it. After that, History holds the record. Never use a draft.
    """
    events = _host_events_query(db, email_clean, customer_id, host_id).order_by(
        EventManagement.created_at.desc()
    ).all()
    usable = [
        ev for ev in events
        if compute_event_lifecycle(ev) not in ("cancelled", "unpublished")
        and not is_cleared_host_event(ev)
    ]
    for ev in usable:
        if is_event_active(ev):
            return ev
    for ev in usable:
        if compute_event_lifecycle(ev) == "ended":
            return ev
    return None


def resolve_registrations_display_event(
    db: Session,
    email: str,
    event_id: Optional[str] = None,
    current_user: Optional[User] = None,
) -> Optional[EventManagement]:
    """Resolve the event to show in host Submissions & Analytics."""
    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    requested = _lookup_event_by_id(db, event_id)
    if requested and is_cleared_host_event(requested):
        requested = None
    if requested and not _event_owned(requested, email_clean, customer_id, host_id, current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not own this event.",
        )
    if requested is not None:
        life = compute_event_lifecycle(requested)
        # Honor explicit published/live/ended selection; ignore draft ids.
        if life in ("published", "live", "ended"):
            return requested

    return find_registrations_display_event(db, email_clean, customer_id, host_id)


def assert_can_publish_event(
    db: Session,
    email_clean: str,
    customer_id: Optional[str],
    host_id: Optional[str],
    event: EventManagement,
):
    blocker = find_blocking_active_event(
        db, email_clean, customer_id, host_id, exclude_event_id=event.event_id
    )
    if blocker:
        raise HTTPException(status_code=409, detail=ACTIVE_EVENT_BLOCK_MESSAGE)


def _lifecycle_payload(event: EventManagement, db: Session, email_clean: str, customer_id, host_id) -> dict:
    lifecycle = compute_event_lifecycle(event)
    other_active = find_blocking_active_event(
        db, email_clean, customer_id, host_id, exclude_event_id=event.event_id
    )
    any_active = find_blocking_active_event(db, email_clean, customer_id, host_id, exclude_event_id=None)
    start_utc = _resolve_event_start_datetime(event) if event.event_start_date else None
    end_utc = _effective_end_datetime(event)
    return {
        "lifecycle": lifecycle,
        "can_publish_this": other_active is None,
        "can_publish_new": any_active is None,
        "can_create_new": any_active is None,
        "blocking_event_id": str(other_active.event_id) if other_active else (
            str(any_active.event_id) if any_active and str(any_active.event_id) != str(event.event_id) else None
        ),
        "blocking_event_title": (
            other_active.event_title if other_active else (
                any_active.event_title if any_active and str(any_active.event_id) != str(event.event_id) else None
            )
        ),
        "event_start_date_local": _to_datetime_local_ist(event.event_start_date),
        "event_end_date_local": _to_datetime_local_ist(event.event_end_date),
        "event_start_datetime_utc": start_utc.isoformat() if start_utc else None,
        "event_end_datetime_utc": end_utc.isoformat() if end_utc else None,
    }


def _extract_min_ticket_price(event_mgt: EventManagement) -> float:
    import json
    tickets = event_mgt.tickets_json
    if not tickets:
        return 0.0
    if isinstance(tickets, str):
        try:
            tickets = json.loads(tickets)
        except Exception:
            return 0.0
    if not isinstance(tickets, list):
        return 0.0
    prices = []
    for t in tickets:
        if isinstance(t, dict) and t.get("price") is not None and t.get("members_only") is not True:
            try:
                prices.append(float(t["price"]))
            except (TypeError, ValueError):
                pass
    return min(prices) if prices else 0.0


def _id_text_match_clauses(column, event_id):
    """Match UUID or CHAR ids via text so live Postgres never runs uuid = character."""
    eid = str(event_id or "").strip()
    if not eid:
        return []
    compact = eid.replace("-", "").lower()
    return [
        cast(column, String) == eid,
        func.lower(func.replace(cast(column, String), "-", "")) == compact,
    ]


def _guid_equals_clauses(column, event_id):
    return _id_text_match_clauses(column, event_id)


def _public_event_id_matches(db, Event, event_id):
    """Find public catalog rows by UUID or CHAR id without mixing bind types."""
    found = {}
    for clause in _id_text_match_clauses(Event.id, event_id):
        try:
            for row in db.query(Event).filter(clause).all():
                found[str(row.id)] = row
        except Exception:
            db.rollback()
    if found:
        return list(found.values())
    compact = str(event_id or "").replace("-", "").lower()
    if not compact:
        return []
    try:
        rows = db.execute(
            text(
                "SELECT CAST(id AS TEXT) FROM events "
                "WHERE lower(replace(CAST(id AS TEXT), '-', '')) = :compact"
            ),
            {"compact": compact},
        ).fetchall()
        for row in rows:
            eid = str(row[0] or "").strip()
            if not eid:
                continue
            try:
                ev = db.query(Event).filter(cast(Event.id, String) == eid).first()
            except Exception:
                db.rollback()
                ev = None
            if ev:
                found[str(ev.id)] = ev
    except Exception:
        db.rollback()
    return list(found.values())


_CANCELLED_STATUSES = {"CANCELLED", "CANCELED", "REFUNDED"}
_CHECKED_IN_STATUSES = {"USED", "CHECKED_IN", "CHECKED-IN", "CHECKEDIN"}


def _compact_id(value) -> str:
    return str(value or "").replace("-", "").lower().strip()


def _booking_ref_from_ticket(ticket) -> Optional[str]:
    bid = getattr(ticket, "booking_id", None)
    if not bid:
        return None
    return f"#JOD-{str(bid).replace('-', '')[:8].upper()}"


def _normalize_scan_code(value: Optional[str]) -> str:
    return "".join(ch for ch in str(value or "").upper() if ch.isalnum())


def _title_key(value: Optional[str]) -> str:
    import re
    return re.sub(r"[^a-z0-9]+", "", str(value or "").lower())


def _titles_match(left: Optional[str], right: Optional[str]) -> bool:
    try:
        from Utils.action360_registration import titles_are_same_event
        return titles_are_same_event(left or "", right or "")
    except Exception:
        a, b = _title_key(left), _title_key(right)
        return bool(a and b and (a == b or (min(len(a), len(b)) >= 16 and (a in b or b in a))))


def _event_public_ids(db: Session, event_mgt: EventManagement) -> List[Any]:
    from Models.event import Event

    rows = _public_event_id_matches(db, Event, event_mgt.event_id)
    ids: List[Any] = [row.id for row in rows]
    if event_mgt.event_id not in ids:
        ids.append(event_mgt.event_id)
    linked = getattr(event_mgt, "linked_event_id", None)
    if linked:
        ids.append(linked)
        for row in _public_event_id_matches(db, Event, linked):
            if row.id not in ids:
                ids.append(row.id)
    try:
        as_uuid = uuid.UUID(str(event_mgt.event_id))
        if as_uuid not in ids:
            ids.append(as_uuid)
    except (ValueError, TypeError, AttributeError):
        pass
    title = event_mgt.event_title or ""
    try:
        from APIs.bookings import _lookup_public_event, _related_event_id_keys
        for key in _related_event_id_keys(db, event_mgt.event_id):
            if not key:
                continue
            if key not in ids:
                ids.append(key)
            pub = _lookup_public_event(db, key)
            if pub is not None and pub.id not in ids:
                ids.append(pub.id)
    except Exception:
        db.rollback()
    try:
        from Utils.action360_registration import is_action360_title
        host_is_a360 = is_action360_title(title)
        extra = []
        try:
            if event_mgt.customer_id:
                extra = db.query(Event).filter(Event.customer_id == event_mgt.customer_id).all()
            elif event_mgt.host_id:
                extra = db.query(Event).filter(Event.host_id == event_mgt.host_id).all()
        except Exception:
            db.rollback()
            extra = []
        # Old Action 360 QRs live on the public catalog Event, which may use a
        # different customer_id / UUID than Hosting. Hosting titles sometimes
        # omit "Action 360" (Rotary district name only).
        try:
            extra = list(extra) + (
                db.query(Event).filter(func.lower(Event.title).like("%action%360%")).all()
                if host_is_a360
                else []
            )
        except Exception:
            db.rollback()
        try:
            from APIs.admin_landing import _find_a360_event, _find_a360_host_event
            a360_public = _find_a360_event(db) if host_is_a360 else None
            a360_host = _find_a360_host_event(db) if host_is_a360 else None
            if host_is_a360 and a360_public is not None:
                extra.append(a360_public)
            if host_is_a360 and a360_host is not None:
                if a360_host.event_id not in ids:
                    ids.append(a360_host.event_id)
                if getattr(a360_host, "linked_event_id", None):
                    ids.append(a360_host.linked_event_id)
        except Exception:
            db.rollback()
        seen_extra = set()
        for ev in extra:
            key = str(getattr(ev, "id", "") or "")
            if key in seen_extra:
                continue
            seen_extra.add(key)
            if _titles_match(title, getattr(ev, "title", None)) or (
                host_is_a360 and is_action360_title(getattr(ev, "title", None) or "")
            ):
                if ev.id not in ids:
                    ids.append(ev.id)
    except Exception:
        db.rollback()
    return ids


def _capacity_for_event(db: Session, event_mgt: EventManagement) -> int:
    total = 0
    if event_mgt.tickets_json and isinstance(event_mgt.tickets_json, list):
        for item in event_mgt.tickets_json:
            if not isinstance(item, dict):
                continue
            try:
                total += int(item.get("quantity") or item.get("qty") or 0)
            except (TypeError, ValueError):
                pass
    cfg_tickets = db.query(EventRegistrationTicket).filter(
        EventRegistrationTicket.event_id == event_mgt.event_id,
        EventRegistrationTicket.deleted_at.is_(None),
    ).all()
    cfg_qty = sum(int(ticket.quantity or 0) for ticket in cfg_tickets)
    total = max(total, cfg_qty)
    from Models.event import Event
    for public_event in _public_event_id_matches(db, Event, event_mgt.event_id):
        try:
            total = max(total, int(public_event.capacity or 0))
        except (TypeError, ValueError):
            pass
    return total


def _form_submissions_for_event(db: Session, event_mgt: EventManagement) -> list:
    from Models.form_definitions import FormDefinition
    from sqlalchemy import func
    from Utils.form_submission_query import event_id_compact, fetch_form_submissions

    compact = _host_event_id_compacts(db, event_mgt)
    compact.add(event_id_compact(event_mgt.event_id))
    organizer_email = (event_mgt.organizer_email or "").lower().strip()

    form_event_by_id = {}
    this_event_form_ids = set()
    if organizer_email:
        try:
            forms = db.query(FormDefinition).filter(func.lower(FormDefinition.organizer_email) == organizer_email).all()
        except Exception:
            db.rollback()
            forms = []
        form_event_by_id = {
            form.id: event_id_compact(form.event_id)
            for form in forms
            if form.id is not None
        }
        this_event_form_ids = {
            form_id for form_id, form_eid in form_event_by_id.items()
            if form_eid and form_eid in compact
        }

    try:
        rows = fetch_form_submissions(db)
    except Exception:
        db.rollback()
        return []

    found = {}
    hidden = {"abandoned", "draft", "cancelled", "canceled"}
    for row in rows:
        stored = event_id_compact(getattr(row, "event_id", None))
        form_id = getattr(row, "form_id", None)
        try:
            form_id_key = int(form_id) if form_id is not None and str(form_id).isdigit() else form_id
        except Exception:
            form_id_key = form_id
        form_eid = form_event_by_id.get(form_id_key, "")
        # Strict event scope only — never pull another event's row just because
        # the same email paid on this event (that mixed old + new registrations).
        matched = (
            (stored and stored in compact)
            or (form_id_key in this_event_form_ids)
            or (form_eid and form_eid in compact)
        )
        if not matched:
            continue
        if (getattr(row, "status", None) or "").lower() in hidden:
            continue
        found[row.id] = row
    return list(found.values())


def _tickets_for_event(db: Session, event_mgt: EventManagement) -> list:
    from Models.ticket import Ticket
    from Models.booking import Booking
    from sqlalchemy.orm import joinedload
    from sqlalchemy import or_

    public_ids = _event_public_ids(db, event_mgt)
    ticket_clauses = []
    booking_clauses = []
    for eid in public_ids:
        ticket_clauses.extend(_guid_equals_clauses(Ticket.event_id, eid))
        booking_clauses.extend(_guid_equals_clauses(Booking.event_id, eid))
    if not ticket_clauses and not booking_clauses:
        return []
    found = {}
    try:
        query = db.query(Ticket).options(joinedload(Ticket.booking))
        filters = []
        if ticket_clauses:
            filters.append(or_(*ticket_clauses))
        if booking_clauses:
            filters.append(Ticket.booking_id.in_(db.query(Booking.booking_id).filter(or_(*booking_clauses))))
        rows = query.filter(or_(*filters)).all() if filters else []
    except Exception:
        db.rollback()
        rows = []
    for ticket in rows:
        found[str(ticket.ticket_id)] = ticket
    return list(found.values())


def _bookings_for_host_event(db: Session, event_mgt: EventManagement) -> list:
    from Models.booking import Booking
    from sqlalchemy.orm import joinedload

    clauses = []
    for eid in _event_public_ids(db, event_mgt):
        clauses.extend(_guid_equals_clauses(Booking.event_id, eid))
    if not clauses:
        return []
    try:
        rows = (
            db.query(Booking)
            .options(joinedload(Booking.customer), joinedload(Booking.tickets), joinedload(Booking.event))
            .filter(or_(*clauses))
            .all()
        )
    except Exception:
        db.rollback()
        return []
    found = {str(booking.booking_id): booking for booking in rows}
    return list(found.values())


def _host_event_id_compacts(db: Session, event_mgt: EventManagement) -> set:
    from Utils.form_submission_query import event_id_compact

    compact = {event_id_compact(eid) for eid in _event_public_ids(db, event_mgt) if eid}
    compact.add(event_id_compact(event_mgt.event_id))
    return {value for value in compact if value}


def _booking_on_host_event(db: Session, booking, event_mgt: EventManagement) -> bool:
    compact = str(getattr(booking, "event_id", "") or "").replace("-", "").lower()
    return bool(compact) and compact in _host_event_id_compacts(db, event_mgt)


def _ticket_matches_scan(ticket, raw: str, needle: str) -> bool:
    token = (ticket.qr_token or "").strip()
    raw_u = (raw or "").strip().upper()
    if raw_u and token and token.upper() == raw_u:
        return True
    if raw_u and token and raw_u in token.upper():
        return True
    try:
        from APIs.tickets import extract_scan_token
        extracted = (extract_scan_token(token) or "").strip().upper()
        if raw_u and extracted and extracted == raw_u:
            return True
    except Exception:
        pass
    token_n = _normalize_scan_code(token)
    tid_n = _normalize_scan_code(str(ticket.ticket_id))
    bid_n = _normalize_scan_code(str(ticket.booking_id))
    if needle and token_n and (needle == token_n or needle in token_n or token_n.endswith(needle)):
        return True
    return bool(needle and len(needle) >= 6 and (tid_n.startswith(needle) or bid_n.startswith(needle)))


def _event_link_summary(db: Session, event: EventManagement) -> Dict[str, Any]:
    try:
        from Services.event_links import link_summary
        return link_summary(db, event)
    except Exception as exc:
        db.rollback()
        print(f"[EVENT LINK] summary failed event_id={getattr(event, 'event_id', None)}: {exc}", flush=True)
        return {"linked_event_id": None, "link_status": None, "linked_event": None}


def _ticket_is_official_a360(db: Session, ticket) -> bool:
    """True when this QR was minted on the public Action 360 catalog Event."""
    if not ticket:
        return False
    try:
        from APIs.admin_landing import _find_a360_event
        from APIs.bookings import _event_id_keys, _lookup_public_event
        from Utils.action360_registration import is_action360_title

        pub = getattr(ticket, "event", None) or _lookup_public_event(db, ticket.event_id)
        if pub is not None and is_action360_title(getattr(pub, "title", "") or ""):
            return True
        official = _find_a360_event(db)
        if official is not None and _event_id_keys(ticket.event_id) & _event_id_keys(official.id):
            return True
        booking = getattr(ticket, "booking", None)
        if booking is not None and official is not None:
            if _event_id_keys(getattr(booking, "event_id", None)) & _event_id_keys(official.id):
                return True
    except Exception:
        db.rollback()
    return False


def _ticket_catalog_title(db: Session, ticket) -> str:
    ev = getattr(ticket, "event", None)
    title = (getattr(ev, "title", None) or "") if ev is not None else ""
    if title:
        return title
    booking = getattr(ticket, "booking", None)
    try:
        from APIs.bookings import _lookup_public_event
        pub = _lookup_public_event(db, ticket.event_id)
        if pub is None and booking is not None:
            pub = _lookup_public_event(db, getattr(booking, "event_id", None))
        return (getattr(pub, "title", None) or "") if pub is not None else ""
    except Exception:
        return ""


def _a360_checkin_workspace(
    db: Session,
    event_mgt: EventManagement,
    current_user: Optional[User] = None,
) -> bool:
    """True only on the official Action 360 hosting row (or its public twin).

    Super-admin ownership is not enough: Pongal and other events the same
    admin hosts must not accept Action 360 QRs.
    """
    if event_mgt is None:
        return False
    from Utils.action360_registration import is_action360_title
    from Utils.form_submission_query import event_id_compact

    if is_action360_title(event_mgt.event_title or ""):
        return True
    try:
        from APIs.admin_landing import _find_a360_host_event

        official = _find_a360_host_event(db)
    except Exception:
        official = None
    if official is None:
        return False
    own = {
        event_id_compact(event_mgt.event_id),
        event_id_compact(getattr(event_mgt, "linked_event_id", None)),
    }
    official_ids = {
        event_id_compact(getattr(official, "event_id", None)),
        event_id_compact(getattr(official, "linked_event_id", None)),
    }
    own.discard("")
    official_ids.discard("")
    return bool(own & official_ids)


def host_owns_ticket(
    db: Session,
    event_mgt: EventManagement,
    ticket,
    current_user: Optional[User] = None,
) -> bool:
    """Whether this Event Day host may check in this QR.

    Official Action 360 tickets belong only on the Action 360 hosting row.
    Other hosts (Pongal, invited admins) check in only their own tickets.
    """
    if not ticket or event_mgt is None:
        return False
    try:
        from Utils.action360_registration import is_action360_title
        from Utils.form_submission_query import event_id_compact

        catalog_title = _ticket_catalog_title(db, ticket)
        official_a360 = is_action360_title(catalog_title) or _ticket_is_official_a360(db, ticket)
        host_title = event_mgt.event_title or ""
        if official_a360 and _a360_checkin_workspace(db, event_mgt, current_user):
            return True

        own_ids = _host_event_id_compacts(db, event_mgt)
        ticket_eid = event_id_compact(ticket.event_id)
        if ticket_eid and ticket_eid in own_ids:
            return True
        booking = getattr(ticket, "booking", None)
        booking_eid = event_id_compact(getattr(booking, "event_id", None) if booking is not None else None)
        if booking_eid and booking_eid in own_ids:
            return True
        host_is_a360 = is_action360_title(host_title)
        if _titles_match(host_title, catalog_title) and host_is_a360 == bool(official_a360):
            return True

        if official_a360 and _a360_checkin_workspace(db, event_mgt, current_user):
            from Services.event_sessions import (
                host_bookable_sessions,
                session_name_matches_ticket,
                _ticket_type_key,
            )
            sessions = host_bookable_sessions(db, event_mgt)
            if any(session_name_matches_ticket(session, ticket) for session in sessions):
                return True
            a360_keys = {"main conference", "youth conference", "pre conference"}
            host_keys = {_ticket_type_key(session.session_name) for session in sessions}
            if host_keys & a360_keys:
                return True
        return False
    except Exception:
        return False


def _find_event_ticket(
    db: Session,
    event_mgt: EventManagement,
    code: str,
    current_user: Optional[User] = None,
):
    from Models.ticket import Ticket
    from APIs.tickets import extract_scan_token, _lookup_matching_tickets
    from sqlalchemy import cast, String, func, or_
    from sqlalchemy.orm import joinedload

    original = (code or "").strip()
    raw = extract_scan_token(original) or original
    if not raw:
        return None
    needle = _normalize_scan_code(raw)
    tickets = _tickets_for_event(db, event_mgt)

    exact = next((ticket for ticket in tickets if (ticket.qr_token or "").strip().upper() == raw.upper()), None)
    if exact:
        return exact

    for ticket in tickets:
        if _ticket_matches_scan(ticket, raw, needle):
            return ticket

    if "@" in raw:
        email = raw.lower()
        for ticket in tickets:
            booking = ticket.booking
            receiver = ((booking.receiver_email if booking else "") or "").lower().strip()
            if receiver == email and (ticket.ticket_status or "").upper() == "VALID":
                return ticket
        for ticket in tickets:
            booking = ticket.booking
            receiver = ((booking.receiver_email if booking else "") or "").lower().strip()
            if receiver == email:
                return ticket

    def _own(ticket) -> bool:
        return host_owns_ticket(db, event_mgt, ticket, current_user=current_user)

    try:
        for ticket in _lookup_matching_tickets(db, original):
            if _own(ticket):
                return ticket
    except Exception:
        db.rollback()

    try:
        global_match = (
            db.query(Ticket)
            .options(joinedload(Ticket.booking), joinedload(Ticket.event))
            .filter(func.upper(Ticket.qr_token) == raw.upper())
            .first()
        )
    except Exception:
        db.rollback()
        global_match = None
    if _own(global_match):
        return global_match

    if needle and len(needle) >= 6:
        compact = needle.lower()
        bid_txt = func.replace(func.lower(cast(Ticket.booking_id, String)), "-", "")
        tid_txt = func.replace(func.lower(cast(Ticket.ticket_id, String)), "-", "")
        try:
            prefix_match = (
                db.query(Ticket)
                .options(joinedload(Ticket.booking), joinedload(Ticket.event))
                .filter(or_(
                    bid_txt.like(compact + "%"),
                    tid_txt.like(compact + "%"),
                    Ticket.qr_token.ilike(f"%{raw}%"),
                ))
                .first()
            )
        except Exception:
            db.rollback()
            prefix_match = None
        if _own(prefix_match):
            return prefix_match
    return None


def compute_live_event_stats(db: Session, event_mgt: EventManagement) -> Dict[str, Any]:
    """Live sold / available / check-in counts from bookings, tickets, and forms."""
    from Models.booking import Booking
    from sqlalchemy import or_

    public_ids = _event_public_ids(db, event_mgt)
    booking_clauses = []
    for eid in public_ids:
        booking_clauses.extend(_guid_equals_clauses(Booking.event_id, eid))
    bookings = []
    seen_bookings = set()
    if booking_clauses:
        try:
            booking_rows = db.query(Booking).filter(or_(*booking_clauses)).all()
        except Exception:
            db.rollback()
            booking_rows = []
        for booking in booking_rows:
            key = str(booking.booking_id)
            if key in seen_bookings:
                continue
            seen_bookings.add(key)
            bookings.append(booking)
    tickets = _tickets_for_event(db, event_mgt)
    try:
        submissions = _form_submissions_for_event(db, event_mgt)
    except Exception:
        db.rollback()
        submissions = []
    try:
        event_regs = db.query(EventRegistration).filter(
            EventRegistration.event_id == event_mgt.event_id,
            EventRegistration.deleted_at.is_(None),
        ).all()
    except Exception:
        db.rollback()
        event_regs = []
    try:
        checkin_clauses = []
        for eid in _event_public_ids(db, event_mgt):
            checkin_clauses.extend(_guid_equals_clauses(EventAttendanceCheckin.event_id, eid))
        checkin_clauses.extend(_guid_equals_clauses(EventAttendanceCheckin.event_id, event_mgt.event_id))
        checkin_rows = db.query(EventAttendanceCheckin).filter(
            or_(*checkin_clauses),
            EventAttendanceCheckin.deleted_at.is_(None),
        ).all()
    except Exception:
        db.rollback()
        checkin_rows = []
    try:
        volunteer_clauses = []
        for eid in _event_public_ids(db, event_mgt):
            volunteer_clauses.extend(_guid_equals_clauses(VolunteerCheckin.event_id, eid))
        volunteer_clauses.extend(_guid_equals_clauses(VolunteerCheckin.event_id, event_mgt.event_id))
        volunteer_checkins = (
            db.query(VolunteerCheckin)
            .options(joinedload(VolunteerCheckin.volunteer))
            .filter(or_(*volunteer_clauses))
            .all()
        )
    except Exception:
        db.rollback()
        volunteer_checkins = []
    volunteer_by_ticket = {}
    for vc in volunteer_checkins:
        if not vc.ticket_id:
            continue
        vname = vc.volunteer.volunteer_name if vc.volunteer else None
        if not vname:
            continue
        volunteer_by_ticket[str(vc.ticket_id)] = vname
        compact = _compact_id(vc.ticket_id)
        if compact:
            volunteer_by_ticket[compact] = vname

    active_bookings = [b for b in bookings if (b.status or "").upper() not in _CANCELLED_STATUSES]
    active_tickets = [t for t in tickets if (t.ticket_status or "").upper() not in _CANCELLED_STATUSES]
    used_tickets = [t for t in active_tickets if (t.ticket_status or "").upper() in _CHECKED_IN_STATUSES]

    sold = sum(max(1, int(b.quantity or 1)) for b in active_bookings)
    if sold == 0:
        sold = len(active_tickets)
    paid_statuses = {"paid", "completed", "confirmed", "qr_ready"}
    hidden_form_statuses = {"abandoned", "draft", "cancelled", "canceled", "refunded"}
    paid_subs = [
        s for s in submissions
        if (s.status or "").lower().strip() in paid_statuses
    ]
    pending_subs = []
    for s in submissions:
        st = (s.status or "").lower().strip()
        if st in hidden_form_statuses:
            continue
        if st in paid_statuses:
            continue
        # Unpaid form rows (payment_pending / submitted / etc.) match Submissions list.
        pending_subs.append(s)
    if sold == 0 and paid_subs:
        sold = len(paid_subs)

    total_sales = round(sum(float(b.total_price or 0) for b in active_bookings), 2)

    unique_emails = set()
    for booking in active_bookings:
        email = (booking.receiver_email or "").lower().strip()
        if email:
            unique_emails.add(email)

    # Pending = unpaid host-form registrations (matches Submissions & Analytics).
    pending_registrations = len(pending_subs)
    paid_subs_count = len(paid_subs)
    form_total = paid_subs_count + pending_registrations

    # Total registrations = all live form rows when available; otherwise bookings/tickets.
    total_registrations = form_total
    if total_registrations == 0:
        total_registrations = len(active_bookings) if active_bookings else 0
    if total_registrations == 0:
        total_registrations = len(active_tickets)
    # Never show fewer registrations than sold + pending.
    total_registrations = max(
        int(total_registrations or 0),
        int(sold or 0) + int(pending_registrations or 0),
        form_total,
    )

    used_emails = set()
    attendees = []
    seen_ticket_keys = set()
    for ticket in active_tickets:
        key = str(ticket.ticket_id or "")
        if not key or key in seen_ticket_keys:
            continue
        seen_ticket_keys.add(key)
        booking = ticket.booking
        from Utils.form_contact import ticket_holder_name

        email = (
            (getattr(ticket, "attendee_email", None) or "")
            or ((booking.receiver_email if booking else "") or "")
        ).lower().strip()
        name = ticket_holder_name(ticket)
        is_used = (ticket.ticket_status or "").upper() in _CHECKED_IN_STATUSES
        if is_used and email:
            used_emails.add(email)
        volunteer_name = (
            volunteer_by_ticket.get(str(ticket.ticket_id))
            or volunteer_by_ticket.get(_compact_id(ticket.ticket_id))
            or ticket.scanned_by
        )
        attendees.append({
            "ticket_id": str(ticket.ticket_id),
            "booking_id": str(ticket.booking_id) if ticket.booking_id else None,
            "booking_ref": _booking_ref_from_ticket(ticket),
            "attendee_name": name,
            "attendee_email": (booking.receiver_email if booking else "") or "",
            "ticket_type": ticket.ticket_type or "Standard Access",
            "status": "checked_in" if is_used else "yet_to_checkin",
            "checked_in_at": ticket.used_at.isoformat() if ticket.used_at else None,
            "scanned_by": ticket.scanned_by or volunteer_name,
            "volunteer_name": volunteer_name,
        })

    extra_checkins = 0
    listed_emails = {(item.get("attendee_email") or "").lower().strip() for item in attendees if item.get("attendee_email")}
    listed_ticket_ids = {str(item.get("ticket_id") or "") for item in attendees if item.get("ticket_id")}
    listed_ticket_compacts = {_compact_id(tid) for tid in listed_ticket_ids if _compact_id(tid)}
    for row in checkin_rows:
        email = (row.attendee_email or "").lower().strip()
        status_ok = (row.status or "checked_in").lower() in ("checked_in", "checked-in", "used", "")
        if not status_ok:
            continue
        extra_checkins += 1
        note_tid = None
        note_match = re.search(r"Ticket\s+([0-9a-fA-F-]{8,})", row.notes or "")
        if note_match:
            note_tid = note_match.group(1).strip()
        if note_tid and (_compact_id(note_tid) in listed_ticket_compacts):
            continue
        if email and email in listed_emails:
            for item in attendees:
                if (item.get("attendee_email") or "").lower().strip() == email:
                    item["status"] = "checked_in"
                    item["checked_in_at"] = item.get("checked_in_at") or (row.created_at.isoformat() if row.created_at else None)
                    item["volunteer_name"] = item.get("volunteer_name") or row.created_by
                    item["scanned_by"] = item.get("scanned_by") or row.created_by
                    break
            continue
        attendees.append({
            "ticket_id": note_tid,
            "booking_id": None,
            "booking_ref": None,
            "attendee_name": row.attendee_name or "Attendee",
            "attendee_email": row.attendee_email or "",
            "ticket_type": "",
            "status": "checked_in",
            "checked_in_at": row.created_at.isoformat() if row.created_at else None,
            "scanned_by": row.created_by,
            "volunteer_name": row.created_by,
        })
        if email:
            listed_emails.add(email)
        if note_tid:
            listed_ticket_ids.add(note_tid)
            compact = _compact_id(note_tid)
            if compact:
                listed_ticket_compacts.add(compact)

    for vc in volunteer_checkins:
        tid = str(vc.ticket_id or "")
        compact = _compact_id(tid)
        vname = vc.volunteer.volunteer_name if vc.volunteer else None
        matched = False
        if tid:
            for item in attendees:
                item_tid = str(item.get("ticket_id") or "")
                if item_tid == tid or (compact and _compact_id(item_tid) == compact):
                    item["status"] = "checked_in"
                    item["checked_in_at"] = item.get("checked_in_at") or (
                        vc.created_at.isoformat() if vc.created_at else None
                    )
                    item["volunteer_name"] = item.get("volunteer_name") or vname
                    item["scanned_by"] = item.get("scanned_by") or vname
                    if vc.ticket_code and not item.get("booking_ref"):
                        item["booking_ref"] = vc.ticket_code
                    matched = True
                    break
        if matched:
            continue
        extra_checkins += 1
        attendees.append({
            "ticket_id": tid or None,
            "booking_id": None,
            "booking_ref": vc.ticket_code,
            "attendee_name": vc.attendee_name or "Attendee",
            "attendee_email": "",
            "ticket_type": "",
            "status": "checked_in",
            "checked_in_at": vc.created_at.isoformat() if vc.created_at else None,
            "scanned_by": vname,
            "volunteer_name": vname,
        })
        if tid:
            listed_ticket_ids.add(tid)

    try:
        from Models.event_session import EventSession, EventSessionCheckin
        from Utils.form_contact import ticket_holder_name as _holder_name
        session_clauses = []
        for eid in _event_public_ids(db, event_mgt):
            session_clauses.extend(_guid_equals_clauses(EventSession.event_id, eid))
        session_clauses.extend(_guid_equals_clauses(EventSession.event_id, event_mgt.event_id))
        session_rows = db.query(EventSession).filter(
            or_(*session_clauses) if session_clauses else EventSession.event_id == event_mgt.event_id,
            EventSession.deleted_at.is_(None),
        ).all() if session_clauses else []
        if session_rows:
            sid_list = [s.session_id for s in session_rows]
            session_name_by_id = {str(s.session_id): s.session_name for s in session_rows}
            sc_rows = (
                db.query(EventSessionCheckin)
                .filter(
                    EventSessionCheckin.session_id.in_(sid_list),
                    EventSessionCheckin.checkin_status == "checked_in",
                )
                .all()
            )
            from Models.ticket import Ticket as TicketModel
            for sc in sc_rows:
                tid = str(sc.ticket_id or "")
                compact = _compact_id(tid)
                matched = None
                for item in attendees:
                    item_tid = str(item.get("ticket_id") or "")
                    if item_tid == tid or (compact and _compact_id(item_tid) == compact):
                        matched = item
                        break
                session_name = session_name_by_id.get(str(sc.session_id)) or ""
                if matched is not None:
                    matched["status"] = "checked_in"
                    matched["checked_in_at"] = matched.get("checked_in_at") or (
                        sc.checkin_time.isoformat() if sc.checkin_time else None
                    )
                    matched["scanned_by"] = matched.get("scanned_by") or sc.checked_in_by
                    matched["volunteer_name"] = matched.get("volunteer_name") or sc.checked_in_by
                    if session_name:
                        matched["session_name"] = session_name
                    continue
                ticket_row = None
                if tid:
                    ticket_row = db.query(TicketModel).filter(TicketModel.ticket_id == sc.ticket_id).first()
                booking = getattr(ticket_row, "booking", None) if ticket_row is not None else None
                attendees.append({
                    "ticket_id": tid or None,
                    "booking_id": str(ticket_row.booking_id) if ticket_row is not None and ticket_row.booking_id else None,
                    "booking_ref": _booking_ref_from_ticket(ticket_row) if ticket_row is not None else None,
                    "attendee_name": (_holder_name(ticket_row) if ticket_row is not None else None) or "Attendee",
                    "attendee_email": ((booking.receiver_email if booking else None) or getattr(ticket_row, "attendee_email", None) or "") if ticket_row is not None else "",
                    "ticket_type": (ticket_row.ticket_type if ticket_row is not None else "") or "",
                    "session_name": session_name,
                    "status": "checked_in",
                    "checked_in_at": sc.checkin_time.isoformat() if sc.checkin_time else None,
                    "scanned_by": sc.checked_in_by,
                    "volunteer_name": sc.checked_in_by,
                })
                if tid:
                    listed_ticket_ids.add(tid)
    except Exception:
        db.rollback()

    checked_in = len([a for a in attendees if a.get("status") == "checked_in"])

    capacity = _capacity_for_event(db, event_mgt)
    claimed = int(sold or 0) + int(pending_registrations or 0)
    available = max(0, capacity - claimed) if capacity else 0
    yet_to_checkin = max(0, sold - checked_in)

    day_counts = {}
    if submissions:
        for row in submissions:
            when = getattr(row, "submission_time", None)
            if not when:
                continue
            day = when.date() if hasattr(when, "date") else when
            day_counts[day] = day_counts.get(day, 0) + 1
    else:
        for booking in active_bookings:
            when = booking.booked_at
            if not when:
                continue
            day = when.date() if hasattr(when, "date") else when
            day_counts[day] = day_counts.get(day, 0) + 1
    registration_trend = [
        {"date": day.strftime("%b %d"), "value": count}
        for day, count in sorted(day_counts.items())[-8:]
    ]
    if not registration_trend and total_registrations:
        registration_trend = [{"date": "Now", "value": total_registrations}]

    checked_in_attendees = [a for a in attendees if a.get("status") == "checked_in"]
    checked_in_attendees.sort(key=lambda row: row.get("checked_in_at") or "", reverse=True)

    return {
        "total_sales": total_sales,
        "total_registrations": total_registrations,
        "pending_registrations": pending_registrations,
        "unique_attendees": len(unique_emails),
        "tickets_sold": sold,
        "tickets_available": available,
        "ticket_capacity": capacity,
        "checked_in": checked_in,
        "yet_to_checkin": yet_to_checkin,
        "attendees_count": sold,
        "attendees": attendees,
        "checked_in_attendees": checked_in_attendees,
        "registration_trend": registration_trend,
    }


def hide_public_catalog_events(
    db: Session,
    event_ids=None,
    customer_id: Optional[str] = None,
    host_id: Optional[str] = None,
    cancel: bool = True,
    titles=None,
    hide_all_for_host: bool = False,
) -> int:
    """Unpublish public `events` rows using text id matching (live CHAR and UUID)."""
    from Models.event import Event

    matched = {}

    def remember(row):
        if row is not None:
            matched[str(row.id)] = row

    for eid in event_ids or []:
        for row in _public_event_id_matches(db, Event, eid):
            remember(row)
        compact = str(eid or "").replace("-", "").lower()
        if not compact:
            continue
        try:
            db.execute(
                text(
                    "UPDATE events SET is_published = FALSE, is_cancelled = :cnc, "
                    "updated_at = CURRENT_TIMESTAMP "
                    "WHERE lower(replace(CAST(id AS TEXT), '-', '')) = :compact"
                ),
                {"cnc": bool(cancel), "compact": compact},
            )
            db.commit()
        except Exception:
            db.rollback()

    title_list = [str(t).strip() for t in (titles or []) if str(t or "").strip()]
    owner_clauses = []
    if host_id:
        owner_clauses.append(Event.host_id == host_id)
    if customer_id:
        owner_clauses.append(Event.customer_id == customer_id)
    if title_list and owner_clauses:
        try:
            title_clauses = [func.lower(Event.title) == t.lower() for t in title_list]
            for row in db.query(Event).filter(or_(*title_clauses), or_(*owner_clauses)).all():
                remember(row)
        except Exception:
            db.rollback()

    if hide_all_for_host and owner_clauses:
        try:
            for row in db.query(Event).filter(or_(*owner_clauses)).all():
                remember(row)
        except Exception:
            db.rollback()

    hidden = 0
    for public_event in matched.values():
        public_event.is_published = False
        if cancel:
            public_event.is_cancelled = True
        public_event.updated_at = datetime.utcnow()
        hidden += 1
    if hidden:
        try:
            db.commit()
        except Exception:
            db.rollback()
            hidden = 0
    return hidden


def hide_cancelled_host_events_from_catalog(db: Session) -> int:
    """Keep Home / Category / Details in sync with cancelled host rows."""
    rows = (
        db.query(EventManagement)
        .filter(func.lower(EventManagement.event_status).in_(("cancelled", "unpublished")))
        .all()
    )
    total = 0
    for row in rows:
        total += hide_public_catalog_events(
            db,
            event_ids=[row.event_id],
            titles=[row.event_title],
            customer_id=row.customer_id,
            host_id=row.host_id,
            cancel=True,
            hide_all_for_host=False,
        )
    return total


def sync_unpublished_event_from_catalog(db: Session, event_mgt: EventManagement, cancel: bool = False):
    """Hide or cancel a public catalog row when host unpublishes or cancels."""
    from Models.event import Event

    status = (event_mgt.event_status or "draft").lower()
    should_cancel = cancel or status in ("cancelled",)
    rows = _public_event_id_matches(db, Event, event_mgt.event_id)
    if not rows:
        hide_public_catalog_events(
            db,
            event_ids=[event_mgt.event_id],
            customer_id=event_mgt.customer_id,
            host_id=event_mgt.host_id,
            cancel=should_cancel,
            titles=[event_mgt.event_title],
            hide_all_for_host=False,
        )
    else:
        for public_event in rows:
            public_event.is_published = False
            if should_cancel:
                public_event.is_cancelled = True
            public_event.updated_at = datetime.utcnow()
    db.commit()


def sync_event_visibility_to_catalog(db: Session, event_mgt: EventManagement):
    """Apply the host's Public / Private (link-only) choice to the live catalog row right away."""
    from Models.event import Event

    try:
        for public_event in _public_event_id_matches(db, Event, event_mgt.event_id):
            public_event.is_private = bool(getattr(event_mgt, "is_private", False))
            public_event.updated_at = datetime.utcnow()
        db.commit()
    except Exception as exc:
        db.rollback()
        print(f"[EVENT VISIBILITY] catalog sync failed event_id={event_mgt.event_id}: {exc}", flush=True)


def sync_published_event_to_public_catalog(db: Session, event_mgt: EventManagement):
    """
    Bridge function: When a host publishes an event, sync its details
    to the public `events` table so normal users can browse and book it.
    """
    import json
    from Models.event import Event
    from Models.event_design import EventDesign
    from Models.event_registration_settings import EventRegistrationSetting
    from Models.user import User

    design = db.query(EventDesign).filter(EventDesign.event_id == event_mgt.event_id).first()
    # Home featured uses banner_image; event details uses details_banner_image (fallback to home).
    home_banner = design.banner_image if design else None
    details_banner = (design.details_banner_image if design else None) or home_banner
    image_url = details_banner
    card_image = design.card_image if design else None

    user_acc = db.query(User).filter(
        (User.customer_id == event_mgt.customer_id) |
        (User.email == event_mgt.organizer_email.lower().strip())
    ).first()

    organizer_id = user_acc.id if user_acc else None

    start_dt = _resolve_event_start_datetime(event_mgt)
    end_dt = _effective_end_datetime(event_mgt)
    if not start_dt:
        raise ValueError("Event start date from the host is required to publish.")
    min_price = _extract_min_ticket_price(event_mgt)

    # Map design speakers/sponsors to public Event.performers/highlights JSON
    performers = []
    if design and design.speaker_details:
        for sp in (design.speaker_details or []):
            if isinstance(sp, dict) and sp.get("name"):
                performers.append({
                    "name": sp.get("name"),
                    "role": sp.get("role") or sp.get("title") or "",
                    "image_url": sp.get("photo_url") or sp.get("image_url") or ""
                })

    highlights = []
    if design and design.sponsor_details:
        for sp in (design.sponsor_details or []):
            if isinstance(sp, dict) and sp.get("name"):
                highlights.append({
                    "title": sp.get("name"),
                    "subtitle": sp.get("tier") or sp.get("category") or "",
                    "image_url": sp.get("logo_url") or sp.get("image_url") or ""
                })

    gallery_images = []
    if design and design.gallery_images:
        raw_gallery = design.gallery_images
        if isinstance(raw_gallery, str):
            try:
                raw_gallery = json.loads(raw_gallery)
            except Exception:
                raw_gallery = [raw_gallery] if raw_gallery.strip() else []
        if isinstance(raw_gallery, list):
            for item in raw_gallery:
                if isinstance(item, str) and item.strip():
                    gallery_images.append(item.strip())
                elif isinstance(item, dict):
                    url = item.get("url") or item.get("image_url") or item.get("src") or ""
                    if url:
                        gallery_images.append(str(url).strip())

    # Build terms text from policies_json
    terms_text = None
    policies = getattr(event_mgt, "policies_json", None) or {}
    if isinstance(policies, dict) and policies:
        parts = []
        for key, label in [
            ("event_policy", "Event Policy"),
            ("cancellation_policy", "Cancellation Policy"),
            ("refund_policy", "Refund Policy"),
            ("terms_and_conditions", "Terms & Conditions"),
            ("privacy_policy", "Privacy Policy"),
            ("age_policy", "Age / Entry Policy"),
        ]:
            val = policies.get(key)
            if val and str(val).strip():
                parts.append(f"{label}:\n{str(val).strip()}")
        if parts:
            terms_text = "\n\n".join(parts)

    reg_settings = db.query(EventRegistrationSetting).filter(
        EventRegistrationSetting.event_id == event_mgt.event_id
    ).first()
    if not terms_text and reg_settings and reg_settings.cancellation_policy:
        terms_text = reg_settings.cancellation_policy

    description = design.about_event if (design and design.about_event) else None

    ticket_types = event_mgt.tickets_json
    if ticket_types and not isinstance(ticket_types, str):
        ticket_types = json.dumps(ticket_types)

    public_event = db.query(Event).filter(Event.id == event_mgt.event_id).first()
    was_published = bool(public_event and public_event.is_published)
    if not public_event:
        public_event = Event(
            id=event_mgt.event_id,
            title=event_mgt.event_title or "Untitled Event",
            description=description,
            location=event_mgt.venue or event_mgt.address or "Chennai",
            venue=event_mgt.venue,
            latitude=getattr(event_mgt, "latitude", None),
            longitude=getattr(event_mgt, "longitude", None),
            place_id=getattr(event_mgt, "place_id", None),
            category=normalize_category(event_mgt.event_category) or event_mgt.event_category,
            image_url=image_url or "images/hero-event.jpg",
            home_banner=home_banner or image_url or "images/hero-event.jpg",
            card_image=card_image,
            start_date=start_dt,
            end_date=end_dt,
            price=min_price,
            event_format=event_mgt.event_mode or "In-person",
            duration=getattr(event_mgt, "duration", None),
            is_published=True,
            is_cancelled=False,
            is_private=bool(getattr(event_mgt, "is_private", False)),
            customer_id=event_mgt.customer_id,
            host_id=event_mgt.host_id,
            organizer_id=organizer_id,
            performers=json.dumps(performers) if performers else None,
            highlights=json.dumps(highlights) if highlights else None,
            gallery_images=json.dumps(gallery_images) if gallery_images else None,
            ticket_types=ticket_types,
            terms=terms_text,
        )
        db.add(public_event)
    else:
        public_event.title = event_mgt.event_title or public_event.title
        public_event.description = description or public_event.description
        public_event.location = event_mgt.venue or event_mgt.address or public_event.location
        public_event.venue = event_mgt.venue or public_event.venue
        if getattr(event_mgt, "latitude", None) is not None:
            public_event.latitude = event_mgt.latitude
        if getattr(event_mgt, "longitude", None) is not None:
            public_event.longitude = event_mgt.longitude
        if getattr(event_mgt, "place_id", None):
            public_event.place_id = event_mgt.place_id
        public_event.category = normalize_category(event_mgt.event_category) or event_mgt.event_category or public_event.category
        public_event.event_format = event_mgt.event_mode or public_event.event_format
        public_event.duration = getattr(event_mgt, "duration", None)
        if image_url:
            public_event.image_url = image_url
        if home_banner:
            public_event.home_banner = home_banner
        elif image_url:
            public_event.home_banner = image_url
        if card_image:
            public_event.card_image = card_image
        elif design and design.card_image:
            public_event.card_image = design.card_image
        public_event.start_date = start_dt
        if end_dt:
            public_event.end_date = end_dt
        public_event.price = min_price
        public_event.is_published = True
        public_event.is_cancelled = False
        public_event.is_private = bool(getattr(event_mgt, "is_private", False))
        public_event.customer_id = event_mgt.customer_id
        public_event.host_id = event_mgt.host_id
        if organizer_id:
            public_event.organizer_id = organizer_id
        public_event.performers = json.dumps(performers) if performers else None
        public_event.highlights = json.dumps(highlights) if highlights else None
        public_event.gallery_images = json.dumps(gallery_images) if gallery_images else None
        if ticket_types:
            public_event.ticket_types = ticket_types
        public_event.terms = terms_text

    try:
        from Utils.event_slug import ensure_event_slug

        ensure_event_slug(db, public_event)
    except Exception as exc:
        print(f"[EVENT PUBLISH] slug failed event_id={event_mgt.event_id}: {exc}", flush=True)
    public_event.updated_at = datetime.utcnow()
    db.commit()

    if not was_published:
        try:
            from Services.notifications import ensure_published_event_announcement
            ensure_published_event_announcement(
                db,
                event_id=event_mgt.event_id,
                title=public_event.title or event_mgt.event_title or "Untitled Event",
                venue=event_mgt.venue or public_event.venue,
                address=event_mgt.address,
                location=public_event.location,
                publisher_customer_id=event_mgt.customer_id,
                event=public_event,
            )
        except Exception as exc:
            print(f"[EVENT PUBLISH] announcement failed event_id={event_mgt.event_id}: {exc}", flush=True)


# ── Schemas ───────────────────────────────────────────────────────────────────
class SaveManageEventRequest(BaseModel):
    event_id: Optional[str] = None
    organizer_email: str
    event_title: Optional[str] = None
    event_category: Optional[str] = None
    event_type: Optional[str] = None
    event_mode: Optional[str] = None
    event_start_date: Optional[str] = None
    event_end_date: Optional[str] = None
    event_start_time: Optional[str] = None
    event_end_time: Optional[str] = None
    duration: Optional[str] = None
    venue: Optional[str] = None
    address: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    place_id: Optional[str] = None
    organizer_name: Optional[str] = None
    organizer_phone: Optional[str] = None
    event_status: Optional[str] = None
    tickets_json: Optional[List[Dict[str, Any]]] = None
    agenda_json: Optional[List[Dict[str, Any]]] = None
    policies_json: Optional[Dict[str, Any]] = None
    about_event: Optional[str] = None
    is_private: Optional[bool] = None
    # Private events only: another host's public event to link to ("" clears the link).
    linked_event_id: Optional[str] = Field(None, max_length=64)
    # Explicit "Update" on a published event: refresh the public event page now (no OTP republish).
    sync_live: Optional[bool] = None


class SaveEventDesignRequest(BaseModel):
    event_id: Optional[str] = None
    organizer_email: str
    banner_image: Optional[str] = None
    details_banner_image: Optional[str] = None
    card_image: Optional[str] = None
    logo: Optional[str] = None
    theme_color: Optional[str] = "#2563eb"
    font: Optional[str] = "Grift"
    gallery_images: Optional[List[Any]] = None
    about_event: Optional[str] = None
    highlights: Optional[str] = None
    speaker_details: Optional[List[Dict[str, Any]]] = None
    sponsor_details: Optional[List[Dict[str, Any]]] = None
    social_links: Optional[Dict[str, Any]] = None
    custom_sections: Optional[List[Dict[str, Any]]] = None
    ad_items: Optional[List[Dict[str, Any]]] = None
    performers_title: Optional[str] = None
    ticket_template_id: Optional[str] = None
    ticket_layout_json: Optional[Dict[str, Any]] = None
    ticket_layout_draft_json: Optional[Dict[str, Any]] = None
    publish_ticket_layout: Optional[bool] = False
    sync_live: Optional[bool] = False


class SaveRegistrationFormRequest(BaseModel):
    event_id: Optional[str] = None
    organizer_email: str
    form_json: Optional[Any] = None
    questions_json: Optional[Any] = None
    required_fields: Optional[List[str]] = None
    field_order: Optional[List[str]] = None
    settings_json: Optional[Dict[str, Any]] = None
    published: Optional[bool] = False


class SaveExhibitorRequest(BaseModel):
    exhibitor_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    company_name: str
    contact_name: Optional[str] = None
    contact_email: Optional[str] = None
    contact_phone: Optional[str] = None
    category: Optional[str] = "General"
    package: Optional[str] = "Standard"
    notes: Optional[str] = None
    status: Optional[str] = "pending"


class SaveGateRequest(BaseModel):
    gate_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    gate_name: str
    gate_code: Optional[str] = None
    gate_description: Optional[str] = None
    status: Optional[str] = "Active"


class SaveScannerRequest(BaseModel):
    scanner_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    name: str
    gate_id: str
    passcode: str
    status: Optional[str] = "Live Scanning"
    scans_processed: Optional[int] = 0


class SaveRegistrationSettingsRequest(BaseModel):
    settings_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    registration_status: Optional[str] = "open"
    registration_start_date: Optional[str] = None
    registration_end_date: Optional[str] = None
    max_capacity: Optional[int] = 0
    allow_waitlist: Optional[bool] = False
    approval_required: Optional[bool] = False
    registration_type: Optional[str] = "free"
    auto_confirmation: Optional[bool] = True
    confirmation_email: Optional[bool] = True
    cancellation_policy: Optional[str] = None
    status: Optional[str] = "active"


class SaveRegistrationTicketRequest(BaseModel):
    ticket_id: Optional[str] = None
    settings_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    ticket_name: str
    ticket_type: Optional[str] = "standard"
    price: Optional[float] = 0.0
    quantity: Optional[int] = 0
    sales_start: Optional[str] = None
    sales_end: Optional[str] = None
    description: Optional[str] = None
    available_seats: Optional[int] = None
    status: Optional[str] = "active"


class SaveRegistrationRequest(BaseModel):
    registration_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    ticket_id: Optional[str] = None
    attendee_name: str
    attendee_email: str
    attendee_phone: Optional[str] = None
    registration_number: Optional[str] = None
    status: Optional[str] = "pending"
    payment_status: Optional[str] = "pending"
    checkin_status: Optional[str] = "pending"
    notes: Optional[str] = None


class SaveCommunicationRequest(BaseModel):
    communication_id: Optional[str] = None
    event_id: Optional[str] = None
    organizer_email: str
    audience: Optional[str] = "all_tickets"
    channel: Optional[str] = "email"
    subject: str
    message: str
    attachment_url: Optional[str] = None
    schedule_date: Optional[str] = None
    schedule_time: Optional[str] = None
    status: Optional[str] = "scheduled"
    delivery_status: Optional[str] = "pending"


class SaveCheckinRequest(BaseModel):
    event_id: Optional[str] = None
    organizer_email: str
    registration_id: Optional[str] = None
    attendee_name: Optional[str] = None
    attendee_email: Optional[str] = None
    qr_token: Optional[str] = None
    ticket_code: Optional[str] = None
    scan_method: Optional[str] = "manual"
    status: Optional[str] = "checked_in"
    notes: Optional[str] = None
    scanned_by: Optional[str] = None
    session_id: Optional[str] = None


# ── Endpoints ─────────────────────────────────────────────────────────────────

@router.post("/manage")
def save_manage_event(
    payload: SaveManageEventRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """UPSERT endpoint for Manage Event step with VERIFIED-only publish gate."""
    customer_id, host_id = resolve_host_identifiers(db, payload.organizer_email, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)

    # ── PUBLISH VERIFICATION GATE (backend-enforced) ─────────────────────────
    requested_publish = (
        payload.event_status
        and isinstance(payload.event_status, str)
        and payload.event_status.lower() in ("published", "publish", "live")
    )

    org_acc = db.query(OrganizerAccount).filter(
        (OrganizerAccount.email == email_clean) |
        (OrganizerAccount.customer_id == customer_id) |
        (OrganizerAccount.host_id == host_id)
    ).first()

    public_ver_status = to_public_verification_status(org_acc.status if org_acc else None)
    rejection_reason = org_acc.rejection_reason if org_acc else None

    if requested_publish:
        # Gate #1: must be authenticated (not anonymous)
        if not current_user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication required to publish an event."
            )
        if current_user.email.lower() != email_clean:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You can only publish events for your own organizer account."
            )
        # Gate #2 (optional): organizer KYC — admins may publish without host KYC
        if ORGANIZER_VERIFICATION_REQUIRED and not getattr(current_user, "is_admin", False):
            if not org_acc:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Please complete organizer verification before publishing an event."
                )
            if not is_organizer_verified(org_acc.status):
                msg_map = {
                    "NOT_SUBMITTED": "Please complete organizer verification before publishing an event.",
                    "PENDING": "Your organizer verification is currently under review. You can publish this event after verification is approved.",
                    "REJECTED": f"Your organizer verification was rejected. {rejection_reason or 'Please update your verification details and resubmit.'}"
                }
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=msg_map.get(public_ver_status, "Organizer verification required before publishing.")
                )

    event = _lookup_event_by_id(db, payload.event_id)
    if event:
        owner_ok = _event_owned(event, email_clean, customer_id, host_id, current_user)
        if not owner_ok:
            if requested_publish or current_user:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You do not own this event and cannot modify or publish it.",
                )
            event = None
    if event and is_cleared_host_event(event):
        event = None

    if not event:
        event = find_working_event(db, email_clean, customer_id, host_id)
        # Do not reuse an ended/cancelled event as a new draft — create a fresh row.
        if event and is_cleared_host_event(event):
            event = None
        elif event and compute_event_lifecycle(event) == "ended":
            if not payload.event_id or str(payload.event_id) != str(event.event_id):
                event = None

    if not event:
        active = find_blocking_active_event(db, email_clean, customer_id, host_id)
        if active:
            if requested_publish:
                raise HTTPException(status_code=409, detail=ACTIVE_EVENT_BLOCK_MESSAGE)
            event = active
        else:
            event = EventManagement(
                event_id=uuid.uuid4(),
                organizer_email=email_clean,
                event_title=payload.event_title or "My New Event",
                event_status="draft",
            )
            db.add(event)

    if requested_publish:
        assert_can_publish_event(db, email_clean, customer_id, host_id, event)

    # Update attributes in place (UPSERT)
    event.customer_id = customer_id
    event.host_id = host_id
    if payload.event_title: event.event_title = sanitize_text(payload.event_title, max_length=200)
    if payload.event_category:
        # normalize_category maps presets, accepts custom host-typed names, and
        # rejects the Manage "Others" placeholder so it is never stored.
        _cat = normalize_category(payload.event_category)
        if _cat:
            event.event_category = _cat
    if payload.event_type: event.event_type = sanitize_text(payload.event_type, max_length=80)
    if payload.event_mode: event.event_mode = sanitize_text(payload.event_mode, max_length=80)
    if payload.venue:
        event.venue = sanitize_venue_address(payload.venue, max_length=300) or event.venue
    if payload.address:
        event.address = sanitize_venue_address(payload.address, max_length=400) or event.address
    lat, lon = parse_venue_coords(payload.latitude, payload.longitude)
    if lat is not None:
        saved_addr = (
            sanitize_venue_address(payload.venue, max_length=300)
            or event.venue
            or sanitize_venue_address(payload.address, max_length=400)
            or event.address
        )
        if not saved_addr:
            raise HTTPException(status_code=400, detail="Venue address is required when saving a location.")
        event.latitude = lat
        event.longitude = lon
    if payload.place_id is not None:
        event.place_id = sanitize_place_id(payload.place_id)
    if payload.organizer_name: event.organizer_name = payload.organizer_name
    if payload.organizer_phone: event.organizer_phone = payload.organizer_phone
    if payload.is_private is not None:
        event.is_private = bool(payload.is_private)
    if payload.linked_event_id is not None or payload.is_private is False:
        from Services import event_links as link_svc
        wanted = payload.linked_event_id if payload.linked_event_id is not None else getattr(event, "linked_event_id", None)
        try:
            link_svc.set_link(db, event, wanted, bool(getattr(event, "is_private", False)))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    if payload.event_status:
        incoming = payload.event_status.lower()
        current = (event.event_status or "draft").lower()
        if incoming in ("published", "publish", "live"):
            if requested_publish:
                event.event_status = "published"
                event.published_at = getattr(event, "published_at", None) or datetime.utcnow()
        elif incoming in ("unpublished", "cancelled"):
            event.event_status = incoming
        elif incoming == "draft" and current != "published":
            event.event_status = "draft"
    if payload.event_start_time is not None: event.event_start_time = payload.event_start_time
    if payload.event_end_time is not None: event.event_end_time = payload.event_end_time
    if payload.duration is not None:
        event.duration = sanitize_text(payload.duration, max_length=20) or None
    if payload.event_start_date:
        try:
            event.event_start_date = _parse_incoming_datetime(payload.event_start_date)
        except Exception:
            pass
    if payload.event_end_date:
        try:
            event.event_end_date = _parse_incoming_datetime(payload.event_end_date)
        except Exception:
            pass
    # Do not invent start+4h when end is blank — that prematurely ended live events.
    if payload.tickets_json is not None:
        from Services.ticket_pricing import is_members_offer, normalize_ticket_list
        event.tickets_json = normalize_ticket_list(payload.tickets_json, event.tickets_json)
        if not getattr(event, "members_key", None) and any(is_members_offer(t) for t in event.tickets_json or []):
            event.members_key = secrets.token_urlsafe(12)
    if payload.agenda_json is not None: event.agenda_json = payload.agenda_json
    if payload.policies_json is not None:
        policies = dict(payload.policies_json)
        raw_purchase = policies.get("_ticket_purchase") if isinstance(policies.get("_ticket_purchase"), dict) else policies
        mode = str((raw_purchase or {}).get("mode") or "single").strip().lower()
        if mode not in ("single", "multiple"):
            mode = "single"
        try:
            limit = int((raw_purchase or {}).get("per_person_limit") or 1)
        except (TypeError, ValueError):
            limit = 1
        if mode == "single":
            limit = 1
        else:
            limit = max(2, min(limit, 20))
        purchase = {"mode": mode, "per_person_limit": limit}
        note = sanitize_text(str((raw_purchase or {}).get("price_note") or ""), max_length=200)
        if note:
            purchase["price_note"] = note
        if mode == "multiple":
            from APIs.events import _normalize_bulk_offers
            offers = _normalize_bulk_offers((raw_purchase or {}).get("bulk_offers"), limit)
            if offers:
                purchase["bulk_offers"] = offers
        policies["_ticket_purchase"] = purchase
        if "_coupons" in policies:
            from Services.ticket_pricing import normalize_coupons
            policies["_coupons"] = normalize_coupons(policies.get("_coupons"))
        event.policies_json = policies
    event.updated_at = datetime.utcnow()

    if payload.about_event is not None:
        design = db.query(EventDesign).filter(EventDesign.event_id == event.event_id).first()
        if not design:
            design = EventDesign(
                design_id=uuid.uuid4(),
                event_id=event.event_id,
                customer_id=customer_id,
                host_id=host_id,
            )
            db.add(design)
        design.about_event = sanitize_rich_text(payload.about_event, max_length=20000) or None
        design.customer_id = customer_id
        design.host_id = host_id
        design.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(event)

    status_lower = (event.event_status or "draft").lower()
    catalog_synced = True
    catalog_sync_error = None
    if status_lower in ("draft", "cancelled", "unpublished"):
        try:
            sync_unpublished_event_from_catalog(db, event)
        except Exception as exc:
            catalog_synced = False
            catalog_sync_error = str(exc)
            print(f"[EVENT PUBLISH] unpublish catalog sync failed event_id={event.event_id}: {exc}", flush=True)
    elif requested_publish:
        try:
            sync_published_event_to_public_catalog(db, event)
            print(
                f"[EVENT PUBLISH] catalog synced event_id={event.event_id} "
                f"title={event.event_title!r} status={event.event_status}",
                flush=True,
            )
        except Exception as exc:
            catalog_synced = False
            catalog_sync_error = str(exc)
            print(f"[EVENT PUBLISH] catalog sync failed event_id={event.event_id}: {exc}", flush=True)
    elif payload.sync_live and status_lower == "published":
        try:
            sync_published_event_to_public_catalog(db, event)
        except Exception as exc:
            db.rollback()
            catalog_synced = False
            catalog_sync_error = str(exc)
            print(f"[EVENT UPDATE] live catalog sync failed event_id={event.event_id}: {exc}", flush=True)
    elif payload.is_private is not None:
        sync_event_visibility_to_catalog(db, event)

    life = _lifecycle_payload(event, db, email_clean, customer_id, host_id)
    return {
        "status": "success",
        "message": "Manage event details saved (UPSERT)",
        "event_id": str(event.event_id),
        "customer_id": event.customer_id,
        "host_id": event.host_id,
        "catalog_synced": catalog_synced,
        "catalog_sync_error": catalog_sync_error,
        **life,
        "organizer_verification": {
            "verification_status": public_ver_status,
            "can_publish_events": bool(
                getattr(current_user, "is_admin", False)
                or is_organizer_verified(org_acc.status if org_acc else None)
            ),
            "rejection_reason": rejection_reason
        },
        "event": {
            "event_id": str(event.event_id),
            "event_title": event.event_title,
            "slug": _catalog_slug_for_event(db, event.event_id),
            "event_category": event.event_category,
            "event_mode": event.event_mode,
            "venue": event.venue,
            "latitude": getattr(event, "latitude", None),
            "longitude": getattr(event, "longitude", None),
            "place_id": getattr(event, "place_id", None),
            "event_status": event.event_status,
            "is_private": bool(getattr(event, "is_private", False)),
            "members_key": getattr(event, "members_key", None),
            **_event_link_summary(db, event),
            "duration": getattr(event, "duration", None),
            "tickets": event.tickets_json,
            "agenda": event.agenda_json,
            "policies": event.policies_json,
            "updated_at": event.updated_at.isoformat() if event.updated_at else None
        }
    }


def _compact_layout_event_id(value) -> str:
    return str(value or "").replace("-", "").strip().lower()


def _ticket_layout_stamp_ok(layout, event) -> bool:
    """Reject a canvas that was saved for a different host's event."""
    if not isinstance(layout, dict) or event is None:
        return True
    stamped = _compact_layout_event_id(layout.get("event_id"))
    if not stamped:
        return True
    allowed = {
        _compact_layout_event_id(getattr(event, "event_id", None)),
        _compact_layout_event_id(getattr(event, "linked_event_id", None)),
    }
    allowed.discard("")
    return stamped in allowed


def _bind_ticket_layout_to_host_event(layout: dict, event) -> dict:
    """Stamp Admin Hosting event ids onto a published/draft canvas.

    Action 360 website tickets look up this canvas by host event_id or the
    public linked_event_id. Other hosts get the same stamp for their own event.
    """
    if not isinstance(layout, dict) or event is None:
        return layout
    layout["event_id"] = str(event.event_id)
    linked = str(getattr(event, "linked_event_id", None) or "").strip()
    if linked:
        layout["linked_event_id"] = linked
    else:
        layout.pop("linked_event_id", None)
    return layout


@router.post("/design")
def save_event_design(
    payload: SaveEventDesignRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """UPSERT endpoint for Event Design step.

    Ticket draft / publish writes are bound to the requested event_id. They
    must never fall back to another host's (or even this host's other) event.
    """
    customer_id, host_id = resolve_host_identifiers(db, payload.organizer_email, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)
    ticket_write = bool(
        payload.ticket_layout_draft_json is not None
        or payload.ticket_layout_json is not None
        or payload.publish_ticket_layout
    )
    requested_id = str(payload.event_id or "").strip()

    event = _lookup_event_by_id(db, payload.event_id) if requested_id else None
    if requested_id and event is None:
        raise HTTPException(status_code=404, detail="Event not found.")
    if event and not _event_owned(event, email_clean, customer_id, host_id, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not own this event.")
    if event and is_cleared_host_event(event):
        raise HTTPException(status_code=404, detail="This event is no longer available for design edits.")
    if not event:
        if ticket_write:
            raise HTTPException(
                status_code=400,
                detail="event_id is required to save this event's ticket design.",
            )
        event = find_working_event(db, email_clean, customer_id, host_id)
        if event and is_cleared_host_event(event):
            event = None
    if not event:
        raise HTTPException(
            status_code=404,
            detail="Save Manage details first before saving Design. No event exists for this host.",
        )

    design = _event_design_row(db, event)
    if not design:
        design = EventDesign(
            design_id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=event.customer_id or customer_id,
            host_id=event.host_id or host_id
        )
        db.add(design)

    design.customer_id = event.customer_id or customer_id
    design.host_id = event.host_id or host_id
    if payload.banner_image: design.banner_image = payload.banner_image
    if payload.details_banner_image is not None:
        design.details_banner_image = payload.details_banner_image or None
    if payload.card_image is not None: design.card_image = payload.card_image or None
    if payload.logo: design.logo = payload.logo
    if payload.theme_color: design.theme_color = payload.theme_color
    if payload.font: design.font = payload.font
    if payload.gallery_images is not None: design.gallery_images = payload.gallery_images
    # Ad Running creatives are stored in custom_sections (no extra DB column needed).
    if payload.ad_items is not None:
        cleaned_ads = []
        for item in payload.ad_items or []:
            if not isinstance(item, dict):
                continue
            url = str(item.get("url") or item.get("src") or "").strip()
            if not url:
                continue
            media_type = str(item.get("type") or "").strip().lower()
            if media_type not in ("image", "video"):
                media_type = "video" if any(url.lower().endswith(ext) for ext in (".mp4", ".webm", ".mov")) else "image"
            cleaned_ads.append({
                "type": media_type,
                "url": url,
                "title": str(item.get("title") or "").strip()[:120],
            })
        design.custom_sections = cleaned_ads
    if payload.about_event is not None: design.about_event = sanitize_rich_text(payload.about_event, max_length=20000) or None
    if payload.highlights: design.highlights = payload.highlights
    if payload.speaker_details is not None: design.speaker_details = payload.speaker_details
    if payload.sponsor_details is not None: design.sponsor_details = payload.sponsor_details
    if payload.social_links is not None: design.social_links = payload.social_links
    if payload.custom_sections is not None: design.custom_sections = payload.custom_sections
    if payload.performers_title is not None:
        cleaned_title = str(payload.performers_title).strip()
        design.performers_title = cleaned_title or None

    from Services.ticket_templates import normalize_ticket_layout, ticket_layout_publish_error
    premium = _organizer_is_premium(db, email_clean, customer_id, host_id)

    if payload.ticket_layout_draft_json is not None and not _ticket_layout_stamp_ok(
        payload.ticket_layout_draft_json, event
    ):
        raise HTTPException(
            status_code=400,
            detail="That ticket design belongs to a different event.",
        )
    if payload.ticket_layout_json is not None and not _ticket_layout_stamp_ok(
        payload.ticket_layout_json, event
    ):
        raise HTTPException(
            status_code=400,
            detail="That ticket design belongs to a different event.",
        )

    # Draft autosave — does not change attendee/PDF layout until publish.
    if payload.ticket_layout_draft_json is not None:
        draft_src = (
            payload.ticket_layout_draft_json
            if isinstance(payload.ticket_layout_draft_json, dict)
            else {}
        )
        tid = payload.ticket_template_id
        if not tid and isinstance(draft_src, dict):
            tid = draft_src.get("template_id")
        if not tid:
            tid = design.ticket_template_id
        draft_layout = normalize_ticket_layout(
            draft_src,
            template_id=tid,
            is_premium=premium,
        )
        design.ticket_layout_draft_json = _bind_ticket_layout_to_host_event(draft_layout, event)
        design.ticket_template_id = draft_layout["template_id"]

    # Explicit publish (Update tickets) copies draft → published layout used by attendee PDFs.
    if payload.publish_ticket_layout:
        publish_src = (
            design.ticket_layout_draft_json
            if isinstance(design.ticket_layout_draft_json, dict)
            else (
                payload.ticket_layout_json
                if isinstance(payload.ticket_layout_json, dict)
                else (design.ticket_layout_json if isinstance(design.ticket_layout_json, dict) else {})
            )
        )
        tid = payload.ticket_template_id or (
            publish_src.get("template_id") if isinstance(publish_src, dict) else None
        ) or design.ticket_template_id
        published = normalize_ticket_layout(
            publish_src if isinstance(publish_src, dict) else {},
            template_id=tid,
            is_premium=premium,
        )
        publish_error = ticket_layout_publish_error(published)
        if publish_error:
            raise HTTPException(status_code=400, detail=publish_error)
        published = _bind_ticket_layout_to_host_event(published, event)
        design.ticket_template_id = published["template_id"]
        design.ticket_layout_json = published
        design.ticket_layout_draft_json = published
    elif payload.ticket_layout_json is not None and payload.ticket_layout_draft_json is None:
        # Legacy path: direct layout write still publishes (older clients).
        layout_src = (
            payload.ticket_layout_json
            if isinstance(payload.ticket_layout_json, dict)
            else (design.ticket_layout_json if isinstance(design.ticket_layout_json, dict) else {})
        )
        tid = payload.ticket_template_id
        if not tid and isinstance(layout_src, dict):
            tid = layout_src.get("template_id")
        if not tid:
            tid = design.ticket_template_id
        layout = normalize_ticket_layout(
            layout_src,
            template_id=tid,
            is_premium=premium,
        )
        layout = _bind_ticket_layout_to_host_event(layout, event)
        design.ticket_template_id = layout["template_id"]
        design.ticket_layout_json = layout
        if design.ticket_layout_draft_json is None:
            design.ticket_layout_draft_json = layout

    design.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(design)

    catalog_synced = True
    catalog_sync_error = None
    if payload.sync_live and (event.event_status or "").lower() == "published":
        try:
            sync_published_event_to_public_catalog(db, event)
        except Exception as exc:
            db.rollback()
            catalog_synced = False
            catalog_sync_error = str(exc)
            print(f"[EVENT UPDATE] design catalog sync failed event_id={event.event_id}: {exc}", flush=True)

    premium = _organizer_is_premium(db, email_clean, customer_id, host_id)
    return {
        "status": "success",
        "message": "Event design details saved (UPSERT)",
        "design_id": str(design.design_id),
        "event_id": str(event.event_id),
        "customer_id": design.customer_id,
        "host_id": design.host_id,
        "is_premium": premium,
        "catalog_synced": catalog_synced,
        "catalog_sync_error": catalog_sync_error,
        "design": {
            "design_id": str(design.design_id),
            "theme_color": design.theme_color,
            "banner_image": design.banner_image,
            "details_banner_image": design.details_banner_image,
            "card_image": design.card_image,
            "speaker_details": design.speaker_details,
            "sponsor_details": design.sponsor_details,
            "gallery_images": design.gallery_images,
            "ad_items": design.custom_sections if isinstance(design.custom_sections, list) else [],
            "performers_title": design.performers_title,
            "ticket_template_id": design.ticket_template_id or "classic",
            "ticket_layout_json": design.ticket_layout_json,
            "ticket_layout_draft_json": design.ticket_layout_draft_json,
            "updated_at": design.updated_at.isoformat() if design.updated_at else None
        }
    }


@router.post("/upload-asset")
async def upload_design_asset(
    email: str = Form(...),
    asset_type: str = Form(...),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Upload banner, sponsor logo, artist photo, or gallery image for event design."""
    email_clean = _bound_email(email, current_user)

    if current_user and current_user.email.lower() != email_clean:
        raise HTTPException(status_code=403, detail="You can only upload assets for your own account.")

    allowed_types = {
        "banner",
        "details_banner",
        "card_image",
        "sponsor_logo",
        "artist_photo",
        "gallery",
        "ad_image",
        "ad_video",
        "ticket",
        "ticket_bg",
        "logo",
        "payment_qr",
    }
    if asset_type not in allowed_types:
        raise HTTPException(status_code=400, detail=f"Invalid asset_type. Allowed: {', '.join(sorted(allowed_types))}")

    is_video = asset_type == "ad_video"
    filename = file.filename or (f"{asset_type}.mp4" if is_video else f"{asset_type}.jpg")
    if is_video:
        lower_name = filename.lower()
        if not lower_name.endswith((".mp4", ".webm", ".mov")):
            raise HTTPException(status_code=400, detail="Ad video must be MP4, WEBM, or MOV.")
    elif not is_allowed_image_filename(filename):
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_TYPE_MESSAGE)

    contents = await file.read()
    min_bytes, max_bytes, size_message = ASSET_FILE_LIMITS.get(
        asset_type, (0, MAX_IMAGE_BYTES, INVALID_IMAGE_SIZE_MESSAGE)
    )
    if len(contents) < min_bytes or len(contents) > max_bytes:
        raise HTTPException(status_code=400, detail=size_message)
    if not is_video and not is_allowed_image_bytes(contents, file.content_type or ""):
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_TYPE_MESSAGE)

    from Services.file_storage import public_url, store_bytes, store_public_image
    from Services import r2_storage

    # Ticket backgrounds (and other public design assets) prefer R2 CDN URLs so
    # attendee website tickets, PDFs, email, and WhatsApp can all load the same image.
    use_public_cdn = asset_type in {
        "banner",
        "details_banner",
        "card_image",
        "sponsor_logo",
        "artist_photo",
        "gallery",
        "ad_image",
        "ad_video",
        "ticket",
        "ticket_bg",
        "logo",
        "payment_qr",
    } and r2_storage.is_configured()

    try:
        if is_video and use_public_cdn:
            file_url = r2_storage.upload_public_file(
                data=contents,
                filename=filename,
                content_type=file.content_type or "video/mp4",
                purpose=asset_type,
                owner_customer_id=current_user.customer_id if current_user else None,
            )
        elif use_public_cdn:
            file_url = store_public_image(
                db,
                data=contents,
                filename=filename,
                content_type=file.content_type,
                purpose=asset_type,
                owner_customer_id=current_user.customer_id if current_user else None,
                owner_email=email_clean,
            )
        else:
            # Videos can be up to ASSET_FILE_LIMITS size; encrypted DB default is 5MB.
            stored = store_bytes(
                db,
                data=contents,
                filename=filename,
                content_type=file.content_type or ("video/mp4" if is_video else None),
                kind="event_media",
                purpose=asset_type,
                owner_customer_id=current_user.customer_id if current_user else None,
                owner_email=email_clean,
                max_bytes=max_bytes if is_video else None,
            )
            file_url = public_url(stored)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    db.commit()
    return {
        "message": f"{asset_type.replace('_', ' ').title()} uploaded successfully.",
        "file_url": file_url,
        "asset_type": asset_type,
    }


@router.post("/registration-form")
def save_registration_form(
    payload: SaveRegistrationFormRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """UPSERT endpoint for Registration Form Builder step."""
    customer_id, host_id = resolve_host_identifiers(db, payload.organizer_email, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)

    event = _lookup_event_by_id(db, payload.event_id)
    if event and not _event_owned(event, email_clean, customer_id, host_id, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not own this event.")
    if event and is_cleared_host_event(event):
        event = None
    if not event:
        event = find_working_event(db, email_clean, customer_id, host_id)
    if event and is_cleared_host_event(event):
        event = None
    if not event:
        raise HTTPException(
            status_code=404,
            detail="Save Manage details first before saving the registration form. No event exists for this host.",
        )

    reg_form = db.query(EventRegistrationForm).filter(EventRegistrationForm.event_id == event.event_id).first()
    if not reg_form:
        reg_form = EventRegistrationForm(
            form_id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=customer_id,
            host_id=host_id
        )
        db.add(reg_form)

    reg_form.customer_id = customer_id
    reg_form.host_id = host_id
    if payload.form_json is not None: reg_form.form_json = payload.form_json
    if payload.questions_json is not None: reg_form.questions_json = payload.questions_json
    if payload.required_fields is not None: reg_form.required_fields = payload.required_fields
    if payload.field_order is not None: reg_form.field_order = payload.field_order
    if payload.settings_json is not None: reg_form.settings_json = payload.settings_json
    if payload.published is not None: reg_form.published = payload.published
    reg_form.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(reg_form)

    return {
        "status": "success",
        "message": "Registration form details saved (UPSERT)",
        "form_id": str(reg_form.form_id),
        "event_id": str(event.event_id),
        "customer_id": reg_form.customer_id,
        "host_id": reg_form.host_id,
        "published": reg_form.published,
        "form": {
            "form_id": str(reg_form.form_id),
            "questions_count": form_questions_count(reg_form.questions_json) if reg_form.questions_json else 0,
            "published": reg_form.published,
            "updated_at": reg_form.updated_at.isoformat() if reg_form.updated_at else None
        }
    }


@router.get("/current")
def get_current_host_event(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None, description="Load this host's event when provided"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Retrieve full event data across all 3 steps for the host."""
    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    event = None
    requested = _lookup_event_by_id(db, event_id) if event_id else None
    if requested:
        if not _event_owned(requested, email_clean, customer_id, host_id, current_user):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not own this event.",
            )
        if not is_cleared_host_event(requested):
            event = requested
    if event is None:
        event = find_working_event(db, email_clean, customer_id, host_id)
    if event and is_cleared_host_event(event):
        event = None
    any_active = find_blocking_active_event(db, email_clean, customer_id, host_id)

    if not event:
        return {
            "has_event": False,
            "customer_id": customer_id,
            "host_id": host_id,
            "lifecycle": None,
            "can_publish_new": True,
            "can_publish_this": True,
            "can_create_new": True,
            "blocking_event_id": None,
            "event": None,
            "design": None,
            "registration_form": None,
            "subscription_tier": _organizer_subscription_tier(db, email_clean, customer_id, host_id),
            "is_premium": _organizer_is_premium(db, email_clean, customer_id, host_id),
            "ticket_templates": list_templates_public(),
        }

    design = _event_design_row(db, event)
    reg_form = db.query(EventRegistrationForm).filter(EventRegistrationForm.event_id == event.event_id).first()
    life = _lifecycle_payload(event, db, email_clean, customer_id, host_id)
    start_local = life.get("event_start_date_local")
    end_local = life.get("event_end_date_local")

    return {
        "has_event": True,
        "customer_id": customer_id,
        "host_id": host_id,
        **life,
        "has_active_event": any_active is not None,
        "event": {
            "event_id": str(event.event_id),
            "customer_id": event.customer_id or customer_id,
            "host_id": event.host_id or host_id,
            "event_title": event.event_title,
            "slug": _catalog_slug_for_event(db, event.event_id),
            "event_category": event.event_category,
            "event_mode": event.event_mode,
            "event_type": event.event_type,
            "venue": event.venue,
            "address": event.address,
            "latitude": event.latitude,
            "longitude": event.longitude,
            "place_id": getattr(event, "place_id", None),
            "organizer_name": event.organizer_name,
            "organizer_email": event.organizer_email,
            "organizer_phone": event.organizer_phone,
            "event_status": event.event_status,
            "is_private": bool(getattr(event, "is_private", False)),
            "members_key": getattr(event, "members_key", None),
            **_event_link_summary(db, event),
            "lifecycle": life["lifecycle"],
            "event_start_date": start_local,
            "event_end_date": end_local,
            "event_start_time": event.event_start_time,
            "event_end_time": event.event_end_time,
            "duration": getattr(event, "duration", None),
            "tickets": event.tickets_json,
            "agenda": event.agenda_json,
            "policies": event.policies_json,
            "updated_at": event.updated_at.isoformat() if event.updated_at else None,
        },
        "design": {
            "design_id": str(design.design_id) if design else None,
            "banner_image": design.banner_image if design else None,
            "details_banner_image": design.details_banner_image if design else None,
            "card_image": design.card_image if design else None,
            "theme_color": design.theme_color if design else "#2563eb",
            "about_event": design.about_event if design else None,
            "speaker_details": design.speaker_details if design else [],
            "sponsor_details": design.sponsor_details if design else [],
            "gallery_images": design.gallery_images if design else [],
            "ad_items": (design.custom_sections if design and isinstance(design.custom_sections, list) else []),
            "performers_title": design.performers_title if design else None,
            "ticket_template_id": (design.ticket_template_id if design else None) or "classic",
            "ticket_layout_json": design.ticket_layout_json if design else None,
            "ticket_layout_draft_json": design.ticket_layout_draft_json if design else None,
        } if design else None,
        "subscription_tier": _organizer_subscription_tier(db, email_clean, customer_id, host_id),
        "is_premium": _organizer_is_premium(db, email_clean, customer_id, host_id),
        "ticket_templates": list_templates_public(),
        "registration_form": {
            "form_id": str(reg_form.form_id) if reg_form else None,
            "form_json": reg_form.form_json if reg_form else {},
            "questions_json": reg_form.questions_json if reg_form else [],
            "settings_json": reg_form.settings_json if reg_form else {},
            "published": reg_form.published if reg_form else False,
        } if reg_form else None,
    }


# ── Registration Module Endpoints ────────────────────────────────────────
@router.get("/registrations")
def get_registration_module_data(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Return registration settings, ticket inventory, attendee registrations, and summary counts."""
    event, customer_id, host_id = resolve_or_create_event(
        db, email, event_id, current_user, create_if_missing=False
    )
    if not event:
        return {
            "event_id": None,
            "customer_id": customer_id,
            "host_id": host_id,
            "settings": None,
            "tickets": [],
            "registrations": [],
            "summary": {
                "total_registrations": 0,
                "pending_registrations": 0,
                "confirmed_registrations": 0,
                "checked_in_count": 0,
                "tickets_available": 0,
            },
        }

    settings = db.query(EventRegistrationSettings).filter(
        EventRegistrationSettings.event_id == event.event_id,
        EventRegistrationSettings.deleted_at.is_(None)
    ).order_by(EventRegistrationSettings.created_at.desc()).first()

    tickets = db.query(EventRegistrationTicket).filter(
        EventRegistrationTicket.event_id == event.event_id,
        EventRegistrationTicket.deleted_at.is_(None)
    ).order_by(EventRegistrationTicket.created_at.asc()).all()

    registrations = db.query(EventRegistration).filter(
        EventRegistration.event_id == event.event_id,
        EventRegistration.deleted_at.is_(None)
    ).order_by(EventRegistration.created_at.desc()).all()

    checkins = db.query(EventAttendanceCheckin).filter(
        EventAttendanceCheckin.event_id == event.event_id,
        EventAttendanceCheckin.deleted_at.is_(None)
    ).all()
    live = compute_live_event_stats(db, event)

    return {
        "event_id": str(event.event_id),
        "customer_id": event.customer_id or customer_id,
        "host_id": event.host_id or host_id,
        "settings": {
            "settings_id": str(settings.id) if settings else None,
            "registration_status": settings.registration_status if settings else "open",
            "registration_start_date": settings.registration_start_date.isoformat() if settings and settings.registration_start_date else None,
            "registration_end_date": settings.registration_end_date.isoformat() if settings and settings.registration_end_date else None,
            "max_capacity": settings.max_capacity if settings else 0,
            "allow_waitlist": bool(settings.allow_waitlist) if settings else False,
            "approval_required": bool(settings.approval_required) if settings else False,
            "registration_type": settings.registration_type if settings else "free",
            "auto_confirmation": bool(settings.auto_confirmation) if settings else True,
            "confirmation_email": bool(settings.confirmation_email) if settings else True,
            "cancellation_policy": settings.cancellation_policy if settings else None,
            "status": settings.status if settings else "active",
        },
        "tickets": [
            {
                "ticket_id": str(ticket.id),
                "ticket_name": ticket.ticket_name,
                "ticket_type": ticket.ticket_type or "standard",
                "price": ticket.price or 0.0,
                "quantity": ticket.quantity or 0,
                "available_seats": ticket.available_seats if ticket.available_seats is not None else (ticket.quantity or 0),
                "sales_start": ticket.sales_start.isoformat() if ticket.sales_start else None,
                "sales_end": ticket.sales_end.isoformat() if ticket.sales_end else None,
                "description": ticket.description or "",
                "status": ticket.status or "active",
            }
            for ticket in tickets
        ],
        "registrations": [
            {
                "registration_id": str(item.id),
                "attendee_name": item.attendee_name,
                "attendee_email": item.attendee_email,
                "attendee_phone": item.attendee_phone or "",
                "registration_number": item.registration_number or "",
                "status": item.status or "pending",
                "payment_status": item.payment_status or "pending",
                "checkin_status": item.checkin_status or "pending",
                "notes": item.notes or "",
                "created_at": item.created_at.isoformat() if item.created_at else None,
            }
            for item in registrations
        ],
        "summary": {
            "total_registrations": live.get("total_registrations", len(registrations)),
            "pending_registrations": sum(1 for item in registrations if item.status == "pending"),
            "confirmed_registrations": sum(1 for item in registrations if item.status == "confirmed"),
            "checked_in_count": live.get("checked_in", len(checkins)),
            "tickets_sold": live.get("tickets_sold", 0),
            "tickets_available": live.get("tickets_available", sum(ticket.quantity or 0 for ticket in tickets)),
        },
    }


@router.post("/registrations/settings")
def save_registration_settings(
    payload: SaveRegistrationSettingsRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Create or update registration settings for an event."""
    event, customer_id, host_id = resolve_or_create_event(db, payload.organizer_email, payload.event_id, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)

    settings = None
    if payload.settings_id:
        try:
            settings_uuid = uuid.UUID(payload.settings_id)
            settings = db.query(EventRegistrationSettings).filter(EventRegistrationSettings.id == settings_uuid).first()
        except ValueError:
            pass

    if not settings:
        settings = EventRegistrationSettings(
            id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=customer_id,
            host_id=host_id,
            created_by=email_clean,
        )
        db.add(settings)

    settings.customer_id = customer_id
    settings.host_id = host_id
    settings.created_by = email_clean
    if payload.registration_status is not None: settings.registration_status = payload.registration_status
    if payload.registration_start_date is not None:
        settings.registration_start_date = date.fromisoformat(payload.registration_start_date) if isinstance(payload.registration_start_date, str) and payload.registration_start_date else None
    if payload.registration_end_date is not None:
        settings.registration_end_date = date.fromisoformat(payload.registration_end_date) if isinstance(payload.registration_end_date, str) and payload.registration_end_date else None
    if payload.max_capacity is not None: settings.max_capacity = payload.max_capacity
    if payload.allow_waitlist is not None: settings.allow_waitlist = payload.allow_waitlist
    if payload.approval_required is not None: settings.approval_required = payload.approval_required
    if payload.registration_type is not None: settings.registration_type = payload.registration_type
    if payload.auto_confirmation is not None: settings.auto_confirmation = payload.auto_confirmation
    if payload.confirmation_email is not None: settings.confirmation_email = payload.confirmation_email
    if payload.cancellation_policy is not None: settings.cancellation_policy = payload.cancellation_policy
    if payload.status is not None: settings.status = payload.status
    settings.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(settings)

    return {"status": "success", "settings_id": str(settings.id), "message": "Registration settings saved"}


@router.post("/registrations/tickets")
def save_registration_ticket(
    payload: SaveRegistrationTicketRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Create or update a registration ticket for an event."""
    event, customer_id, host_id = resolve_or_create_event(db, payload.organizer_email, payload.event_id, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)

    ticket = None
    if payload.ticket_id:
        try:
            ticket_uuid = uuid.UUID(payload.ticket_id)
            ticket = db.query(EventRegistrationTicket).filter(EventRegistrationTicket.id == ticket_uuid).first()
        except ValueError:
            pass

    if not ticket:
        ticket = EventRegistrationTicket(
            id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=customer_id,
            host_id=host_id,
            created_by=email_clean,
        )
        db.add(ticket)

    ticket.customer_id = customer_id
    ticket.host_id = host_id
    ticket.created_by = email_clean
    if payload.settings_id is not None: ticket.settings_id = uuid.UUID(payload.settings_id) if payload.settings_id else None
    if payload.ticket_name is not None: ticket.ticket_name = payload.ticket_name
    if payload.ticket_type is not None: ticket.ticket_type = payload.ticket_type
    if payload.price is not None: ticket.price = payload.price
    if payload.quantity is not None: ticket.quantity = payload.quantity
    if payload.sales_start is not None:
        ticket.sales_start = date.fromisoformat(payload.sales_start) if isinstance(payload.sales_start, str) and payload.sales_start else None
    if payload.sales_end is not None:
        ticket.sales_end = date.fromisoformat(payload.sales_end) if isinstance(payload.sales_end, str) and payload.sales_end else None
    if payload.description is not None: ticket.description = payload.description
    if payload.available_seats is not None: ticket.available_seats = payload.available_seats
    if payload.status is not None: ticket.status = payload.status
    ticket.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(ticket)

    return {"status": "success", "ticket_id": str(ticket.id), "message": "Ticket saved"}


@router.delete("/registrations/tickets/{ticket_id}")
def delete_registration_ticket(
    ticket_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Soft-delete a registration ticket owned by the authenticated host."""
    try:
        ticket_uuid = uuid.UUID(ticket_id)
        ticket = db.query(EventRegistrationTicket).filter(EventRegistrationTicket.id == ticket_uuid).first()
        if not ticket:
            raise HTTPException(status_code=404, detail="Ticket not found")
        _require_owned_event(db, ticket.event_id, current_user)
        ticket.deleted_at = datetime.utcnow()
        ticket.status = "inactive"
        db.commit()
        return {"status": "success", "message": "Ticket removed"}
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid ticket UUID")


@router.get("/registrations/attendees")
def get_registration_attendees(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Retrieve attendee registration records."""
    event, _, _ = resolve_or_create_event(db, email, event_id, current_user, create_if_missing=False)
    if not event:
        return {"registrations": []}
    registrations = db.query(EventRegistration).filter(
        EventRegistration.event_id == event.event_id,
        EventRegistration.deleted_at.is_(None)
    ).order_by(EventRegistration.created_at.desc()).all()
    return {"registrations": [
        {
            "registration_id": str(item.id),
            "attendee_name": item.attendee_name,
            "attendee_email": item.attendee_email,
            "status": item.status or "pending",
            "payment_status": item.payment_status or "pending",
            "checkin_status": item.checkin_status or "pending",
            "registration_number": item.registration_number or "",
            "created_at": item.created_at.isoformat() if item.created_at else None,
        }
        for item in registrations
    ]}


@router.post("/registrations/attendees")
def save_registration_attendee(
    payload: SaveRegistrationRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Create or update an attendee registration record."""
    event, customer_id, host_id = resolve_or_create_event(db, payload.organizer_email, payload.event_id, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)

    registration = None
    if payload.registration_id:
        try:
            reg_uuid = uuid.UUID(payload.registration_id)
            registration = db.query(EventRegistration).filter(EventRegistration.id == reg_uuid).first()
        except ValueError:
            pass

    if not registration:
        registration = EventRegistration(
            id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=customer_id,
            host_id=host_id,
            created_by=email_clean,
        )
        db.add(registration)

    registration.customer_id = customer_id
    registration.host_id = host_id
    registration.created_by = email_clean
    if payload.ticket_id is not None: registration.ticket_id = uuid.UUID(payload.ticket_id) if payload.ticket_id else None
    if payload.attendee_name is not None: registration.attendee_name = payload.attendee_name
    if payload.attendee_email is not None: registration.attendee_email = payload.attendee_email.lower().strip()
    if payload.attendee_phone is not None: registration.attendee_phone = payload.attendee_phone
    if payload.registration_number is not None: registration.registration_number = payload.registration_number
    if payload.status is not None: registration.status = payload.status
    if payload.payment_status is not None: registration.payment_status = payload.payment_status
    if payload.checkin_status is not None: registration.checkin_status = payload.checkin_status
    if payload.notes is not None: registration.notes = payload.notes
    if not registration.registration_number:
        registration.registration_number = f"REG-{int(datetime.utcnow().timestamp())}"
    registration.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(registration)

    return {"status": "success", "registration_id": str(registration.id), "message": "Registration saved"}


def _event_start_display(event) -> str:
    """Host-facing event start label for scanner results."""
    try:
        from Utils.datetimes import format_host_event_when, format_utc_naive_as_ist_when
        label = format_host_event_when(
            getattr(event, "event_start_date", None),
            getattr(event, "event_start_time", None),
        )
        if label:
            return label
        return format_utc_naive_as_ist_when(getattr(event, "event_start_date", None)) or ""
    except Exception:
        return ""


def _session_start_display(session) -> str:
    if not session:
        return ""
    try:
        from Services.event_sessions import session_window
        start, _end = session_window(session)
        if not start:
            return ""
        return start.strftime("%a, %d %b %Y, %I:%M %p").lstrip("0").replace(" 0", " ")
    except Exception:
        return ""


def _checkin_ticket_details(db, event, ticket=None, session=None, registration=None) -> dict:
    """Details shown on the host Event Day scanner after each scan."""
    booking = getattr(ticket, "booking", None) if ticket is not None else None
    seat = ""
    if ticket is not None:
        seat = (getattr(ticket, "seat_number", None) or "").strip()
    if not seat and booking is not None:
        seat = (getattr(booking, "seat_number", None) or "").strip()
    ticket_type = ""
    if ticket is not None:
        ticket_type = (getattr(ticket, "ticket_type", None) or "").strip()
    if not ticket_type and registration is not None:
        ticket_type = (getattr(registration, "ticket_type", None) or "").strip()
    venue = ""
    if session is not None:
        venue = (getattr(session, "venue_name", None) or getattr(session, "venue_address", None) or "").strip()
    if not venue:
        venue = (getattr(event, "venue", None) or getattr(event, "address", None) or "").strip()
    event_title = (getattr(event, "event_title", None) or "").strip() or "Event"
    attendee_name = ""
    attendee_email = ""
    club = ""
    if ticket is not None:
        try:
            from Utils.form_contact import ticket_holder_name

            attendee_name = (ticket_holder_name(ticket) or "").strip()
        except Exception:
            attendee_name = (getattr(ticket, "attendee_name", None) or "").strip()
        attendee_email = (
            (getattr(ticket, "attendee_email", None) or "")
            or ((booking.receiver_email if booking is not None else "") or "")
        ).strip()
        try:
            if _ticket_is_official_a360(db, ticket):
                from APIs.bookings import _lookup_public_event, _form_answers_for_booking
                from Utils.action360_registration import club_display_value

                pub = getattr(ticket, "event", None) or _lookup_public_event(db, ticket.event_id)
                catalog_title = (getattr(pub, "title", None) or "").strip()
                if catalog_title:
                    event_title = catalog_title
                answers = _form_answers_for_booking(db, booking) if booking is not None else {}
                club = club_display_value(
                    answers.get("a360_club") or answers.get("Club") or answers.get("Club Name") or "",
                    answers.get("a360_position") or answers.get("Position") or "",
                ) or ""
        except Exception:
            pass
    if not attendee_name and registration is not None:
        attendee_name = (getattr(registration, "attendee_name", None) or "").strip()
    if not attendee_email and registration is not None:
        attendee_email = (getattr(registration, "attendee_email", None) or "").strip()
    details = {
        "event_title": event_title,
        "event_start_display": _event_start_display(event),
        "venue": venue,
        "ticket_type": ticket_type or "General Admission",
        "seat_number": seat or "General Admission",
        "attendee_name": attendee_name,
        "attendee_email": attendee_email,
        "club": club,
    }
    if session is not None:
        details["session_id"] = str(getattr(session, "session_id", "") or "")
        details["session_name"] = (getattr(session, "session_name", None) or "").strip()
        session_date = getattr(session, "session_date", None)
        details["session_date"] = session_date.isoformat() if hasattr(session_date, "isoformat") else str(session_date or "")
        details["session_start_display"] = _session_start_display(session)
        start_t = getattr(session, "start_time", "") or ""
        end_t = getattr(session, "end_time", "") or ""
        details["session_time"] = f"{start_t} – {end_t}".strip(" –") if (start_t or end_t) else ""
    return details


def _with_checkin_details(payload: dict, db, event, ticket=None, session=None, registration=None) -> dict:
    details = _checkin_ticket_details(db, event, ticket=ticket, session=session, registration=registration)
    for key, value in details.items():
        if value in (None, ""):
            continue
        current = payload.get(key)
        if current in (None, ""):
            payload[key] = value
    return payload


@router.post("/registrations/checkin")
def save_registration_checkin(
    payload: SaveCheckinRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Validate a ticket QR/code or attendee email and record a live check-in."""
    event, customer_id, host_id = resolve_or_create_event(
        db, payload.organizer_email, payload.event_id, current_user, create_if_missing=False
    )
    if not event:
        raise HTTPException(status_code=404, detail="No event found for this host.")

    email_clean = _bound_email(payload.organizer_email, current_user)
    scan_code = (payload.qr_token or payload.ticket_code or payload.attendee_email or "").strip()
    staff_name = payload.scanned_by or (current_user.full_name if current_user else None) or email_clean
    now_utc = datetime.utcnow()

    ticket = _find_event_ticket(db, event, scan_code, current_user=current_user)
    if not ticket and scan_code:
        from Services import event_links as link_svc
        from Services import event_sessions as session_svc

        linked_ticket, source = link_svc.find_linked_ticket(db, event, scan_code)
        if linked_ticket is not None:
            session, session_error = session_svc.resolve_scan_session(
                db, event, payload.session_id, ticket=linked_ticket, require_session=False
            )
            result = session_error if session_error is not None else link_svc.perform_link_checkin(
                db, event, source, linked_ticket,
                checked_in_by=staff_name,
                method=(payload.scan_method or "manual"),
                session=session,
            )
            stats = compute_live_event_stats(db, event)
            if not result.get("success") and result.get("status") not in ("cancelled", "already_used", "error"):
                code = result.get("error_code")
                result["status"] = (
                    "already_used" if code == "ALREADY_CHECKED_IN"
                    else ("cancelled" if code == "TICKET_CANCELLED" else "error")
                )
            result.setdefault("already_checked_in", result.get("error_code") == "ALREADY_CHECKED_IN")
            if result.get("already_checked_in"):
                result["check_in_type"] = "duplicate"
            result.update({k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")})
            return _with_checkin_details(result, db, event, ticket=linked_ticket, session=session)
    if ticket:
        from Services import event_sessions as session_svc

        session, session_error = session_svc.resolve_scan_session(
            db, event, payload.session_id, ticket=ticket, require_session=False
        )
        if session is not None or session_error is not None:
            if session_error is None:
                result = session_svc.perform_session_checkin(
                    db, event, session, [ticket], checked_in_by=staff_name,
                    method=(payload.scan_method or "manual").upper()[:20],
                    current_user=current_user,
                )
            else:
                result = session_error
            stats = compute_live_event_stats(db, event)
            legacy_status = "success" if result.get("success") else (
                "already_used" if result.get("error_code") == "ALREADY_CHECKED_IN"
                else ("cancelled" if result.get("error_code") == "TICKET_CANCELLED" else "error")
            )
            result.update({
                "status": legacy_status,
                "already_checked_in": result.get("error_code") == "ALREADY_CHECKED_IN",
                "ticket_id": str(ticket.ticket_id),
                "booking_id": str(ticket.booking_id) if ticket.booking_id else None,
                **{k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")},
            })
            return _with_checkin_details(result, db, event, ticket=ticket, session=session)
        status_now = (ticket.ticket_status or "").upper()
        booking = ticket.booking
        from Utils.form_contact import strip_guest_label, ticket_holder_name

        attendee_name = (
            strip_guest_label(payload.attendee_name)
            or ticket_holder_name(ticket)
        )
        attendee_email = (
            payload.attendee_email
            if payload.attendee_email and "@" in payload.attendee_email
            else (
                (getattr(ticket, "attendee_email", None) or None)
                or ((booking.receiver_email if booking else None) or None)
            )
        )
        if status_now in _CANCELLED_STATUSES:
            stats = compute_live_event_stats(db, event)
            return _with_checkin_details({
                "status": "cancelled",
                "valid": False,
                "message": "This ticket has been cancelled.",
                "attendee_name": attendee_name,
                "attendee_email": attendee_email,
                **{k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")},
            }, db, event, ticket=ticket)
        if status_now in _CHECKED_IN_STATUSES:
            stats = compute_live_event_stats(db, event)
            when = ticket.used_at.strftime("%I:%M %p, %b %d") if ticket.used_at else "earlier"
            return _with_checkin_details({
                "status": "already_used",
                "valid": False,
                "already_checked_in": True,
                "duplicate": True,
                "check_in_type": "duplicate",
                "ticket_id": str(ticket.ticket_id),
                "booking_id": str(ticket.booking_id) if ticket.booking_id else None,
                "message": f"Duplicate check-in — {attendee_name} was already checked in at {when}.",
                "attendee_name": attendee_name,
                "attendee_email": attendee_email,
                "used_at": ticket.used_at.isoformat() if ticket.used_at else None,
                **{k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")},
            }, db, event, ticket=ticket)

        ticket.ticket_status = "USED"
        ticket.used_at = now_utc
        ticket.scanned_by = staff_name

        existing_ci = None
        if attendee_email:
            existing_ci = db.query(EventAttendanceCheckin).filter(
                EventAttendanceCheckin.event_id == event.event_id,
                EventAttendanceCheckin.attendee_email == attendee_email.lower().strip(),
                EventAttendanceCheckin.deleted_at.is_(None),
            ).first()
        if not existing_ci:
            db.add(EventAttendanceCheckin(
                id=uuid.uuid4(),
                event_id=event.event_id,
                customer_id=customer_id,
                host_id=host_id,
                created_by=staff_name,
                attendee_name=attendee_name,
                attendee_email=(attendee_email or "").lower().strip() if attendee_email else None,
                scan_method=payload.scan_method or "manual",
                status="checked_in",
                notes=payload.notes or f"Ticket {ticket.ticket_id}",
            ))
        db.commit()
        stats = compute_live_event_stats(db, event)
        return _with_checkin_details({
            "status": "success",
            "valid": True,
            "check_in_type": "new",
            "message": f"New check-in — {attendee_name}.",
            "attendee_name": attendee_name,
            "attendee_email": attendee_email,
            "ticket_id": str(ticket.ticket_id),
            "booking_id": str(ticket.booking_id) if ticket.booking_id else None,
            "ticket_status": "USED",
            **{k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")},
        }, db, event, ticket=ticket)

    registration = None
    if payload.registration_id:
        try:
            reg_uuid = uuid.UUID(payload.registration_id)
            registration = db.query(EventRegistration).filter(EventRegistration.id == reg_uuid).first()
        except ValueError:
            pass
    lookup_email = payload.attendee_email if payload.attendee_email and "@" in payload.attendee_email else None
    if not registration and lookup_email:
        registration = db.query(EventRegistration).filter(
            EventRegistration.event_id == event.event_id,
            EventRegistration.attendee_email == lookup_email.lower().strip()
        ).order_by(EventRegistration.created_at.desc()).first()

    if not registration and not lookup_email:
        raise HTTPException(status_code=404, detail="Ticket code not found for this event.")

    if registration and (registration.checkin_status or "").lower() in ("checked_in", "used"):
        stats = compute_live_event_stats(db, event)
        return _with_checkin_details({
            "status": "already_used",
            "valid": False,
            "already_checked_in": True,
            "duplicate": True,
            "message": "Duplicate — this attendee is already checked in.",
            "attendee_name": registration.attendee_name,
            "attendee_email": registration.attendee_email,
            **{k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")},
        }, db, event, registration=registration)

    checkin = EventAttendanceCheckin(
        id=uuid.uuid4(),
        event_id=event.event_id,
        customer_id=customer_id,
        host_id=host_id,
        created_by=staff_name,
        registration_id=registration.id if registration else None,
        attendee_name=payload.attendee_name or (registration.attendee_name if registration else None),
        attendee_email=lookup_email or (registration.attendee_email if registration else None),
        scan_method=payload.scan_method or "manual",
        status=payload.status or "checked_in",
        notes=payload.notes,
    )
    db.add(checkin)
    if registration:
        registration.checkin_status = payload.status or "checked_in"
        registration.updated_at = now_utc
    db.commit()
    db.refresh(checkin)
    stats = compute_live_event_stats(db, event)
    name = checkin.attendee_name or scan_code
    return _with_checkin_details({
        "status": "success",
        "valid": True,
        "checkin_id": str(checkin.id),
        "message": f"{name} checked in successfully.",
        "attendee_name": checkin.attendee_name,
        "attendee_email": checkin.attendee_email,
        **{k: stats[k] for k in ("checked_in", "yet_to_checkin", "tickets_sold", "total_registrations")},
    }, db, event, registration=registration)


def _serialize_cancellation_request(db: Session, booking, event_mgt: EventManagement) -> dict:
    from Models.payment_proof import PaymentProof
    from sqlalchemy import func

    email = (getattr(booking, "receiver_email", None) or "").lower().strip()
    customer = getattr(booking, "customer", None)
    if not email and customer is not None:
        email = (getattr(customer, "email", None) or "").lower().strip()
    name, email, phone = pick_attendee_identity(
        names=(
            getattr(customer, "full_name", None) if customer is not None else None,
            getattr(booking, "receiver_name", None),
        ),
        emails=(
            email,
            getattr(customer, "email", None) if customer is not None else None,
            getattr(booking, "receiver_email", None),
        ),
        phones=(
            getattr(customer, "phone", None) if customer is not None else None,
            getattr(booking, "receiver_phone", None),
        ),
    )
    attendee_form = {}
    for row in _form_submissions_for_event(db, event_mgt):
        row_email = (getattr(row, "user_email", None) or "").lower().strip()
        if email and row_email == email:
            answers = getattr(row, "answers_json", None)
            if isinstance(answers, str):
                try:
                    import json
                    answers = json.loads(answers)
                except Exception:
                    answers = {}
            if not isinstance(answers, dict):
                answers = {}
            attendee_form = {
                "submission_id": row.id,
                "status": row.status,
                "submitted_at": row.submission_time.isoformat() if row.submission_time else None,
                "answers": {k: v for k, v in answers.items() if not str(k).startswith("_")},
            }
            break

    payment_form = {
        "payment_id": getattr(booking, "payment_id", None),
        "payment_mode": getattr(booking, "payment_mode", None),
        "total_price": getattr(booking, "total_price", None),
        "gst_amount": getattr(booking, "gst_amount", None),
        "ticket_type": getattr(booking, "ticket_type", None),
        "quantity": getattr(booking, "quantity", None),
        "booked_at": booking.booked_at.isoformat() if booking.booked_at else None,
    }
    if email:
        try:
            proofs = (
                db.query(PaymentProof)
                .filter(func.lower(PaymentProof.attendee_email) == email)
                .order_by(PaymentProof.created_at.desc())
                .all()
            )
        except Exception:
            db.rollback()
            proofs = []
        event_compact = _host_event_id_compacts(db, event_mgt)
        for proof in proofs:
            proof_compact = str(getattr(proof, "event_id", "") or "").replace("-", "").lower()
            if proof_compact and proof_compact not in event_compact:
                continue
            payment_form.update({
                "proof_id": proof.id,
                "bank_name": proof.bank_name,
                "transaction_id": proof.transaction_id,
                "amount": proof.amount,
                "attendee_phone": proof.attendee_phone,
                "screenshot_file_id": str(proof.screenshot_file_id) if proof.screenshot_file_id else None,
                "proof_status": proof.status,
            })
            break

    return {
        "booking_id": str(booking.booking_id),
        "status": booking.status,
        "attendee_name": name,
        "attendee_email": email,
        "attendee_phone": phone or "",
        "ticket_type": booking.ticket_type,
        "quantity": booking.quantity,
        "total_price": booking.total_price,
        "requested_at": booking.booked_at.isoformat() if booking.booked_at else None,
        "attendee_form": attendee_form,
        "payment_form": payment_form,
    }


@router.get("/cancellation-requests")
def list_cancellation_requests(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Pending attendee cancellation requests for the host's current event."""
    event, _, _ = resolve_or_create_event(
        db, email, event_id, current_user, create_if_missing=False
    )
    if not event:
        return {"requests": []}
    rows = [
        booking for booking in _bookings_for_host_event(db, event)
        if (booking.status or "").upper() == "CANCELLATION_REQUESTED"
    ]
    rows.sort(key=lambda b: b.booked_at or datetime.min, reverse=True)
    return {"requests": [_serialize_cancellation_request(db, booking, event) for booking in rows]}


@router.post("/bookings/{booking_id}/cancel")
def host_confirm_ticket_cancellation(
    booking_id: str,
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Host confirms an attendee cancellation request and voids the ticket."""
    from APIs.bookings import (
        finalize_booking_cancellation,
        _booking_is_cancelled,
        _booking_ticket_used,
        _lookup_booking_row,
        _serialize_booking,
    )

    event, _, _ = resolve_or_create_event(
        db, email, event_id, current_user, create_if_missing=False
    )
    if not event:
        raise HTTPException(status_code=404, detail="No event found for this host.")
    booking = _lookup_booking_row(db, booking_id)
    if not booking or not _booking_on_host_event(db, booking, event):
        raise HTTPException(status_code=404, detail="Booking not found for this event.")
    if _booking_is_cancelled(booking):
        return {"status": "success", "message": "Ticket already cancelled.", "booking": _serialize_booking(booking, db=db)}
    if _booking_ticket_used(booking, db=db):
        raise HTTPException(status_code=400, detail="This ticket is already checked in and cannot be cancelled.")
    booking = finalize_booking_cancellation(db, booking)
    refreshed = _lookup_booking_row(db, booking.booking_id) or booking
    return {
        "status": "success",
        "message": "Ticket cancelled. The attendee can buy again.",
        "booking": _serialize_booking(refreshed, db=db),
    }


@router.get("/attendance")
def get_event_attendance(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Checked-in vs yet-to-check-in attendees for the host sidebar Attendance tab."""
    event, customer_id, host_id = resolve_or_create_event(
        db, email, event_id, current_user, create_if_missing=False
    )
    if not event:
        return {
            "event_id": None,
            "customer_id": customer_id,
            "host_id": host_id,
            "checked_in": 0,
            "yet_to_checkin": 0,
            "tickets_sold": 0,
            "total_registrations": 0,
            "attendees": [],
        }
    stats = compute_live_event_stats(db, event)
    return {
        "event_id": str(event.event_id),
        "event_title": event.event_title,
        "customer_id": event.customer_id or customer_id,
        "host_id": event.host_id or host_id,
        **stats,
    }


# ── Communication Endpoints ────────────────────────────────────────────────
def _norm_ticket_key(label: Optional[str]) -> str:
    text = re.sub(r"[+/_]+", " ", str(label or ""))
    text = re.sub(r"\s+", " ", text).strip().lower()
    text = text.replace("women's", "women").replace("womens", "women")
    return text


def _add_ticket_count(counts: Dict[str, Dict[str, Any]], label: Optional[str], qty: int = 1) -> None:
    display = str(label or "").strip() or "General Admission"
    key = _norm_ticket_key(display) or "general admission"
    qty = max(1, int(qty or 1))
    if key not in counts:
        counts[key] = {"label": display, "count": 0, "key": key}
    counts[key]["count"] += qty


def _ticket_holder_counts(db: Session, event_mgt: EventManagement) -> Tuple[Dict[str, Dict[str, Any]], int]:
    """Group holders by ticket type, including expired timed offers that already sold."""
    counts: Dict[str, Dict[str, Any]] = {}
    tickets = _tickets_for_event(db, event_mgt)
    active_tickets = [
        t for t in tickets
        if (t.ticket_status or "").upper() not in _CANCELLED_STATUSES
    ]
    for ticket in active_tickets:
        _add_ticket_count(counts, ticket.ticket_type, 1)

    from Models.booking import Booking

    public_ids = _event_public_ids(db, event_mgt)
    booking_clauses = []
    for eid in public_ids:
        booking_clauses.extend(_guid_equals_clauses(Booking.event_id, eid))
    active_bookings = []
    if booking_clauses:
        try:
            booking_rows = db.query(Booking).filter(or_(*booking_clauses)).all()
        except Exception:
            db.rollback()
            booking_rows = []
        active_bookings = [
            b for b in booking_rows
            if (b.status or "").upper() not in _CANCELLED_STATUSES
        ]
    if not active_tickets:
        for booking in active_bookings:
            _add_ticket_count(counts, booking.ticket_type, booking.quantity or 1)

    if not counts:
        try:
            submissions = _form_submissions_for_event(db, event_mgt)
        except Exception:
            db.rollback()
            submissions = []
        for row in submissions:
            answers = row.answers_json if isinstance(row.answers_json, dict) else {}
            label = (
                row.ticket_type
                or answers.get("_ticket_type")
                or answers.get("ticket_type")
                or "General Admission"
            )
            _add_ticket_count(counts, label, 1)

    total = sum(int(info.get("count") or 0) for info in counts.values())
    if not total and active_tickets:
        total = len(active_tickets)
    if not total and active_bookings:
        total = sum(max(1, int(b.quantity or 1)) for b in active_bookings)
    return counts, total


def _count_for_ticket_label(counts: Dict[str, Dict[str, Any]], *labels: Optional[str]) -> int:
    for label in labels:
        if not label:
            continue
        entry = counts.get(_norm_ticket_key(label))
        if entry:
            return int(entry.get("count") or 0)
    return 0


def _communication_audience_options(db: Session, event_mgt: EventManagement) -> List[Dict[str, Any]]:
    """Audience list from people who already hold tickets, even if that offer later expired."""
    import json

    counts, total_sold = _ticket_holder_counts(db, event_mgt)
    catalog: List[Dict[str, Any]] = []
    seen_keys = set()

    def append_option(label: str, count: int) -> None:
        key = _norm_ticket_key(label)
        if not key or key in seen_keys:
            if key in seen_keys and count:
                for opt in catalog:
                    if opt.get("key") == key:
                        opt["count"] = max(int(opt.get("count") or 0), int(count or 0))
                        break
            return
        seen_keys.add(key)
        slug = re.sub(r"[^a-z0-9]+", "_", key).strip("_") or "ticket"
        catalog.append({
            "value": f"ticket_type:{slug}",
            "label": label,
            "count": int(count or 0),
            "ticket_type": label,
            "key": key,
        })

    raw_tickets = event_mgt.tickets_json
    if isinstance(raw_tickets, str):
        try:
            raw_tickets = json.loads(raw_tickets)
        except Exception:
            raw_tickets = []
    if isinstance(raw_tickets, list):
        for item in raw_tickets:
            if not isinstance(item, dict):
                continue
            label = (item.get("name") or item.get("ticket_name") or item.get("type") or "").strip()
            if not label:
                continue
            append_option(label, _count_for_ticket_label(counts, label))

    for info in counts.values():
        append_option(info.get("label") or "Ticket", int(info.get("count") or 0))

    catalog.sort(key=lambda opt: (-int(opt.get("count") or 0), str(opt.get("label") or "").lower()))
    total = total_sold if total_sold else sum(int(opt.get("count") or 0) for opt in catalog)
    options = [{
        "value": "all_tickets",
        "label": "All Ticket Holders",
        "count": total,
    }]
    options.extend([{k: v for k, v in opt.items() if k != "key"} for opt in catalog])
    return options


@router.get("/communications")
def get_communications(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Return saved communications and ticket-based audience options for the organizer's event."""
    event, _, _ = resolve_or_create_event(db, email, event_id, current_user, create_if_missing=False)
    if not event:
        return {"communications": [], "audience_options": []}
    items = db.query(EventCommunication).filter(
        EventCommunication.event_id == event.event_id,
        EventCommunication.deleted_at.is_(None)
    ).order_by(EventCommunication.created_at.desc()).all()
    audience_options = _communication_audience_options(db, event)

    return {
        "communications": [
            {
                "communication_id": str(item.id),
                "audience": item.audience or "all_tickets",
                "channel": item.channel or "email",
                "subject": item.subject or "",
                "message": item.message or "",
                "status": item.status or "scheduled",
                "delivery_status": item.delivery_status or "pending",
                "created_at": item.created_at.isoformat() if item.created_at else None,
            }
            for item in items
        ],
        "audience_options": audience_options,
    }


@router.post("/communications")
def save_communication(
    payload: SaveCommunicationRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Create or update a communication message."""
    event, customer_id, host_id = resolve_or_create_event(db, payload.organizer_email, payload.event_id, current_user)
    email_clean = _bound_email(payload.organizer_email, current_user)

    communication = None
    if payload.communication_id:
        try:
            comm_uuid = uuid.UUID(payload.communication_id)
            communication = db.query(EventCommunication).filter(EventCommunication.id == comm_uuid).first()
        except ValueError:
            pass

    if not communication:
        communication = EventCommunication(
            id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=customer_id,
            host_id=host_id,
            created_by=email_clean,
        )
        db.add(communication)

    communication.customer_id = customer_id
    communication.host_id = host_id
    communication.created_by = email_clean
    if payload.audience is not None: communication.audience = payload.audience
    if payload.channel is not None: communication.channel = payload.channel
    if payload.subject is not None: communication.subject = payload.subject
    if payload.message is not None: communication.message = payload.message
    if payload.attachment_url is not None: communication.attachment_url = payload.attachment_url
    if payload.schedule_date is not None:
        communication.schedule_date = date.fromisoformat(payload.schedule_date) if isinstance(payload.schedule_date, str) and payload.schedule_date else None
    if payload.schedule_time is not None: communication.schedule_time = payload.schedule_time
    if payload.status is not None: communication.status = payload.status
    if payload.delivery_status is not None: communication.delivery_status = payload.delivery_status
    communication.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(communication)

    return {"status": "success", "communication_id": str(communication.id), "message": "Communication saved"}


def _city_from_form_answers(answers: Any) -> str:
    if not isinstance(answers, dict):
        return ""
    for key, value in answers.items():
        label = str(key or "").strip().lower()
        if label in {"city", "town", "location", "city / town"} or label.endswith(" city") or label == "city/town":
            text = " ".join(str(value or "").replace(",", " ").split())
            if text:
                return text.title()
    return ""


def _audience_top_cities(db: Session, event_mgt: EventManagement) -> List[Dict[str, Any]]:
    """Unique attendees grouped by city from form answers and user profiles."""
    from Models.user import User
    from Models.booking import Booking
    from sqlalchemy import or_, func

    people: Dict[str, str] = {}

    def remember(email: Optional[str], city: str = ""):
        key = (email or "").lower().strip()
        if not key:
            return
        current = people.get(key, "")
        if city and (not current or current == "Location not shared"):
            people[key] = city
        elif key not in people:
            people[key] = city or "Location not shared"

    submissions = _form_submissions_for_event(db, event_mgt)
    emails = set()
    customer_ids = set()
    for row in submissions:
        city = _city_from_form_answers(row.answers_json)
        remember(row.user_email, city)
        if row.user_email:
            emails.add(row.user_email.lower().strip())
        if row.customer_id:
            customer_ids.add(row.customer_id)

    public_ids = _event_public_ids(db, event_mgt)
    booking_clauses = []
    for eid in public_ids:
        booking_clauses.extend(_guid_equals_clauses(Booking.event_id, eid))
    bookings = []
    if booking_clauses:
        try:
            bookings = db.query(Booking).filter(or_(*booking_clauses)).all()
        except Exception:
            db.rollback()
            bookings = []
    for booking in bookings:
        if (booking.status or "").upper() in _CANCELLED_STATUSES:
            continue
        remember(booking.receiver_email)
        if booking.receiver_email:
            emails.add(booking.receiver_email.lower().strip())
        if booking.customer_id:
            customer_ids.add(booking.customer_id)

    user_filters = []
    if emails:
        user_filters.append(func.lower(User.email).in_(list(emails)))
    if customer_ids:
        user_filters.append(User.customer_id.in_(list(customer_ids)))
    users = []
    if user_filters:
        try:
            users = db.query(User).filter(or_(*user_filters)).all()
        except Exception:
            db.rollback()
            users = []
    city_by_email = {}
    city_by_customer = {}
    for user in users:
        city = " ".join(str(user.city or "").split()).title()
        if not city:
            continue
        if user.email:
            city_by_email[user.email.lower().strip()] = city
        if user.customer_id:
            city_by_customer[user.customer_id] = city

    for email, city in list(people.items()):
        if city and city != "Location not shared":
            continue
        people[email] = city_by_email.get(email) or city or "Location not shared"

    for booking in bookings:
        if (booking.status or "").upper() in _CANCELLED_STATUSES:
            continue
        email = (booking.receiver_email or "").lower().strip()
        if not email:
            continue
        if people.get(email) and people[email] != "Location not shared":
            continue
        people[email] = city_by_customer.get(booking.customer_id) or city_by_email.get(email) or people.get(email) or "Location not shared"

    counts: Dict[str, int] = {}
    for city in people.values():
        label = city or "Location not shared"
        counts[label] = counts.get(label, 0) + 1
    total = sum(counts.values()) or 1
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    named = [(name, count) for name, count in ranked if name != "Location not shared"]
    unknown = counts.get("Location not shared", 0)

    rows = []
    other_count = 0
    for index, (name, count) in enumerate(named):
        if index < 3:
            rows.append({
                "city": name,
                "count": count,
                "percent": round(count * 100 / total),
            })
        else:
            other_count += count
    other_count += unknown
    if other_count and rows:
        rows.append({
            "city": "Other Locations",
            "count": other_count,
            "percent": round(other_count * 100 / total),
        })
    elif other_count and not rows:
        rows.append({
            "city": "Location not shared",
            "count": other_count,
            "percent": 100,
        })
    return rows


HOST_PLATFORM_FEE_PCT = 5
HOST_GST_FEE_PCT = 18


def _active_bookings_for_event(db: Session, event_mgt: EventManagement) -> list:
    """Paid/confirmed bookings for an event, excluding cancelled and refunded."""
    from Models.booking import Booking

    public_ids = _event_public_ids(db, event_mgt)
    booking_clauses = []
    for eid in public_ids:
        booking_clauses.extend(_guid_equals_clauses(Booking.event_id, eid))
    if not booking_clauses:
        return []
    try:
        rows = db.query(Booking).filter(or_(*booking_clauses)).all()
    except Exception:
        db.rollback()
        return []
    seen = set()
    active = []
    for booking in rows:
        key = str(booking.booking_id)
        if key in seen:
            continue
        seen.add(key)
        if (booking.status or "").upper() in _CANCELLED_STATUSES:
            continue
        active.append(booking)
    return active


def _host_platform_fee(gross: float) -> float:
    return round(float(gross or 0.0) * HOST_PLATFORM_FEE_PCT / 100, 2)


def _host_gst_on_platform_fee(platform_fee: float) -> float:
    """GST is charged on JOD's commission only, per the Host & Ticketing Agreement."""
    return round(float(platform_fee or 0.0) * HOST_GST_FEE_PCT / 100, 2)


def _host_ticket_fee_breakdown(bookings: list) -> Dict[str, Any]:
    """Platform 5% per booking, plus 18% GST on that platform fee, then summed."""
    by_type: Dict[str, Dict[str, Any]] = {}
    platform_total = 0.0
    gst_total = 0.0
    gross_total = 0.0
    for booking in bookings:
        gross = round(float(booking.total_price or 0.0), 2)
        qty = max(1, int(booking.quantity or 1))
        platform = _host_platform_fee(gross)
        gst = _host_gst_on_platform_fee(platform)
        net = round(gross - platform - gst, 2)
        gross_total += gross
        platform_total += platform
        gst_total += gst
        ticket_type = (booking.ticket_type or "Standard Access").strip() or "Standard Access"
        row = by_type.setdefault(ticket_type, {
            "ticket_type": ticket_type,
            "quantity": 0,
            "gross": 0.0,
            "platform_fee": 0.0,
            "gst_fee": 0.0,
            "net": 0.0,
        })
        row["quantity"] += qty
        row["gross"] = round(row["gross"] + gross, 2)
        row["platform_fee"] = round(row["platform_fee"] + platform, 2)
        row["gst_fee"] = round(row["gst_fee"] + gst, 2)
        row["net"] = round(row["net"] + net, 2)
    return {
        "gross": round(gross_total, 2),
        "platform_fee": round(platform_total, 2),
        "gst_fee": round(gst_total, 2),
        "net": round(gross_total - platform_total - gst_total, 2),
        "ticket_fee_rows": list(by_type.values()),
        "platform_fee_pct": HOST_PLATFORM_FEE_PCT,
        "gst_fee_pct": HOST_GST_FEE_PCT,
        "gst_fee_basis": "platform_fee",
    }


def _empty_event_report_payload() -> Dict[str, Any]:
    return {
        "event_id": None,
        "event_title": None,
        "venue": None,
        "lifecycle": None,
        "event_start_date": None,
        "event_end_date": None,
        "gross_revenue": 0,
        "platform_fee": 0,
        "gst_fee": 0,
        "net_earnings": 0,
        "platform_fee_pct": HOST_PLATFORM_FEE_PCT,
        "gst_fee_pct": HOST_GST_FEE_PCT,
        "gst_fee_basis": "platform_fee",
        "attendance_rate": 0,
        "conversion_rate": 0,
        "registrations_count": 0,
        "pending_registrations": 0,
        "tickets_sold": 0,
        "tickets_available": 0,
        "ticket_capacity": 0,
        "checkins_count": 0,
        "checked_in": 0,
        "yet_to_checkin": 0,
        "communications_count": 0,
        "exhibitors_count": 0,
        "top_cities": [],
        "ticket_fee_rows": [],
    }


def _event_report_payload(db: Session, event: EventManagement) -> Dict[str, Any]:
    tickets = db.query(EventRegistrationTicket).filter(
        EventRegistrationTicket.event_id == event.event_id,
        EventRegistrationTicket.deleted_at.is_(None)
    ).all()
    communications = db.query(EventCommunication).filter(
        EventCommunication.event_id == event.event_id,
        EventCommunication.deleted_at.is_(None)
    ).all()
    exhibitors = db.query(Exhibitor).filter(
        Exhibitor.event_id == event.event_id,
        Exhibitor.deleted_at.is_(None)
    ).all()

    live = compute_live_event_stats(db, event)
    sold = live["tickets_sold"] or 0
    checked = live["checked_in"] or 0
    capacity = live["ticket_capacity"] or sum(ticket.quantity or 0 for ticket in tickets)
    fees = _host_ticket_fee_breakdown(_active_bookings_for_event(db, event))
    gross_revenue = fees["gross"] if fees["ticket_fee_rows"] else round(float(live["total_sales"] or 0), 2)
    if fees["ticket_fee_rows"]:
        platform_fee = fees["platform_fee"]
        gst_fee = fees["gst_fee"]
        net_earnings = fees["net"]
    else:
        platform_fee = _host_platform_fee(gross_revenue)
        gst_fee = _host_gst_on_platform_fee(platform_fee)
        net_earnings = round(gross_revenue - platform_fee - gst_fee, 2)
    attendance_rate = round((checked / sold * 100) if sold else 0.0, 1)
    conversion_rate = round((sold / max(capacity, 1) * 100), 1)
    start = event.event_start_date.isoformat() if event.event_start_date else None
    end = event.event_end_date.isoformat() if event.event_end_date else None
    return {
        "event_id": str(event.event_id),
        "event_title": event.event_title,
        "venue": event.venue or "Venue TBD",
        "lifecycle": compute_event_lifecycle(event),
        "event_start_date": start,
        "event_end_date": end,
        "gross_revenue": gross_revenue,
        "platform_fee": platform_fee,
        "gst_fee": gst_fee,
        "net_earnings": net_earnings,
        "platform_fee_pct": HOST_PLATFORM_FEE_PCT,
        "gst_fee_pct": HOST_GST_FEE_PCT,
        "gst_fee_basis": "platform_fee",
        "attendance_rate": attendance_rate,
        "conversion_rate": conversion_rate,
        "registrations_count": live["total_registrations"],
        "pending_registrations": live.get("pending_registrations", 0),
        "tickets_sold": sold,
        "tickets_available": live.get("tickets_available", 0),
        "ticket_capacity": capacity,
        "checkins_count": checked,
        "checked_in": checked,
        "yet_to_checkin": live.get("yet_to_checkin", 0),
        "communications_count": len(communications),
        "exhibitors_count": len(exhibitors),
        "top_cities": _audience_top_cities(db, event),
        "ticket_fee_rows": fees["ticket_fee_rows"],
    }


def _require_owned_history_event(
    db: Session,
    event_id: str,
    current_user: User,
) -> EventManagement:
    email_clean = _bound_email(None, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    event = _lookup_event_by_id(db, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Event not found.")
    if not _event_owned(event, email_clean, customer_id, host_id, current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You do not own this event.")
    return event


# ── Reports Endpoint ───────────────────────────────────────────────────────
@router.get("/reports")
def get_reports_summary(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Return financial and engagement metrics. Ready as soon as the event ends."""
    event, _, _ = resolve_or_create_event(db, email, event_id, current_user, create_if_missing=False)
    if not event:
        return _empty_event_report_payload()
    return _event_report_payload(db, event)


class LinkDecisionRequest(BaseModel):
    organizer_email: str
    approve: bool


@router.get("/linkable-events")
def list_linkable_public_events(
    email: str = Query(..., description="Organizer email address"),
    q: Optional[str] = Query(None, max_length=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Live / upcoming public events (other hosts') a private event can link to."""
    from Services import event_links as link_svc

    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    own_ids = {str(ev.event_id) for ev in _host_events_query(db, email_clean, customer_id, host_id).all()}
    return {"events": link_svc.linkable_events(db, own_ids, email_clean, q or "")}


@router.get("/link-requests")
def list_event_link_requests(
    email: str = Query(..., description="Organizer email address"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Private events (other hosts') asking to link to this host's public events."""
    from Services import event_links as link_svc

    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    own = [
        ev for ev in _host_events_query(db, email_clean, customer_id, host_id).all()
        if not bool(getattr(ev, "is_private", False))
        and compute_event_lifecycle(ev) not in ("cancelled", "unpublished")
    ]
    return {"requests": link_svc.incoming_requests(db, own)}


@router.post("/link-requests/{private_event_id}/decision")
def decide_event_link_request(
    private_event_id: str,
    payload: LinkDecisionRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Public event's host approves (or rejects / revokes) a private event's link."""
    from Services import event_links as link_svc

    email_clean = _bound_email(payload.organizer_email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    row = _lookup_event_by_id(db, private_event_id)
    if not row or not getattr(row, "linked_event_id", None):
        raise HTTPException(status_code=404, detail="Link request not found.")
    target = _lookup_event_by_id(db, row.linked_event_id)
    if not target or not _event_owned(target, email_clean, customer_id, host_id, current_user):
        raise HTTPException(status_code=403, detail="Only the public event's host can decide this link.")
    if payload.approve and not bool(getattr(row, "is_private", False)):
        raise HTTPException(status_code=400, detail="Only private events can be linked.")
    link_svc.decide(row, payload.approve)
    db.commit()
    return {
        "status": "success",
        "private_event_id": str(row.event_id),
        "link_status": row.link_status,
    }


@router.get("/history")
def list_host_event_history(
    email: str = Query(..., description="Organizer email address"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Past events for this host only — appears as soon as the event ends or is cancelled."""
    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    events = _host_events_query(db, email_clean, customer_id, host_id).order_by(
        EventManagement.event_start_date.desc(),
        EventManagement.created_at.desc(),
    ).all()
    rows = []
    for ev in events:
        life = compute_event_lifecycle(ev)
        if life not in ("ended", "cancelled"):
            continue
        report = _event_report_payload(db, ev)
        rows.append({
            "event_id": str(ev.event_id),
            "event_title": ev.event_title or "Untitled event",
            "venue": ev.venue or "Venue TBD",
            "lifecycle": life,
            "event_start_date": report["event_start_date"],
            "event_end_date": report["event_end_date"],
            "tickets_sold": report["tickets_sold"],
            "registrations_count": report["registrations_count"],
            "gross_revenue": report["gross_revenue"],
            "net_earnings": report["net_earnings"],
        })
    return {"events": rows, "count": len(rows)}


@router.get("/history/{event_id}")
def get_host_event_history_detail(
    event_id: str,
    email: str = Query(..., description="Organizer email address"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Full report + pie stats for one past event owned by this host."""
    _bound_email(email, current_user)
    event = _require_owned_history_event(db, event_id, current_user)
    life = compute_event_lifecycle(event)
    if life not in ("ended", "cancelled"):
        raise HTTPException(
            status_code=400,
            detail="This event is still current. Open Reports for the live event.",
        )
    return _event_report_payload(db, event)


@router.get("/history/{event_id}/pdf")
def download_host_event_history_pdf(
    event_id: str,
    email: str = Query(..., description="Organizer email address"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Professional one-page PDF of a past event's details and revenue."""
    email_clean = _bound_email(email, current_user)
    event = _require_owned_history_event(db, event_id, current_user)
    life = compute_event_lifecycle(event)
    if life not in ("ended", "cancelled"):
        raise HTTPException(
            status_code=400,
            detail="This event is still current. Open Reports for the live event.",
        )
    report = _event_report_payload(db, event)
    pdf = build_history_report_pdf_bytes(report, host_email=email_clean)
    if not pdf:
        raise HTTPException(status_code=500, detail="Could not generate the history PDF.")
    filename = history_report_pdf_filename(report.get("event_title") or "event")
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "private, no-store",
        },
    )


# ── Dashboard Dynamic Statistics Endpoint ────────────────────────────────────
@router.get("/dashboard")
def get_dashboard_summary(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None, description="Optional specific event ID"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Returns dynamic KPI metrics, counts, and stats for the selected event."""
    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    event = resolve_working_host_event(
        db, email_clean, customer_id, host_id, event_id=event_id, current_user=current_user
    )

    if not event:
        return empty_dashboard_summary(customer_id, host_id)

    if not is_overview_lifecycle(event):
        summary = empty_dashboard_summary(
            event.customer_id or customer_id,
            event.host_id or host_id,
        )
        summary["event_id"] = str(event.event_id)
        summary["event_title"] = event.event_title
        summary["slug"] = _catalog_slug_for_event(db, event.event_id)
        summary["event_status"] = event.event_status
        summary["lifecycle"] = compute_event_lifecycle(event)
        summary["has_event"] = False
        summary["overview_ready"] = False
        return summary

    # Calculate days to event start
    days_left = 0
    if event.event_start_date:
        delta = event.event_start_date - datetime.utcnow()
        days_left = max(0, delta.days)

    # Speakers & Sponsors count from EventDesign
    design = db.query(EventDesign).filter(EventDesign.event_id == event.event_id).first()
    speakers_count = len(design.speaker_details) if (design and design.speaker_details) else 0
    sponsors_count = len(design.sponsor_details) if (design and design.sponsor_details) else 0

    # Exhibitors count from Exhibitor table
    exhibitors_list = db.query(Exhibitor).filter(Exhibitor.event_id == event.event_id).all()
    exhibitors_count = len(exhibitors_list)
    exhibitors_confirmed = sum(1 for e in exhibitors_list if e.status == "confirmed")
    exhibitors_pending = sum(1 for e in exhibitors_list if e.status == "pending")

    try:
        live = compute_live_event_stats(db, event)
    except Exception:
        db.rollback()
        live = {
            "total_sales": 0.0,
            "total_registrations": 0,
            "pending_registrations": 0,
            "tickets_sold": 0,
            "tickets_available": 0,
            "ticket_capacity": 0,
            "checked_in": 0,
            "yet_to_checkin": 0,
            "attendees_count": 0,
            "attendees": [],
            "registration_trend": [],
        }

    banner_image = design.banner_image if design else None
    details_banner = (design.details_banner_image if design else None) or banner_image
    from Models.event import Event
    public_event = db.query(Event).filter(Event.id == event.event_id).first()
    preview_image = details_banner or (public_event.image_url if public_event else None) or "images/hero-event.jpg"
    home_preview = banner_image or (getattr(public_event, "home_banner", None) if public_event else None) or preview_image
    end_utc = _effective_end_datetime(event)

    return {
        "has_event": True,
        "overview_ready": True,
        "event_id": str(event.event_id),
        "event_title": event.event_title,
        "slug": _catalog_slug_for_event(db, event.event_id),
        "event_status": event.event_status,
        "is_private": bool(getattr(event, "is_private", False)),
        "lifecycle": compute_event_lifecycle(event),
        "customer_id": event.customer_id or customer_id,
        "host_id": event.host_id or host_id,
        "banner_image": home_preview,
        "details_banner_image": preview_image,
        "image_url": preview_image,
        "total_sales": live["total_sales"],
        "total_registrations": live["total_registrations"],
        "pending_registrations": live.get("pending_registrations", 0),
        "days_to_event": days_left,
        "tickets_sold": live["tickets_sold"],
        "tickets_available": live["tickets_available"],
        "ticket_capacity": live["ticket_capacity"],
        "checked_in": live["checked_in"],
        "yet_to_checkin": live["yet_to_checkin"],
        "attendees_count": live["attendees_count"],
        "attendees": live.get("attendees") or [],
        "speakers_count": speakers_count,
        "sponsors_count": sponsors_count,
        "exhibitors_count": exhibitors_count,
        "exhibitors_confirmed": exhibitors_confirmed,
        "exhibitors_pending": exhibitors_pending,
        "event_start_date": event.event_start_date.isoformat() if event.event_start_date else None,
        "event_end_date": event.event_end_date.isoformat() if event.event_end_date else None,
        "event_end_datetime_utc": end_utc.isoformat() if end_utc else None,
        "venue": event.venue or "Venue TBD",
        "registration_trend": live.get("registration_trend") or [],
        "event_start_local": _to_datetime_local_ist(event.event_start_date),
        "event_end_local": _to_datetime_local_ist(event.event_end_date),
        "event_category": event.event_category,
        "address": event.address,
        "tickets": event.tickets_json,
    }


# ── Exhibitors CRUD Endpoints ────────────────────────────────────────────────
@router.get("/exhibitors")
def get_exhibitors(
    email: str = Query(..., description="Organizer email"),
    event_id: Optional[str] = Query(None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Retrieve all exhibitors for an event."""
    email_clean = _bound_email(email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    event = None
    if event_id:
        try:
            event_uuid = uuid.UUID(event_id)
            event = db.query(EventManagement).filter(EventManagement.event_id == event_uuid).first()
        except ValueError:
            pass
        event = _reject_foreign_event(event, email_clean, customer_id, host_id, current_user)

    if not event:
        event = db.query(EventManagement).filter(
            EventManagement.organizer_email == email_clean
        ).order_by(EventManagement.created_at.desc()).first()

    if not event:
        return {"exhibitors": [], "total": 0, "confirmed": 0, "pending": 0}

    exhibitors = db.query(Exhibitor).filter(Exhibitor.event_id == event.event_id).order_by(Exhibitor.created_at.desc()).all()
    confirmed = sum(1 for e in exhibitors if e.status == "confirmed")
    pending = sum(1 for e in exhibitors if e.status == "pending")

    return {
        "event_id": str(event.event_id),
        "total": len(exhibitors),
        "confirmed": confirmed,
        "pending": pending,
        "exhibitors": [
            {
                "exhibitor_id": str(e.exhibitor_id),
                "company_name": e.company_name,
                "contact_name": e.contact_name or "N/A",
                "contact_email": e.contact_email or "",
                "contact_phone": e.contact_phone or "",
                "category": e.category or "General",
                "package": e.package or "Standard",
                "status": e.status or "pending",
                "notes": e.notes or "",
                "created_at": e.created_at.isoformat() if e.created_at else None
            }
            for e in exhibitors
        ]
    }


@router.post("/exhibitors")
def create_or_update_exhibitor(
    payload: SaveExhibitorRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Create or update an exhibitor record."""
    email_clean = _bound_email(payload.organizer_email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    event = None
    if payload.event_id:
        try:
            event_uuid = uuid.UUID(payload.event_id)
            event = db.query(EventManagement).filter(EventManagement.event_id == event_uuid).first()
        except ValueError:
            pass
        event = _reject_foreign_event(event, email_clean, customer_id, host_id, current_user)

    if not event:
        event = db.query(EventManagement).filter(
            EventManagement.organizer_email == email_clean
        ).order_by(EventManagement.created_at.desc()).first()

    if not event:
        event = EventManagement(
            event_id=uuid.uuid4(),
            organizer_email=email_clean,
            customer_id=customer_id,
            host_id=host_id,
            event_title="My New Event"
        )
        db.add(event)
        db.commit()
        db.refresh(event)

    exhibitor = None
    if payload.exhibitor_id:
        try:
            ex_uuid = uuid.UUID(payload.exhibitor_id)
            exhibitor = db.query(Exhibitor).filter(Exhibitor.exhibitor_id == ex_uuid).first()
        except ValueError:
            pass

    if not exhibitor:
        exhibitor = Exhibitor(
            exhibitor_id=uuid.uuid4(),
            event_id=event.event_id,
            customer_id=customer_id,
            host_id=host_id,
            company_name=payload.company_name
        )
        db.add(exhibitor)

    exhibitor.company_name = payload.company_name
    if payload.contact_name is not None: exhibitor.contact_name = payload.contact_name
    if payload.contact_email is not None: exhibitor.contact_email = payload.contact_email
    if payload.contact_phone is not None: exhibitor.contact_phone = payload.contact_phone
    if payload.category is not None: exhibitor.category = payload.category
    if payload.package is not None: exhibitor.package = payload.package
    if payload.notes is not None: exhibitor.notes = payload.notes
    if payload.status is not None: exhibitor.status = payload.status
    exhibitor.updated_at = datetime.utcnow()

    db.commit()
    db.refresh(exhibitor)

    return {
        "status": "success",
        "message": "Exhibitor saved successfully",
        "exhibitor_id": str(exhibitor.exhibitor_id),
        "company_name": exhibitor.company_name
    }


@router.delete("/exhibitors/{exhibitor_id}")
def delete_exhibitor(
    exhibitor_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete an exhibitor record owned by the authenticated host."""
    try:
        ex_uuid = uuid.UUID(exhibitor_id)
        exhibitor = db.query(Exhibitor).filter(Exhibitor.exhibitor_id == ex_uuid).first()
        if not exhibitor:
            raise HTTPException(status_code=404, detail="Exhibitor not found")
        _require_owned_event(db, exhibitor.event_id, current_user)
        db.delete(exhibitor)
        db.commit()
        return {"status": "success", "message": "Exhibitor deleted"}
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid exhibitor_id UUID format")


@router.delete("/clear")
def clear_host_events(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None, description="Optional event id to cancel"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Cancel the host event, hide it from public pages, then clear host dashboard data."""
    email_clean = _bound_email(email, current_user)
    if not current_user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required to cancel an event.",
        )
    if (current_user.email or "").lower().strip() != email_clean:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only cancel events for your own organizer account.",
        )

    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    query = _host_events_query(db, email_clean, customer_id, host_id)
    if event_id:
        id_clauses = _id_text_match_clauses(EventManagement.event_id, event_id)
        if id_clauses:
            query = query.filter(or_(*id_clauses))
    events = query.all()
    if event_id and not events:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="That event was not found on this organizer account.",
        )
    from Services.event_cancellation import unapproved_event_ids

    published_events = [ev for ev in events if (ev.event_status or "").lower() == "published"]
    if unapproved_event_ids(db, [ev.event_id for ev in published_events]):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "An admin must approve the cancellation first. Raise an Event cancellation "
                "request in Help & Support."
            ),
        )
    cancelled_ids = [ev.event_id for ev in events]

    for ev in events:
        ev.event_status = "cancelled"
        ev.updated_at = datetime.utcnow()

    hidden = hide_public_catalog_events(
        db,
        event_ids=cancelled_ids,
        customer_id=customer_id,
        host_id=host_id,
        cancel=True,
        titles=[ev.event_title for ev in events],
        hide_all_for_host=not bool(event_id),
    )

    try:
        from Models.form_definitions import FormDefinition
        for eid in cancelled_ids:
            db.query(FormDefinition).filter(
                or_(FormDefinition.event_id == str(eid), FormDefinition.event_id == eid)
            ).update({"is_published": False}, synchronize_session=False)
    except Exception:
        pass

    db.commit()

    try:
        extra_hidden = hide_cancelled_host_events_from_catalog(db)
        hidden = max(int(hidden or 0), int(extra_hidden or 0))
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass

    print(
        f"[EVENT CANCEL] email={email_clean} cancelled={len(cancelled_ids)} "
        f"public_hidden={hidden} ids={[str(i) for i in cancelled_ids]}",
        flush=True,
    )
    return {
        "status": "success",
        "message": "Event cancelled and removed from Home, Category, and Event Details.",
        "cancelled_event_ids": [str(i) for i in cancelled_ids],
        "public_hidden": hidden,
    }


# ── Gates Endpoints ───────────────────────────────────────────────────────────

@router.get("/gates")
def get_gates(
    organizer_email: str,
    event_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Retrieve all gates for an event."""
    email_clean = _bound_email(organizer_email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    event = resolve_working_host_event(
        db, email_clean, customer_id, host_id, event_id=event_id, current_user=current_user
    )

    if not event:
        return {"event_id": None, "gates": []}

    gates = db.query(EventEntryGate).filter(EventEntryGate.event_id == event.event_id).order_by(EventEntryGate.created_at.asc()).all()
    return {
        "event_id": str(event.event_id),
        "gates": [
            {
                "gate_id": str(g.gate_id),
                "gate_name": g.gate_name,
                "gate_code": g.gate_code or "",
                "gate_description": g.gate_description or "",
                "status": g.status or "Active"
            }
            for g in gates
        ]
    }


@router.post("/gates")
def save_gate(
    payload: SaveGateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """Create or update an entry gate."""
    email_clean = _bound_email(payload.organizer_email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)

    event = None
    if payload.event_id:
        try:
            event_uuid = uuid.UUID(payload.event_id)
            event = db.query(EventManagement).filter(EventManagement.event_id == event_uuid).first()
        except ValueError:
            pass
        event = _reject_foreign_event(event, email_clean, customer_id, host_id, current_user)
    if not event:
        event = db.query(EventManagement).filter(
            EventManagement.organizer_email == email_clean
        ).order_by(EventManagement.created_at.desc()).first()

    if not event:
        event = EventManagement(
            event_id=uuid.uuid4(),
            organizer_email=email_clean,
            customer_id=customer_id,
            host_id=host_id,
            event_title="My New Event"
        )
        db.add(event)
        db.commit()
        db.refresh(event)

    # Check for duplicate gate name within same event
    existing_gate = db.query(EventEntryGate).filter(
        EventEntryGate.event_id == event.event_id,
        EventEntryGate.gate_name == payload.gate_name.strip()
    ).first()

    gate = None
    if payload.gate_id:
        try:
            g_uuid = uuid.UUID(payload.gate_id)
            gate = db.query(EventEntryGate).filter(EventEntryGate.gate_id == g_uuid).first()
        except ValueError:
            pass

    if gate:
        # If updating, make sure new name doesn't conflict with another gate
        if existing_gate and existing_gate.gate_id != gate.gate_id:
            raise HTTPException(status_code=400, detail="A gate with this name already exists for this event.")
        gate.gate_name = payload.gate_name.strip()
        if payload.gate_code is not None: gate.gate_code = payload.gate_code
        if payload.gate_description is not None: gate.gate_description = payload.gate_description
        if payload.status is not None: gate.status = payload.status
        gate.updated_at = datetime.utcnow()
    else:
        # If creating new
        if existing_gate:
            raise HTTPException(status_code=400, detail="A gate with this name already exists for this event.")
        gate = EventEntryGate(
            gate_id=uuid.uuid4(),
            event_id=event.event_id,
            gate_name=payload.gate_name.strip(),
            gate_code=payload.gate_code,
            gate_description=payload.gate_description,
            status=payload.status or "Active"
        )
        db.add(gate)

    db.commit()
    db.refresh(gate)

    return {
        "status": "success",
        "message": "Gate saved successfully",
        "gate_id": str(gate.gate_id),
        "gate_name": gate.gate_name
    }


@router.delete("/gates/{gate_id}")
def delete_gate(
    gate_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete a gate if not assigned to any scanners."""
    try:
        g_uuid = uuid.UUID(gate_id)
        gate = db.query(EventEntryGate).filter(EventEntryGate.gate_id == g_uuid).first()
        if not gate:
            raise HTTPException(status_code=404, detail="Gate not found")
        _require_owned_event(db, gate.event_id, current_user)

        # Check if any staff/scanners are assigned to this gate
        assigned_scanners = db.query(EventStaffScanner).filter(EventStaffScanner.gate_id == g_uuid).first()
        if assigned_scanners:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot delete gate. It is currently assigned to volunteer '{assigned_scanners.name}'."
            )

        assigned_volunteers = db.query(EventVolunteer).filter(
            EventVolunteer.gate_id == g_uuid,
            EventVolunteer.status.in_(("PENDING", "ACTIVE")),
        ).first()
        if assigned_volunteers:
            raise HTTPException(
                status_code=400,
                detail=f"Cannot delete gate. It is currently assigned to volunteer '{assigned_volunteers.volunteer_name}'."
            )

        db.delete(gate)
        db.commit()
        return {"status": "success", "message": "Gate deleted successfully"}
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid gate_id UUID format")


# ── Staff Scanners Endpoints ─────────────────────────────────────────────────

@router.get("/scanners")
def get_scanners(
    organizer_email: str,
    event_id: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Retrieve all volunteer scanners for an event."""
    email_clean = _bound_email(organizer_email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    event = None
    if event_id:
        try:
            event_uuid = uuid.UUID(event_id)
            event = db.query(EventManagement).filter(EventManagement.event_id == event_uuid).first()
        except ValueError:
            pass
        event = _reject_foreign_event(event, email_clean, customer_id, host_id, current_user)
    if not event:
        event = db.query(EventManagement).filter(
            EventManagement.organizer_email == email_clean
        ).order_by(EventManagement.created_at.desc()).first()

    if not event:
        return {"event_id": None, "scanners": []}

    scanners = db.query(EventStaffScanner).filter(EventStaffScanner.event_id == event.event_id).order_by(EventStaffScanner.created_at.desc()).all()
    return {
        "event_id": str(event.event_id),
        "scanners": [
            {
                "scanner_id": str(s.scanner_id),
                "name": s.name,
                "gate_id": str(s.gate_id),
                "gate_name": s.gate.gate_name if s.gate else "Unknown Gate",
                "passcode": s.passcode,
                "status": s.status or "Live Scanning",
                "scans_processed": s.scans_processed or 0
            }
            for s in scanners
        ]
    }


@router.post("/scanners")
def save_scanner(
    payload: SaveScannerRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create or update a volunteer scanner."""
    email_clean = _bound_email(payload.organizer_email, current_user)
    customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
    event = None
    if payload.event_id:
        try:
            event_uuid = uuid.UUID(payload.event_id)
            event = db.query(EventManagement).filter(EventManagement.event_id == event_uuid).first()
        except ValueError:
            pass
        event = _reject_foreign_event(event, email_clean, customer_id, host_id, current_user)
    if not event:
        event = db.query(EventManagement).filter(
            EventManagement.organizer_email == email_clean
        ).order_by(EventManagement.created_at.desc()).first()

    if not event:
        raise HTTPException(status_code=404, detail="No active event found to attach scanner to")

    try:
        g_uuid = uuid.UUID(payload.gate_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid gate_id UUID format")

    gate = db.query(EventEntryGate).filter(EventEntryGate.gate_id == g_uuid).first()
    if not gate:
        raise HTTPException(status_code=404, detail="Assigned entry gate not found")

    scanner = None
    if payload.scanner_id:
        try:
            s_uuid = uuid.UUID(payload.scanner_id)
            scanner = db.query(EventStaffScanner).filter(EventStaffScanner.scanner_id == s_uuid).first()
        except ValueError:
            pass

    if scanner:
        scanner.name = payload.name
        scanner.gate_id = g_uuid
        scanner.passcode = payload.passcode
        if payload.status: scanner.status = payload.status
        scanner.updated_at = datetime.utcnow()
    else:
        scanner = EventStaffScanner(
            scanner_id=uuid.uuid4(),
            event_id=event.event_id,
            name=payload.name,
            gate_id=g_uuid,
            passcode=payload.passcode,
            status=payload.status or "Live Scanning",
            scans_processed=payload.scans_processed or 0
        )
        db.add(scanner)

    db.commit()
    db.refresh(scanner)

    return {
        "status": "success",
        "scanner_id": str(scanner.scanner_id),
        "name": scanner.name,
        "gate_name": gate.gate_name
    }


@router.delete("/scanners/{scanner_id}")
def delete_scanner(
    scanner_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Revoke a volunteer scanner's access."""
    try:
        s_uuid = uuid.UUID(scanner_id)
        scanner = db.query(EventStaffScanner).filter(EventStaffScanner.scanner_id == s_uuid).first()
        if not scanner:
            raise HTTPException(status_code=404, detail="Scanner not found")
        _require_owned_event(db, scanner.event_id, current_user)
        db.delete(scanner)
        db.commit()
        return {"status": "success", "message": "Scanner revoked successfully"}
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid scanner_id UUID format")



