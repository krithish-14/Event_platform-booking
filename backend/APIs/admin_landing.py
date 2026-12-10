"""
Action 360 landing CMS.

Public GET hydrates the conference + register pages.
Admin GET/PUT/publish/image run only for signed-in admins.
"""

from __future__ import annotations

import copy
import json
import logging
import re
import secrets
from datetime import date, datetime
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from Authentication.dependencies import get_current_admin, get_current_user_optional
from APIs.admin_access import (
    A360_LANDING_SLUG,
    A360_STUDIO_FORBIDDEN,
    LANDING_OWNER_FORBIDDEN,
    can_use_website_studio,
    is_website_site_slug,
    owns_website_studio,
    super_admin_email,
)
from Models.admin_landing_page import AdminLandingPage
from Models.base import get_db
from Models.user import User
from Services.file_storage import store_bytes, store_public_image
from Services.rate_limit import limit_admin, limit_payment
from Utils.categories import (
    ASSET_FILE_LIMITS,
    INVALID_IMAGE_SIZE_MESSAGE,
    INVALID_IMAGE_TYPE_MESSAGE,
    MAX_IMAGE_BYTES,
    is_allowed_image_bytes,
    is_allowed_image_filename,
)
from Utils.action360_registration import club_display_value as a360_club_display
from Utils.action360_registration import field_answers as a360_field_answers
from Utils.datetimes import utc_now

logger = logging.getLogger(__name__)

A360_TICKET_MAIN = "Main Conference"
A360_TICKET_YOUTH = "Youth Conference"
A360_TICKET_PRE = "Pre-conference"
A360_SOURCE = "web"
A360_SESSIONS = (
    {
        "session_name": "Youth Conference",
        "session_description": "6th March 2027, 9:00 AM to 5:00 PM",
        "session_date": date(2027, 3, 6),
        "start_time": "09:00",
        "end_time": "17:00",
        "eligible_ticket_types": [
            A360_TICKET_YOUTH,
            "Youth conference",
            "Youth Conference",
            "Youth conference — 6th March 2027",
            "Youth Conference — 6th March 2027",
        ],
    },
    {
        "session_name": "Pre-conference",
        "session_description": "6th March 2027, 6:00 PM to 10:30 PM",
        "session_date": date(2027, 3, 6),
        "start_time": "18:00",
        "end_time": "22:30",
        "eligible_ticket_types": [
            A360_TICKET_PRE,
            "Pre conference",
            "Pre-conference",
            "Pre-Conference",
            "Pre conference — 6th March 2027",
            "Pre-conference — 6th March 2027",
        ],
    },
    {
        "session_name": "Main Conference",
        "session_description": "7th March 2027, 8:30 AM to 8:30 PM",
        "session_date": date(2027, 3, 7),
        "start_time": "08:30",
        "end_time": "20:30",
        "eligible_ticket_types": [A360_TICKET_MAIN, "Conference", "Main conference"],
    },
)
MAX_STR = 4000
MAX_LIST = 80
MAX_MEMBERS = 400
MAX_HEADER_LOGOS = 8
MAX_ABOUT_SLIDES = 12
MAX_VENUE_SLIDES = 8

DEFAULT_CONTENT: Dict[str, Any] = {
    "page_title": "Action 360 Conference | ITC Grand Chola",
    "header": {
        "cta_label": "Register Now",
        "logos": [
            {
                "src": "images/action-360/header/logo-rotary-district-3234-clear.png",
                "alt": "Rotary District 3234",
            },
            {
                "src": "images/action-360/header/logo-dsj-tribe-clear.png",
                "alt": "DSJ Tribe 2026-2027",
            },
            {
                "src": "images/action-360/header/logo-create-lasting-impact-clear.png",
                "alt": "Create Lasting Impact",
            },
        ],
    },
    "hero": {
        "eyebrow": "Rotary",
        "lead": "Celebrate Leadership & Service",
        "cta_label": "Register Now",
        "logo_url": "images/action-360/logo-action-360-clear.png",
        "logo_alt": "Action 360°",
        "banner_mode": "image",
        "banner_url": "images/action-360/hero/banner.jpg",
        "bg_color": "#c8ecff",
    },
    "about": {
        "slides": [
            {
                "title": "Action 360 Conference",
                "meta": "Rotary District 3234",
                "desc": "New Perspective, New Connection, New Experience\n\nA dynamic gathering of Rotary members, business leaders, and professionals, bringing together inspiring voices, fresh ideas, and opportunities to make a meaningful impact.\n\nRegistration Fee: ₹4,237 + GST 18% (₹762). Total: ₹4,999",
                "label": "Action 360 Conference",
                "src": "images/action-360/about/slide-1.jpg",
                "alt": "Action 360 Conference main stage and panel",
                "cta": "Register Now",
                "cta_href": "action-360-register.html",
            },
            {
                "title": "Conference Venue",
                "meta": "ITC Grand Chola, Chennai",
                "desc": "",
                "label": "Conference Venue",
                "src": "images/action-360/about/slide-2.jpg",
                "alt": "ITC Grand Chola, Chennai",
                "cta": "Register Now",
                "cta_href": "action-360-register.html",
                "maps_url": "https://share.google/yMz8ewoubVtIit0Ml",
            },
            {
                "title": "Morning Session",
                "meta": "Inspiring Minds. Exploring New Ideas.",
                "desc": "- Invocation & Dance\n- Spiritual Leader – Faith and Religion in Today’s World\n- Live Music by a Leading Artist\n- Business Tycoon – Inspiration & Ambition",
                "label": "Morning Session",
                "src": "images/action-360/about/slide-3.jpg",
                "alt": "Morning session programme",
                "cta": "Register Now",
                "cta_href": "action-360-register.html",
            },
            {
                "title": "Afternoon & Evening Sessions",
                "meta": "Powerful Stories. Memorable Moments.",
                "desc": "Afternoon Session:\n- A National Hero – Stories of Impact\n- Entertainment & Special Performances\n- Influencer Session – Ideas, Impact & Inspiration\nEvening Session:\n- Entertainment & Celebration",
                "label": "Afternoon & Evening Sessions",
                "src": "images/action-360/about/slide-4.jpg",
                "alt": "Afternoon and evening programme",
                "cta": "Register Now",
                "cta_href": "action-360-register.html",
            },
        ]
    },
    "venue": {
        "eyebrow": "The Venue",
        "maps_url": "https://maps.app.goo.gl/3VsAEMbGWnXndu5C8",
        "slides": [
            {
                "src": "images/venue/venue-1.png",
                "alt": "ITC Grand Chola, Chennai",
                "title": "ITC Grand Chola",
                "lead": "Action 360 Conference is hosted at ITC Grand Chola — a landmark setting for sessions, fellowship, and evenings together.",
            },
            {
                "src": "images/venue/venue-2.png",
                "alt": "Hotel arrival drive and entrance",
                "title": "Arrival Drive",
                "lead": "First impressions at the porte-cochère — warm light, open welcome, and Rotary hospitality.",
            },
            {
                "src": "images/venue/venue-3.png",
                "alt": "Courtyard pools at dusk",
                "title": "Courtyard & Pools",
                "lead": "Evening gatherings by the illuminated pools — space to connect between sessions.",
            },
            {
                "src": "images/venue/venue-4.png",
                "alt": "Grand lobby staircase",
                "title": "Grand Lobby",
                "lead": "The sculptural staircase welcome — a landmark interior for arrivals and fellowship.",
            },
        ],
    },
    "registration": {
        "eyebrow": "Registration",
        "section_title": "Event Registration Details",
        "date_line": "7th · March · 2027",
        "ticket_title": "Action 360 Rotary International District 3234",
        "points": [
            "Main Conference — 7th March 2027",
            "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
            "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)",
        ],
        "category": "Delegate",
        "price_label": "Main conference Price",
        "register_cta": "Register Now",
        "price_note": "Youth conference and Pre-conference can be added for each attendee during registration.",
        "conference_price": 4999,
        "youth_price": 1999,
        "pre_price": 1499,
        "youth_label": "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
        "pre_label": "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)",
        "ticket_date": "7th March 2027",
        "register_brand": "Action 360 Conference",
        "register_meta": "ITC Grand Chola · 7th March, 2027",
        "register_chip": "ITC Grand Chola",
        "help_phone": "9150904455",
        "positions": ["Rotarian", "ANN", "Annette", "Rotaractor", "Guest"],
        "categories": [
            {"id": "rotarian", "label": "Rotarian", "club_mode": "dropdown"},
            {"id": "ann", "label": "ANN", "club_mode": "none"},
            {"id": "annette", "label": "Annette", "club_mode": "text"},
            {"id": "rotaractor", "label": "Rotaractor", "club_mode": "text"},
            {"id": "guest", "label": "Guest", "club_mode": "none"},
        ],
        "food_options": [
            {"id": "veg", "label": "Vegetarian"},
            {"id": "nonveg", "label": "Non-vegetarian"},
        ],
        "addons": [
            {
                "id": "youth",
                "label": "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
                "price": 1999,
                "ticket_type": "youth",
            },
            {
                "id": "pre",
                "label": "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)",
                "price": 1499,
                "ticket_type": "pre",
            },
        ],
        "clubs": [
            {
                "name": "Rotary Club of Panaji",
                "members": ["Anita Desai", "Rahul Mehta", "Priya Fernandes", "Joseph D'Souza"],
            },
            {
                "name": "Rotary Club of Margao",
                "members": ["Sunil Naik", "Maria D'Souza", "Kavita Rao"],
            },
            {
                "name": "Rotary Club of Vasco",
                "members": ["Arjun Kamat", "Neha Patil", "Vikram Shah"],
            },
            {
                "name": "Rotary Club of Mapusa",
                "members": ["Leena Pereira", "Rohan Kulkarni", "Sneha Dias"],
            },
        ],
    },
    "schedule": {
        "title": "Schedule",
        "body": "Content coming soon.",
    },
    "gallery": {
        "title": "Gallery",
        "body": "Content coming soon.",
        "images": [],
    },
    "footer": {
        "title": "Rotary Office Address",
        "copy": "621, Sire Mansion, 2nd Floor,\nModel School Road, Thousand Lights,\nChennai - 600006, India",
        "phone": "9150904455",
        "email": "contact@jodevents.com",
        "giant": "ACTION 360",
    },
}

GENERIC_WEBSITE_CONTENT: Dict[str, Any] = {
    "page_title": "Your event",
    "header": {
        "cta_label": "Register Now",
        "logos": [
            {"src": "", "alt": "Logo 1"},
            {"src": "", "alt": "Logo 2"},
            {"src": "", "alt": "Logo 3"},
        ],
    },
    "hero": {
        "eyebrow": "Your organisation",
        "lead": "Your event title",
        "cta_label": "Register Now",
        "logo_url": "",
        "logo_alt": "Event logo",
        "banner_mode": "color",
        "banner_url": "",
        "bg_color": "#0f172a",
    },
    "about": {
        "slides": [
            {
                "title": "About the event",
                "meta": "",
                "desc": "Add your event description here.",
                "label": "About",
                "src": "",
                "alt": "",
                "cta": "Register Now",
                "cta_href": "",
            },
            {
                "title": "Venue",
                "meta": "",
                "desc": "Add venue details here.",
                "label": "Venue",
                "src": "",
                "alt": "",
                "cta": "Register Now",
                "cta_href": "",
            },
            {
                "title": "Programme",
                "meta": "",
                "desc": "Add programme details here.",
                "label": "Programme",
                "src": "",
                "alt": "",
                "cta": "Register Now",
                "cta_href": "",
            },
            {
                "title": "More details",
                "meta": "",
                "desc": "Add extra details here.",
                "label": "Details",
                "src": "",
                "alt": "",
                "cta": "Register Now",
                "cta_href": "",
            },
        ]
    },
    "venue": {
        "eyebrow": "The Venue",
        "maps_url": "",
        "slides": [
            {"src": "", "alt": "", "title": "Venue", "lead": "Add venue details."},
            {"src": "", "alt": "", "title": "", "lead": ""},
            {"src": "", "alt": "", "title": "", "lead": ""},
            {"src": "", "alt": "", "title": "", "lead": ""},
        ],
    },
    "registration": {
        "eyebrow": "Registration",
        "section_title": "Event Registration Details",
        "date_line": "",
        "ticket_title": "Your event",
        "points": ["Add what the ticket includes."],
        "category": "Delegate",
        "price_label": "Ticket price",
        "register_cta": "Register Now",
        "price_note": "",
        "conference_price": 0,
        "youth_price": 0,
        "pre_price": 0,
        "youth_label": "Add-on 1",
        "pre_label": "Add-on 2",
        "ticket_date": "",
        "register_brand": "Your event",
        "register_meta": "",
        "register_chip": "",
        "help_phone": "",
        "positions": [],
        "categories": [],
        "food_options": [],
        "addons": [],
        "clubs": [],
    },
    "schedule": {"title": "Schedule", "body": "Content coming soon."},
    "gallery": {"title": "Gallery", "body": "Content coming soon.", "images": []},
    "footer": {"title": "Contact", "copy": "", "phone": "", "email": "", "giant": ""},
}

