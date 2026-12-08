"""
Event CRUD routes.
"""

import json
from datetime import datetime, timezone
from typing import Any, List, Optional
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

import os
from Authentication.dependencies import get_current_user
from Models.base import get_db
from Models.event import Event
from Models.user import User
from Models.organizer import OrganizerAccount
from APIs.organizers import to_public_verification_status, is_organizer_verified

ORGANIZER_VERIFICATION_REQUIRED = os.getenv("ORGANIZER_VERIFICATION_REQUIRED", "false").lower() in ("1", "true", "yes")
from Services.geo_validation import parse_venue_coords, sanitize_place_id
from Services.event_service import (
    create_event,
    get_event_by_id,
    get_public_event_by_id,
    get_public_event_by_id_or_slug,
    list_events,
    list_nearby_events,
    search_events,
    update_event,
    delete_event,
)

router = APIRouter()


# ── Schemas ───────────────────────────────────────────────────────────────────
class EventCreateRequest(BaseModel):
    title: str
    description: Optional[str] = None
    location: Optional[str] = None
    venue: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    place_id: Optional[str] = None
    category: Optional[str] = None
    image_url: Optional[str] = None
    start_date: datetime
    end_date: Optional[datetime] = None
    price: float = 0.0
    capacity: Optional[int] = None
    event_format: Optional[str] = "In-person"
    duration: Optional[str] = None
    age_limit: Optional[str] = None
    language: Optional[str] = None
    performers: Optional[Any] = None
    highlights: Optional[Any] = None
    ticket_types: Optional[Any] = None
    terms: Optional[str] = None
    is_published: bool = False


