"""
WhatsApp ticket delivery.

Priority:
1. Interakt template with a public ticket PDF URL (when INTERAKT_API_KEY is set)
2. Zoho CPaaS / Zepto WhatsApp approved template (booking confirmation)
3. Meta Cloud API free-form text/image
4. Twilio WhatsApp
5. wa.me deep link for the admin to send manually
"""

from __future__ import annotations

import base64
import os
import subprocess
import tempfile
from typing import Any, Dict, Optional, Tuple
from urllib.parse import quote, urlparse

import httpx


# Body variables for the approved text + "View ticket" WhatsApp template.
# Template copy:
#   Hi {{name}}, your ticket for {{event_name}} on {{event_date}} is confirmed.
#   Your booking reference is {{booking_ref}}. View it in your orders.
# Button: View ticket (dynamic URL — also send ticket_url / ticket_token).
BOOKING_TEMPLATE_MERGE_KEYS = ("name", "event_name", "event_date", "booking_ref")


def _safe_print(msg: str) -> None:
    try:
        print(msg, flush=True)
    except Exception:
        pass


def normalize_whatsapp_number(raw: Optional[str]) -> str:
    digits = "".join(ch for ch in str(raw or "") if ch.isdigit())
    if not digits:
        return ""
    if len(digits) == 10:
        return "91" + digits
    if digits.startswith("0") and len(digits) == 11:
        return "91" + digits[1:]
    if digits.startswith("00"):
        return digits[2:]
    return digits


def should_send_ticket_whatsapp(*, already_issued: bool, resend: bool = False) -> bool:
    """Send WhatsApp on first ticket issue only.

    A later verify/retry must not POST Interakt again. HTTP 201 means queued,
    not delivered — still do not auto-retry. Explicit admin resend is allowed.
    """
    return (not bool(already_issued)) or bool(resend)


def whatsapp_delivery_status(*, sent: bool, channel: str = "") -> str:
    """UI status. Interakt HTTP 201 is queued, not WhatsApp-delivered."""
    ch = (channel or "").strip().lower()
    if ch.startswith("skipped"):
        return "skipped"
    if sent and "interakt" in ch:
        return "queued"
    if sent:
        return "sent"
    return "failed"


def unique_whatsapp_destinations(*raw_phones: Optional[str]) -> list[str]:
    """First occurrence of each 10-digit WhatsApp identity. Skips empty values."""
    seen: set[str] = set()
    destinations: list[str] = []
    for raw in raw_phones:
        normalized = normalize_whatsapp_number(raw)
        if len(normalized) < 10:
            continue
        key = normalized[-10:]
        if key in seen:
            continue
        seen.add(key)
        destinations.append(str(raw or "").strip())
    return destinations


def _whatsapp_key(raw: Optional[str]) -> str:
    digits = normalize_whatsapp_number(raw)
    return digits[-10:] if len(digits) >= 10 else ""


def form_delivery_phones(
    *,
    form_phone: Optional[str] = None,
    ticket_phone: Optional[str] = None,
    receiver_phone: Optional[str] = None,
    passed_phone: Optional[str] = None,
    profile_phone: Optional[str] = None,
) -> list[str]:
    """WhatsApp numbers from the registration form only.

    Never adds the login-profile phone as an extra destination. If the form
    number is missing, a caller-supplied number is used only when it is not
    the profile number.
    """
    from_form = unique_whatsapp_destinations(form_phone, ticket_phone, receiver_phone)
    if from_form:
        return from_form
    passed = unique_whatsapp_destinations(passed_phone)
    profile_key = _whatsapp_key(profile_phone)
    if not passed:
        return []
    if profile_key and _whatsapp_key(passed[0]) == profile_key:
        return []
    return passed


def e164_whatsapp_number(raw: Optional[str]) -> str:
    """Return +<country><number> for Zoho CPaaS / Meta template sends."""
    digits = normalize_whatsapp_number(raw)
    if not digits:
        return ""
    return f"+{digits}"


def wa_me_url(phone: str, text: str) -> str:
    number = normalize_whatsapp_number(phone)
    if not number:
        return ""
    return f"https://wa.me/{number}?text={quote(text)}"


def format_booking_id(booking_id: Any) -> str:
    raw = str(booking_id or "").replace("-", "").strip()
    return f"JOD-{(raw[:8] or '00000000').upper()}"


