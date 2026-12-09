"""On-disk cache of issued ticket PDFs for fast Interakt/Meta fetches."""

from __future__ import annotations

import os
import re
import tempfile
from pathlib import Path
from typing import Optional

_TOKEN_RE = re.compile(r"^JOD-(?:TKT|A360)-[A-F0-9]{8,}$", re.IGNORECASE)


def _cache_dir() -> Path:
    raw = (os.getenv("TICKET_PDF_CACHE_DIR") or "").strip()
    if raw:
        path = Path(raw)
    else:
        path = Path(tempfile.gettempdir()) / "jod-ticket-pdfs"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _path_for(token: str) -> Optional[Path]:
    text = (token or "").strip()
    if not _TOKEN_RE.match(text):
        return None
    return _cache_dir() / f"{text.upper()}.pdf"


def store_ticket_pdf(token: str, data: bytes) -> bool:
    if not data:
        return False
    path = _path_for(token)
    if path is None:
        return False
    tmp = path.with_suffix(".pdf.tmp")
    tmp.write_bytes(data)
    tmp.replace(path)
    return True


def load_ticket_pdf(token: str) -> bytes:
    path = _path_for(token)
    if path is None or not path.is_file():
        return b""
    try:
        data = path.read_bytes()
    except OSError:
        return b""
    return data if data.startswith(b"%PDF") else b""
