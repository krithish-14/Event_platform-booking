"""Validate public HTTPS ticket PDF URLs before Interakt document sends."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse

import httpx

logger = logging.getLogger("jod")

DEFAULT_MAX_BYTES = 10 * 1024 * 1024  # Interakt document header limit
DEFAULT_TIMEOUT = 12.0
_CHALLENGE_MARKERS = (
    "cf-browser-verification",
    "challenge-platform",
    "attention required",
    "just a moment",
    "cloudflare",
)


@dataclass(frozen=True)
class PdfUrlValidationResult:
    ok: bool
    reason: str = ""
    content_type: str = ""
    content_length: int = 0
    final_url: str = ""


def max_pdf_bytes() -> int:
    raw = (os.getenv("WHATSAPP_PDF_MAX_BYTES") or "").strip()
    try:
        value = int(raw) if raw else DEFAULT_MAX_BYTES
    except ValueError:
        value = DEFAULT_MAX_BYTES
    return max(1024, min(value, 25 * 1024 * 1024))


def validate_public_pdf_url(url: str, *, timeout: float = DEFAULT_TIMEOUT) -> PdfUrlValidationResult:
    """HEAD then short GET to confirm a public application/pdf (no secrets)."""
    text = (url or "").strip()
    if not text:
        return PdfUrlValidationResult(False, "empty_url")
    parsed = urlparse(text)
    if parsed.scheme.lower() != "https":
        return PdfUrlValidationResult(False, "url_must_be_https")
    if not parsed.netloc:
        return PdfUrlValidationResult(False, "url_missing_host")
    if "api.jodevents.com" in parsed.netloc.lower():
        return PdfUrlValidationResult(False, "cloudflare_api_host_refused")

    limit = max_pdf_bytes()
    headers = {"User-Agent": "JOD-Events-PDF-Validator/1.0"}
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            head = client.head(text, headers=headers)
            final = str(head.url)
            ctype = (head.headers.get("content-type") or "").split(";")[0].strip().lower()
            clen = _content_length(head.headers.get("content-length"))
            if head.status_code >= 400:
                return PdfUrlValidationResult(
                    False,
                    f"http_{head.status_code}",
                    content_type=ctype,
                    content_length=clen,
                    final_url=final,
                )
            if _looks_like_challenge(ctype, head.text if ctype.startswith("text/") else ""):
                return PdfUrlValidationResult(False, "cloudflare_challenge", content_type=ctype, final_url=final)
            if clen and clen > limit:
                return PdfUrlValidationResult(
                    False,
                    "pdf_too_large",
                    content_type=ctype,
                    content_length=clen,
                    final_url=final,
                )

            # Short GET to verify magic bytes (avoid full download).
            with client.stream("GET", text, headers={**headers, "Range": "bytes=0-1023"}) as res:
                final = str(res.url)
                ctype = (res.headers.get("content-type") or ctype or "").split(";")[0].strip().lower()
                if res.status_code >= 400:
                    return PdfUrlValidationResult(
                        False,
                        f"http_{res.status_code}",
                        content_type=ctype,
                        final_url=final,
                    )
                chunk = b""
                for part in res.iter_bytes():
                    chunk += part
                    if len(chunk) >= 8:
                        break
                if _looks_like_challenge(ctype, chunk.decode("utf-8", errors="ignore")):
                    return PdfUrlValidationResult(False, "cloudflare_challenge", content_type=ctype, final_url=final)
                if "pdf" not in ctype and not chunk.startswith(b"%PDF"):
                    return PdfUrlValidationResult(
                        False,
                        "invalid_content_type",
                        content_type=ctype,
                        final_url=final,
                    )
                if not chunk.startswith(b"%PDF"):
                    return PdfUrlValidationResult(
                        False,
                        "invalid_pdf_magic",
                        content_type=ctype,
                        final_url=final,
                    )
                clen = _content_length(res.headers.get("content-length")) or clen
                if clen and clen > limit:
                    return PdfUrlValidationResult(
                        False,
                        "pdf_too_large",
                        content_type=ctype,
                        content_length=clen,
                        final_url=final,
                    )
                return PdfUrlValidationResult(
                    True,
                    "ok",
                    content_type=ctype or "application/pdf",
                    content_length=clen,
                    final_url=final,
                )
    except httpx.TimeoutException:
        return PdfUrlValidationResult(False, "timeout")
    except Exception as exc:
        logger.warning("pdf_url_validate_error %s", type(exc).__name__)
        return PdfUrlValidationResult(False, "network_error")


def _content_length(raw: Optional[str]) -> int:
    try:
        return max(0, int(str(raw or "").strip()))
    except ValueError:
        return 0


def _looks_like_challenge(content_type: str, body_sample: str) -> bool:
    if content_type.startswith("application/pdf"):
        return False
    sample = (body_sample or "").lower()
    if not sample:
        return False
    return any(marker in sample for marker in _CHALLENGE_MARKERS)