def booking_confirmation_merge_info(
    *,
    name: str,
    event_name: str,
    event_date: str,
    booking_id: Any,
    ticket_url: str = "",
    ticket_type: str = "",
) -> Dict[str, str]:
    """Build merge_info for the approved booking-confirmation WhatsApp template."""
    del ticket_type  # kept for call-site compatibility; not in the new template body
    booking_ref = format_booking_id(booking_id)
    merge: Dict[str, str] = {
        "name": (name or "Guest").strip() or "Guest",
        "event_name": (event_name or "your event").strip() or "your event",
        "event_date": (event_date or "TBA").strip() or "TBA",
        "booking_ref": booking_ref,
    }
    url = (ticket_url or "").strip()
    if url:
        merge["ticket_url"] = url
        # Dynamic URL buttons often need only the token/suffix after a fixed base URL.
        token = ""
        if "token=" in url:
            token = url.split("token=", 1)[-1].split("&", 1)[0].strip()
        elif "/" in url:
            token = url.rstrip("/").rsplit("/", 1)[-1].strip()
        if token:
            merge["ticket_token"] = token
    return merge


def _env_first(*names: str) -> str:
    for name in names:
        value = (os.getenv(name) or "").strip()
        if value:
            return value
    return ""


def zoho_cpaas_api_key() -> str:
    return _env_first(
        "ZOHO_CPAAS_API_KEY",
        "ZEPTO_WHATSAPP_API_KEY",
        "WHATSAPP_CPAAS_API_KEY",
    )


def zoho_cpaas_whatsapp_from() -> str:
    return _env_first(
        "ZOHO_CPAAS_WHATSAPP_FROM",
        "ZEPTO_WHATSAPP_FROM",
        "WHATSAPP_FROM",
    )


def zoho_cpaas_ticket_template_key() -> str:
    return _env_first(
        "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_KEY",
        "WHATSAPP_TEMPLATE_KEY",
        "ZEPTO_WHATSAPP_TEMPLATE_KEY",
    )


def zoho_cpaas_ticket_template_alias() -> str:
    return _env_first(
        "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_ALIAS",
        "WHATSAPP_TEMPLATE_ALIAS",
        "ZEPTO_WHATSAPP_TEMPLATE_ALIAS",
    )


def zoho_cpaas_agent_alias() -> str:
    return _env_first("ZOHO_CPAAS_AGENT_ALIAS")


def zoho_cpaas_whatsapp_test_to() -> str:
    return _env_first("ZOHO_CPAAS_WHATSAPP_TEST_TO")


def whatsapp_template_configured() -> bool:
    try:
        from Services.interakt import interakt_configured

        if interakt_configured():
            return True
    except Exception:
        pass
    key = zoho_cpaas_ticket_template_key()
    alias = zoho_cpaas_ticket_template_alias()
    api_key = zoho_cpaas_api_key()
    sender = zoho_cpaas_whatsapp_from()
    return bool(api_key and sender and (key or alias))


def zepto_whatsapp_api_base() -> str:
    """
    Resolve Zoho CPaaS WhatsApp API base ending in /v1.1.
    Accepts ZOHO_CPAAS_HOST as host root or full base URL.
    """
    raw = _env_first(
        "ZOHO_CPAAS_HOST",
        "ZEPTO_WHATSAPP_API_BASE",
        "ZOHO_CPAAS_API_BASE",
    ) or "https://cpaas.zoho.com/v1.1"
    base = raw.strip().rstrip("/")
    if base.startswith("//"):
        base = f"https:{base}"
    elif "://" not in base:
        base = f"https://{base}"
    if base.endswith("/whatsapp"):
        base = base[: -len("/whatsapp")]
    if not base.endswith("/v1.1"):
        base = f"{base}/v1.1"
    return base


def zepto_whatsapp_auth_header(api_key: str) -> str:
    token = (api_key or "").strip()
    if token.lower().startswith("zoho-enczapikey "):
        return token
    return f"Zoho-enczapikey {token}"


def _extract_file_cache_key(payload: Any) -> str:
    if not isinstance(payload, dict):
        return ""
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    for key_name in ("file_cache_key", "file_key", "key"):
        value = str((data or {}).get(key_name) or "").strip()
        if value:
            return value
    return ""


def _multipart_file_body(
    *,
    field_name: str,
    filename: str,
    content: bytes,
    content_type: str,
) -> Tuple[str, bytes]:
    """Build a multipart/form-data body with a known Content-Length."""
    boundary = f"----JodFormBoundary{os.urandom(12).hex()}"
    header = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n"
        f"\r\n"
    ).encode("ascii")
    footer = f"\r\n--{boundary}--\r\n".encode("ascii")
    return boundary, header + content + footer


