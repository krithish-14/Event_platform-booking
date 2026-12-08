"""
Event business logic service.
"""

from typing import List, Optional, Tuple
from uuid import UUID
from sqlalchemy import String, and_, cast, desc, extract, func, or_
from sqlalchemy.orm import Session

from Models.user import User
from Models.booking import Booking
from Models.event import Event
from Services.geo_service import filter_by_radius


from datetime import datetime, timedelta, timezone
from Utils.categories import normalize_category

IST = timezone(timedelta(hours=5, minutes=30))


def _parse_json_maybe(value):
    if value is None:
        return None
    if isinstance(value, (list, dict)):
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            import json
            return json.loads(text)
        except Exception:
            return None
    return None


def _parse_ticket_datetime(value):
    if not value:
        return None
    if isinstance(value, datetime):
        dt = value
        if dt.tzinfo is None:
            return dt.replace(tzinfo=IST).astimezone(timezone.utc).replace(tzinfo=None)
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    text = str(value).strip()
    if not text:
        return None
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=IST)
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    except Exception:
        return None


def is_ticket_on_sale(ticket, now=None) -> bool:
    if not isinstance(ticket, dict):
        return True
    now = now or datetime.utcnow()
    start = _parse_ticket_datetime(
        ticket.get("sales_start") or ticket.get("offer_start") or ticket.get("sale_start")
    )
    end = _parse_ticket_datetime(
        ticket.get("sales_end") or ticket.get("offer_end") or ticket.get("sale_end")
    )
    if start and end and end <= start:
        end = None
    if start and now < start:
        return False
    if end and now >= end:
        return False
    return True


def _valid_event_end(event):
    """Return a usable end datetime, or None when end is missing/invalid."""
    start = getattr(event, "start_date", None)
    end = getattr(event, "end_date", None)
    if start and end and end <= start:
        return None
    return end


def _event_has_ended(event, now=None) -> bool:
    """Ended only after a valid end (end after start). Upcoming start is never ended."""
    now = now or datetime.utcnow()
    start = getattr(event, "start_date", None)
    end = _valid_event_end(event)
    if start and now < start:
        return False
    if end and now >= end:
        return True
    return False


def _event_is_live(event, now=None) -> bool:
    """True once start has been reached and a valid end (if any) is still in the future."""
    now = now or datetime.utcnow()
    start = getattr(event, "start_date", None) or getattr(event, "event_start_date", None)
    if not start:
        return False
    if now < start:
        return False
    return not _event_has_ended(event, now)


def ticket_sales_closed_message(db: Session, event_id: str) -> Optional[str]:
    """Attendee-facing reason ticket sales are closed, or None if buying is still allowed.

    Sales stop the moment the event goes live (start time reached) and stay
    closed after it ends or is cancelled. Host/admin issue flows should not
    call this — only public purchase endpoints.
    """
    if not event_id:
        return None
    host = None
    try:
        from Models.event_management import EventManagement
        host = db.query(EventManagement).filter(EventManagement.event_id == event_id).first()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        host = None
    if host is not None:
        try:
            from APIs.host_events_api import compute_event_lifecycle
            life = (compute_event_lifecycle(host) or "").lower()
        except Exception:
            life = (getattr(host, "event_status", None) or "").lower()
        if life in ("cancelled", "unpublished"):
            return "This event is no longer available."
        if life == "ended":
            return "This event has ended. Ticket sales are closed."
        if life == "live":
            return "Ticket sales are closed because this event is now live."
        return None

    event = None
    try:
        event = db.query(Event).filter(Event.id == event_id).first()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        event = None
    if event is None:
        return None
    if _event_has_ended(event):
        return "This event has ended. Ticket sales are closed."
    if _event_is_live(event):
        return "Ticket sales are closed because this event is now live."
    return None


def assert_ticket_sales_open(db: Session, event_id: str) -> None:
    """Raise HTTP 403 when attendees must not buy tickets for this event."""
    from fastapi import HTTPException, status
    reason = ticket_sales_closed_message(db, event_id)
    if reason:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=reason)