class EventUpdateRequest(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    location: Optional[str] = None
    venue: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    place_id: Optional[str] = None
    category: Optional[str] = None
    image_url: Optional[str] = None
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    price: Optional[float] = None
    capacity: Optional[int] = None
    event_format: Optional[str] = None
    duration: Optional[str] = None
    age_limit: Optional[str] = None
    language: Optional[str] = None
    performers: Optional[Any] = None
    highlights: Optional[Any] = None
    ticket_types: Optional[Any] = None
    terms: Optional[str] = None
    is_published: Optional[bool] = None


class EventResponse(BaseModel):
    id: str
    slug: Optional[str] = None
    title: str
    description: Optional[str]
    location: Optional[str]
    venue: Optional[str]
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    place_id: Optional[str] = None
    state: Optional[str] = None
    district: Optional[str] = None
    distance_km: Optional[float] = None
    category: Optional[str]
    image_url: Optional[str]
    home_banner: Optional[str] = None
    card_image: Optional[str] = None
    start_date: datetime
    end_date: Optional[datetime]
    price: float
    capacity: Optional[int]
    event_format: Optional[str] = "In-person"
    duration: Optional[str] = None
    age_limit: Optional[str] = None
    language: Optional[str] = None
    performers: Optional[Any] = None
    highlights: Optional[Any] = None
    gallery_images: Optional[Any] = None
    sponsors: Optional[Any] = None
    ad_items: Optional[Any] = None
    ticket_types: Optional[Any] = None
    terms: Optional[str] = None
    policies: Optional[Any] = None
    agenda: Optional[Any] = None
    performers_title: Optional[str] = None
    ticket_purchase: Optional[Any] = None
    is_published: bool
    is_cancelled: bool
    is_private: bool = False
    customer_id: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


def _parse_json_field(val: Any) -> Any:
    if val is None:
        return []
    if isinstance(val, (list, dict)):
        return val
    if isinstance(val, str):
        try:
            return json.loads(val)
        except Exception:
            return []
    return []


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """Public catalog datetimes are stored naive UTC; expose them as aware UTC for the API."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


POLICY_FIELD_LABELS = [
    ("event_policy", "Event Policy"),
    ("cancellation_policy", "Cancellation Policy"),
    ("refund_policy", "Refund Policy"),
    ("terms_and_conditions", "Terms & Conditions"),
    ("privacy_policy", "Privacy Policy"),
    ("age_policy", "Age / Entry Policy"),
]


def _normalize_policies(raw: Any) -> Optional[dict]:
    if not raw:
        return None
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return None
    if not isinstance(raw, dict):
        return None
    cleaned = {}
    for key, _label in POLICY_FIELD_LABELS:
        val = raw.get(key)
        if val and str(val).strip():
            cleaned[key] = str(val).strip()
    return cleaned or None


def _format_policies_text(policies: Optional[dict]) -> Optional[str]:
    if not policies:
        return None
    parts = []
    for key, label in POLICY_FIELD_LABELS:
        val = policies.get(key)
        if val:
            parts.append(f"{label}:\n{val}")
    return "\n\n".join(parts) if parts else None


def _parse_list_field(val: Any) -> list:
    if val is None:
        return []
    if isinstance(val, str):
        try:
            val = json.loads(val)
        except Exception:
            return []
    return val if isinstance(val, list) else []


def _normalize_gallery_images(raw: Any) -> list:
    if raw is None or raw == "":
        return []
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.startswith("[") or stripped.startswith("{"):
            raw = _parse_list_field(stripped)
        elif stripped.startswith("http") or stripped.startswith("/") or stripped.startswith("images/"):
            return [stripped]
        else:
            raw = _parse_list_field(stripped)
    urls = []
    items = raw if isinstance(raw, list) else _parse_list_field(raw)
    for item in items:
        if isinstance(item, str) and item.strip():
            urls.append(item.strip())
        elif isinstance(item, dict):
            url = item.get("url") or item.get("image_url") or item.get("src") or ""
            if url:
                urls.append(str(url).strip())
    return urls


def _prefer_design_list(design_value: Optional[Any], fallback_raw: Any, normalizer) -> list:
    """Use the host design list when a design exists, including an explicit empty list.

    Only fall back to the catalog snapshot when no design record was found.
    """
    if design_value is None:
        return normalizer(fallback_raw)
    return design_value if isinstance(design_value, list) else normalizer(design_value)


def _normalize_sponsors(raw: Any) -> list:
    items = []
    for sp in _parse_list_field(raw):
        if not isinstance(sp, dict):
            continue
        name = str(sp.get("name") or sp.get("title") or "").strip()
        logo = str(sp.get("logo_url") or sp.get("image_url") or "").strip()
        if not name and not logo:
            continue
        items.append({
            "name": name,
            "tier": str(sp.get("tier") or sp.get("subtitle") or sp.get("category") or "").strip(),
            "logo_url": logo,
        })
    return items


def _normalize_ad_items(raw: Any) -> list:
    items = []
    for item in _parse_list_field(raw):
        if isinstance(item, str):
            url = item.strip()
            if not url:
                continue
            media_type = "video" if any(url.lower().endswith(ext) for ext in (".mp4", ".webm", ".mov")) else "image"
            items.append({"type": media_type, "url": url, "title": ""})
            continue
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or item.get("src") or item.get("image_url") or "").strip()
        if not url:
            continue
        media_type = str(item.get("type") or "").strip().lower()
        if media_type not in ("image", "video"):
            media_type = "video" if any(url.lower().endswith(ext) for ext in (".mp4", ".webm", ".mov")) else "image"
        items.append({
            "type": media_type,
            "url": url,
            "title": str(item.get("title") or "").strip()[:120],
        })
    return items


def _design_lookup_candidates(event_id) -> list:
    candidates = [event_id]
    text_id = str(event_id) if event_id is not None else ""
    if text_id and text_id not in candidates:
        candidates.append(text_id)
    try:
        parsed = UUID(text_id)
        if parsed not in candidates:
            candidates.append(parsed)
    except Exception:
        pass
    return candidates


def _host_design_for_event(db: Session, event_id) -> tuple:
    from Models.event_design import EventDesign
    from Models.event_management import EventManagement

    design = None
    for cand in _design_lookup_candidates(event_id):
        try:
            design = db.query(EventDesign).filter(EventDesign.event_id == cand).first()
        except Exception:
            design = None
        if design:
            break

    if not design:
        host = None
        for cand in _design_lookup_candidates(event_id):
            try:
                host = db.query(EventManagement).filter(EventManagement.event_id == cand).first()
            except Exception:
                host = None
            if host:
                break
        if host:
            try:
                design = db.query(EventDesign).filter(EventDesign.event_id == host.event_id).first()
            except Exception:
                design = None

    if not design:
        # None = no host design. Empty lists mean the host explicitly cleared the field.
        return None, None, None, None
    title = getattr(design, "performers_title", None)
    performers_title = str(title).strip() if title and str(title).strip() else None
    return (
        _normalize_gallery_images(design.gallery_images),
        _normalize_sponsors(design.sponsor_details),
        performers_title,
        _normalize_ad_items(getattr(design, "custom_sections", None)),
    )


def _ticket_purchase_from_raw(raw: Any) -> dict:
    meta = raw if isinstance(raw, dict) else {}
    if isinstance(meta.get("_ticket_purchase"), dict):
        meta = meta.get("_ticket_purchase") or {}
    mode = str(meta.get("mode") or "single").strip().lower()
    if mode not in ("single", "multiple"):
        mode = "single"
    try:
        limit = int(meta.get("per_person_limit") or 1)
    except (TypeError, ValueError):
        limit = 1
    if mode == "single":
        limit = 1
    else:
        limit = max(2, min(limit, 20))
    out = {"mode": mode, "per_person_limit": limit}
    note = str(meta.get("price_note") or "").strip()[:200]
    if note:
        out["price_note"] = note
    offers = _normalize_bulk_offers(meta.get("bulk_offers"), limit if mode == "multiple" else 1)
    if offers and mode == "multiple":
        out["bulk_offers"] = offers
    return out


def _normalize_bulk_offers(raw, limit: int) -> list:
    """Keep up to five bulk groups: ticket count and percent off that count."""
    cap = max(2, min(int(limit or 20), 20))
    if not isinstance(raw, list):
        return []
    by_count = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            tickets = int(item.get("tickets"))
            percent = int(item.get("percent"))
        except (TypeError, ValueError):
            continue
        if tickets < 2 or tickets > cap or percent < 1 or percent > 90:
            continue
        by_count[tickets] = percent
    return [
        {"tickets": tickets, "percent": by_count[tickets]}
        for tickets in sorted(by_count)[:5]
    ]


def bulk_offer_percent(purchase: dict, quantity: int) -> int:
    """Percent off for the largest group the buyer has reached."""
    if not isinstance(purchase, dict):
        return 0
    try:
        qty = int(quantity or 1)
    except (TypeError, ValueError):
        qty = 1
    best_tickets = 0
    best_percent = 0
    for item in purchase.get("bulk_offers") or []:
        if not isinstance(item, dict):
            continue
        try:
            tickets = int(item.get("tickets"))
            percent = int(item.get("percent"))
        except (TypeError, ValueError):
            continue
        if tickets < 2 or percent < 1 or percent > 90:
            continue
        if qty >= tickets and tickets >= best_tickets:
            best_tickets = tickets
            best_percent = percent
    return best_percent


def _host_ticket_purchase_for_event(db: Session, event_id) -> dict:
    from Models.event_management import EventManagement
    host = db.query(EventManagement).filter(EventManagement.event_id == event_id).first()
    if not host:
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == str(event_id)).first()
        except Exception:
            host = None
    if not host:
        return {"mode": "single", "per_person_limit": 1}
    return _ticket_purchase_from_raw(getattr(host, "policies_json", None))


def _host_policies_for_event(db: Session, event_id) -> Optional[dict]:
    from Models.event_management import EventManagement
    host = db.query(EventManagement).filter(EventManagement.event_id == event_id).first()
    if not host:
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == str(event_id)).first()
        except Exception:
            host = None
    if not host:
        return None
    return _normalize_policies(getattr(host, "policies_json", None))


def _host_agenda_for_event(db: Session, event_id) -> list:
    from Models.event_management import EventManagement
    host = None
    for cand in _design_lookup_candidates(event_id):
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == cand).first()
        except Exception:
            host = None
        if host:
            break
    if not host:
        return []
    raw = getattr(host, "agenda_json", None)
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


def _host_tickets_for_event(db: Session, event_id) -> Optional[list]:
    """Live ticket tiers + offer windows from host Manage (preferred over catalog snapshot)."""
    from Models.event_management import EventManagement
    host = None
    for cand in _design_lookup_candidates(event_id):
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == cand).first()
        except Exception:
            host = None
        if host:
            break
    if not host:
        return None
    raw = getattr(host, "tickets_json", None)
    if raw is None:
        return None
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return None
    if not isinstance(raw, list):
        return None
    return raw


# ── Routes ────────────────────────────────────────────────────────────────────
def _event_to_response(
    event: Event,
    distance_km: Optional[float] = None,
    policies: Optional[dict] = None,
    gallery_images: Optional[Any] = None,
    sponsors: Optional[Any] = None,
    ad_items: Optional[Any] = None,
    agenda: Optional[Any] = None,
    performers_title: Optional[str] = None,
    ticket_types: Optional[Any] = None,
    ticket_purchase: Optional[Any] = None,
    show_members: bool = False,
) -> EventResponse:
    from Services.ticket_pricing import public_ticket_rows

    terms = event.terms
    if not terms and policies:
        terms = _format_policies_text(policies)
    stored_gallery = _normalize_gallery_images(_parse_json_field(getattr(event, "gallery_images", None)))
    if gallery_images is None:
        gallery_images = stored_gallery
    if sponsors is None:
        sponsors = _normalize_sponsors(_parse_json_field(event.highlights))
    resolved_tickets = ticket_types if ticket_types is not None else _parse_json_field(event.ticket_types)
    if isinstance(resolved_tickets, str):
        resolved_tickets = _parse_json_field(resolved_tickets)
    if not isinstance(resolved_tickets, list):
        resolved_tickets = []
    resolved_tickets = public_ticket_rows(resolved_tickets, show_members=show_members)
    slug = (getattr(event, "slug", None) or "").strip() or None
    return EventResponse(
        id=str(event.id),
        slug=slug,
        title=event.title,
        description=event.description,
        location=event.location,
        venue=event.venue,
        latitude=event.latitude,
        longitude=event.longitude,
        place_id=getattr(event, "place_id", None),
        state=getattr(event, "state", None),
        district=getattr(event, "district", None),
        distance_km=round(distance_km, 2) if distance_km is not None else None,
        category=event.category,
        image_url=event.image_url,
        home_banner=getattr(event, "home_banner", None),
        card_image=getattr(event, "card_image", None),
        start_date=_as_utc(event.start_date),
        end_date=_as_utc(event.end_date),
        price=event.price,
        capacity=event.capacity,
        event_format=event.event_format,
        duration=event.duration,
        age_limit=event.age_limit,
        language=event.language,
        performers=_parse_json_field(event.performers),
        highlights=sponsors or [],
        gallery_images=gallery_images or [],
        sponsors=sponsors or [],
        ad_items=ad_items or [],
        ticket_types=resolved_tickets,
        terms=terms,
        policies=policies or None,
        agenda=agenda or [],
        performers_title=(str(performers_title).strip() if performers_title else None),
        ticket_purchase=ticket_purchase or {"mode": "single", "per_person_limit": 1},
        is_published=event.is_published,
        is_cancelled=event.is_cancelled,
        is_private=bool(getattr(event, "is_private", False)),
        customer_id=getattr(event, "customer_id", None) or "CUST-SYSTEM",
        created_at=_as_utc(event.created_at) or datetime.now(timezone.utc),
    )


@router.get("/search", response_model=List[EventResponse])
def search_events_endpoint(
    q: Optional[str] = Query(default=""),
    limit: int = Query(default=15, ge=1, le=50),
    db: Session = Depends(get_db),
):
    """
    Real-time search events by title, category, venue, location, host, artists, or month.
    """
    if not q or not q.strip():
        return []
    events = search_events(db, query_str=q, limit=limit)
    try:
        from Utils.event_slug import backfill_event_slugs

        backfill_event_slugs(db, events)
    except Exception:
        db.rollback()
    return [_event_to_response(e) for e in events]


@router.get("/nearby", response_model=List[EventResponse])
def get_nearby_events(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
    radius_km: float = Query(20.0, ge=1, le=500),
    skip: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    category: Optional[str] = None,
    db: Session = Depends(get_db),
):
    """List published events within radius_km of the given coordinates (Haversine)."""
    pairs = list_nearby_events(
        db, lat=lat, lon=lon, radius_km=radius_km, skip=skip, limit=limit, category=category
    )
    try:
        from Utils.event_slug import backfill_event_slugs

        backfill_event_slugs(db, [event for event, _ in pairs])
    except Exception:
        db.rollback()
    return [_event_to_response(event, dist) for event, dist in pairs]


@router.get("/public", response_model=List[EventResponse])
def get_public_events(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    category: Optional[str] = None,
    event_format: Optional[str] = None,
    min_price: Optional[float] = None,
    max_price: Optional[float] = None,
    date_filter: Optional[str] = None,
    location: Optional[str] = None,
    background_tasks: BackgroundTasks = None,
    db: Session = Depends(get_db),
):
    """Alias for published-only public event listing."""
    return get_events(
        skip=skip,
        limit=limit,
        category=category,
        event_format=event_format,
        min_price=min_price,
        max_price=max_price,
        date_filter=date_filter,
        location=location,
        background_tasks=background_tasks,
        db=db,
    )


def _members_access(db: Session, event_id, access: Optional[str]) -> bool:
    """True when ?access= matches the host's members link key, or the event itself is private."""
    from Models.event_management import EventManagement
    from Services.ticket_pricing import members_access_granted
    for cand in _design_lookup_candidates(event_id):
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == cand).first()
        except Exception:
            db.rollback()
            host = None
        if host:
            return members_access_granted(host, access)
    return False