def _parse_upload_response(status_code: int, text: str, *, via: str, name: str) -> Optional[str]:
    body = (text or "")[:500]
    try:
        import json as _json

        data = _json.loads(text or "{}")
    except Exception:
        data = {}
    key = _extract_file_cache_key(data if isinstance(data, dict) else {})
    if key:
        _safe_print(f"[WHATSAPP] file uploaded via {via} name={name} key={key[:28]}…")
        return key
    if isinstance(data, dict) and data.get("error"):
        _safe_print(f"[WHATSAPP] file upload failed via {via}: {body}")
        return None
    if 200 <= status_code < 300:
        _safe_print(f"[WHATSAPP] file upload missing file_cache_key via {via}: {body}")
    else:
        _safe_print(f"[WHATSAPP] file upload failed via {via} {status_code}: {body}")
    return None


def upload_cpaas_file(
    content: bytes,
    filename: str = "ticket.pdf",
    *,
    content_type: str = "application/pdf",
) -> Optional[str]:
    """
    Upload bytes to Zoho CPaaS File Cache and return file_cache_key.

    Required for DOCUMENT-header WhatsApp templates so each booking gets the
    real ticket PDF instead of the template's sample document.

    Working clients (ZeptoMail / CPaaS SDKs) POST the raw file bytes with
    Content-Type set to the file MIME type — not multipart/form-data. Multipart
    consistently returns UE_104 ("File with empty content") on cpaas.zoho.in.
    """
    api_key = zoho_cpaas_api_key()
    raw = bytes(content) if isinstance(content, (bytes, bytearray)) else b""
    if not api_key or not raw:
        _safe_print("[WHATSAPP] file upload skipped: missing api key or empty bytes")
        return None
    name = (filename or "ticket.pdf").strip() or "ticket.pdf"
    name = name.replace("\\", "/").split("/")[-1][:120]
    if not name.lower().endswith(".pdf"):
        name = f"{name}.pdf"
    mime = (content_type or "application/pdf").strip() or "application/pdf"
    url = f"{zepto_whatsapp_api_base()}/files"
    auth = zepto_whatsapp_auth_header(api_key)
    agent = zoho_cpaas_agent_alias()
    _safe_print(
        f"[WHATSAPP] uploading file name={name} bytes={len(raw)} magic={raw[:8]!r}"
    )

    upload_url = f"{url}?name={quote(name)}"
    attempts: list[Tuple[str, Dict[str, str], bytes]] = []

    # Primary: raw body + MIME (ZeptoMail / working CPaaS SDK shape).
    agent_modes = [("raw-body", True), ("raw-body-no-agent", False)] if agent else [("raw-body", False)]
    for label, with_agent in agent_modes:
        hdrs = {
            "Authorization": auth,
            "Accept": "application/json",
            "Content-Type": mime,
            "Content-Length": str(len(raw)),
        }
        if with_agent and agent:
            hdrs["agent-alias"] = agent
        attempts.append((label, hdrs, raw))

    # Fallback: multipart (docs say this; IN DC often returns UE_104).
    boundary, multipart_body = _multipart_file_body(
        field_name="file",
        filename=name,
        content=raw,
        content_type=mime,
    )
    mp_headers = {
        "Authorization": auth,
        "Accept": "application/json",
        "Content-Type": f"multipart/form-data; boundary={boundary}",
        "Content-Length": str(len(multipart_body)),
    }
    if agent:
        mp_headers["agent-alias"] = agent
    attempts.append(("multipart-file", mp_headers, multipart_body))

    try:
        for via, headers, body in attempts:
            res = httpx.post(upload_url, headers=headers, content=body, timeout=60)
            text = res.text or ""
            key = _parse_upload_response(res.status_code, text, via=via, name=name)
            if key:
                return key
            # Hard auth failures won't be fixed by alternate encodings.
            if res.status_code in (401, 403) or '"TM_4001"' in text:
                if via.startswith("raw"):
                    continue
                return None

        # curl raw-body fallback (same shape as working ZeptoMail clients).
        tmp_path = ""
        try:
            with tempfile.NamedTemporaryFile(prefix="jod-wa-", suffix=".pdf", delete=False) as tmp:
                tmp.write(raw)
                tmp.flush()
                os.fsync(tmp.fileno())
                tmp_path = tmp.name
            on_disk = os.path.getsize(tmp_path)
            _safe_print(f"[WHATSAPP] curl raw-body fallback path={tmp_path} on_disk={on_disk}")
            if on_disk <= 0:
                return None
            curl_cmd = [
                "curl",
                "-sS",
                "-X",
                "POST",
                upload_url,
                "-H",
                f"Authorization: {auth}",
                "-H",
                f"Content-Type: {mime}",
                "--data-binary",
                f"@{tmp_path}",
            ]
            if agent:
                curl_cmd.extend(["-H", f"agent-alias: {agent}"])
            completed = subprocess.run(
                curl_cmd,
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
            curl_text = completed.stdout or completed.stderr or ""
            key = _parse_upload_response(
                200 if completed.returncode == 0 else 400,
                curl_text,
                via="curl-raw",
                name=name,
            )
            if key:
                return key
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except Exception:
                    pass
        return None
    except Exception as exc:
        _safe_print(f"[WHATSAPP] file upload error: {exc}")
        return None


def build_zepto_template_payload(
    *,
    to_phone: str,
    from_phone: str,
    template_key: str = "",
    template_alias: str = "",
    merge_info: Optional[Dict[str, str]] = None,
    attachment_bytes: Optional[bytes] = None,
    attachment_filename: str = "ticket.pdf",
    client_reference: Optional[str] = None,
    include_base64_attachment: bool = False,
) -> Dict[str, Any]:
    to_e164 = e164_whatsapp_number(to_phone)
    from_e164 = e164_whatsapp_number(from_phone) or (from_phone or "").strip()
    if from_e164 and not from_e164.startswith("+"):
        from_e164 = f"+{''.join(ch for ch in from_e164 if ch.isdigit())}"
    payload: Dict[str, Any] = {
        "from": from_e164,
        "to": to_e164,
    }
    key = (template_key or "").strip()
    alias = (template_alias or "").strip()
    if key:
        payload["template_key"] = key
    elif alias:
        payload["template_alias"] = alias
    if merge_info:
        payload["merge_info"] = dict(merge_info)
    # Official OAS WhatsApp send schema has no media fields. Undocumented
    # attachments[] sometimes accepts email-style base64 content.
    raw = bytes(attachment_bytes) if isinstance(attachment_bytes, (bytes, bytearray)) else b""
    fname = (attachment_filename or "ticket.pdf").strip() or "ticket.pdf"
    if include_base64_attachment and raw:
        payload["attachments"] = [
            {
                "content": base64.b64encode(raw).decode("ascii"),
                "mime_type": "application/pdf",
                "name": fname,
            }
        ]
    if client_reference:
        payload["client_reference"] = str(client_reference)[:100]
    return payload


def _meta_cloud_credentials() -> Tuple[str, str]:
    token = (os.getenv("WHATSAPP_ACCESS_TOKEN") or os.getenv("WHATSAPP_TOKEN") or "").strip()
    phone_id = (os.getenv("WHATSAPP_PHONE_NUMBER_ID") or "").strip()
    return token, phone_id


def _meta_template_name() -> str:
    return _env_first(
        "WHATSAPP_CLOUD_TEMPLATE_NAME",
        "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_ALIAS",
        "WHATSAPP_TEMPLATE_ALIAS",
    )


def _meta_template_lang() -> str:
    return _env_first("WHATSAPP_CLOUD_TEMPLATE_LANG", "WHATSAPP_TEMPLATE_LANG") or "en"


def public_ticket_pdf_url(qr_token: str) -> str:
    """HTTPS URL Interakt can fetch.

    Prefer TICKET_PDF_PUBLIC_ORIGIN (DNS-only ticket-pdf host). api.jodevents.com
    sits behind Cloudflare; Interakt's media fetcher never reaches origin there,
    so WhatsApp never receives the PDF even after a 201 queue.
    """
    token = (qr_token or "").strip()
    if not token:
        return ""
    pdf_origin = (_env_first("TICKET_PDF_PUBLIC_ORIGIN") or "").rstrip("/")
    if pdf_origin:
        return f"{pdf_origin}/ticket-pdfs/{quote(token, safe='')}.pdf"
    origin = (
        _env_first("PUBLIC_API_ORIGIN", "API_PUBLIC_ORIGIN") or "https://api.jodevents.com"
    ).rstrip("/")
    return f"{origin}/api/tickets/public/{quote(token, safe='')}/pdf"


def _publish_ticket_pdf_via_worker(raw: bytes, token: str) -> str:
    """Upload via Cloudflare Worker → R2 (assets.jodevents.com).

    Interakt/Meta reliably fetch assets.jodevents.com. Direct API/origin
    hosts often stay queued forever after a 201.
    """
    endpoint = (_env_first("TICKET_PDF_UPLOAD_URL") or "").rstrip("/")
    secret = _env_first("TICKET_PDF_UPLOAD_SECRET")
    ticket = (token or "").strip().upper()
    if not (endpoint and secret and ticket and raw):
        return ""
    try:
        import httpx

        res = httpx.post(
            endpoint,
            content=raw,
            headers={
                "Content-Type": "application/pdf",
                "x-jod-upload-secret": secret,
                "x-jod-ticket-token": ticket,
            },
            timeout=45,
        )
        if res.status_code >= 300:
            _safe_print(f"[WHATSAPP] ticket PDF worker upload failed status={res.status_code}")
            return ""
        data = res.json() if res.content else {}
        url = str((data or {}).get("url") or "").strip()
        if url.startswith("https://"):
            _safe_print(f"[WHATSAPP] published ticket PDF via worker host={urlparse(url).netloc}")
            return url
    except Exception as exc:
        _safe_print(f"[WHATSAPP] ticket PDF worker upload error: {exc}")
    return ""


def _publish_ticket_pdf(raw: bytes, filename: str, *, token: str = "") -> str:
    """Upload ticket PDF to a public HTTPS URL Interakt can fetch."""
    if not raw:
        return ""
    worker_url = _publish_ticket_pdf_via_worker(raw, token)
    if worker_url:
        return worker_url
    try:
        from Services.r2_storage import is_configured, upload_public_file

        if not is_configured():
            _safe_print("[WHATSAPP] R2 not configured; cannot publish ticket PDF URL")
            return ""
        url = upload_public_file(
            data=raw,
            filename=filename or "ticket.pdf",
            content_type="application/pdf",
            purpose="ticket_pdf",
        )
        _safe_print(f"[WHATSAPP] published ticket PDF url={url}")
        return url
    except Exception as exc:
        _safe_print(f"[WHATSAPP] publish ticket PDF failed: {exc}")
        return ""


def send_meta_document_template(
    to_phone: str,
    *,
    merge_info: Dict[str, str],
    document_url: str,
    document_filename: str = "ticket.pdf",
) -> Tuple[bool, str, Optional[str]]:
    """
    Send a Meta Cloud API template with a DOCUMENT header override.
    Requires WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, and a Meta template name.
    """
    token, phone_id = _meta_cloud_credentials()
    template_name = _meta_template_name()
    number = normalize_whatsapp_number(to_phone)
    if not (token and phone_id and template_name and number and document_url):
        return False, "meta-template", None

    body_params = [
        {"type": "text", "text": str(merge_info.get(k) or "")[:1024]}
        for k in BOOKING_TEMPLATE_MERGE_KEYS
    ]
    payload = {
        "messaging_product": "whatsapp",
        "to": number,
        "type": "template",
        "template": {
            "name": template_name,
            "language": {"code": _meta_template_lang()},
            "components": [
                {
                    "type": "header",
                    "parameters": [
                        {
                            "type": "document",
                            "document": {
                                "link": document_url,
                                "filename": (document_filename or "ticket.pdf")[:240],
                            },
                        }
                    ],
                },
                {"type": "body", "parameters": body_params},
            ],
        },
    }
    url = f"https://graph.facebook.com/v21.0/{phone_id}/messages"
    try:
        _safe_print(
            f"[WHATSAPP] Meta template name={template_name} to={number} doc={document_url[:80]}"
        )
        res = httpx.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json=payload,
            timeout=45,
        )
        body = (res.text or "")[:500]
        if 200 <= res.status_code < 300:
            message_id = None
            try:
                message_id = ((res.json().get("messages") or [{}])[0] or {}).get("id")
            except Exception:
                message_id = None
            _safe_print(f"[WHATSAPP] Meta template queued message_id={message_id or '-'}")
            return True, "meta-template", message_id
        _safe_print(f"[WHATSAPP] Meta template failed {res.status_code}: {body}")
    except Exception as exc:
        _safe_print(f"[WHATSAPP] Meta template error: {exc}")
    return False, "meta-template", None