def event_currently_visible(event, now=None) -> bool:
    now = now or datetime.utcnow()
    if getattr(event, "is_cancelled", False) or getattr(event, "is_published", True) is False:
        return False
    if _event_has_ended(event, now):
        return False
    start = getattr(event, "start_date", None)
    if start and now < start:
        return True
    tickets = _parse_json_maybe(getattr(event, "ticket_types", None))
    if not isinstance(tickets, list) or not tickets:
        return True
    return any(is_ticket_on_sale(item, now) for item in tickets)


def _heal_host_schedule(db: Session, events):
    """Prefer the host-entered start/end over a previously synced clock-now fallback."""
    try:
        from APIs.host_events_api import apply_host_schedule_to_public_events
        nested = db.begin_nested()
        try:
            apply_host_schedule_to_public_events(db, events)
            nested.commit()
        except Exception:
            nested.rollback()
    except Exception:
        pass


def _apply_category_filter(query, category: Optional[str]):
    """Filter published events by the exact stored category. No title/alias inference."""
    if not category or str(category).lower().strip() == "all":
        return query
    canonical = normalize_category(category)
    if not canonical:
        return query.filter(Event.id.is_(None))
    return query.filter(Event.category == canonical)


def _not_ended_clause(now=None):
    """Keep upcoming events public even when a mistaken end date is already in the past."""
    now = now or datetime.utcnow()
    return or_(
        Event.start_date > now,
        Event.end_date.is_(None),
        Event.end_date > now,
        and_(
            Event.start_date.isnot(None),
            Event.end_date.isnot(None),
            Event.end_date <= Event.start_date,
        ),
    )


def listed_clause():
    """Private (link-only) events never appear in public lists, search or recommendations."""
    return or_(Event.is_private.is_(False), Event.is_private.is_(None))


def _published_events_query(db: Session):
    now = datetime.utcnow()
    return db.query(Event).filter(
        Event.is_published == True,
        or_(Event.is_cancelled.is_(False), Event.is_cancelled.is_(None)),
        listed_clause(),
        _not_ended_clause(now),
    )


def list_events(
    db: Session,
    skip: int = 0,
    limit: int = 50,
    category: Optional[str] = None,
    event_format: Optional[str] = None,
    min_price: Optional[float] = None,
    max_price: Optional[float] = None,
    date_filter: Optional[str] = None,
    location: Optional[str] = None,
) -> List[Event]:
    """Return published events, optionally filtered by category, format, price, date, and location."""
    query = _published_events_query(db)
    query = _apply_category_filter(query, category)
    if event_format and event_format.lower() != "all":
        query = query.filter(Event.event_format.ilike(f"%{event_format}%"))
    if min_price is not None:
        query = query.filter(Event.price >= min_price)
    if max_price is not None:
        query = query.filter(Event.price <= max_price)
    if location and location.lower() != "all":
        query = query.filter(or_(Event.location.ilike(f"%{location}%"), Event.venue.ilike(f"%{location}%")))
    if date_filter:
        now = datetime.utcnow()
        df = date_filter.lower().strip()
        if df == "today":
            start = datetime(now.year, now.month, now.day)
            end = start + timedelta(days=1)
            query = query.filter(Event.start_date >= start, Event.start_date < end)
        elif df == "tomorrow":
            start = datetime(now.year, now.month, now.day) + timedelta(days=1)
            end = start + timedelta(days=1)
            query = query.filter(Event.start_date >= start, Event.start_date < end)
        elif df in ("weekend", "this_weekend"):
            days_to_sat = (5 - now.weekday()) % 7
            sat_start = datetime(now.year, now.month, now.day) + timedelta(days=days_to_sat)
            mon_start = sat_start + timedelta(days=2)
            query = query.filter(Event.start_date >= sat_start, Event.start_date < mon_start)
    # Newest published/updated events first so freshly published items appear on Home immediately.
    rows = (
        query.order_by(desc(Event.updated_at), Event.start_date.asc())
        .offset(skip)
        .limit(limit)
        .all()
    )
    return [row for row in rows if event_currently_visible(row)]



def _event_id_matches(event_id):
    compact = str(event_id or "").replace("-", "").lower()
    return func.lower(func.replace(cast(Event.id, String), "-", "")) == compact