@router.get("/public/{event_id}", response_model=EventResponse)
def get_public_event(event_id: str, access: Optional[str] = Query(default=None, max_length=64), db: Session = Depends(get_db)):
    """Get a single published event by UUID or title slug. ?access= unlocks members-only tickets."""
    event = get_public_event_by_id_or_slug(db, event_id)
    if not event:
        print(f"[EVENT DETAILS] unavailable event_id={event_id}", flush=True)
        raise HTTPException(status_code=404, detail="This event is currently unavailable.")
    try:
        from Utils.event_slug import ensure_event_slug

        if not getattr(event, "slug", None):
            ensure_event_slug(db, event)
            db.commit()
    except Exception:
        db.rollback()
    print(f"[EVENT DETAILS] event_id={event.id} slug={getattr(event, 'slug', None)!r} title={event.title!r} published={event.is_published}", flush=True)

    def _host_call(fn, default):
        try:
            nested = db.begin_nested()
            try:
                value = fn()
                nested.commit()
                return value
            except Exception:
                nested.rollback()
                return default
        except Exception:
            return default

    policies = _host_call(lambda: _host_policies_for_event(db, event.id), None)
    design = _host_call(lambda: _host_design_for_event(db, event.id), (None, None, None, None))
    gallery_images, sponsors, performers_title, ad_items = design
    gallery_images = _prefer_design_list(
        gallery_images,
        _parse_json_field(getattr(event, "gallery_images", None)),
        _normalize_gallery_images,
    )
    sponsors = _prefer_design_list(
        sponsors,
        _parse_json_field(event.highlights),
        _normalize_sponsors,
    )
    ad_items = ad_items if isinstance(ad_items, list) else []
    print(f"[EVENT DETAILS] gallery={len(gallery_images or [])} sponsors={len(sponsors or [])} ads={len(ad_items or [])}", flush=True)
    if policies:
        formatted = _format_policies_text(policies)
        if formatted and event.terms != formatted:
            event.terms = formatted
            try:
                db.commit()
            except Exception:
                db.rollback()
    host_tickets = _host_call(lambda: _host_tickets_for_event(db, event.id), None)
    agenda = _host_call(lambda: _host_agenda_for_event(db, event.id), [])
    ticket_purchase = _host_call(lambda: _host_ticket_purchase_for_event(db, event.id), None)
    # Prefer live host Manage tickets so offer-window Save is visible without republish.
    return _event_to_response(
        event,
        policies=policies,
        gallery_images=gallery_images,
        sponsors=sponsors,
        ad_items=ad_items,
        agenda=agenda,
        performers_title=performers_title,
        ticket_types=host_tickets,
        ticket_purchase=ticket_purchase,
        show_members=_host_call(lambda: _members_access(db, event.id, access), False),
    )