def send_meta_document_link(
    to_phone: str,
    *,
    document_url: str,
    document_filename: str = "ticket.pdf",
    caption: str = "",
) -> Tuple[bool, str, Optional[str]]:
    """Send a free-form Meta document message (works inside the 24h customer window)."""
    token, phone_id = _meta_cloud_credentials()
    number = normalize_whatsapp_number(to_phone)
    if not (token and phone_id and number and document_url):
        return False, "meta-document", None
    doc: Dict[str, Any] = {
        "link": document_url,
        "filename": (document_filename or "ticket.pdf")[:240],
    }
    if caption:
        doc["caption"] = caption[:1024]
    payload = {
        "messaging_product": "whatsapp",
        "to": number,
        "type": "document",
        "document": doc,
    }
    url = f"https://graph.facebook.com/v21.0/{phone_id}/messages"
    try:
        res = httpx.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json=payload,
            timeout=45,
        )
        body = (res.text or "")[:500]
        if 200 <= res.status_code < 300:
            message_id = None
            try:
                message_id = ((res.json().get("messages") or [{}])[0] or {}).get("id")
            except Exception:
                message_id = None
            _safe_print(f"[WHATSAPP] Meta document queued message_id={message_id or '-'}")
            return True, "meta-document", message_id
        _safe_print(f"[WHATSAPP] Meta document failed {res.status_code}: {body}")
    except Exception as exc:
        _safe_print(f"[WHATSAPP] Meta document error: {exc}")
    return False, "meta-document", None