def get_event_by_id(db: Session, event_id: UUID) -> Optional[Event]:
    """Return a single event by ID (any status — organizer/admin use)."""
    try:
        return db.query(Event).filter(_event_id_matches(event_id)).first()
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        return db.query(Event).filter(or_(Event.id == event_id, Event.id == str(event_id))).first()


def get_public_event_by_id(db: Session, event_id: UUID) -> Optional[Event]:
    """Return a published, non-cancelled event that has not ended yet."""
    return get_public_event_by_id_or_slug(db, event_id)


def get_public_event_by_id_or_slug(db: Session, key) -> Optional[Event]:
    """Published event by UUID or public title slug."""
    from Utils.event_slug import looks_like_event_uuid

    raw = str(key or "").strip()
    if not raw:
        return None
    event = None
    if looks_like_event_uuid(raw):
        event = (
            db.query(Event)
            .filter(
                _event_id_matches(raw),
                Event.is_published == True,
                Event.is_cancelled == False,
            )
            .first()
        )
    if event is None:
        slug = raw.strip("/").lower()
        event = (
            db.query(Event)
            .filter(
                func.lower(Event.slug) == slug,
                Event.is_published == True,
                Event.is_cancelled == False,
            )
            .first()
        )
    if event is None or _event_has_ended(event):
        return None
    return event


def create_event(db: Session, payload, customer_id: str, organizer_id=None) -> Event:
    """Persist a new event to the database."""
    data = payload.model_dump()
    data["customer_id"] = customer_id
    if organizer_id is not None:
        data["organizer_id"] = organizer_id
    event = Event(**data)
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


def update_event(db: Session, event: Event, payload) -> Event:
    """Apply partial updates to an existing event."""
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(event, field, value)
    db.commit()
    db.refresh(event)
    return event


def delete_event(db: Session, event: Event) -> None:
    """Hard-delete an event."""
    db.delete(event)
    db.commit()


def list_nearby_events(
    db: Session,
    lat: float,
    lon: float,
    radius_km: float = 20.0,
    skip: int = 0,
    limit: int = 20,
    category: Optional[str] = None,
) -> List[Tuple[Event, float]]:
    """Return published events within radius_km of (lat, lon), sorted by distance."""
    query = _published_events_query(db)
    query = _apply_category_filter(query, category)
    candidates = query.all()
    nearby = [
        pair for pair in filter_by_radius(candidates, lat, lon, radius_km=radius_km)
        if event_currently_visible(pair[0])
    ]
    return nearby[skip : skip + limit]


MONTH_MAP = {
    "january": 1, "jan": 1, "february": 2, "feb": 2, "march": 3, "mar": 3,
    "april": 4, "apr": 4, "may": 5, "june": 6, "jun": 6, "july": 7, "jul": 7,
    "august": 8, "aug": 8, "september": 9, "sep": 9, "sept": 9, "october": 10,
    "oct": 10, "november": 11, "nov": 11, "december": 12, "dec": 12
}


def search_events(
    db: Session,
    query_str: str,
    limit: int = 15,
) -> List[Event]:
    """
    Search published events across title, description, location, venue, category,
    performers, organizer/host name, and start month.
    """
    if not query_str or not query_str.strip():
        return []

    from sqlalchemy import or_, extract
    from Models.user import User

    q_clean = query_str.strip().lower()
    pattern = f"%{q_clean}%"

    query = (
        db.query(Event)
        .outerjoin(User, Event.organizer_id == User.id)
        .filter(
            Event.is_published == True,
            Event.is_cancelled == False,
            listed_clause(),
            _not_ended_clause(datetime.utcnow()),
        )
    )

    # Check if query matches a month name
    matched_month = None
    for word in q_clean.split():
        if word in MONTH_MAP:
            matched_month = MONTH_MAP[word]
            break

    # Build OR filters across all searchable fields
    filters = [
        Event.title.ilike(pattern),
        Event.description.ilike(pattern),
        Event.location.ilike(pattern),
        Event.venue.ilike(pattern),
        Event.category.ilike(pattern),
        Event.performers.ilike(pattern),
        User.full_name.ilike(pattern),
    ]

    if matched_month:
        filters.append(extract("month", Event.start_date) == matched_month)

    rows = query.filter(or_(*filters)).order_by(Event.start_date).limit(limit * 3).all()
    return [row for row in rows if event_currently_visible(row)][:limit]
