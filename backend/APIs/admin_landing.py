"""
Action 360 landing CMS.

Public GET hydrates the conference + register pages.
Admin GET/PUT/publish/image run only for signed-in admins.
"""

from __future__ import annotations

import copy
import json
from datetime import datetime
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from Authentication.dependencies import get_current_admin
from Models.admin_landing_page import AdminLandingPage
from Models.base import get_db
from Models.user import User
from Services.file_storage import store_public_image
from Services.rate_limit import limit_admin
from Utils.categories import (
    INVALID_IMAGE_SIZE_MESSAGE,
    INVALID_IMAGE_TYPE_MESSAGE,
    MAX_IMAGE_BYTES,
    is_allowed_image_bytes,
    is_allowed_image_filename,
)

ALLOWED_SLUGS = {"action-360"}
MAX_STR = 4000
MAX_LIST = 80
MAX_MEMBERS = 400

DEFAULT_CONTENT: Dict[str, Any] = {
    "page_title": "Action 360 Conference | Goa, India",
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
        "eyebrow": "Goa · India · 2026",
        "lead": "Celebrate Leadership & Service",
        "cta_label": "Register Now",
        "logo_url": "images/action-360/logo-action-360-clear.png",
        "logo_alt": "Action 360°",
    },
    "about": {
        "slides": [
            {
                "title": "Action 360 Conference",
                "meta": "6 & 7 March 2027",
                "desc": "A two-day Rotary District Conference featuring inspiring leaders, business insights, skill workshops, panel discussions, and entertainment. A gathering of diverse perspectives and experiences, bringing people together for new connections and fresh ideas.",
                "label": "Global Networking",
                "cta": "Register now",
                "cta_href": "action-360-register.html",
            },
            {
                "title": "Youth Conference",
                "meta": "6th March 2027 | 9:00 AM – 5:00 PM",
                "desc": "A day for young minds to learn, share ideas, build connections, and gain new perspectives through engaging sessions and shared experiences.\n\nRegistration Fee: ₹1,999 (Lunch Included)",
                "label": "Youth Conference",
                "cta": "Register now",
                "cta_href": "action-360-register.html",
            },
            {
                "title": "Pre-Conference Evening",
                "meta": "6th March 2027 | Evening",
                "desc": "An evening to connect, unwind, and kick off the Action 360 Conference with fellow Rotarians and participants.\n\nRegistration Fee: ₹1,499",
                "label": "Pre-Conference Evening",
                "cta": "Register now",
                "cta_href": "action-360-register.html",
            },
            {
                "title": "Action 360 Conference",
                "meta": "7th March 2027 | Full Day",
                "desc": "A day of inspiring sessions, fresh perspectives, and meaningful connections with Rotary members, business leaders, and professionals.\n\nRegistration Fee: ₹4,999",
                "label": "Conference Day",
                "cta": "Register now",
                "cta_href": "action-360-register.html",
            },
        ]
    },
    "venue": {
        "eyebrow": "The Venue",
        "slides": [
            {
                "src": "images/venue/venue-1.png",
                "alt": "Hotel exterior at dusk",
                "title": "Hotel Exterior",
                "lead": "A grand dusk view of the venue — illuminated facades and a skyline made for Action 360.",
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
        "date_line": "6 & 7 · December · 2026",
        "ticket_title": "Conference",
        "points": [
            "Youth Conference — 6 December morning · 9:00 AM – 5:00 PM",
            "Pre-conference — 6 December evening · 6:00 PM – 10:00 PM",
            "Conference — 7 December morning",
        ],
        "category": "Delegate",
        "price_note": "Conference ticket ₹4,999/- inclusive of GST. Youth Conference and Pre-conference can be added during registration.",
        "conference_price": 4999,
        "youth_price": 1999,
        "pre_price": 1499,
        "youth_label": "Youth conference",
        "pre_label": "Pre conference",
        "ticket_date": "7 December 2026",
        "register_brand": "Action 360 Conference",
        "register_meta": "Goa · 6th – 7th December, 2026",
        "register_chip": "Goa, India",
        "help_phone": "9150904455",
        "positions": ["Rotarian", "ANN", "Annette", "Rotaractor", "Interactor"],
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
        "title": "Action 360 Conference",
        "copy": "A gathering of Rotary leaders and change-makers — hosted with JOD Events.",
        "phone": "9150904455",
        "email": "contact@jodevents.com",
    },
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


def _require_slug(slug: str) -> str:
    clean = (slug or "").strip().lower()
    if clean not in ALLOWED_SLUGS:
        raise HTTPException(status_code=404, detail="Unknown landing page.")
    return clean


def _clean_str(value: Any, limit: int = MAX_STR) -> str:
    text = str(value if value is not None else "").replace("\x00", "").strip()
    lowered = text.lower()
    if "javascript:" in lowered or "<script" in lowered:
        return ""
    return text[:limit]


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
        if host in {"assets.jodevents.com", "api.jodevents.com", "jodevents.com", "www.jodevents.com"}:
            return text
        if parsed.path.startswith("/api/media/"):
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


def _clean_str_list(value: Any, limit: int = MAX_LIST, item_limit: int = 200) -> List[str]:
    if not isinstance(value, list):
        return []
    out: List[str] = []
    for item in value[:limit]:
        cleaned = _clean_str(item, item_limit)
        if cleaned:
            out.append(cleaned)
    return out


def _is_legacy_about(slides: Any) -> bool:
    if not isinstance(slides, list) or not slides:
        return True
    first = slides[0] if isinstance(slides[0], dict) else {}
    meta = str(first.get("meta") or "")
    if "February" in meta:
        return True
    titles = [str((row or {}).get("title") or "") for row in slides if isinstance(row, dict)]
    return "Leadership Learning" in titles or "A Goa Experience" in titles


def _sanitize_content(raw: Any) -> Dict[str, Any]:
    src = raw if isinstance(raw, dict) else {}
    base = copy.deepcopy(DEFAULT_CONTENT)

    header = src.get("header") if isinstance(src.get("header"), dict) else {}
    logos_in = header.get("logos") if isinstance(header.get("logos"), list) else None
    if logos_in is not None:
        logos = []
        for item in logos_in[:6]:
            row = item if isinstance(item, dict) else {}
            logos.append(
                {
                    "src": _clean_url(row.get("src")) or "",
                    "alt": _clean_str(row.get("alt"), 120),
                }
            )
        while len(logos) < 3:
            logos.append({"src": "", "alt": ""})
        base["header"]["logos"] = logos[:3]
    if header.get("cta_label") is not None:
        base["header"]["cta_label"] = _clean_str(header.get("cta_label"), 40) or base["header"]["cta_label"]

    hero = src.get("hero") if isinstance(src.get("hero"), dict) else {}
    for key in ("eyebrow", "lead", "cta_label", "logo_alt"):
        if hero.get(key) is not None:
            base["hero"][key] = _clean_str(hero.get(key), 240 if key != "lead" else 400)
    if hero.get("logo_url") is not None:
        base["hero"]["logo_url"] = _clean_url(hero.get("logo_url")) or base["hero"]["logo_url"]

    about = src.get("about") if isinstance(src.get("about"), dict) else {}
    slides_in = about.get("slides") if isinstance(about.get("slides"), list) else None
    if slides_in is not None:
        slides = []
        for item in slides_in[:4]:
            row = item if isinstance(item, dict) else {}
            slides.append(
                {
                    "title": _clean_str(row.get("title"), 120),
                    "meta": _clean_str(row.get("meta"), 160),
                    "desc": _clean_str(row.get("desc"), 800),
                    "label": _clean_str(row.get("label"), 80),
                    "cta": _clean_str(row.get("cta"), 80),
                    "cta_href": _clean_str(row.get("cta_href"), 80) or "#schedule",
                }
            )
        if slides:
            base["about"]["slides"] = slides
    if _is_legacy_about(base["about"]["slides"]):
        base["about"]["slides"] = copy.deepcopy(DEFAULT_CONTENT["about"]["slides"])

    venue = src.get("venue") if isinstance(src.get("venue"), dict) else {}
    if venue.get("eyebrow") is not None:
        base["venue"]["eyebrow"] = _clean_str(venue.get("eyebrow"), 80)
    venue_slides = venue.get("slides") if isinstance(venue.get("slides"), list) else None
    if venue_slides is not None:
        slides = []
        for item in venue_slides[:8]:
            row = item if isinstance(item, dict) else {}
            slides.append(
                {
                    "src": _clean_url(row.get("src")),
                    "alt": _clean_str(row.get("alt"), 160),
                    "title": _clean_str(row.get("title"), 120),
                    "lead": _clean_str(row.get("lead"), 400),
                }
            )
        if slides:
            base["venue"]["slides"] = slides

    registration = src.get("registration") if isinstance(src.get("registration"), dict) else {}
    for key in (
        "eyebrow",
        "section_title",
        "date_line",
        "ticket_title",
        "category",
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
    for key in ("title", "copy", "phone", "email"):
        if footer.get(key) is not None:
            base["footer"][key] = _clean_str(footer.get(key), 400)

    if src.get("page_title") is not None:
        base["page_title"] = _clean_str(src.get("page_title"), 160) or base["page_title"]

    return base


def _payload(
    *,
    slug: str,
    content: Dict[str, Any],
    published: Optional[Dict[str, Any]] = None,
    published_at: Optional[datetime] = None,
    updated_at: Optional[datetime] = None,
    source: str = "defaults",
) -> Dict[str, Any]:
    return {
        "slug": slug,
        "page_url": "action-360-conference.html",
        "register_url": "action-360-register.html",
        "content": content,
        "published_content": published,
        "published_at": published_at.isoformat() + "Z" if published_at else None,
        "updated_at": updated_at.isoformat() + "Z" if updated_at else None,
        "source": source,
    }


def _row_or_none(db: Session, slug: str) -> Optional[AdminLandingPage]:
    return db.query(AdminLandingPage).filter(AdminLandingPage.slug == slug).first()


@public_router.get("/api/landing/{slug}")
def get_public_landing(slug: str, db: Session = Depends(get_db)):
    slug = _require_slug(slug)
    row = _row_or_none(db, slug)
    if row and row.published_json:
        content = _sanitize_content(row.published_json)
        payload = _payload(
            slug=slug,
            content=content,
            published=content,
            published_at=row.published_at,
            updated_at=row.updated_at,
            source="published",
        )
    else:
        content = copy.deepcopy(DEFAULT_CONTENT)
        payload = _payload(slug=slug, content=content, published=content, source="defaults")
    return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})


@admin_router.get("/{slug}")
def get_admin_landing(
    slug: str,
    db: Session = Depends(get_db),
    _admin: User = Depends(get_current_admin),
):
    slug = _require_slug(slug)
    row = _row_or_none(db, slug)
    defaults = copy.deepcopy(DEFAULT_CONTENT)
    if not row:
        return _payload(slug=slug, content=defaults, published=None, source="defaults")
    draft = _sanitize_content(row.draft_json or defaults)
    published = _sanitize_content(row.published_json) if row.published_json else None
    return _payload(
        slug=slug,
        content=draft,
        published=published,
        published_at=row.published_at,
        updated_at=row.updated_at,
        source="draft" if row.draft_json else "defaults",
    )


def _upsert_row(db: Session, slug: str, admin: User) -> AdminLandingPage:
    row = _row_or_none(db, slug)
    if row:
        return row
    row = AdminLandingPage(
        slug=slug,
        title="Action 360 Conference",
        draft_json=copy.deepcopy(DEFAULT_CONTENT),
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
    content = _sanitize_content(body.content)
    row = _upsert_row(db, slug, admin)
    row.draft_json = content
    row.updated_by_email = (admin.email or "").lower()
    row.updated_by_customer_id = admin.customer_id
    row.updated_at = datetime.utcnow()
    if body.publish:
        row.published_json = json.loads(json.dumps(content))
        row.published_at = datetime.utcnow()
    db.commit()
    db.refresh(row)
    published = _sanitize_content(row.published_json) if row.published_json else None
    return _payload(
        slug=slug,
        content=content,
        published=published,
        published_at=row.published_at,
        updated_at=row.updated_at,
        source="published" if body.publish else "draft",
    )


@admin_router.post("/{slug}/publish")
def publish_admin_landing(
    slug: str,
    db: Session = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    slug = _require_slug(slug)
    row = _upsert_row(db, slug, admin)
    content = _sanitize_content(row.draft_json or DEFAULT_CONTENT)
    row.draft_json = content
    row.published_json = json.loads(json.dumps(content))
    row.published_at = datetime.utcnow()
    row.updated_by_email = (admin.email or "").lower()
    row.updated_by_customer_id = admin.customer_id
    row.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(row)
    return _payload(
        slug=slug,
        content=content,
        published=content,
        published_at=row.published_at,
        updated_at=row.updated_at,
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