def send_whatsapp_template(
    to_phone: str,
    *,
    merge_info: Optional[Dict[str, str]] = None,
    attachment_file_key: Optional[str] = None,
    attachment_bytes: Optional[bytes] = None,
    attachment_filename: str = "ticket.pdf",
    client_reference: Optional[str] = None,
    template_key: Optional[str] = None,
    template_alias: Optional[str] = None,
) -> Tuple[bool, str, str, Optional[str]]:
    """
    Send an approved Zoho CPaaS / Zepto WhatsApp template.

    Returns (sent, channel, wa_me_url, message_id).
    """
    number = normalize_whatsapp_number(to_phone)
    link = wa_me_url(to_phone, "Your JOD Events booking confirmation.")
    if not number:
        return False, "none", "", None

    api_key = zoho_cpaas_api_key()
    sender = zoho_cpaas_whatsapp_from()
    key = (template_key or zoho_cpaas_ticket_template_key()).strip()
    alias = (
        template_alias
        or _env_first(
            "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_ALIAS",
            "WHATSAPP_TEMPLATE_ALIAS",
            "ZEPTO_WHATSAPP_TEMPLATE_ALIAS",
        )
    ).strip()
    if not api_key or not sender or not (key or alias):
        return False, "none", link, None

    raw = bytes(attachment_bytes) if isinstance(attachment_bytes, (bytes, bytearray)) else b""
    fname = (attachment_filename or "ticket.pdf").strip() or "ticket.pdf"
    # Zoho OAS has no DOCUMENT override field. Try undocumented attachments base64;
    # otherwise send text-only (template sample PDF may still attach).
    attempts = [True, False] if raw else [False]
    url = f"{zepto_whatsapp_api_base()}/whatsapp"
    agent = zoho_cpaas_agent_alias()
    headers = {
        "Authorization": zepto_whatsapp_auth_header(api_key),
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if agent:
        headers["agent-alias"] = agent

    try:
        for with_attach in attempts:
            payload = build_zepto_template_payload(
                to_phone=to_phone,
                from_phone=sender,
                template_key=key,
                template_alias=alias,
                merge_info=merge_info,
                attachment_bytes=raw or None,
                attachment_filename=fname,
                client_reference=client_reference,
                include_base64_attachment=with_attach,
            )
            style = "attachments_base64" if with_attach else "text-only"
            _safe_print(
                f"[WHATSAPP] Zoho template to={payload.get('to')} key={key or alias}"
                + (f" agent={agent}" if agent else "")
                + f" style={style}"
            )
            res = httpx.post(url, headers=headers, json=payload, timeout=45)
            body = (res.text or "")[:500]
            if 200 <= res.status_code < 300:
                message_id = None
                try:
                    data = res.json()
                    message_id = ((data.get("data") or {}) if isinstance(data, dict) else {}).get(
                        "message_id"
                    )
                except Exception:
                    message_id = None
                _safe_print(
                    f"[WHATSAPP] Zoho template queued message_id={message_id or '-'} style={style}"
                )
                return True, "zepto-template", link, message_id
            _safe_print(f"[WHATSAPP] Zoho template failed {res.status_code} style={style}: {body}")
            if not with_attach:
                break
    except Exception as exc:
        _safe_print(f"[WHATSAPP] Zoho template error: {exc}")
    return False, "zepto-template", link, None


def ticket_whatsapp_provider() -> str:
    """Channel for ticket WhatsApp: zoho (default) or interakt.

    Live provider is controlled only by WHATSAPP_TICKET_PROVIDER (not auto-flipped).
    Interakt HTTP 201 means Queued, not Delivered.
    """
    raw = (_env_first("WHATSAPP_TICKET_PROVIDER") or "zoho").strip().lower()
    if raw in ("interakt", "zoho"):
        return raw
    return "zoho"


def zoho_fallback_enabled() -> bool:
    """Zoho only after confirmed Interakt failure when explicitly enabled."""
    return (_env_first("WHATSAPP_ENABLE_ZOHO_FALLBACK") or "false").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )


