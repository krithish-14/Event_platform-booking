"""Public event URL slugs from the event title.

Published pages stay event-details.html. The address bar uses /{slug}
instead of /event-details?id=<uuid>.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Iterable, Optional

# First path segments that already belong to site pages or assets.
RESERVED_SLUGS = frozenset(
    {
        "",
        "404",
        "about",
        "account-setup",
        "action-360",
        "action-360-conference",
        "action-360-register",
        "admin",
        "admin-invite",
        "admin-portal",
        "agenda",
        "api",
        "assets",
        "a360-pay",
        "category",
        "cdn-cgi",
        "components",
        "css",
        "dashboard",
        "e",
        "event",
        "event-details",
        "events",
        "favicon.ico",
        "forgot-password",
        "functions",
        "gallery",
        "help",
        "host",
        "host-pending",
        "images",
        "index",
        "js",
        "login",
        "makeup-boutique-workshop",
        "movie",
        "movie-ticket",
        "movies",
        "notifications",
        "orders",
        "organizer-dashboard",
        "payment",
        "privacy-policy",
        "profile",
        "published-form",
        "published_form",
        "return-and-refund-policy",
        "robots.txt",
        "scanner",
        "search",
        "seat-booking",
        "services",
        "settings",
        "signup",
        "sitemap",
        "sitemap.xml",
        "terms-and-conditions",
        "thank-you",
        "theatre-dashboard",
        "theatre-setup",
        "theatre-status",
        "ticket-details",
        "uploads",
        "vendor",
        "verify-email",
        "volunteer-invite",
        "volunteer-portal",
        "volunteer-scanner",
        "wishlist",
        "www",
        "_a360-preview-harness",
    }
)


def slugify_event_title(title: str) -> str:
    text = unicodedata.normalize("NFKD", str(title or ""))
    text = text.encode("ascii", "ignore").decode("ascii")
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    text = re.sub(r"-{2,}", "-", text)
    return text[:80]


def is_reserved_event_slug(slug: str) -> bool:
    cleaned = str(slug or "").strip().lower()
    if cleaned in RESERVED_SLUGS:
        return True
    # Admin Hosting websites live at /site-* and must not collide with event URLs.
    if cleaned.startswith("site-"):
        return True
    return False


def _short_id(event_id) -> str:
    return re.sub(r"[^a-z0-9]", "", str(event_id or "").lower())[:8]


def unique_event_slug(db, title: str, event_id, current_slug: Optional[str] = None) -> str:
    """Stable unique slug for this event. Keeps an existing slug when the title still matches."""
    from sqlalchemy import String, cast, func

    from Models.event import Event

    base = slugify_event_title(title) or "event"
    if is_reserved_event_slug(base):
        base = f"event-{base}"
    compact = _short_id(event_id)

    def _taken(slug: str) -> bool:
        if not slug or db is None:
            return False
        q = db.query(Event).filter(func.lower(Event.slug) == slug)
        if compact:
            q = q.filter(
                func.lower(func.replace(cast(Event.id, String), "-", "")) != compact
            )
        return q.first() is not None

    owned = str(current_slug or "").strip().lower()
    if owned and (owned == base or owned.startswith(base + "-")) and not _taken(owned):
        return owned

    if not _taken(base):
        return base
    suffix = compact or "event"
    candidate = f"{base}-{suffix}"[:96]
    if not _taken(candidate):
        return candidate
    n = 2
    while n < 40:
        candidate = f"{base}-{suffix}{n}"[:96]
        if not _taken(candidate):
            return candidate
        n += 1
    return f"{base}-{suffix}{abs(hash(str(event_id))) % 9999}"[:96]


def ensure_event_slug(db, event) -> str:
    """Assign a slug if missing; return the slug to use in public URLs."""
    if event is None:
        return ""
    title = getattr(event, "title", None) or getattr(event, "event_title", None) or ""
    current = (getattr(event, "slug", None) or "").strip().lower() or None
    slug = unique_event_slug(
        db,
        title,
        getattr(event, "id", None) or getattr(event, "event_id", None),
        current,
    )
    if getattr(event, "slug", None) != slug:
        try:
            event.slug = slug
            if db is not None:
                db.flush()
        except Exception:
            return slug
    return slug


def backfill_event_slugs(db, events: Optional[Iterable] = None) -> None:
    """Give published catalog rows a slug the first time they are listed."""
    if db is None:
        return
    changed = False
    for event in events or []:
        if event is None:
            continue
        if (getattr(event, "slug", None) or "").strip():
            continue
        ensure_event_slug(db, event)
        changed = True
    if not changed:
        return
    try:
        db.commit()
    except Exception:
        db.rollback()


def canonical_public_path(event) -> str:
    slug = (getattr(event, "slug", None) or "").strip().strip("/")
    if slug:
        return f"/{slug}"
    event_id = getattr(event, "id", None) or getattr(event, "event_id", None)
    if event_id:
        return f"/event-details?id={event_id}"
    return "/event-details"


def looks_like_event_uuid(value: str) -> bool:
    text = str(value or "").strip()
    return bool(
        re.fullmatch(
            r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}",
            text,
        )
        or re.fullmatch(r"[0-9a-fA-F]{32}", text)
    )