@router.get("/", response_model=List[EventResponse])
def get_events(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    category: Optional[str] = None,
    event_format: Optional[str] = None,
    min_price: Optional[float] = None,
    max_price: Optional[float] = None,
    date_filter: Optional[str] = None,
    location: Optional[str] = None,
    background_tasks: BackgroundTasks = None,
    db: Session = Depends(get_db),
):
    """List all published events with optional category, format, price, date, and location filters."""
    events = list_events(
        db,
        skip=skip,
        limit=limit,
        category=category,
        event_format=event_format,
        min_price=min_price,
        max_price=max_price,
        date_filter=date_filter,
        location=location,
    )
    try:
        from Utils.event_slug import backfill_event_slugs

        backfill_event_slugs(db, events)
    except Exception:
        db.rollback()
    try:
        print(
            f"[PUBLIC EVENTS] returned={len(events)} category={category!r} "
            f"titles={[e.title for e in events[:5]]}",
            flush=True,
        )
    except Exception:
        pass
    if background_tasks is not None:
        from Services.event_region import fill_missing_regions, needs_region

        pending = [e.id for e in events if needs_region(e)]
        if pending:
            background_tasks.add_task(fill_missing_regions, pending)
    return [_event_to_response(e) for e in events]


@router.get("/{event_id}", response_model=EventResponse)
def get_event(event_id: str, access: Optional[str] = Query(default=None, max_length=64), db: Session = Depends(get_db)):
    """Get a single published event by UUID or title slug (public catalog)."""
    event = get_public_event_by_id_or_slug(db, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="This event is currently unavailable.")
    policies = _host_policies_for_event(db, event.id)
    gallery_images, sponsors, performers_title, ad_items = _host_design_for_event(db, event.id)
    gallery_images = _prefer_design_list(
        gallery_images,
        _parse_json_field(getattr(event, "gallery_images", None)),
        _normalize_gallery_images,
    )
    sponsors = _prefer_design_list(
        sponsors,
        _parse_json_field(event.highlights),
        _normalize_sponsors,
    )
    return _event_to_response(
        event,
        policies=policies,
        gallery_images=gallery_images,
        sponsors=sponsors,
        ad_items=ad_items if isinstance(ad_items, list) else [],
        agenda=_host_agenda_for_event(db, event.id),
        performers_title=performers_title,
        ticket_types=_host_tickets_for_event(db, event.id),
        ticket_purchase=_host_ticket_purchase_for_event(db, event.id),
        show_members=_members_access(db, event.id, access),
    )