def send_booking_confirmation_whatsapp(
    to_phone: str,
    *,
    name: str,
    event_name: str,
    event_date: str,
    booking_id: Any,
    ticket_url: str = "",
    ticket_type: str = "",
    attachment_file_key: Optional[str] = None,
    attachment_bytes: Optional[bytes] = None,
    attachment_filename: str = "ticket.pdf",
) -> Tuple[bool, str, str, Optional[str]]:
    """
    Send booking confirmation on WhatsApp to the registration-form number.

    Provider is WHATSAPP_TICKET_PROVIDER. Interakt success = queued (not delivered).
    Zoho fallback runs only when WHATSAPP_ENABLE_ZOHO_FALLBACK=true and Interakt
    returns a hard failure (never after a Queued accept).
    """
    del attachment_file_key
    merge = booking_confirmation_merge_info(
        name=name,
        event_name=event_name,
        event_date=event_date,
        booking_id=booking_id,
        ticket_url=ticket_url,
        ticket_type=ticket_type,
    )
    link = wa_me_url(to_phone, "Your JOD Events booking confirmation.")
    raw = bytes(attachment_bytes) if isinstance(attachment_bytes, (bytes, bytearray)) else b""
    fname = (attachment_filename or "ticket.pdf").strip() or "ticket.pdf"
    token = str(merge.get("ticket_token") or "").strip()
    if raw and token:
        try:
            from Services.ticket_pdf_cache import store_ticket_pdf

            store_ticket_pdf(token, raw)
        except Exception as exc:
            _safe_print(f"[WHATSAPP] PDF cache failed (non-fatal): {exc}")

    try:
        from Services.interakt import interakt_configured, send_interakt_template
    except Exception:
        interakt_configured = lambda: False  # type: ignore[assignment]
        send_interakt_template = None  # type: ignore[assignment]

    provider = ticket_whatsapp_provider()
    booking_ref = format_booking_id(booking_id)
    last_pdf_url = ""

    def _zoho_ready() -> bool:
        return bool(
            zoho_cpaas_api_key()
            and zoho_cpaas_whatsapp_from()
            and (
                zoho_cpaas_ticket_template_key()
                or _env_first(
                    "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_ALIAS",
                    "WHATSAPP_TEMPLATE_ALIAS",
                    "ZEPTO_WHATSAPP_TEMPLATE_ALIAS",
                )
            )
        )

    def _send_zoho() -> Tuple[bool, str, str, Optional[str]]:
        return send_whatsapp_template(
            to_phone,
            merge_info=merge,
            client_reference=booking_ref,
            attachment_bytes=raw or None,
            attachment_filename=fname,
        )

    def _send_interakt() -> Tuple[bool, str, Optional[str]]:
        nonlocal last_pdf_url
        if not (interakt_configured() and send_interakt_template):
            return False, "interakt-template", None
        pdf_url = _publish_ticket_pdf(raw, fname, token=token) if raw else ""
        if not pdf_url:
            pdf_url = public_ticket_pdf_url(token)
        last_pdf_url = pdf_url or ""
        if "api.jodevents.com" in (pdf_url or "").lower():
            _safe_print(
                "[WHATSAPP] Interakt skipped: refusing Cloudflare API PDF URL; "
                "set TICKET_PDF_PUBLIC_ORIGIN or TICKET_PDF_UPLOAD_URL"
            )
            return False, "interakt-template", None
        if not pdf_url:
            _safe_print("[WHATSAPP] Interakt skipped: no public ticket PDF URL")
            return False, "interakt-template", None
        try:
            from Services.pdf_url_validate import validate_public_pdf_url

            check = validate_public_pdf_url(pdf_url)
            if not check.ok:
                _safe_print(f"[WHATSAPP] Interakt skipped: PDF validation failed ({check.reason})")
                return False, "interakt-template", None
        except Exception as exc:
            _safe_print(f"[WHATSAPP] Interakt skipped: PDF validation error ({exc})")
            return False, "interakt-template", None
        sent, channel, message_id = send_interakt_template(
            to_phone,
            merge_info=merge,
            document_url=pdf_url,
            document_filename=fname,
            callback_data=f"{booking_id} {booking_ref}".strip(),
            ticket_token=token,
        )
        if sent:
            digits = normalize_whatsapp_number(to_phone)
            _safe_print(
                f"[WHATSAPP] Interakt queued last4={digits[-4:] if len(digits) >= 4 else ''} "
                f"id={message_id or '-'} pdf_host={(pdf_url.split('/')[2] if '://' in pdf_url else '')}"
            )
        return sent, channel, message_id

    if provider == "interakt":
        try:
            sent, channel, message_id = _send_interakt()
            if sent:
                return True, channel, link, message_id
            if zoho_fallback_enabled() and _zoho_ready():
                _safe_print("[WHATSAPP] Interakt failed; Zoho fallback enabled")
                return _send_zoho()
            _safe_print("[WHATSAPP] Interakt failed; Zoho fallback disabled")
            return False, channel, link, message_id
        except Exception as exc:
            _safe_print(f"[WHATSAPP] Interakt send error: {exc}")
            if zoho_fallback_enabled() and _zoho_ready():
                return _send_zoho()
            return False, "interakt-template", link, None

    if _zoho_ready():
        return _send_zoho()

    # Zoho selected but not configured — optional Interakt attempt.
    try:
        sent, channel, message_id = _send_interakt()
        if sent:
            return True, channel, link, message_id
    except Exception as exc:
        _safe_print(f"[WHATSAPP] Interakt fallback error: {exc}")

    return False, "none", link, None