public_router = APIRouter(tags=["Landing"])
admin_router = APIRouter(
    prefix="/api/admin/landing",
    tags=["Admin Landing"],
    dependencies=[Depends(limit_admin), Depends(get_current_admin)],
)


class LandingPutBody(BaseModel):
    content: Dict[str, Any] = Field(default_factory=dict)
    publish: bool = False


def _is_allowed_landing_slug(slug: str) -> bool:
    if slug == A360_LANDING_SLUG:
        return True
    return is_website_site_slug(slug)


def _require_slug(slug: str) -> str:
    clean = (slug or "").strip().lower()
    if not _is_allowed_landing_slug(clean):
        raise HTTPException(status_code=404, detail="Unknown landing page.")
    return clean


def _public_page_urls(slug: str, public_slug: Optional[str] = None) -> tuple[str, str]:
    if slug == A360_LANDING_SLUG:
        return "/action-360-conference.html", "/action-360-register.html"
    path = str(public_slug or slug or "").strip().strip("/")
    if not path:
        path = slug
    return f"/{path}", f"/{path}/register"


def _landing_notes(row: Optional[AdminLandingPage]) -> Dict[str, Any]:
    if row is None:
        return {}
    raw = getattr(row, "notes", None)
    if isinstance(raw, dict):
        return dict(raw)
    text = str(raw or "").strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _set_landing_notes(row: AdminLandingPage, patch: Dict[str, Any]) -> None:
    notes = _landing_notes(row)
    notes.update({k: v for k, v in (patch or {}).items() if v is not None})
    row.notes = json.dumps(notes)


def _site_event_title(content: Optional[Dict[str, Any]]) -> str:
    blob = content if isinstance(content, dict) else {}
    reg = blob.get("registration") if isinstance(blob.get("registration"), dict) else {}
    hero = blob.get("hero") if isinstance(blob.get("hero"), dict) else {}
    generic = {
        "",
        "your event",
        "your event title",
        "website",
        "event",
        "untitled event",
    }
    for cand in (
        reg.get("ticket_title"),
        reg.get("register_brand"),
        hero.get("lead"),
        blob.get("page_title"),
    ):
        text = str(cand or "").strip()
        if not text:
            continue
        text = text.split("|")[0].strip()
        if text.lower() in generic:
            continue
        return text[:300]
    return "Website event"


def _sync_site_public_event(
    db: Session,
    *,
    slug: str,
    content: Dict[str, Any],
    admin: User,
    row: AdminLandingPage,
) -> Optional[str]:
    """Publish/update a live Event for a website-studio site and return its public title slug."""
    if slug == A360_LANDING_SLUG or not is_website_site_slug(slug):
        return None
    from Models.event import Event
    from APIs.admin import _lookup_event
    from Utils.event_slug import ensure_event_slug, slugify_event_title

    title = _site_event_title(content)
    notes = _landing_notes(row)
    event = _lookup_event(db, notes.get("event_id")) if notes.get("event_id") else None
    if event is None:
        # Prefer an existing event that already owns this title slug for this host.
        desired = slugify_event_title(title)
        owner_cid = str(getattr(admin, "customer_id", "") or "").strip()
        if desired:
            try:
                candidate = (
                    db.query(Event)
                    .filter(func.lower(Event.slug) == desired.lower())
                    .first()
                )
                if candidate is not None:
                    cand_owner = str(getattr(candidate, "customer_id", "") or "").strip()
                    if not owner_cid or not cand_owner or cand_owner == owner_cid:
                        event = candidate
            except Exception:
                event = None
    reg = content.get("registration") if isinstance(content.get("registration"), dict) else {}
    hero = content.get("hero") if isinstance(content.get("hero"), dict) else {}
    about = content.get("about") if isinstance(content.get("about"), dict) else {}
    slides = about.get("slides") if isinstance(about.get("slides"), list) else []
    desc = ""
    if slides:
        first = slides[0] if isinstance(slides[0], dict) else {}
        desc = str(first.get("desc") or first.get("title") or "").strip()
    image = str(hero.get("banner_url") or hero.get("logo_url") or "").strip() or None
    price = float(reg.get("conference_price") or 0)
    venue = ""
    venue_block = content.get("venue") if isinstance(content.get("venue"), dict) else {}
    venue_slides = venue_block.get("slides") if isinstance(venue_block.get("slides"), list) else []
    if venue_slides and isinstance(venue_slides[0], dict):
        venue = str(venue_slides[0].get("title") or venue_slides[0].get("lead") or "").strip()
    if event is None:
        event = Event(
            title=title,
            description=desc or title,
            location=venue or None,
            venue=venue or None,
            category="Conferences",
            image_url=image,
            home_banner=image,
            start_date=utc_now(),
            price=price,
            is_published=True,
            is_cancelled=False,
            is_private=False,
            customer_id=getattr(admin, "customer_id", None),
            host_id=getattr(admin, "customer_id", None) or getattr(admin, "host_id", None),
        )
        db.add(event)
        db.flush()
    else:
        event.title = title
        if desc:
            event.description = desc
        if venue:
            event.location = venue
            event.venue = venue
        if image:
            event.image_url = image
            event.home_banner = image
        event.price = price
        event.is_published = True
        event.is_cancelled = False
        event.is_private = False
        if getattr(admin, "customer_id", None) and not event.customer_id:
            event.customer_id = admin.customer_id
    public_slug = ensure_event_slug(db, event)
    row.title = title
    _set_landing_notes(
        row,
        {
            "event_id": str(getattr(event, "id", "") or ""),
            "public_slug": public_slug,
            "site_slug": slug,
        },
    )
    try:
        db.flush()
    except Exception:
        logger.exception("Could not sync public event for landing %s", slug)
    return public_slug


def _clean_hex_color(value: Any, default: str = "#0A1E49") -> str:
    text = str(value or "").strip()
    if re.fullmatch(r"#?[0-9A-Fa-f]{6}", text):
        return text if text.startswith("#") else "#" + text
    return default


def _clean_str(value: Any, limit: int = MAX_STR) -> str:
    text = str(value if value is not None else "").replace("\x00", "").strip()
    lowered = text.lower()
    if "javascript:" in lowered or "<script" in lowered:
        return ""
    return text[:limit]


def _clean_maps_url(value: Any) -> str:
    text = _clean_str(value, 800)
    if not text:
        return ""
    lowered = text.lower()
    if lowered.startswith(("javascript:", "data:", "vbscript:", "file:")):
        return ""
    parsed = urlparse(text)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in {"https", "http"}:
        return ""
    allowed = {
        "maps.app.goo.gl",
        "goo.gl",
        "maps.google.com",
        "www.google.com",
        "google.com",
        "share.google",
    }
    if host in allowed or host.endswith(".google.com") or host.endswith(".goo.gl") or host.endswith(".share.google"):
        return text
    return ""


def _is_allowed_media_host(host: str) -> bool:
    host = (host or "").lower()
    if not host:
        return False
    if host == "jodevents.com" or host.endswith(".jodevents.com"):
        return True
    if host.endswith(".r2.dev") or host.endswith(".r2.cloudflarestorage.com"):
        return True
    if host.endswith(".imagedelivery.net"):
        return True
    return False


def _clean_url(value: Any) -> str:
    text = _clean_str(value, 800)
    if not text:
        return ""
    lowered = text.lower()
    if lowered.startswith(("javascript:", "data:", "vbscript:", "file:")):
        return ""
    if text.startswith("images/") or text.startswith("/images/"):
        return text.lstrip("/")
    if text.startswith("/api/media/") or text.startswith("api/media/"):
        return text if text.startswith("/") else "/" + text
    if text.startswith("https://") or text.startswith("http://"):
        parsed = urlparse(text)
        host = (parsed.hostname or "").lower()
        if _is_allowed_media_host(host):
            return text
        if parsed.path.startswith("/api/media/") or parsed.path.startswith("/images/"):
            return text
        return ""
    if text.startswith("/") and not text.startswith("//"):
        return text[:800]
    return ""


def _clean_int(value: Any, default: int = 0) -> int:
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return default
    return max(0, min(number, 10_000_000))


def _slug_id(value: Any, fallback: str = "item") -> str:
    text = re.sub(r"[^a-z0-9]+", "-", str(value or "").strip().lower()).strip("-")
    return (text or fallback)[:40]


def _sanitize_registration_flexible(base_reg: Dict[str, Any], registration: Dict[str, Any]) -> None:
    """Categories, food options, and add-on tickets (admin hosting reverse-engineering)."""
    defaults = DEFAULT_CONTENT.get("registration") or {}
    cats_in = registration.get("categories") if isinstance(registration.get("categories"), list) else None
    if cats_in is not None:
        cats: List[Dict[str, str]] = []
        for item in cats_in[:20]:
            row = item if isinstance(item, dict) else {"label": item}
            label = _clean_str(row.get("label"), 80)
            if not label:
                continue
            club_mode = _clean_str(row.get("club_mode"), 20).lower() or "text"
            if club_mode not in {"dropdown", "text", "none"}:
                club_mode = "text"
            cats.append(
                {
                    "id": _slug_id(row.get("id") or label, "category"),
                    "label": label,
                    "club_mode": club_mode,
                }
            )
        if cats:
            base_reg["categories"] = cats
            base_reg["positions"] = [c["label"] for c in cats]
    elif not isinstance(base_reg.get("categories"), list) or not base_reg.get("categories"):
        base_reg["categories"] = copy.deepcopy(defaults.get("categories") or [])

    food_in = registration.get("food_options") if isinstance(registration.get("food_options"), list) else None
    if food_in is not None:
        foods: List[Dict[str, str]] = []
        for item in food_in[:12]:
            row = item if isinstance(item, dict) else {"label": item}
            label = _clean_str(row.get("label"), 80)
            if not label:
                continue
            foods.append({"id": _slug_id(row.get("id") or label, "food"), "label": label})
        if foods:
            base_reg["food_options"] = foods
    elif not isinstance(base_reg.get("food_options"), list) or not base_reg.get("food_options"):
        base_reg["food_options"] = copy.deepcopy(defaults.get("food_options") or [])

    addons_in = registration.get("addons") if isinstance(registration.get("addons"), list) else None
    if addons_in is not None:
        addons: List[Dict[str, Any]] = []
        for item in addons_in[:12]:
            row = item if isinstance(item, dict) else {}
            label = _clean_str(row.get("label"), 240)
            if not label:
                continue
            ticket_type = _slug_id(row.get("ticket_type") or row.get("id") or label, "addon")
            if ticket_type not in {"youth", "pre"}:
                # Keep checkout keys for known A360 add-ons; allow custom ids otherwise.
                ticket_type = _slug_id(row.get("id") or ticket_type, "addon")
            addons.append(
                {
                    "id": _slug_id(row.get("id") or ticket_type, "addon"),
                    "label": label,
                    "price": _clean_int(row.get("price"), 0),
                    "ticket_type": ticket_type[:40],
                }
            )
        base_reg["addons"] = addons
    elif not isinstance(base_reg.get("addons"), list) or not base_reg.get("addons"):
        # Build from legacy youth/pre fields when missing.
        base_reg["addons"] = [
            {
                "id": "youth",
                "label": _clean_str(base_reg.get("youth_label") or defaults.get("youth_label"), 240),
                "price": _clean_int(base_reg.get("youth_price"), 1999),
                "ticket_type": "youth",
            },
            {
                "id": "pre",
                "label": _clean_str(base_reg.get("pre_label") or defaults.get("pre_label"), 240),
                "price": _clean_int(base_reg.get("pre_price"), 1499),
                "ticket_type": "pre",
            },
        ]

    # Keep Razorpay create-order compatible with youth_price / pre_price.
    for addon in base_reg.get("addons") or []:
        if not isinstance(addon, dict):
            continue
        tid = str(addon.get("ticket_type") or addon.get("id") or "")
        if tid == "youth":
            base_reg["youth_label"] = _clean_str(addon.get("label"), 240) or base_reg.get("youth_label")
            base_reg["youth_price"] = _clean_int(addon.get("price"), base_reg.get("youth_price") or 0)
        elif tid == "pre":
            base_reg["pre_label"] = _clean_str(addon.get("label"), 240) or base_reg.get("pre_label")
            base_reg["pre_price"] = _clean_int(addon.get("price"), base_reg.get("pre_price") or 0)


