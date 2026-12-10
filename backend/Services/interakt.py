"""
Interakt WhatsApp template send.

Official spec:
https://www.interakt.shop/resource-center/how-to-send-whatsapp-templates-using-apis-webhooks/

POST https://api.interakt.ai/v1/public/message/
Authorization: Basic <Secret Key from Developer Settings>
Content-Type: application/json

Document-header templates take a public HTTPS PDF URL in headerValues
plus fileName. Delivery webhooks are optional and unused on plans that
do not include webhook configuration.
"""

from __future__ import annotations

import logging
import os
import re
import time
import unicodedata
from typing import Any, Dict, Optional, Sequence, Tuple
from urllib.parse import urlparse

import httpx

logger = logging.getLogger("jod")

INTERAKT_MESSAGE_URL = "https://api.interakt.ai/v1/public/message/"
INTERAKT_TRACK_USER_URL = "https://api.interakt.ai/v1/public/track/users/"
ENV_API_KEY = "INTERAKT_API_KEY"
ENV_TEMPLATE_NAME = "INTERAKT_TEMPLATE_NAME"
ENV_TEMPLATE_LANG = "INTERAKT_TEMPLATE_LANG"
ENV_COUNTRY_CODE = "INTERAKT_COUNTRY_CODE"
ENV_CAMPAIGN_ID = "INTERAKT_CAMPAIGN_ID"
ENV_BUTTON_INDEX = "INTERAKT_BUTTON_INDEX"
ENV_TRACK_SETTLE = "INTERAKT_TRACK_SETTLE_SECONDS"
# jod_ticket_confirmation is approved with 3 body params ({{1}} {{2}} {{3}}).
DEFAULT_BODY_KEYS = ("name", "event_name", "event_date")
DEFAULT_TRACK_SETTLE_SECONDS = 3.0


def _env(name: str, default: str = "") -> str:
    return (os.getenv(name) or default).strip()


def interakt_api_key() -> str:
    return _env(ENV_API_KEY)


def interakt_template_name() -> str:
    return _env(ENV_TEMPLATE_NAME)


def interakt_template_lang() -> str:
    return _env(ENV_TEMPLATE_LANG, "en") or "en"


def interakt_country_code() -> str:
    raw = _env(ENV_COUNTRY_CODE, "+91") or "+91"
    digits = "".join(ch for ch in raw if ch.isdigit())
    if not digits:
        digits = "91"
    return f"+{digits}"


def interakt_configured() -> bool:
    return bool(interakt_api_key() and interakt_template_name())


def split_phone(raw: Optional[str]) -> Tuple[str, str]:
    """Return (countryCode, phoneNumber) per Interakt: local number, no country code, no leading 0."""
    digits = "".join(ch for ch in str(raw or "") if ch.isdigit())
    country = interakt_country_code()
    cc = "".join(ch for ch in country if ch.isdigit())
    if digits.startswith("00"):
        digits = digits[2:]
    if len(digits) == 10:
        return country, digits
    if digits.startswith("0") and len(digits) == 11:
        return country, digits[1:]
    if cc and digits.startswith(cc) and len(digits) > len(cc):
        local = digits[len(cc) :].lstrip("0")
        return country, local or digits[len(cc) :]
    return country, digits.lstrip("0") or digits


# Live Interakt 400: "Body's variable value should not contain any tabs, newline
# or more than 2 consecutive spaces." The same rule is documented on Track User
# traits. Send-template docs do not publish a per-variable max length.
_KEEP_FORMAT = frozenset(("\u200c", "\u200d"))  # ZWNJ (Tamil), ZWJ (emoji)
_FORBIDDEN_BODY_RE = re.compile(r"[\t\r\n]| {2,}")


class InteraktBodyValidationError(ValueError):
    """Raised when template bodyValues would be rejected by Interakt."""


def interakt_body_keys() -> Tuple[str, ...]:
    raw_keys = _env("INTERAKT_BODY_KEYS")
    return tuple(part.strip() for part in raw_keys.split(",") if part.strip()) or DEFAULT_BODY_KEYS


