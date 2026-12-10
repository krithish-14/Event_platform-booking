"""Action 360 landing-registration fields that can appear on ticket canvas."""

from __future__ import annotations

import re
from typing import Any, Dict, List

TICKET_QUESTIONS: List[Dict[str, str]] = [
    {"id": "a360_club", "title": "Club", "type": "text"},
    {"id": "a360_position", "title": "Position", "type": "text"},
    {"id": "a360_food", "title": "Food preference", "type": "text"},
]

# Canvas fields look up by question id, label, and a few human aliases.
_NAME_ALIASES = (
    "a360_name",
    "Name",
    "name",
    "Attendee Name",
    "Full Name",
    "Member Full Name",
)
_CLUB_ALIASES = (
    "a360_club",
    "Club",
    "club",
    "Club Name",
    "club_name",
    "Club Name (Club ID)",
    "Rotary Club",
    "District and Club",
)
_POSITION_ALIASES = ("a360_position", "Position", "position", "Designation")
_FOOD_ALIASES = ("a360_food", "Food preference", "Food", "food", "Meal")
_TICKET_TYPE_ALIASES = ("_ticket_type", "Ticket Type", "ticket_type", "Ticket")

# These categories have no club input on register. Print the category on the
# ticket club field instead of the canvas sample ("Rotary Club of Panaji").
CATEGORIES_WITHOUT_CLUB = frozenset({"ann", "guest", "interactor"})


def club_display_value(club: str = "", position: str = "") -> str:
    """Club name for the ticket, or ANN / Guest when that category has no club field."""
    text = str(club or "").strip()
    if text:
        return text
    cat = str(position or "").strip()
    if cat.lower() in CATEGORIES_WITHOUT_CLUB:
        return cat
    return ""


def field_answers(
    *,
    name: str = "",
    email: str = "",
    phone: str = "",
    club: str = "",
    position: str = "",
    food: str = "",
    ticket_type: str = "",
    gstin: str = "",
    company: str = "",
    source: str = "",
) -> Dict[str, Any]:
    """Keys ticket canvas / PDF lookup by question id and human label."""
    out: Dict[str, Any] = {}

    def _put(qid: str, label: str, value: str) -> None:
        text = str(value or "").strip()
        if not text:
            return
        out[qid] = text
        out[label] = text
        out[label.lower()] = text

    def _alias(keys: tuple, value: str) -> None:
        text = str(value or "").strip()
        if not text:
            return
        for key in keys:
            if key and not out.get(key):
                out[key] = text

    if name:
        _put("a360_name", "Name", name)
        _alias(_NAME_ALIASES, name)
    if email:
        _put("a360_email", "Email", email)
        out["Email Address"] = str(email).strip()
    if phone:
        _put("a360_phone", "Phone", phone)
        out["Number"] = str(phone).strip()
        out["Mobile"] = str(phone).strip()
    club_value = club_display_value(club, position)
    if club_value:
        _put("a360_club", "Club", club_value)
        _alias(_CLUB_ALIASES, club_value)
    if position:
        _put("a360_position", "Position", position)
        _alias(_POSITION_ALIASES, position)
    if food:
        _put("a360_food", "Food preference", food)
        _alias(_FOOD_ALIASES, food)
    if ticket_type:
        _alias(_TICKET_TYPE_ALIASES, ticket_type)
    if gstin:
        _put("a360_gstin", "GSTIN", gstin)
    if company:
        _put("a360_company", "Company Name", company)
        out["Company"] = str(company).strip()
    if source:
        label = str(source).strip()
        out["_source"] = label.lower()
        out["Source"] = label
    return out


def enrich_ticket_answers(
    answers: Any,
    *,
    name: str = "",
    email: str = "",
    phone: str = "",
    club: str = "",
    position: str = "",
    food: str = "",
    ticket_type: str = "",
) -> Dict[str, Any]:
    """Fill canvas aliases without overwriting a real registration answer."""
    merged: Dict[str, Any] = dict(answers) if isinstance(answers, dict) else {}
    resolved_position = position or str(merged.get("Position") or merged.get("a360_position") or "")
    extra = field_answers(
        name=name or str(merged.get("Name") or merged.get("a360_name") or ""),
        email=email or str(merged.get("Email") or merged.get("a360_email") or ""),
        phone=phone or str(merged.get("Phone") or merged.get("a360_phone") or ""),
        club=club_display_value(
            club or str(merged.get("Club") or merged.get("a360_club") or ""),
            resolved_position,
        ),
        position=resolved_position,
        food=food or str(merged.get("Food preference") or merged.get("a360_food") or ""),
        ticket_type=ticket_type or str(merged.get("_ticket_type") or merged.get("Ticket Type") or ""),
    )
    for key, value in extra.items():
        if value and not str(merged.get(key) or "").strip():
            merged[key] = value
    return merged


def is_action360_title(title: str) -> bool:
    compact = re.sub(r"[^a-z0-9]+", "", str(title or "").lower())
    return "action360" in compact


def title_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").lower())


def titles_are_same_event(left: str, right: str) -> bool:
    """Match the same event across host/catalog naming — without merging distinct editions.

    Action 360 only: hosting is often 'Rotary … Conference' while the catalog is
    'ACTION 360 - Rotary …'. Substring matching stays limited to that case so
    'ROTARY BUSINESS MEET' does not absorb 'Rotary Business Meet 2.0'.
    """
    a, b = title_key(left), title_key(right)
    if not a or not b:
        return False
    if a == b:
        return True
    left_a360 = is_action360_title(left)
    right_a360 = is_action360_title(right)
    if left_a360 and right_a360:
        return True
    # Catalog/host drift for Action 360 only (one side may omit "Action 360").
    if left_a360 or right_a360:
        return min(len(a), len(b)) >= 16 and (a in b or b in a)
    return False