def _clean_str_list(value: Any, limit: int = MAX_LIST, item_limit: int = 200) -> List[str]:
    if not isinstance(value, list):
        return []
    out: List[str] = []
    for item in value[:limit]:
        cleaned = _clean_str(item, item_limit)
        if cleaned:
            out.append(cleaned)
    return out


def _mentions_goa(value: Any) -> bool:
    return "goa" in str(value or "").lower()


def _mentions_december(value: Any) -> bool:
    return "december" in str(value or "").lower()


def _is_generic_conference_title(value: Any) -> bool:
    return re.fullmatch(r"conference", str(value or "").strip(), re.I) is not None


_REG_FEE_PLAIN_RE = re.compile(r"Registration Fee:\s*₹?\s*4,?999(?:/-)?", re.I)
_REG_FEE_GST_COPY = "Registration Fee: ₹4,237 + GST 18% (₹762). Total: ₹4,999"


def _rewrite_registration_fee_copy(value: Any) -> str:
    return _REG_FEE_PLAIN_RE.sub(_REG_FEE_GST_COPY, str(value or ""))


def _strip_goa_locations(content: Dict[str, Any]) -> Dict[str, Any]:
    """Keep published copy, but never show Goa as the event location."""
    defaults = DEFAULT_CONTENT
    if _mentions_goa(content.get("page_title")):
        content["page_title"] = defaults["page_title"]
    hero = content.get("hero")
    if isinstance(hero, dict):
        brow = str(hero.get("eyebrow") or "").strip()
        if _mentions_goa(brow) or re.search(r"action\s*360", brow, re.I) or not brow:
            hero["eyebrow"] = defaults["hero"]["eyebrow"]
    registration = content.get("registration")
    if isinstance(registration, dict):
        dreg = defaults["registration"]
        if (
            _mentions_goa(registration.get("register_meta"))
            or _mentions_december(registration.get("register_meta"))
            or re.search(r"\b6th\b", str(registration.get("register_meta") or ""), re.I)
        ):
            registration["register_meta"] = dreg["register_meta"]
        registration["register_meta"] = dreg["register_meta"]
        if _mentions_goa(registration.get("register_chip")):
            registration["register_chip"] = dreg["register_chip"]
        if _mentions_december(registration.get("date_line")):
            registration["date_line"] = dreg["date_line"]
        date_line = str(registration.get("date_line") or "")
        if re.search(r"6\s*&\s*7\b", date_line) and "7th" not in date_line:
            registration["date_line"] = dreg["date_line"]
        if _mentions_december(registration.get("ticket_date")):
            registration["ticket_date"] = dreg["ticket_date"]
        if _is_generic_conference_title(registration.get("ticket_title")) or str(
            registration.get("ticket_title") or ""
        ).strip() in {"Main Conference", "Conference"}:
            registration["ticket_title"] = dreg["ticket_title"]
        # Do not force prices/labels — admin hosting edits must stick after publish.
        if not str(registration.get("price_note") or "").strip():
            registration["price_note"] = dreg["price_note"]
        if not isinstance(registration.get("points"), list) or not registration.get("points"):
            registration["points"] = list(dreg["points"])
    about = content.get("about")
    if isinstance(about, dict):
        slides = about.get("slides")
        if isinstance(slides, list) and _is_legacy_about(slides):
            about["slides"] = copy.deepcopy(DEFAULT_CONTENT["about"]["slides"])
        slides = about.get("slides")
        if isinstance(slides, list):
            for slide in slides:
                if isinstance(slide, dict) and slide.get("desc"):
                    slide["desc"] = _rewrite_registration_fee_copy(slide["desc"])
    footer = content.get("footer")
    if isinstance(footer, dict):
        copy = str(footer.get("copy") or "")
        title = str(footer.get("title") or "")
        if title.strip() in {
            "",
            "Leadership & Service",
            "Action 360 Conference",
            "Rotary District 3234",
        }:
            footer["title"] = defaults["footer"]["title"]
        if (
            not copy.strip()
            or _mentions_goa(copy)
            or "hosted with JOD Events" in copy
            or "ITC Grand Chola" in copy
            or "6 & 7" in copy
            or "R.A. Puram" in copy
            or "Old No. 23" in copy
            or "1st Cross Road" in copy
        ):
            footer["copy"] = defaults["footer"]["copy"]
    venue = content.get("venue")
    if isinstance(venue, dict):
        maps_url = _clean_maps_url(venue.get("maps_url"))
        venue["maps_url"] = maps_url or defaults["venue"].get("maps_url") or ""
        slides = venue.get("slides")
        if isinstance(slides, list) and slides and isinstance(slides[0], dict):
            first = slides[0]
            fallback = defaults["venue"]["slides"][0]
            title = str(first.get("title") or "")
            lead = str(first.get("lead") or "")
            stale_titles = {"", "Hotel Exterior", "ITC Hotel"}
            if _mentions_goa(title) or title.strip() in stale_titles or (
                "ITC Hotel" in title and "Grand Chola" not in title
            ) or "Luxury Collection" in title:
                first["title"] = fallback["title"]
            if (
                _mentions_goa(lead)
                or lead.startswith("A grand dusk")
                or ("ITC Hotel" in lead and "Grand Chola" not in lead)
                or "Luxury Collection" in lead
            ):
                first["lead"] = fallback["lead"]
            if _mentions_goa(first.get("alt")) or (
                "ITC Hotel" in str(first.get("alt") or "") and "Grand Chola" not in str(first.get("alt") or "")
            ):
                first["alt"] = fallback["alt"]
    return content


def _is_legacy_about(slides: Any) -> bool:
    if not isinstance(slides, list):
        return True
    if not slides:
        return False
    first = slides[0] if isinstance(slides[0], dict) else {}
    meta = str(first.get("meta") or "")
    desc = str(first.get("desc") or "")
    if "February" in meta:
        return True
    if meta.strip() in {"6 & 7 March 2027", "6 and 7 March 2027"}:
        return True
    if "two-day Rotary" in desc:
        return True
    titles = [str((row or {}).get("title") or "") for row in slides if isinstance(row, dict)]
    if "Leadership Learning" in titles or "A Goa Experience" in titles:
        return True
    if "Youth Conference" in titles or "Pre-Conference Evening" in titles or "Conference Programme Schedule" in titles:
        return True
    return False


def _defaults_for_slug(slug: str) -> Dict[str, Any]:
    if slug == A360_LANDING_SLUG:
        return copy.deepcopy(DEFAULT_CONTENT)
    return copy.deepcopy(GENERIC_WEBSITE_CONTENT)


def _is_action360_seed(content: Any) -> bool:
    try:
        blob = json.dumps(content or "").lower()
    except TypeError:
        return False
    return "images/action-360" in blob or "action 360" in blob


def _has_custom_media(content: Any) -> bool:
    """True when the payload has uploaded media, not the Action 360 bundled files."""
    try:
        blob = json.dumps(content or "").lower()
    except TypeError:
        return False
    if "/api/media/" in blob or "images/uploads/" in blob:
        return True
    if "assets.jodevents.com" in blob or ".r2.dev/" in blob:
        return True
    return False


def _site_media_url(value: Any) -> str:
    url = _clean_url(value)
    if "action-360" in url.lower():
        return ""
    return url


def _sanitize_landing(raw: Any, slug: str) -> Dict[str, Any]:
    if slug == A360_LANDING_SLUG:
        return _sanitize_content(raw)
    return _sanitize_site_content(raw)


def _sanitize_site_content(raw: Any) -> Dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    # Keep the editor's own copy. Only drop Action 360 bundled image URLs,
    # never replace the whole payload — that was wiping uploaded logos on Publish.
    if _is_action360_seed(src) and not _has_custom_media(src):
        src = {}
    base = copy.deepcopy(GENERIC_WEBSITE_CONTENT)

    header = src.get("header") if isinstance(src.get("header"), dict) else {}
    logos_in = header.get("logos") if isinstance(header.get("logos"), list) else None
    if logos_in is not None:
        logos = []
        for item in logos_in[:MAX_HEADER_LOGOS]:
            row = item if isinstance(item, dict) else {}
            logos.append(
                {
                    "src": _site_media_url(row.get("src")),
                    "alt": _clean_str(row.get("alt"), 120),
                }
            )
        base["header"]["logos"] = logos[:MAX_HEADER_LOGOS]
    if header.get("cta_label") is not None:
        base["header"]["cta_label"] = _clean_str(header.get("cta_label"), 40) or "Register Now"

    hero = src.get("hero") if isinstance(src.get("hero"), dict) else {}
    for key in ("eyebrow", "lead", "cta_label", "logo_alt"):
        if hero.get(key) is not None:
            base["hero"][key] = _clean_str(hero.get(key), 240 if key != "lead" else 400)
    if hero.get("logo_url") is not None:
        base["hero"]["logo_url"] = _site_media_url(hero.get("logo_url"))
    if hero.get("banner_mode") is not None:
        mode = _clean_str(hero.get("banner_mode"), 20).lower()
        base["hero"]["banner_mode"] = mode if mode in {"default", "image", "video", "color"} else "color"
    if hero.get("banner_url") is not None:
        base["hero"]["banner_url"] = _site_media_url(hero.get("banner_url"))
    if hero.get("bg_color") is not None:
        base["hero"]["bg_color"] = _clean_hex_color(hero.get("bg_color"), "#0f172a")
    if base["hero"].get("banner_mode") in {"default", ""}:
        base["hero"]["banner_mode"] = "color" if not base["hero"].get("banner_url") else "image"
    if not base["hero"].get("banner_url") and base["hero"].get("banner_mode") in {"image", "video"}:
        base["hero"]["banner_mode"] = "color"

    about = src.get("about") if isinstance(src.get("about"), dict) else {}
    slides_in = about.get("slides") if isinstance(about.get("slides"), list) else None
    if slides_in is not None:
        slides = []
        for item in slides_in[:MAX_ABOUT_SLIDES]:
            row = item if isinstance(item, dict) else {}
            href = _clean_str(row.get("cta_href"), 80)
            if "action-360" in href.lower():
                href = ""
            slide = {
                "title": _clean_str(row.get("title"), 120),
                "meta": _clean_str(row.get("meta"), 160),
                "desc": _clean_str(row.get("desc"), 2000),
                "label": _clean_str(row.get("label"), 80),
                "src": _site_media_url(row.get("src")),
                "alt": _clean_str(row.get("alt"), 160),
                "cta": _clean_str(row.get("cta"), 80) or "Register Now",
                "cta_href": href,
            }
            maps_url = _clean_maps_url(row.get("maps_url"))
            if maps_url:
                slide["maps_url"] = maps_url
            slides.append(slide)
        base["about"]["slides"] = slides

    venue = src.get("venue") if isinstance(src.get("venue"), dict) else {}
    if venue.get("eyebrow") is not None:
        base["venue"]["eyebrow"] = _clean_str(venue.get("eyebrow"), 80)
    if venue.get("maps_url") is not None:
        base["venue"]["maps_url"] = _clean_maps_url(venue.get("maps_url"))
    venue_slides = venue.get("slides") if isinstance(venue.get("slides"), list) else None
    if venue_slides is not None:
        slides = []
        for item in venue_slides[:MAX_VENUE_SLIDES]:
            row = item if isinstance(item, dict) else {}
            slides.append(
                {
                    "src": _site_media_url(row.get("src")),
                    "alt": _clean_str(row.get("alt"), 160),
                    "title": _clean_str(row.get("title"), 120),
                    "lead": _clean_str(row.get("lead"), 400),
                }
            )
        base["venue"]["slides"] = slides

    registration = src.get("registration") if isinstance(src.get("registration"), dict) else {}
    for key in (
        "eyebrow",
        "section_title",
        "date_line",
        "ticket_title",
        "category",
        "price_label",
        "register_cta",
        "price_note",
        "youth_label",
        "pre_label",
        "ticket_date",
        "register_brand",
        "register_meta",
        "register_chip",
        "help_phone",
    ):
        if registration.get(key) is not None:
            base["registration"][key] = _clean_str(registration.get(key), 400)
    if registration.get("points") is not None:
        base["registration"]["points"] = _clean_str_list(registration.get("points"), 12, 240)
    for key in ("conference_price", "youth_price", "pre_price"):
        if registration.get(key) is not None:
            base["registration"][key] = _clean_int(registration.get(key), 0)
    if registration.get("positions") is not None:
        base["registration"]["positions"] = _clean_str_list(registration.get("positions"), 20, 80)
    clubs_in = registration.get("clubs") if isinstance(registration.get("clubs"), list) else None
    if clubs_in is not None:
        clubs = []
        for item in clubs_in[:MAX_LIST]:
            row = item if isinstance(item, dict) else {}
            name = _clean_str(row.get("name"), 160)
            if not name:
                continue
            members = _clean_str_list(row.get("members"), MAX_MEMBERS, 120)
            clubs.append({"name": name, "members": members})
        base["registration"]["clubs"] = clubs
    _sanitize_registration_flexible(base["registration"], registration)

    schedule = src.get("schedule") if isinstance(src.get("schedule"), dict) else {}
    if schedule.get("title") is not None:
        base["schedule"]["title"] = _clean_str(schedule.get("title"), 120)
    if schedule.get("body") is not None:
        base["schedule"]["body"] = _clean_str(schedule.get("body"), 4000)

    gallery = src.get("gallery") if isinstance(src.get("gallery"), dict) else {}
    if gallery.get("title") is not None:
        base["gallery"]["title"] = _clean_str(gallery.get("title"), 120)
    if gallery.get("body") is not None:
        base["gallery"]["body"] = _clean_str(gallery.get("body"), 800)
    images_in = gallery.get("images") if isinstance(gallery.get("images"), list) else None
    if images_in is not None:
        images = []
        for item in images_in[:24]:
            row = item if isinstance(item, dict) else {"url": item}
            url = _site_media_url(row.get("url") or row.get("src"))
            if not url:
                continue
            images.append({"url": url, "alt": _clean_str(row.get("alt"), 160)})
        base["gallery"]["images"] = images

    footer = src.get("footer") if isinstance(src.get("footer"), dict) else {}
    for key in ("title", "copy", "phone", "email", "giant"):
        if footer.get(key) is not None:
            limit = 80 if key == "giant" else 400
            base["footer"][key] = _clean_str(footer.get(key), limit)

    if src.get("page_title") is not None:
        base["page_title"] = _clean_str(src.get("page_title"), 160) or "Your event"
    return base