def sanitize_interakt_body_value(value: Any) -> str:
    """Normalize one Interakt/WhatsApp template BODY variable.

    Converts Unicode whitespace and line breaks to a single ASCII space,
    drops other control characters, preserves Tamil, combining marks,
    ZWJ/ZWNJ, punctuation, and emoji. Does not invent placeholder copy
    and does not truncate to an undocumented length.
    """
    if value is None:
        return ""
    text = unicodedata.normalize("NFC", str(value))
    chars: list[str] = []
    for ch in text:
        if ch in _KEEP_FORMAT:
            chars.append(ch)
            continue
        category = unicodedata.category(ch)
        if ch.isspace() or category in ("Zs", "Zl", "Zp"):
            chars.append(" ")
            continue
        if category == "Cc" or category == "Cf":
            continue
        chars.append(ch)
    return re.sub(r" {2,}", " ", "".join(chars)).strip()


def _has_prohibited_controls(text: str) -> bool:
    for ch in text:
        if ch in _KEEP_FORMAT:
            continue
        if unicodedata.category(ch) in ("Cc", "Cf"):
            return True
    return False


def validate_interakt_body_values(
    values: Sequence[str],
    expected_count: Optional[int] = None,
) -> None:
    """Reject bodyValues that Interakt would 400, or that are missing/empty."""
    expected = int(expected_count) if expected_count is not None else len(interakt_body_keys())
    if expected < 1:
        raise InteraktBodyValidationError("approved template requires body variables")
    if len(values) != expected:
        raise InteraktBodyValidationError(
            f"bodyValues count {len(values)} does not match template ({expected})"
        )
    for index, raw in enumerate(values):
        text = str(raw or "")
        if not text:
            raise InteraktBodyValidationError(f"body value {index + 1} is empty")
        if _FORBIDDEN_BODY_RE.search(text) or _has_prohibited_controls(text):
            raise InteraktBodyValidationError(
                f"body value {index + 1} has tabs, newlines, consecutive spaces, or control characters"
            )


def _body_values(merge_info: Optional[Dict[str, str]]) -> list[str]:
    merge = merge_info or {}
    keys = interakt_body_keys()
    values = [sanitize_interakt_body_value(merge.get(key)) for key in keys]
    validate_interakt_body_values(values, len(keys))
    return values


def track_settle_seconds() -> float:
    raw = _env(ENV_TRACK_SETTLE, str(DEFAULT_TRACK_SETTLE_SECONDS))
    try:
        return max(0.0, min(10.0, float(raw)))
    except ValueError:
        return DEFAULT_TRACK_SETTLE_SECONDS


def track_interakt_user(to_phone: str, *, name: str = "") -> bool:
    """Create/update the Interakt contact before a template send.

    Template 201 can still stay queued when the phone is not in Interakt.
    """
    if not interakt_configured():
        return False
    country, phone = split_phone(to_phone)
    if not phone:
        return False
    traits: Dict[str, Any] = {"whatsapp_opted_in": True}
    clean_name = sanitize_interakt_body_value(name)
    if clean_name:
        traits["name"] = clean_name[:80]
    payload = {
        "countryCode": country,
        "phoneNumber": phone,
        "traits": traits,
    }
    headers = {
        "Authorization": f"Basic {interakt_api_key()}",
        "Content-Type": "application/json",
    }
    try:
        res = httpx.post(INTERAKT_TRACK_USER_URL, headers=headers, json=payload, timeout=20)
        ok = 200 <= res.status_code < 300
        logger.info(
            "interakt_track_user phone_suffix=%s status=%s",
            phone[-4:] if len(phone) >= 4 else "",
            res.status_code,
            extra={"endpoint": INTERAKT_TRACK_USER_URL},
        )
        return ok
    except Exception:
        logger.exception(
            "interakt_track_user_error",
            extra={"endpoint": INTERAKT_TRACK_USER_URL},
        )
        return False


