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
from typing import Any, Dict, Optional, Tuple

import httpx

logger = logging.getLogger("jod")

INTERAKT_MESSAGE_URL = "https://api.interakt.ai/v1/public/message/"
ENV_API_KEY = "INTERAKT_API_KEY"
ENV_TEMPLATE_NAME = "INTERAKT_TEMPLATE_NAME"
ENV_TEMPLATE_LANG = "INTERAKT_TEMPLATE_LANG"
ENV_COUNTRY_CODE = "INTERAKT_COUNTRY_CODE"
ENV_CAMPAIGN_ID = "INTERAKT_CAMPAIGN_ID"
ENV_BUTTON_INDEX = "INTERAKT_BUTTON_INDEX"
# jod_ticket_confirmation is approved with 3 body params ({{1}} {{2}} {{3}}).
DEFAULT_BODY_KEYS = ("name", "event_name", "event_date")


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


_PARAM_FALLBACK = {
    "name": "Guest",
    "event_name": "your event",
    "event_date": "TBA",
    "booking_ref": "JOD-00000000",
}


def _wa_param(value: str, fallback: str = "-") -> str:
    """Interakt rejects tabs, newlines, and more than two consecutive spaces."""
    text = re.sub(r"[\t\r\n]+", " ", str(value or ""))
    text = re.sub(r" {2,}", " ", text).strip()
    return (text[:1024] or fallback)[:1024]


def _body_values(merge_info: Optional[Dict[str, str]]) -> list[str]:
    merge = merge_info or {}
    raw_keys = _env("INTERAKT_BODY_KEYS")
    keys = tuple(part.strip() for part in raw_keys.split(",") if part.strip()) or DEFAULT_BODY_KEYS
    return [_wa_param(str(merge.get(key) or ""), _PARAM_FALLBACK.get(key, "-")) for key in keys]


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

    payload = build_template_payload(
        to_phone=to_phone,
        merge_info=merge_info,
        document_url=url,
        document_filename=document_filename,
        callback_data=callback_data,
        ticket_token=ticket_token,
    )
    headers = {
        "Authorization": f"Basic {interakt_api_key()}",
        "Content-Type": "application/json",
    }
    try:
        logger.info(
            "interakt_send",
            extra={
                "endpoint": INTERAKT_MESSAGE_URL,
                "template": interakt_template_name(),
                "country": country,
                "phone_suffix": phone[-4:] if len(phone) >= 4 else "",
                "has_document": True,
            },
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
                "interakt_queued",
                extra={"endpoint": INTERAKT_MESSAGE_URL, "message_id": message_id or ""},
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