def _sanitize_content(raw: Any) -> Dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    base = copy.deepcopy(DEFAULT_CONTENT)

    header = src.get("header") if isinstance(src.get("header"), dict) else {}
    logos_in = header.get("logos") if isinstance(header.get("logos"), list) else None
    if logos_in is not None:
        logos = []
        for item in logos_in[:MAX_HEADER_LOGOS]:
            row = item if isinstance(item, dict) else {}
            logos.append(
                {
                    "src": _clean_url(row.get("src")) or "",
                    "alt": _clean_str(row.get("alt"), 120),
                }
            )
        base["header"]["logos"] = logos[:MAX_HEADER_LOGOS]
    if header.get("cta_label") is not None:
        base["header"]["cta_label"] = _clean_str(header.get("cta_label"), 40) or base["header"]["cta_label"]

    hero = src.get("hero") if isinstance(src.get("hero"), dict) else {}
    for key in ("eyebrow", "lead", "cta_label", "logo_alt"):
        if hero.get(key) is not None:
            base["hero"][key] = _clean_str(hero.get(key), 240 if key != "lead" else 400)
    if hero.get("logo_url") is not None:
        base["hero"]["logo_url"] = _clean_url(hero.get("logo_url")) or base["hero"]["logo_url"]
    if hero.get("banner_mode") is not None:
        mode = _clean_str(hero.get("banner_mode"), 20).lower()
        base["hero"]["banner_mode"] = mode if mode in {"default", "image", "video", "color"} else "default"
    if hero.get("banner_url") is not None:
        base["hero"]["banner_url"] = _clean_url(hero.get("banner_url"))
    if hero.get("bg_color") is not None:
        base["hero"]["bg_color"] = _clean_hex_color(hero.get("bg_color"))
    mode = str(base["hero"].get("banner_mode") or "").lower()
    url = str(base["hero"].get("banner_url") or "")
    if mode == "color":
        pass
    elif mode in {"image", "video"} and url:
        pass
    else:
        base["hero"]["banner_mode"] = "image"
        base["hero"]["banner_url"] = DEFAULT_CONTENT["hero"]["banner_url"]
        if not base["hero"].get("bg_color"):
            base["hero"]["bg_color"] = DEFAULT_CONTENT["hero"]["bg_color"]

    about = src.get("about") if isinstance(src.get("about"), dict) else {}
    slides_in = about.get("slides") if isinstance(about.get("slides"), list) else None
    if slides_in is not None:
        slides = []
        default_slides = DEFAULT_CONTENT["about"]["slides"]
        for index, item in enumerate(slides_in[:MAX_ABOUT_SLIDES]):
            row = item if isinstance(item, dict) else {}
            fallback = default_slides[index] if index < len(default_slides) else {}
            slide = {
                "title": _clean_str(row.get("title"), 120),
                "meta": _clean_str(row.get("meta"), 160),
                "desc": _clean_str(row.get("desc"), 2000),
                "label": _clean_str(row.get("label"), 80),
                "src": _clean_url(row.get("src")) or "",
                "alt": _clean_str(row.get("alt"), 160) or fallback.get("alt", ""),
                "cta": _clean_str(row.get("cta"), 80),
                "cta_href": _clean_str(row.get("cta_href"), 80) or "action-360-register.html",
            }
            slide_src = slide["src"]
            if "action-360/about/slide-" in slide_src and slide_src.lower().endswith(".png"):
                slide["src"] = slide_src[:-4] + ".jpg"
            maps_url = _clean_maps_url(row.get("maps_url")) or _clean_maps_url(fallback.get("maps_url"))
            if maps_url:
                slide["maps_url"] = maps_url
            slides.append(slide)
        base["about"]["slides"] = slides
    if _is_legacy_about(base["about"]["slides"]):
        base["about"]["slides"] = copy.deepcopy(DEFAULT_CONTENT["about"]["slides"])

    venue = src.get("venue") if isinstance(src.get("venue"), dict) else {}
    if venue.get("eyebrow") is not None:
        base["venue"]["eyebrow"] = _clean_str(venue.get("eyebrow"), 80)
    if venue.get("maps_url") is not None:
        base["venue"]["maps_url"] = _clean_maps_url(venue.get("maps_url")) or DEFAULT_CONTENT["venue"]["maps_url"]
    venue_slides = venue.get("slides") if isinstance(venue.get("slides"), list) else None
    if venue_slides is not None:
        slides = []
        for item in venue_slides[:MAX_VENUE_SLIDES]:
            row = item if isinstance(item, dict) else {}
            slides.append(
                {
                    "src": _clean_url(row.get("src")),
                    "alt": _clean_str(row.get("alt"), 160),
                    "title": _clean_str(row.get("title"), 120),
                    "lead": _clean_str(row.get("lead"), 400),
                }
            )
        base["venue"]["slides"] = slides

    registration = src.get("registration") if isinstance(src.get("registration"), dict) else {}
    for key in (
        "eyebrow",
        "section_title",
        "date_line",
        "ticket_title",
        "category",
        "price_label",
        "register_cta",
        "price_note",
        "youth_label",
        "pre_label",
        "ticket_date",
        "register_brand",
        "register_meta",
        "register_chip",
        "help_phone",
    ):
        if registration.get(key) is not None:
            base["registration"][key] = _clean_str(registration.get(key), 400)
    if registration.get("points") is not None:
        base["registration"]["points"] = _clean_str_list(registration.get("points"), 12, 240)
    for key in ("conference_price", "youth_price", "pre_price"):
        if registration.get(key) is not None:
            base["registration"][key] = _clean_int(registration.get(key), base["registration"][key])
    if registration.get("positions") is not None:
        positions = _clean_str_list(registration.get("positions"), 20, 80)
        if positions:
            base["registration"]["positions"] = positions
    clubs_in = registration.get("clubs") if isinstance(registration.get("clubs"), list) else None
    if clubs_in is not None:
        clubs = []
        for item in clubs_in[:MAX_LIST]:
            row = item if isinstance(item, dict) else {}
            name = _clean_str(row.get("name"), 160)
            if not name:
                continue
            members = _clean_str_list(row.get("members"), MAX_MEMBERS, 120)
            clubs.append({"name": name, "members": members})
        base["registration"]["clubs"] = clubs
    _sanitize_registration_flexible(base["registration"], registration)

    schedule = src.get("schedule") if isinstance(src.get("schedule"), dict) else {}
    if schedule.get("title") is not None:
        base["schedule"]["title"] = _clean_str(schedule.get("title"), 120)
    if schedule.get("body") is not None:
        base["schedule"]["body"] = _clean_str(schedule.get("body"), 4000)

    gallery = src.get("gallery") if isinstance(src.get("gallery"), dict) else {}
    if gallery.get("title") is not None:
        base["gallery"]["title"] = _clean_str(gallery.get("title"), 120)
    if gallery.get("body") is not None:
        base["gallery"]["body"] = _clean_str(gallery.get("body"), 800)
    images_in = gallery.get("images") if isinstance(gallery.get("images"), list) else None
    if images_in is not None:
        images = []
        for item in images_in[:24]:
            row = item if isinstance(item, dict) else {"url": item}
            url = _clean_url(row.get("url") or row.get("src"))
            if not url:
                continue
            images.append({"url": url, "alt": _clean_str(row.get("alt"), 160)})
        base["gallery"]["images"] = images

    footer = src.get("footer") if isinstance(src.get("footer"), dict) else {}
    for key in ("title", "copy", "phone", "email", "giant"):
        if footer.get(key) is not None:
            limit = 80 if key == "giant" else 400
            base["footer"][key] = _clean_str(footer.get(key), limit)

    if src.get("page_title") is not None:
        base["page_title"] = _clean_str(src.get("page_title"), 160) or base["page_title"]

    return _strip_goa_locations(base)


def _payload(
    *,
    slug: str,
    content: Dict[str, Any],
    published: Optional[Dict[str, Any]] = None,
    published_at: Optional[datetime] = None,
    updated_at: Optional[datetime] = None,
    source: str = "defaults",
    public_slug: Optional[str] = None,
    event_id: Optional[str] = None,
) -> Dict[str, Any]:
    page_url, register_url = _public_page_urls(slug, public_slug=public_slug)
    return {
        "slug": slug,
        "public_slug": public_slug or (None if slug == A360_LANDING_SLUG else slug),
        "event_id": event_id,
        "page_url": page_url,
        "register_url": register_url,
        "is_action_360": slug == A360_LANDING_SLUG,
        "content": content,
        "published_content": published,
        "published_at": published_at.isoformat() + "Z" if published_at else None,
        "updated_at": updated_at.isoformat() + "Z" if updated_at else None,
        "source": source,
    }


def _payload_for_row(
    *,
    slug: str,
    content: Dict[str, Any],
    row: Optional[AdminLandingPage],
    published: Optional[Dict[str, Any]] = None,
    source: str = "defaults",
) -> Dict[str, Any]:
    notes = _landing_notes(row)
    return _payload(
        slug=slug,
        content=content,
        published=published,
        published_at=getattr(row, "published_at", None) if row else None,
        updated_at=getattr(row, "updated_at", None) if row else None,
        source=source,
        public_slug=notes.get("public_slug"),
        event_id=notes.get("event_id"),
    )


def _row_or_none(db: Session, slug: str) -> Optional[AdminLandingPage]:
    return db.query(AdminLandingPage).filter(AdminLandingPage.slug == slug).first()