def send_whatsapp(to_phone: str, text: str, image_url: Optional[str] = None) -> Tuple[bool, str, str]:
    """
    Returns (sent, channel, wa_me_url).
    channel is cloud / twilio / link.
    """
    number = normalize_whatsapp_number(to_phone)
    link = wa_me_url(to_phone, text)
    if not number:
        return False, "none", ""

    _safe_print(f"[WHATSAPP] to={number}")
    _safe_print(text)

    token = (os.getenv("WHATSAPP_ACCESS_TOKEN") or os.getenv("WHATSAPP_TOKEN") or "").strip()
    phone_id = (os.getenv("WHATSAPP_PHONE_NUMBER_ID") or "").strip()
    if token and phone_id:
        try:
            payload = {
                "messaging_product": "whatsapp",
                "to": number,
                "type": "text",
                "text": {"preview_url": True, "body": text},
            }
            if image_url:
                payload = {
                    "messaging_product": "whatsapp",
                    "to": number,
                    "type": "image",
                    "image": {"link": image_url, "caption": text[:1024]},
                }
            url = f"https://graph.facebook.com/v21.0/{phone_id}/messages"
            res = httpx.post(
                url,
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                json=payload,
                timeout=20,
            )
            if 200 <= res.status_code < 300:
                _safe_print(f"[WHATSAPP] Cloud API delivered to {number}")
                return True, "cloud", link
            _safe_print(f"[WHATSAPP] Cloud API failed {res.status_code}: {res.text[:300]}")
        except Exception as exc:
            _safe_print(f"[WHATSAPP] Cloud API error: {exc}")

    twilio_sid = (os.getenv("TWILIO_ACCOUNT_SID") or "").strip()
    twilio_token = (os.getenv("TWILIO_AUTH_TOKEN") or "").strip()
    twilio_from = (os.getenv("TWILIO_WHATSAPP_FROM") or "").strip()
    if twilio_sid and twilio_token and twilio_from:
        try:
            from_num = twilio_from if twilio_from.startswith("whatsapp:") else f"whatsapp:{twilio_from}"
            res = httpx.post(
                f"https://api.twilio.com/2010-04-01/Accounts/{twilio_sid}/Messages.json",
                auth=(twilio_sid, twilio_token),
                data={
                    "From": from_num,
                    "To": f"whatsapp:+{number}",
                    "Body": text,
                },
                timeout=20,
            )
            if 200 <= res.status_code < 300:
                _safe_print(f"[WHATSAPP] Twilio delivered to {number}")
                return True, "twilio", link
            _safe_print(f"[WHATSAPP] Twilio failed {res.status_code}: {res.text[:300]}")
        except Exception as exc:
            _safe_print(f"[WHATSAPP] Twilio error: {exc}")

    return False, "link", link