def build_template_payload(
    *,
    to_phone: str,
    merge_info: Optional[Dict[str, str]] = None,
    document_url: str = "",
    document_filename: str = "ticket.pdf",
    callback_data: str = "",
    ticket_token: str = "",
) -> Dict[str, Any]:
    country, phone = split_phone(to_phone)
    template: Dict[str, Any] = {
        "name": interakt_template_name(),
        "languageCode": interakt_template_lang(),
        "bodyValues": _body_values(merge_info),
    }
    url = (document_url or "").strip()
    if url:
        template["headerValues"] = [url]
        fname = (document_filename or "ticket.pdf").strip() or "ticket.pdf"
        template["fileName"] = fname.replace("\\", "/").split("/")[-1][:120]
    token = (ticket_token or "").strip()
    button_index = _env(ENV_BUTTON_INDEX)
    if token and button_index:
        template["buttonValues"] = {button_index: [token[:512]]}
    payload: Dict[str, Any] = {
        "countryCode": country,
        "phoneNumber": phone,
        "type": "Template",
        "template": template,
    }
    callback = (callback_data or "").strip()[:512]
    if callback:
        payload["callbackData"] = callback
    campaign = _env(ENV_CAMPAIGN_ID)
    if campaign:
        payload["campaignId"] = campaign
    return payload


def send_interakt_template(
    to_phone: str,
    *,
    merge_info: Optional[Dict[str, str]] = None,
    document_url: str = "",
    document_filename: str = "ticket.pdf",
    callback_data: str = "",
    ticket_token: str = "",
) -> Tuple[bool, str, Optional[str]]:
    """
    Send an approved Interakt template.

    Returns (sent, channel, message_id). Does not log the API key or full payload.
    """
    channel = "interakt-template"
    if not interakt_configured():
        return False, channel, None
    country, phone = split_phone(to_phone)
    if not phone:
        return False, channel, None
    url = (document_url or "").strip()
    if not url:
        logger.warning(
            "interakt_send_skipped_no_pdf",
            extra={"endpoint": INTERAKT_MESSAGE_URL},
        )
        return False, channel, None

    try:
        payload = build_template_payload(
            to_phone=to_phone,
            merge_info=merge_info,
            document_url=url,
            document_filename=document_filename,
            callback_data=callback_data,
            ticket_token=ticket_token,
        )
    except InteraktBodyValidationError as exc:
        logger.warning(
            "interakt_send_rejected_invalid_body %s",
            exc,
            extra={"endpoint": INTERAKT_MESSAGE_URL},
        )
        return False, channel, None

    tracked = track_interakt_user(to_phone, name=str((merge_info or {}).get("name") or ""))
    settle = track_settle_seconds()
    if tracked and settle:
        # Track User returns 202 before the contact is queryable. Sending the
        # template in the same instant stays queued and never reaches WhatsApp.
        time.sleep(settle)

    headers = {
        "Authorization": f"Basic {interakt_api_key()}",
        "Content-Type": "application/json",
    }
    try:
        parsed = urlparse(url)
        pdf_host = (parsed.netloc or "")[:120]
        pdf_path = (parsed.path or "")[:180]
        logger.info(
            "interakt_send template=%s phone_suffix=%s pdf_host=%s pdf_path=%s",
            interakt_template_name(),
            phone[-4:] if len(phone) >= 4 else "",
            pdf_host,
            pdf_path,
            extra={"endpoint": INTERAKT_MESSAGE_URL},
        )
        res = httpx.post(INTERAKT_MESSAGE_URL, headers=headers, json=payload, timeout=45)
        body = (res.text or "")[:400]
        data: Any = {}
        try:
            data = res.json()
        except Exception:
            data = {}
        message_id = ""
        result_ok = False
        if isinstance(data, dict):
            message_id = str(data.get("id") or "").strip()
            result_ok = data.get("result") is True
        if 200 <= res.status_code < 300 and result_ok:
            logger.info(
                "interakt_queued message_id=%s phone_suffix=%s",
                message_id or "",
                phone[-4:] if len(phone) >= 4 else "",
                extra={"endpoint": INTERAKT_MESSAGE_URL},
            )
            return True, channel, message_id or None
        logger.warning(
            "interakt_send_failed status=%s body=%s",
            res.status_code,
            body,
            extra={"endpoint": INTERAKT_MESSAGE_URL},
        )
    except Exception:
        logger.exception("interakt_send_error", extra={"endpoint": INTERAKT_MESSAGE_URL})
    return False, channel, None