@router.post("/", response_model=EventResponse, status_code=status.HTTP_201_CREATED)
def create_new_event(
    payload: EventCreateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create a new event. Requires authentication. is_published=True blocked unless organizer is VERIFIED."""
    if payload.is_published and ORGANIZER_VERIFICATION_REQUIRED:
        org_acc = db.query(OrganizerAccount).filter(
            (OrganizerAccount.customer_id == current_user.customer_id) |
            (OrganizerAccount.email == current_user.email.lower())
        ).first()
        if not org_acc or not is_organizer_verified(org_acc.status):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Please complete organizer verification before publishing an event."
            )
    parse_venue_coords(payload.latitude, payload.longitude)
    if payload.place_id is not None:
        payload.place_id = sanitize_place_id(payload.place_id)
    event = create_event(
        db, payload,
        customer_id=current_user.customer_id,
        organizer_id=getattr(current_user, "id", None),
    )
    if getattr(event, "is_published", False):
        try:
            from Services.notifications import ensure_published_event_announcement
            ensure_published_event_announcement(
                db,
                event_id=event.id,
                title=event.title,
                venue=event.venue,
                address=None,
                location=event.location,
                publisher_customer_id=current_user.customer_id,
                event=event,
            )
        except Exception:
            pass
    return _event_to_response(event)


@router.put("/{event_id}", response_model=EventResponse)
def update_existing_event(
    event_id: UUID,
    payload: EventUpdateRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Update an event. Only the organizer can update. is_published=True blocked unless VERIFIED."""
    event = get_event_by_id(db, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Event not found.")
    if event.customer_id != current_user.customer_id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Not authorized.")

    transitioning_to_publish = (
        payload.is_published is True
        and (not getattr(event, "is_published", False))
    )
    if transitioning_to_publish and ORGANIZER_VERIFICATION_REQUIRED:
        org_acc = db.query(OrganizerAccount).filter(
            (OrganizerAccount.customer_id == current_user.customer_id) |
            (OrganizerAccount.email == current_user.email.lower())
        ).first()
        if not org_acc or not is_organizer_verified(org_acc.status):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Please complete organizer verification before publishing an event."
            )
    parse_venue_coords(payload.latitude, payload.longitude)
    if payload.place_id is not None:
        payload.place_id = sanitize_place_id(payload.place_id)
    updated = update_event(db, event, payload)
    if transitioning_to_publish:
        try:
            from Services.notifications import ensure_published_event_announcement
            ensure_published_event_announcement(
                db,
                event_id=updated.id,
                title=updated.title,
                venue=updated.venue,
                address=None,
                location=updated.location,
                publisher_customer_id=current_user.customer_id,
                event=updated,
            )
        except Exception:
            pass
    return _event_to_response(updated)


@router.delete("/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_existing_event(
    event_id: UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Delete an event. Only the organizer or admin can delete."""
    event = get_event_by_id(db, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Event not found.")
    if event.customer_id != current_user.customer_id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Not authorized.")
    if not current_user.is_admin:
        from Services.event_cancellation import is_cancellation_approved

        if not is_cancellation_approved(db, event_id):
            raise HTTPException(
                status_code=403,
                detail="An admin must approve the cancellation first. Raise an Event cancellation request in Help & Support.",
            )
    delete_event(db, event)
