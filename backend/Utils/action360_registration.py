"""Action 360 landing-registration fields that can appear on ticket canvas."""

from __future__ import annotations

from typing import Any, Dict, List

TICKET_QUESTIONS: List[Dict[str, str]] = [
    {"id": "a360_club", "title": "Club", "type": "text"},
    {"id": "a360_position", "title": "Position", "type": "text"},
    {"id": "a360_food", "title": "Food preference", "type": "text"},
]


def field_answers(
    *,
    name: str = "",
    email: str = "",
    phone: str = "",
    club: str = "",
    position: str = "",
    food: str = "",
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

    if name:
        _put("a360_name", "Name", name)
    if email:
        _put("a360_email", "Email", email)
        out["Email Address"] = str(email).strip()
    if phone:
        _put("a360_phone", "Phone", phone)
        out["Number"] = str(phone).strip()
        out["Mobile"] = str(phone).strip()
    if club:
        _put("a360_club", "Club", club)
    if position:
        _put("a360_position", "Position", position)
    if food:
        _put("a360_food", "Food preference", food)
    return out


def is_action360_title(title: str) -> bool:
    return "action 360" in str(title or "").strip().lower()