@public_router.get("/api/landing/resolve/{path_slug}")
def resolve_landing_path(path_slug: str, db: Session = Depends(get_db)):
    """Map jodevents.com/<event-title> (or /site-*) to the website-studio landing slug."""
    clean = str(path_slug or "").strip().strip("/").lower()
    if not clean:
        raise HTTPException(status_code=404, detail="Unknown landing page.")
    if clean == A360_LANDING_SLUG:
        return {
            "path_slug": clean,
            "site_slug": A360_LANDING_SLUG,
            "public_slug": A360_LANDING_SLUG,
            "page": "conference",
            "event_id": None,
            "published": True,
        }
    if is_website_site_slug(clean):
        row = _row_or_none(db, clean)
        notes = _landing_notes(row)
        return {
            "path_slug": clean,
            "site_slug": clean,
            "public_slug": notes.get("public_slug") or clean,
            "page": "conference",
            "event_id": notes.get("event_id"),
            "published": bool(row and row.published_json),
        }
    try:
        rows = (
            db.query(AdminLandingPage)
            .filter(AdminLandingPage.published_json.isnot(None))
            .all()
        )
    except Exception:
        rows = []
    for row in rows:
        site = str(row.slug or "")
        if not is_website_site_slug(site):
            continue
        notes = _landing_notes(row)
        public_slug = str(notes.get("public_slug") or "").strip().lower()
        if public_slug and public_slug == clean:
            return {
                "path_slug": clean,
                "site_slug": site,
                "public_slug": public_slug,
                "page": "conference",
                "event_id": notes.get("event_id"),
                "published": True,
            }
    try:
        from Models.event import Event

        event = db.query(Event).filter(func.lower(Event.slug) == clean).first()
    except Exception:
        event = None
    if event is not None:
        event_id = str(getattr(event, "id", "") or "")
        for row in rows:
            notes = _landing_notes(row)
            if str(notes.get("event_id") or "") == event_id and is_website_site_slug(str(row.slug or "")):
                return {
                    "path_slug": clean,
                    "site_slug": str(row.slug),
                    "public_slug": str(notes.get("public_slug") or clean),
                    "page": "conference",
                    "event_id": event_id,
                    "published": True,
                }
    raise HTTPException(status_code=404, detail="Unknown landing page.")


@public_router.get("/api/landing/{slug}")
def get_public_landing(slug: str, db: Session = Depends(get_db)):
    slug = _require_slug(slug)
    if slug == A360_LANDING_SLUG:
        _ensure_a360_sessions(db, _find_a360_host_event(db))
    row = _row_or_none(db, slug)
    if row and row.published_json:
        content = _sanitize_landing(row.published_json, slug)
        payload = _payload_for_row(
            slug=slug,
            content=content,
            row=row,
            published=content,
            source="published",
        )
    elif slug == A360_LANDING_SLUG:
        content = copy.deepcopy(DEFAULT_CONTENT)
        payload = _payload(slug=slug, content=content, published=content, source="defaults")
    else:
        raise HTTPException(status_code=404, detail="This website is not published yet.")
    return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})


@admin_router.get("/{slug}")
def get_admin_landing(
    slug: str,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    slug = _require_slug(slug)
    _require_landing_editor(admin, slug)
    row = _row_or_none(db, slug)
    defaults = _defaults_for_slug(slug)
    if not row:
        return _payload(slug=slug, content=defaults, published=None, source="defaults")
    raw_draft = row.draft_json or defaults
    if (
        slug != A360_LANDING_SLUG
        and _is_action360_seed(raw_draft)
        and not _has_custom_media(raw_draft)
    ):
        draft = copy.deepcopy(GENERIC_WEBSITE_CONTENT)
    else:
        draft = _sanitize_landing(raw_draft, slug)
    published = _sanitize_landing(row.published_json, slug) if row.published_json else None
    return _payload_for_row(
        slug=slug,
        content=draft,
        row=row,
        published=published,
        source="draft" if row.draft_json else "defaults",
    )


def _require_landing_editor(admin: User, slug: str) -> None:
    if not can_use_website_studio(admin):
        raise HTTPException(status_code=403, detail=A360_STUDIO_FORBIDDEN)
    if not owns_website_studio(admin, slug):
        raise HTTPException(status_code=403, detail=LANDING_OWNER_FORBIDDEN)


def _upsert_row(db: Session, slug: str, admin: User) -> AdminLandingPage:
    row = _row_or_none(db, slug)
    if row:
        return row
    title = "Action 360 Conference" if slug == A360_LANDING_SLUG else "Website"
    row = AdminLandingPage(
        slug=slug,
        title=title,
        draft_json=_defaults_for_slug(slug),
        updated_by_email=(admin.email or "").lower(),
        updated_by_customer_id=admin.customer_id,
    )
    db.add(row)
    db.flush()
    return row


@admin_router.put("/{slug}")
def put_admin_landing(
    slug: str,
    body: LandingPutBody,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    slug = _require_slug(slug)
    _require_landing_editor(admin, slug)
    content = _sanitize_landing(body.content, slug)
    row = _upsert_row(db, slug, admin)
    row.draft_json = content
    row.updated_by_email = (admin.email or "").lower()
    row.updated_by_customer_id = admin.customer_id
    row.updated_at = datetime.utcnow()
    if body.publish:
        row.published_json = json.loads(json.dumps(content))
        row.published_at = datetime.utcnow()
        _sync_site_public_event(db, slug=slug, content=content, admin=admin, row=row)
    db.commit()
    db.refresh(row)
    if slug == A360_LANDING_SLUG:
        _ensure_a360_sessions(db, _find_a360_host_event(db))
    published = _sanitize_landing(row.published_json, slug) if row.published_json else None
    return _payload_for_row(
        slug=slug,
        content=content,
        row=row,
        published=published,
        source="published" if body.publish else "draft",
    )


@admin_router.post("/{slug}/publish")
def publish_admin_landing(
    slug: str,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    slug = _require_slug(slug)
    _require_landing_editor(admin, slug)
    row = _upsert_row(db, slug, admin)
    content = _sanitize_landing(row.draft_json or _defaults_for_slug(slug), slug)
    row.draft_json = content
    row.published_json = json.loads(json.dumps(content))
    row.published_at = datetime.utcnow()
    row.updated_by_email = (admin.email or "").lower()
    row.updated_by_customer_id = admin.customer_id
    row.updated_at = datetime.utcnow()
    _sync_site_public_event(db, slug=slug, content=content, admin=admin, row=row)
    db.commit()
    db.refresh(row)
    if slug == A360_LANDING_SLUG:
        _ensure_a360_sessions(db, _find_a360_host_event(db))
    return _payload_for_row(
        slug=slug,
        content=content,
        row=row,
        published=content,
        source="published",
    )


@admin_router.post("/{slug}/image")
async def upload_landing_image(
    slug: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    slug = _require_slug(slug)
    _require_landing_editor(admin, slug)
    filename = file.filename or "image.jpg"
    if not is_allowed_image_filename(filename):
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_TYPE_MESSAGE)
    data = await file.read()
    if len(data) < 32 or len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_SIZE_MESSAGE)
    if not is_allowed_image_bytes(data, file.content_type or ""):
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_TYPE_MESSAGE)
    try:
        file_url = store_public_image(
            db,
            data=data,
            filename=filename,
            content_type=file.content_type,
            purpose="landing_action_360",
            owner_customer_id=admin.customer_id,
            owner_email=(admin.email or "").lower(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    db.commit()
    return {"file_url": file_url, "slug": slug}


@admin_router.post("/{slug}/media")
async def upload_landing_media(
    slug: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Hero banner image or video for this admin's website."""
    slug = _require_slug(slug)
    _require_landing_editor(admin, slug)
    filename = file.filename or "banner.bin"
    lower = filename.lower()
    is_video = lower.endswith((".mp4", ".webm", ".mov"))
    data = await file.read()
    if is_video:
        min_bytes, max_bytes, size_message = ASSET_FILE_LIMITS.get(
            "ad_video", (50 * 1024, 40 * 1024 * 1024, "Video must be under 40 MB.")
        )
        if len(data) < min_bytes or len(data) > max_bytes:
            raise HTTPException(status_code=400, detail=size_message)
        from Services import r2_storage

        try:
            if r2_storage.is_configured():
                file_url = r2_storage.upload_public_file(
                    data=data,
                    filename=filename,
                    content_type=file.content_type or "video/mp4",
                    purpose="landing_hero_video",
                    owner_customer_id=admin.customer_id,
                )
            else:
                stored = store_bytes(
                    db,
                    data=data,
                    filename=filename,
                    content_type=file.content_type or "video/mp4",
                    kind="event_media",
                    purpose="landing_hero_video",
                    owner_customer_id=admin.customer_id,
                    owner_email=(admin.email or "").lower(),
                    max_bytes=max_bytes,
                )
                from Services.file_storage import public_url

                file_url = public_url(stored)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        db.commit()
        return {"file_url": file_url, "slug": slug, "kind": "video"}

    if not is_allowed_image_filename(filename):
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_TYPE_MESSAGE)
    if len(data) < 32 or len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_SIZE_MESSAGE)
    if not is_allowed_image_bytes(data, file.content_type or ""):
        raise HTTPException(status_code=400, detail=INVALID_IMAGE_TYPE_MESSAGE)
    try:
        file_url = store_public_image(
            db,
            data=data,
            filename=filename,
            content_type=file.content_type,
            purpose="landing_hero_banner",
            owner_customer_id=admin.customer_id,
            owner_email=(admin.email or "").lower(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    db.commit()
    return {"file_url": file_url, "slug": slug, "kind": "image"}


def _in_phone(value: Any) -> str:
    digits = re.sub(r"\D", "", str(value or ""))
    if digits.startswith("91") and len(digits) == 12:
        digits = digits[2:]
    if len(digits) == 10 and digits[0] in "6789":
        return digits
    return ""


def _guest_email(value: Any) -> str:
    text = str(value or "").strip().lower()
    if "@" not in text or "." not in text.split("@")[-1]:
        return ""
    if text.endswith("@guest.com"):
        return ""
    return text[:255]


_A360_GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$", re.I)


def _normalize_a360_gstin(value: Any) -> str:
    return re.sub(r"[^0-9A-Z]", "", str(value or "").upper())[:15]


def _validate_a360_billing(gstin: Any, company: Any) -> tuple:
    """GSTIN and company are optional together; if either is set, both are required."""
    gstin_clean = _normalize_a360_gstin(gstin)
    company_clean = _clean_str(company, 120)
    if not gstin_clean and not company_clean:
        return "", ""
    if company_clean and not gstin_clean:
        raise HTTPException(status_code=400, detail="Enter GSTIN when company name is provided.")
    if gstin_clean and not company_clean:
        raise HTTPException(status_code=400, detail="Enter company name when GSTIN is provided.")
    if len(gstin_clean) != 15 or not _A360_GSTIN_RE.match(gstin_clean):
        raise HTTPException(status_code=400, detail="Enter a valid 15-character GSTIN.")
    return gstin_clean, company_clean


def _ensure_guest_attendee(db: Session, *, email: str, phone: str, name: str) -> User:
    """Create or reuse the attendee from the form phone, then email.

    Verify-payment may set a cookie for this user only when the browser is not
    already signed in as someone else.
    """
    from Services.auth_service import get_password_hash
    from APIs.auth import _unique_guest_username

    email_clean = _guest_email(email)
    phone_clean = _in_phone(phone)
    if not email_clean or not phone_clean:
        raise HTTPException(status_code=400, detail="Enter a valid email and 10-digit mobile number.")
    name_clean = _clean_str(name, 200) or "Guest"
    phone_owner = db.query(User).filter(User.phone == phone_clean).first()
    email_owner = db.query(User).filter(func.lower(func.trim(User.email)) == email_clean).first()
    user = phone_owner or email_owner
    if user:
        if user.is_active is False:
            raise HTTPException(status_code=403, detail="This account has been deactivated.")
        if not user.phone:
            user.phone = phone_clean
        if name_clean and not user.full_name:
            user.full_name = name_clean
        db.commit()
        db.refresh(user)
        return user
    user = User(
        email=email_clean,
        username=_unique_guest_username(db, email_clean, phone_clean),
        full_name=name_clean,
        phone=phone_clean,
        hashed_password=get_password_hash(secrets.token_urlsafe(24)),
        auth_provider="phone",
        must_set_password=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _a360_host_score(row) -> int:
    from Utils.action360_registration import is_action360_title

    title = str(getattr(row, "event_title", "") or "")
    status = str(getattr(row, "event_status", "") or "").lower()
    score = 0
    if is_action360_title(title):
        score += 50
    if status == "published":
        score += 40
    if getattr(row, "published_at", None):
        score += 10
    compact = re.sub(r"[^a-z0-9]+", "", title.lower())
    if compact.startswith("action360"):
        score += 20
    if "conference" in compact:
        score += 15
    return score


def _find_a360_host_event(db: Session):
    """Official Action 360 hosting row for the super admin — never another host's event."""
    from Models.event import Event
    from Models.event_management import EventManagement
    from Utils.action360_registration import is_action360_title

    rows = (
        db.query(EventManagement)
        .filter(func.lower(EventManagement.event_title).like("%action%360%"))
        .order_by(EventManagement.created_at.desc())
        .all()
    )
    if not rows:
        try:
            recent = (
                db.query(EventManagement)
                .order_by(EventManagement.created_at.desc())
                .limit(80)
                .all()
            )
        except Exception:
            recent = []
        rows = [row for row in recent if is_action360_title(getattr(row, "event_title", ""))]
    rows = [row for row in rows if is_action360_title(getattr(row, "event_title", ""))]
    try:
        public_rows = (
            db.query(Event)
            .filter(func.lower(Event.title).like("%action%360%"))
            .all()
        )
    except Exception:
        public_rows = []
    public_ids = {str(row.id or "").replace("-", "").lower() for row in public_rows if getattr(row, "id", None)}
    if public_ids:
        try:
            candidates = (
                db.query(EventManagement)
                .order_by(EventManagement.created_at.desc())
                .limit(200)
                .all()
            )
        except Exception:
            candidates = []
        seen = {str(getattr(row, "event_id", "") or "") for row in rows}
        for row in candidates:
            if not is_action360_title(getattr(row, "event_title", "")):
                continue
            key = str(getattr(row, "event_id", "") or "")
            if not key or key in seen:
                continue
            eid = key.replace("-", "").lower()
            lid = str(getattr(row, "linked_event_id", "") or "").replace("-", "").lower()
            if (eid and eid in public_ids) or (lid and lid in public_ids):
                rows.append(row)
                seen.add(key)
    if not rows:
        return None
    owner = (super_admin_email() or "").strip().lower()
    if owner:
        owned = [
            row for row in rows
            if (getattr(row, "organizer_email", None) or "").strip().lower() == owner
        ]
        if owned:
            rows = owned
    rows.sort(key=lambda row: (_a360_host_score(row), str(getattr(row, "created_at", "") or "")), reverse=True)
    return rows[0]


def _ensure_a360_form_id(db: Session, event_id: Optional[str], organizer_email: str = "") -> Optional[int]:
    from APIs.forms import _integer_form_id_for_event
    from Models.form_definitions import FormDefinition

    form_id = _integer_form_id_for_event(db, event_id)
    if form_id:
        return form_id
    email = (organizer_email or "contact@jodevents.com").strip().lower() or "contact@jodevents.com"
    try:
        form = FormDefinition(
            organizer_email=email,
            event_id=str(event_id or ""),
            form_title="Action 360 Conference (web)",
            form_description="Website registrations tagged (web).",
            version=1,
            is_published=True,
            schema_json={"source": A360_SOURCE, "fields": []},
        )
        db.add(form)
        db.commit()
        db.refresh(form)
        return form.id
    except Exception:
        logger.exception("Could not create Action 360 web form definition")
        try:
            db.rollback()
        except Exception:
            pass
        return _integer_form_id_for_event(db, event_id)


def _ensure_a360_sessions(db: Session, host_event) -> None:
    if host_event is None:
        return
    from Models.event_session import EventSession

    venue = _clean_str(getattr(host_event, "venue", None), 300) or "ITC Grand Chola"
    address = _clean_str(getattr(host_event, "address", None), 400) or venue
    try:
        existing = (
            db.query(EventSession)
            .filter(EventSession.event_id == host_event.event_id)
            .filter(EventSession.deleted_at.is_(None))
            .order_by(EventSession.position.asc())
            .all()
        )
    except Exception:
        logger.exception("Could not load Action 360 sessions")
        try:
            db.rollback()
        except Exception:
            pass
        return
    by_name = {str(row.session_name or "").strip().lower(): row for row in existing}
    canonical = {spec["session_name"].strip().lower() for spec in A360_SESSIONS}
    changed = False
    for row in existing:
        key = str(row.session_name or "").strip().lower()
        if key in canonical:
            continue
        if row.deleted_at is None:
            row.deleted_at = utc_now()
            row.status = "cancelled"
            changed = True
    for position, spec in enumerate(A360_SESSIONS, start=1):
        key = spec["session_name"].strip().lower()
        row = by_name.get(key)
        if row is None:
            row = EventSession(
                event_id=host_event.event_id,
                position=position,
                created_by="action-360-web",
            )
            db.add(row)
            by_name[key] = row
            changed = True
        row.session_name = spec["session_name"]
        row.session_description = spec["session_description"]
        row.session_date = spec["session_date"]
        row.start_time = spec["start_time"]
        row.end_time = spec["end_time"]
        row.ends_next_day = False
        row.venue_name = venue
        row.venue_address = address
        row.eligibility_mode = "ticket_types"
        row.eligible_ticket_types = list(spec["eligible_ticket_types"])
        row.status = "active"
        row.position = position
        row.deleted_at = None
        changed = True
    if changed:
        try:
            db.commit()
        except Exception:
            logger.exception("Could not save Action 360 sessions")
            try:
                db.rollback()
            except Exception:
                pass


def _find_a360_event(db: Session):
    from Models.event import Event
    from APIs.admin import _lookup_event

    rows = (
        db.query(Event)
        .filter(func.lower(Event.title).like("%action%360%"))
        .order_by(Event.created_at.desc())
        .all()
    )
    published = [row for row in rows if row.is_published]
    if published:
        return published[0]
    if rows:
        return rows[0]
    host = _find_a360_host_event(db)
    if host is not None:
        for cand in (getattr(host, "linked_event_id", None), getattr(host, "event_id", None)):
            if not cand:
                continue
            found = _lookup_event(db, cand)
            if found is not None:
                return found
    return None


def _ensure_a360_public_event(db: Session):
    """Resolve the public Event used for QR tickets, creating it from Hosting if needed."""
    from Models.event import Event
    from APIs.admin import _lookup_event

    host = _find_a360_host_event(db)
    if host is not None:
        for cand in (getattr(host, "linked_event_id", None), getattr(host, "event_id", None)):
            if not cand:
                continue
            found = _lookup_event(db, cand)
            if found is not None:
                return found
    event = _find_a360_event(db)
    if event is not None:
        return event
    if host is None:
        return None
    start = host.event_start_date or utc_now()
    try:
        public = Event(
            id=host.event_id,
            title=host.event_title or "Action 360 Conference",
            description="Action 360 Conference",
            location=host.venue or host.address or "ITC Hotel",
            venue=host.venue or "ITC Hotel",
            start_date=start,
            end_date=host.event_end_date,
            price=float((DEFAULT_CONTENT.get("registration") or {}).get("conference_price") or 4999),
            is_published=True,
            is_cancelled=False,
            customer_id=host.customer_id,
            host_id=host.host_id,
        )
        db.add(public)
        try:
            from Utils.event_slug import ensure_event_slug

            ensure_event_slug(db, public)
        except Exception:
            pass
        db.commit()
        db.refresh(public)
        return public
    except Exception:
        logger.exception("Could not create public Event for Action 360")
        try:
            db.rollback()
        except Exception:
            pass
        return None


def _record_a360_attendee(
    db: Session,
    *,
    guest: User,
    event_id: Optional[str],
    host_event,
    attendee_name: str,
    email: str,
    phone: str,
    club: str,
    position: str,
    food: str,
    ticket_type: str,
    ticket_price: float,
    group_id: str,
    attendee_index: int,
    is_buyer: bool,
    payment_ref: str,
    gstin: str = "",
    company: str = "",
    buyer_email: str = "",
) -> Optional[int]:
    """Store Admin attendees (FormSubmission) and Hosting attendees (EventRegistration).

    Extra attendees keep their own name/email on the ticket, but the form row
    stays on the primary buyer's account so we never create a login for them.
    """
    submission_id = None
    account_email = _guest_email(buyer_email) or email
    club_on_ticket = a360_club_display(club, position)
    try:
        from APIs.forms import _insert_form_submission

        answers = a360_field_answers(
            name=attendee_name,
            email=email,
            phone=phone,
            club=club_on_ticket,
            position=position,
            food=food,
            ticket_type=ticket_type,
            gstin=gstin,
            company=company,
            source=A360_SOURCE,
        )
        answers["_ticket_type"] = ticket_type
        answers["_ticket_price"] = ticket_price
        answers["_source"] = A360_SOURCE
        answers["Source"] = "Web"
        answers["_attendee_answers"] = {
            "Name": attendee_name,
            "a360_name": attendee_name,
            "Email": email,
            "Club": club_on_ticket,
            "a360_club": club_on_ticket,
            "Position": position,
            "a360_position": position,
            "Food preference": food,
            "a360_food": food,
        }
        answers["_shared_answers"] = {
            "Name": attendee_name,
            "Email": email,
            "Phone": phone,
            "Number": phone,
        }
        form_event_id = str(getattr(host_event, "event_id", None) or event_id or "")
        form_id = _ensure_a360_form_id(
            db,
            form_event_id or event_id,
            organizer_email=str(getattr(host_event, "organizer_email", None) or ""),
        )
        if not form_id:
            raise RuntimeError("Action 360 web form is missing.")
        row = _insert_form_submission(
            db,
            {
                "form_id": form_id,
                "event_id": form_event_id or event_id,
                "customer_id": guest.customer_id,
                "user_email": account_email,
                "ticket_type": ticket_type,
                "ticket_price": ticket_price,
                "form_version": 1,
                "answers_json": answers,
                "status": "paid",
                "submission_time": utc_now(),
                "group_id": group_id,
                "attendee_index": attendee_index,
                "is_buyer": is_buyer,
            },
        )
        submission_id = getattr(row, "id", None)
    except Exception:
        logger.exception("Action 360 FormSubmission failed")
        try:
            db.rollback()
        except Exception:
            pass
    if host_event is not None:
        try:
            import uuid
            from Models.event_registrations import EventRegistration

            note_bits = ["web", ticket_type]
            if club_on_ticket:
                note_bits.append("Club: " + club_on_ticket)
            if position:
                note_bits.append("Position: " + position)
            if food:
                note_bits.append("Food: " + food)
            if payment_ref:
                note_bits.append("Razorpay: " + payment_ref)
            suffix = str(payment_ref or secrets.token_hex(4))[:10]
            db.add(
                EventRegistration(
                    id=uuid.uuid4(),
                    event_id=host_event.event_id,
                    customer_id=host_event.customer_id or guest.customer_id,
                    host_id=host_event.host_id,
                    created_by=account_email,
                    attendee_name=attendee_name,
                    attendee_email=email,
                    attendee_phone=phone,
                    registration_number=f"A360-{suffix}-{attendee_index}",
                    status="confirmed",
                    payment_status="paid",
                    checkin_status="pending",
                    notes=" · ".join(note_bits),
                )
            )
            db.commit()
        except Exception:
            logger.exception("Action 360 EventRegistration failed")
            try:
                db.rollback()
            except Exception:
                pass
    return submission_id


def _truthy_flag(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    text = str(value or "").strip().lower()
    return text in {"1", "true", "yes", "y"}


def _a360_notify_emails(*, extra_email: str, buyer_email: str) -> List[str]:
    """Always email the primary buyer. Also email the extra attendee when they typed an address."""
    out: List[str] = []
    extra = _guest_email(extra_email)
    buyer = _guest_email(buyer_email)
    if extra:
        out.append(extra)
    if buyer and buyer not in out:
        out.append(buyer)
    return out


def _normalize_addon_flags(raw: Any, *, youth: bool = False, pre: bool = False) -> Dict[str, bool]:
    flags: Dict[str, bool] = {}
    if isinstance(raw, dict):
        for key, value in list(raw.items())[:20]:
            aid = _slug_id(key, "")
            if not aid:
                continue
            flags[aid] = _truthy_flag(value)
    if youth:
        flags["youth"] = True
    elif "youth" not in flags:
        flags["youth"] = False
    if pre:
        flags["pre"] = True
    elif "pre" not in flags:
        flags["pre"] = False
    return flags


def _extra_attendees(extras: Any) -> List[Dict[str, Any]]:
    people: List[Dict[str, Any]] = []
    if not extras:
        return people
    for row in extras:
        if isinstance(row, dict):
            name = _clean_str(row.get("name") or row.get("n"), 200)
            youth = _truthy_flag(row.get("youth") if "youth" in row else row.get("y"))
            pre = _truthy_flag(row.get("pre") if "pre" in row else row.get("p"))
            club = _clean_str(row.get("club") or row.get("c"), 200)
            position = _clean_str(row.get("position") or row.get("o"), 80)
            food = _clean_str(row.get("food") or row.get("f"), 80)
            extra_email = _clean_str(row.get("email") or row.get("e"), 255)
            extra_phone = _clean_str(row.get("phone") or row.get("m"), 20)
            addons = _normalize_addon_flags(row.get("addons") or row.get("a"), youth=youth, pre=pre)
        else:
            name = _clean_str(getattr(row, "name", ""), 200)
            youth = _truthy_flag(getattr(row, "youth", False))
            pre = _truthy_flag(getattr(row, "pre", False))
            club = _clean_str(getattr(row, "club", ""), 200)
            position = _clean_str(getattr(row, "position", ""), 80)
            food = _clean_str(getattr(row, "food", ""), 80)
            extra_email = _clean_str(getattr(row, "email", ""), 255)
            extra_phone = _clean_str(getattr(row, "phone", ""), 20)
            addons = _normalize_addon_flags(getattr(row, "addons", None), youth=youth, pre=pre)
        people.append({
            "name": name,
            "youth": bool(addons.get("youth")),
            "pre": bool(addons.get("pre")),
            "addons": addons,
            "club": club,
            "position": position,
            "food": food,
            "email": extra_email,
            "phone": extra_phone,
            "is_extra": True,
        })
    return people


def _extras_note_map(extras: List[Dict[str, Any]]) -> Dict[str, str]:
    notes: Dict[str, str] = {}
    for i, row in enumerate(extras[:8]):
        addon_flags = row.get("addons") if isinstance(row.get("addons"), dict) else {}
        compact_addons = {
            str(k)[:20]: (1 if v else 0)
            for k, v in list(addon_flags.items())[:8]
            if k not in {"youth", "pre"}
        }
        notes[f"ex{i}"] = json.dumps(
            {
                "n": (row.get("name") or "")[:40],
                "e": (row.get("email") or "")[:80],
                "m": (row.get("phone") or "")[:15],
                "c": (row.get("club") or "")[:24],
                "o": (row.get("position") or "")[:16],
                "f": (row.get("food") or "")[:16],
                "y": 1 if row.get("youth") else 0,
                "p": 1 if row.get("pre") else 0,
                "a": compact_addons,
            },
            separators=(",", ":"),
        )[:256]
    return notes


def _extras_from_notes(notes: Any) -> List[Dict[str, Any]]:
    if not isinstance(notes, dict):
        return []
    rows: List[Dict[str, Any]] = []
    for i in range(8):
        raw = notes.get(f"ex{i}")
        if not raw:
            break
        try:
            parsed = json.loads(raw)
        except Exception:
            break
        if isinstance(parsed, dict):
            rows.append(parsed)
    if rows:
        return _extra_attendees(rows)
    try:
        stored = json.loads(notes.get("extras") or notes.get("extra_names") or "[]")
    except Exception:
        stored = []
    if isinstance(stored, list):
        return _extra_attendees(stored)
    return []


def _merge_a360_extras(payload_extras: Any, notes: Any) -> List[Dict[str, Any]]:
    extras = _extra_attendees(payload_extras)
    stored = _extras_from_notes(notes)
    if not extras:
        return stored
    for i, row in enumerate(extras):
        if i >= len(stored):
            break
        if not row.get("email") and stored[i].get("email"):
            row["email"] = stored[i]["email"]
        if not row.get("phone") and stored[i].get("phone"):
            row["phone"] = stored[i]["phone"]
        row["youth"] = bool(row.get("youth") or stored[i].get("youth"))
        row["pre"] = bool(row.get("pre") or stored[i].get("pre"))
    return extras


def _registration_addon_defs(content: Dict[str, Any]) -> List[Dict[str, Any]]:
    reg = content.get("registration") if isinstance(content.get("registration"), dict) else {}
    raw = reg.get("addons") if isinstance(reg.get("addons"), list) else []
    out: List[Dict[str, Any]] = []
    for item in raw[:12]:
        row = item if isinstance(item, dict) else {}
        label = _clean_str(row.get("label"), 240)
        if not label:
            continue
        ticket_type = _slug_id(row.get("ticket_type") or row.get("id") or label, "addon")
        out.append(
            {
                "id": _slug_id(row.get("id") or ticket_type, "addon"),
                "label": label,
                "price": _clean_int(row.get("price"), 0),
                "ticket_type": ticket_type,
            }
        )
    if out:
        return out
    return [
        {
            "id": "youth",
            "label": _clean_str(reg.get("youth_label"), 240) or A360_TICKET_YOUTH,
            "price": _clean_int(reg.get("youth_price"), 0),
            "ticket_type": "youth",
        },
        {
            "id": "pre",
            "label": _clean_str(reg.get("pre_label"), 240) or A360_TICKET_PRE,
            "price": _clean_int(reg.get("pre_price"), 0),
            "ticket_type": "pre",
        },
    ]


def _addon_ticket_type_name(addon: Dict[str, Any]) -> str:
    tid = str(addon.get("ticket_type") or addon.get("id") or "")
    if tid == "youth":
        return A360_TICKET_YOUTH
    if tid == "pre":
        return A360_TICKET_PRE
    return _clean_str(addon.get("label"), 100) or tid or "Add-on"


def _a360_ticket_lines(
    content: Dict[str, Any],
    *,
    qty: int,
    youth: bool,
    pre: bool,
    primary_name: str = "",
    extras: Any = None,
    club: str = "",
    position: str = "",
    food: str = "",
    email: str = "",
    phone: str = "",
    gstin: str = "",
    company: str = "",
    addons: Any = None,
) -> List[Dict[str, Any]]:
    conference_name = A360_TICKET_MAIN
    addon_defs = _registration_addon_defs(content)
    primary_flags = _normalize_addon_flags(addons, youth=bool(youth), pre=bool(pre))
    primary = _clean_str(primary_name, 200) or "Guest"
    primary_club = _clean_str(club, 200)
    primary_position = _clean_str(position, 80)
    primary_food = _clean_str(food, 80)
    extras_people = _extra_attendees(extras)
    people = [{
        "name": primary,
        "youth": bool(primary_flags.get("youth")),
        "pre": bool(primary_flags.get("pre")),
        "addons": primary_flags,
        "club": primary_club,
        "position": primary_position,
        "food": primary_food,
        "email": _clean_str(email, 255),
        "phone": _clean_str(phone, 20),
        "gstin": _clean_str(gstin, 20),
        "company": _clean_str(company, 120),
        "is_extra": False,
    }] + extras_people
    if not extras_people:
        wanted = max(1, min(int(qty or 1), 40))
        while len(people) < wanted:
            people.append({
                "name": primary,
                "youth": False,
                "pre": False,
                "addons": {},
                "club": primary_club,
                "position": primary_position,
                "food": primary_food,
                "email": _clean_str(email, 255),
                "phone": _clean_str(phone, 20),
                "is_extra": False,
            })
        people = people[:wanted]
    lines: List[Dict[str, Any]] = []
    for person in people:
        attendee = _clean_str(person.get("name"), 200) or primary
        line = {
            "ticket_type": conference_name,
            "quantity": 1,
            "attendee_name": attendee,
            "club": a360_club_display(
                _clean_str(person.get("club"), 200),
                _clean_str(person.get("position"), 80),
            ),
            "position": _clean_str(person.get("position"), 80),
            "food": _clean_str(person.get("food"), 80),
            "email": _clean_str(person.get("email"), 255),
            "phone": _clean_str(person.get("phone"), 20),
            "gstin": _clean_str(person.get("gstin"), 20),
            "company": _clean_str(person.get("company"), 120),
            "is_extra": bool(person.get("is_extra")),
        }
        lines.append(line)
        flags = person.get("addons") if isinstance(person.get("addons"), dict) else {}
        if not flags:
            flags = {"youth": bool(person.get("youth")), "pre": bool(person.get("pre"))}
        emitted: set = set()
        for addon in addon_defs:
            aid = str(addon.get("id") or "")
            tid = str(addon.get("ticket_type") or aid)
            selected = bool(flags.get(aid) or flags.get(tid))
            if not selected and tid == "youth":
                selected = bool(person.get("youth"))
            if not selected and tid == "pre":
                selected = bool(person.get("pre"))
            if not selected:
                continue
            ticket_name = _addon_ticket_type_name(addon)
            if ticket_name in emitted:
                continue
            emitted.add(ticket_name)
            lines.append(dict(line, ticket_type=ticket_name, addon_id=aid, addon_ticket_type=tid))
    return lines


class A360ExtraBody(BaseModel):
    name: str = Field(default="", max_length=200)
    club: str = Field(default="", max_length=200)
    position: str = Field(default="", max_length=80)
    food: str = Field(default="", max_length=80)
    phone: str = Field(default="", max_length=20)
    email: str = Field(default="", max_length=255)
    youth: bool = False
    pre: bool = False
    addons: Dict[str, bool] = Field(default_factory=dict)


class A360CheckoutBody(BaseModel):
    amount: int = Field(..., ge=100, description="Amount in paise")
    name: str = Field(..., min_length=1, max_length=200)
    email: str = Field(..., min_length=3, max_length=255)
    phone: str = Field(..., min_length=10, max_length=20)
    quantity: int = Field(default=1, ge=1, le=40)
    club: str = Field(default="", max_length=200)
    position: str = Field(default="", max_length=80)
    food: str = Field(default="", max_length=80)
    gstin: str = Field(default="", max_length=20)
    company: str = Field(default="", max_length=120)
    youth: bool = False
    pre: bool = False
    addons: Dict[str, bool] = Field(default_factory=dict)
    extras: List[A360ExtraBody] = Field(default_factory=list)


class A360VerifyBody(BaseModel):
    razorpay_order_id: str = Field(..., min_length=1, max_length=120)
    razorpay_payment_id: str = Field(..., min_length=1, max_length=120)
    razorpay_signature: str = Field(..., min_length=1, max_length=255)
    amount: Optional[float] = None
    name: str = Field(..., min_length=1, max_length=200)
    email: str = Field(..., min_length=3, max_length=255)
    phone: str = Field(..., min_length=10, max_length=20)
    quantity: int = Field(default=1, ge=1, le=40)
    club: str = Field(default="", max_length=200)
    position: str = Field(default="", max_length=80)
    food: str = Field(default="", max_length=80)
    gstin: str = Field(default="", max_length=20)
    company: str = Field(default="", max_length=120)
    youth: bool = False
    pre: bool = False
    addons: Dict[str, bool] = Field(default_factory=dict)
    extras: List[A360ExtraBody] = Field(default_factory=list)


@public_router.get("/api/landing/action-360/ticket-layout")
async def a360_ticket_layout(event_id: Optional[str] = None, db: Session = Depends(get_db)):
    """Official Action 360 host canvas only — never another organizer's ticket design."""
    from Services.ticket_pdf import a360_host_ticket_layout

    layout = a360_host_ticket_layout(db, event_id)
    return {"ticket_layout": layout}


@public_router.post("/api/landing/action-360/create-order")
async def a360_create_order(
    payload: A360CheckoutBody,
    request: Request,
    db: Session = Depends(get_db),
    _user: Optional[User] = Depends(get_current_user_optional),
):
    """Create a Razorpay order for Action 360 without changing the browser login."""
    limit_payment(request)
    email = _guest_email(payload.email)
    phone = _in_phone(payload.phone)
    if not email or not phone:
        raise HTTPException(status_code=400, detail="Enter a valid email and 10-digit mobile number.")
    gstin, company = _validate_a360_billing(payload.gstin, payload.company)
    guest = _ensure_guest_attendee(db, email=email, phone=phone, name=payload.name)
    content = copy.deepcopy(DEFAULT_CONTENT)
    row = _row_or_none(db, "action-360")
    if row and row.published_json:
        content = _sanitize_content(row.published_json)
    lines = _a360_ticket_lines(
        content,
        qty=payload.quantity,
        youth=payload.youth,
        pre=payload.pre,
        primary_name=payload.name,
        extras=payload.extras,
        club=payload.club,
        position=payload.position,
        food=payload.food,
        email=email,
        phone=phone,
        gstin=gstin,
        company=company,
        addons=payload.addons,
    )
    from APIs.payments import _razorpay_client

    client, key_id = _razorpay_client()
    primary_flags = _normalize_addon_flags(payload.addons, youth=payload.youth, pre=payload.pre)
    try:
        order = client.order.create(
            {
                "amount": int(payload.amount),
                "currency": "INR",
                "receipt": ("a360_" + secrets.token_hex(8))[:40],
                "payment_capture": 1,
                "notes": {
                    "landing": "action-360",
                    "guest_id": guest.customer_id,
                    "guest_email": email,
                    "guest_phone": phone,
                    "guest_name": _clean_str(payload.name, 120),
                    "club": _clean_str(payload.club, 80),
                    "position": _clean_str(payload.position, 40),
                    "food": _clean_str(payload.food, 40),
                    "gstin": gstin,
                    "company": company[:40],
                    "quantity": str(payload.quantity),
                    "youth": "1" if primary_flags.get("youth") else "0",
                    "pre": "1" if primary_flags.get("pre") else "0",
                    "addons": json.dumps(
                        {k: (1 if v else 0) for k, v in list(primary_flags.items())[:12]},
                        separators=(",", ":"),
                    )[:200],
                    **_extras_note_map(_extra_attendees(payload.extras)),
                },
            }
        )
    except Exception as exc:
        logger.exception("Action 360 Razorpay order failed")
        raise HTTPException(status_code=500, detail="Could not create payment order. Please try again.") from exc
    return {
        "order_id": order.get("id"),
        "amount": order.get("amount"),
        "currency": order.get("currency") or "INR",
        "key_id": key_id,
        "guest_id": guest.customer_id,
        "lines": lines,
    }


@public_router.post("/api/landing/action-360/verify-payment")
async def a360_verify_payment(
    payload: A360VerifyBody,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    _user: Optional[User] = Depends(get_current_user_optional),
):
    """Verify payment, attach tickets to the guest attendee, and leave another login alone."""
    limit_payment(request)
    from APIs.payments import _auto_issue_and_deliver, _razorpay_client
    from Models.payment_proof import PaymentProof

    email = _guest_email(payload.email)
    phone = _in_phone(payload.phone)
    if not email or not phone:
        raise HTTPException(status_code=400, detail="Enter a valid email and 10-digit mobile number.")
    guest = _ensure_guest_attendee(db, email=email, phone=phone, name=payload.name)
    client, _key = _razorpay_client()
    try:
        client.utility.verify_payment_signature(
            {
                "razorpay_order_id": payload.razorpay_order_id.strip(),
                "razorpay_payment_id": payload.razorpay_payment_id.strip(),
                "razorpay_signature": payload.razorpay_signature.strip(),
            }
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Payment signature verification failed.") from exc

    content = copy.deepcopy(DEFAULT_CONTENT)
    landing_row = _row_or_none(db, "action-360")
    if landing_row and landing_row.published_json:
        content = _sanitize_content(landing_row.published_json)
    notes: Dict[str, Any] = {}
    try:
        remote_order = client.order.fetch(payload.razorpay_order_id.strip())
        notes = remote_order.get("notes") or {}
    except Exception:
        notes = {}
    youth = payload.youth or str(notes.get("youth") or "") == "1"
    pre = payload.pre or str(notes.get("pre") or "") == "1"
    note_addons: Any = notes.get("addons")
    if isinstance(note_addons, str) and note_addons:
        try:
            note_addons = json.loads(note_addons)
        except Exception:
            note_addons = {}
    addon_flags = _normalize_addon_flags(
        payload.addons or (note_addons if isinstance(note_addons, dict) else {}),
        youth=youth,
        pre=pre,
    )
    try:
        qty = int(notes.get("quantity") or payload.quantity or 1)
    except (TypeError, ValueError):
        qty = payload.quantity or 1
    extras = _merge_a360_extras(payload.extras, notes)
    club = _clean_str(payload.club, 200) or _clean_str(notes.get("club"), 200)
    position = _clean_str(payload.position, 80) or _clean_str(notes.get("position"), 80)
    food = _clean_str(payload.food, 80) or _clean_str(notes.get("food"), 80)
    # Prefer payload values; fall back to order notes. Do not re-block paid orders.
    gstin = _normalize_a360_gstin(_clean_str(payload.gstin, 20) or notes.get("gstin"))
    company = _clean_str(payload.company, 120) or _clean_str(notes.get("company"), 120)
    lines = _a360_ticket_lines(
        content,
        qty=qty,
        youth=bool(addon_flags.get("youth")),
        pre=bool(addon_flags.get("pre")),
        primary_name=payload.name,
        extras=extras,
        club=club,
        position=position,
        food=food,
        email=email,
        phone=phone,
        gstin=gstin,
        company=company,
        addons=addon_flags,
    )

    event = _ensure_a360_public_event(db)
    host_event = _find_a360_host_event(db)
    _ensure_a360_sessions(db, host_event)
    event_id = str(event.id) if event is not None else (str(host_event.event_id) if host_event is not None else None)
    if event is None:
        logger.warning("Action 360 payment stored without a published Event — tickets will not mint until Hosting is published.")
    amount_val = float(payload.amount or 0)
    reg = content.get("registration") if isinstance(content.get("registration"), dict) else {}
    conference_price = float(reg.get("conference_price") or 0)
    youth_price = float(reg.get("youth_price") or 0)
    pre_price = float(reg.get("pre_price") or 0)
    addon_price_by_type: Dict[str, float] = {
        A360_TICKET_MAIN.lower(): conference_price,
        A360_TICKET_YOUTH.lower(): youth_price,
        A360_TICKET_PRE.lower(): pre_price,
    }
    for addon in _registration_addon_defs(content):
        ticket_name = _addon_ticket_type_name(addon).lower()
        addon_price_by_type[ticket_name] = float(addon.get("price") or 0)
        tid = str(addon.get("ticket_type") or "")
        if tid:
            addon_price_by_type[tid.lower()] = float(addon.get("price") or 0)
    tickets_out = []
    payment_id = payload.razorpay_payment_id.strip()
    email_sent = False
    whatsapp_sent = False
    ticket_url = None
    qr_image_url = None
    qr_token = None
    from APIs.admin import public_orders_url, public_ticket_url

    orders_url = public_orders_url()
    for index, line in enumerate(lines):
        ticket_type = _clean_str(line.get("ticket_type"), 100) or A360_TICKET_MAIN
        quantity = max(1, min(int(line.get("quantity") or 1), 40))
        attendee_name = _clean_str(line.get("attendee_name"), 120) or _clean_str(payload.name, 120) or "Guest"
        line_club = _clean_str(line.get("club"), 200)
        line_position = _clean_str(line.get("position"), 80)
        line_food = _clean_str(line.get("food"), 80)
        typed_email = _guest_email(line.get("email")) if line.get("is_extra") else ""
        line_email = typed_email or email
        line_phone = _in_phone(str(line.get("phone") or "")) or phone
        line_gstin = _clean_str(line.get("gstin"), 20)
        line_company = _clean_str(line.get("company"), 120)
        lowered = ticket_type.lower()
        line_amount = float(addon_price_by_type.get(lowered) or 0) * quantity
        if line_amount <= 0:
            if "youth" in lowered:
                line_amount = youth_price * quantity
            elif "pre" in lowered:
                line_amount = pre_price * quantity
            else:
                line_amount = conference_price * quantity
        if index == 0 and amount_val > 0 and line_amount <= 0:
            line_amount = amount_val
        txn = payment_id if index == 0 else f"{payment_id}-{index}"
        answers = a360_field_answers(
            name=attendee_name,
            email=line_email,
            phone=line_phone,
            club=line_club,
            position=line_position,
            food=line_food,
            ticket_type=ticket_type,
            gstin=line_gstin,
            company=line_company,
            source=A360_SOURCE,
        )
        answers["_source"] = A360_SOURCE
        answers["Source"] = "Web"
        line_group_id = f"a360_{payment_id}_{index}"[:64]
        submission_id = _record_a360_attendee(
            db,
            guest=guest,
            event_id=event_id,
            host_event=host_event,
            attendee_name=attendee_name,
            email=line_email,
            phone=line_phone,
            club=line_club,
            position=line_position,
            food=line_food,
            ticket_type=ticket_type,
            ticket_price=line_amount,
            gstin=line_gstin,
            company=line_company,
            group_id=line_group_id,
            attendee_index=index,
            is_buyer=not bool(line.get("is_extra")),
            payment_ref=payment_id,
            buyer_email=email,
        )
        proof_kwargs = {
            "customer_id": guest.customer_id,
            "event_id": event_id,
            "ticket_type": ticket_type,
            "amount": line_amount,
            "quantity": quantity,
            "attendee_count": quantity,
            "attendee_name": attendee_name,
            "attendee_email": line_email,
            "attendee_phone": line_phone,
            "bank_name": "Razorpay",
            "transaction_id": txn[:120],
            "status": "payment_submitted",
            "created_at": utc_now(),
        }
        if answers and hasattr(PaymentProof, "answers_json"):
            proof_kwargs["answers_json"] = answers
        proof = PaymentProof(**proof_kwargs)
        db.add(proof)
        db.commit()
        db.refresh(proof)
        issued = None
        notify_emails = _a360_notify_emails(extra_email=typed_email, buyer_email=email)
        if event_id:
            try:
                issued = _auto_issue_and_deliver(
                    db,
                    proof,
                    submission_id=submission_id,
                    notify_emails=notify_emails,
                )
            except Exception:
                logger.exception("Action 360 ticket issue failed for %s", ticket_type)
            if not issued or not issued.get("qr_token"):
                try:
                    issued = _auto_issue_and_deliver(
                        db,
                        proof,
                        submission_id=None,
                        notify_emails=notify_emails,
                    )
                except Exception:
                    logger.exception("Action 360 ticket retry failed for %s", ticket_type)
        if issued:
            if issued.get("qr_token") and not issued.get("ticket_url"):
                issued["ticket_url"] = public_ticket_url(issued["qr_token"])
            email_sent = email_sent or bool(issued.get("email_sent"))
            whatsapp_sent = whatsapp_sent or bool(issued.get("whatsapp_sent"))
            ticket_url = ticket_url or issued.get("ticket_url")
            qr_image_url = qr_image_url or issued.get("qr_image_url")
            qr_token = qr_token or issued.get("qr_token")
        tickets_out.append(
            {
                "ticket_type": ticket_type,
                "quantity": quantity,
                "payment_id": proof.id,
                "booking_id": (issued or {}).get("booking_id") if issued else None,
                "status": (issued or {}).get("status") if issued else proof.status,
                "ticket_url": (issued or {}).get("ticket_url") if issued else None,
                "qr_image_url": (issued or {}).get("qr_image_url") if issued else None,
                "qr_token": (issued or {}).get("qr_token") if issued else None,
                "email_sent": bool((issued or {}).get("email_sent")) if issued else False,
                "email_to": (issued or {}).get("email_to") if issued else "",
                "whatsapp_sent": bool((issued or {}).get("whatsapp_sent")) if issued else False,
            }
        )

    from APIs.admin import _deliver_ticket as _resend_ticket, _reload_booking

    for ticket_row, line in zip(tickets_out, lines):
        if not line.get("is_extra"):
            continue
        extra_to = _guest_email(line.get("email"))
        notify = _a360_notify_emails(extra_email=extra_to, buyer_email=email)
        bid = ticket_row.get("booking_id")
        if not bid or not notify:
            continue
        emailed = str(ticket_row.get("email_to") or "").lower()
        missing = [addr for addr in notify if addr.lower() not in emailed]
        if not missing:
            continue
        booking = None
        try:
            booking = _reload_booking(db, bid)
        except Exception:
            booking = None
        if booking is None:
            continue
        try:
            delivery = _resend_ticket(
                booking, phone, db=db, notify_emails=notify, send_whatsapp=False
            )
            if delivery:
                ticket_row["email_sent"] = bool(delivery.get("email_sent"))
                ticket_row["email_to"] = delivery.get("email_to") or ticket_row.get("email_to")
                email_sent = email_sent or bool(delivery.get("email_sent"))
        except Exception:
            logger.exception("Action 360 extra ticket email retry failed")

    body = {
        "success": True,
        "guest_id": guest.customer_id,
        "message": "Payment received. Tickets are being prepared for this guest.",
        "tickets": tickets_out,
        "email_sent": email_sent,
        "whatsapp_sent": whatsapp_sent,
        "ticket_url": ticket_url,
        "qr_image_url": qr_image_url,
        "qr_token": qr_token,
        "orders_url": orders_url,
        "session_set": False,
    }
    same_guest = _user is not None and str(getattr(_user, "customer_id", "") or "") == str(guest.customer_id)
    if _user is None or same_guest:
        from APIs.auth import _issue_guest_session

        session = _issue_guest_session(response, guest)
        body["session_set"] = True
        body["user"] = session.get("user")
        body["access_token"] = session.get("access_token") or ""
        body["token_type"] = session.get("token_type") or "bearer"
    return body
