"""M-ticket PDF used for email attachments and website download.

Stdlib + httpx (Pillow optional for WebP/GIF). Layout matches the on-screen
ticket card: rounded card, poster thumbnail, title, date, venue, ticket type,
QR, booking ID, and totals — no orange bar, no savings badge.
"""

from __future__ import annotations

import os
import re
import struct
import zlib
from datetime import datetime
from io import BytesIO
from typing import List, Optional, Tuple
from urllib.parse import quote

import httpx


def _pdf_escape(text: str) -> str:
    cleaned = (text or "").encode("latin-1", "replace").decode("latin-1")
    return cleaned.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _ascii_text(value, fallback: str = "") -> str:
    text = str(value or fallback or "").replace("₹", "Rs.").replace("\u20b9", "Rs.")
    text = re.sub(r"\s+", " ", text).strip()
    return text.encode("latin-1", "replace").decode("latin-1")


def _format_event_date(value) -> str:
    if not value:
        return "Date TBA"
    if not isinstance(value, datetime):
        text = str(value).strip()
        if not text:
            return "Date TBA"
        if "T" not in text:
            return _ascii_text(text[:56], "Date TBA")
        try:
            value = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except Exception:
            return _ascii_text(text[:48], "Date TBA")
    try:
        from Utils.datetimes import format_utc_naive_as_ist_when
        label = format_utc_naive_as_ist_when(value)
        if label:
            return _ascii_text(label, "Date TBA")
    except Exception:
        pass
    parsed = value
    return f"{parsed.strftime('%a, %b')} {parsed.day}, {parsed.strftime('%Y, %I:%M %p')}"


def _short_booking_id(booking_id) -> str:
    raw = str(booking_id or "00000000").replace("-", "")
    return (raw[:8] or "00000000").upper()


def _money(value) -> str:
    try:
        amount = float(value or 0)
    except (TypeError, ValueError):
        amount = 0.0
    if abs(amount - round(amount)) < 0.005:
        return f"Rs. {int(round(amount)):,}"
    return f"Rs. {amount:,.2f}"


def _wrap_text(text: str, max_chars: int, max_lines: int = 3) -> list[str]:
    words = _ascii_text(text).split()
    if not words:
        return [""]
    lines, current = [], ""
    for word in words:
        trial = (current + " " + word).strip()
        if len(trial) <= max_chars:
            current = trial
            continue
        if current:
            lines.append(current)
        current = word if len(word) <= max_chars else word[:max_chars]
        if len(lines) >= max_lines:
            break
    if current and len(lines) < max_lines:
        lines.append(current)
    return lines or [""]


def _jpeg_dimensions(data: bytes) -> tuple[int, int]:
    i = 2
    while i < len(data) - 8:
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        if marker in (0xC0, 0xC1, 0xC2, 0xC3):
            height = int.from_bytes(data[i + 5 : i + 7], "big")
            width = int.from_bytes(data[i + 7 : i + 9], "big")
            if width > 0 and height > 0:
                return width, height
        if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
            i += 2
            continue
        length = int.from_bytes(data[i + 2 : i + 4], "big")
        i += 2 + max(length, 0)
    return 280, 280


def _media_id_from_path(path: str) -> str:
    raw = str(path or "").strip()
    m = re.search(r"/api/media/(?:private/)?([0-9a-fA-F-]{36})\b", raw)
    return (m.group(1) if m else "").strip()


def _load_bytes_from_media_store(path: str) -> bytes:
    """Load public /api/media/{id} bytes from the DB without an HTTP round-trip."""
    file_id = _media_id_from_path(path)
    if not file_id:
        return b""
    try:
        from Services.file_storage import decrypt_bytes, get_by_id
        from Models.base import get_session_factory

        SessionLocal = get_session_factory()
        db = SessionLocal()
        try:
            stored = get_by_id(db, file_id)
            if not stored or getattr(stored, "is_private", False):
                return b""
            return decrypt_bytes(stored.encrypted_data) or b""
        finally:
            db.close()
    except Exception:
        return b""


def _fetch_bytes(url: str, timeout: float = 12.0) -> bytes:
    target = (url or "").strip()
    if not target:
        return b""
    local = _load_bytes_from_media_store(target)
    if local:
        return local
    if not target.startswith("http://") and not target.startswith("https://"):
        return b""
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            res = client.get(target, headers={"User-Agent": "JOD-Events-TicketPDF/1.0"})
        if res.status_code != 200 or not res.content:
            return b""
        return res.content
    except Exception:
        return b""


def _fetch_jpeg(url: str, timeout: float = 12.0) -> bytes:
    data = _fetch_bytes(url, timeout=timeout)
    if data[:2] != b"\xff\xd8":
        return b""
    return data


def _fetch_qr_jpeg(qr_token: str) -> bytes:
    token = (qr_token or "").strip()
    if not token:
        return b""
    url = (
        "https://api.qrserver.com/v1/create-qr-code/"
        f"?size=280x280&format=jpeg&margin=8&data={quote(token)}"
    )
    return _fetch_jpeg(url)


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _unfilter_png_rows(raw: bytes, height: int, stride: int, bpp: int) -> Optional[list[bytearray]]:
    expected = (stride + 1) * height
    if len(raw) < expected or stride <= 0:
        return None
    prev = bytearray(stride)
    rows = []
    src = 0
    for _ in range(height):
        ftype = raw[src]
        src += 1
        row = bytearray(raw[src : src + stride])
        src += stride
        if ftype == 1:
            for i in range(stride):
                row[i] = (row[i] + (row[i - bpp] if i >= bpp else 0)) & 255
        elif ftype == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 255
        elif ftype == 3:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((left + prev[i]) // 2)) & 255
        elif ftype == 4:
            for i in range(stride):
                left = row[i - bpp] if i >= bpp else 0
                up = prev[i]
                ul = prev[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + _paeth(left, up, ul)) & 255
        elif ftype != 0:
            return None
        prev = row
        rows.append(row)
    return rows


def _composite_white(r: int, g: int, b: int, a: int) -> tuple[int, int, int]:
    if a >= 255:
        return r, g, b
    inv = 255 - a
    return (
        (r * a + 255 * inv + 127) // 255,
        (g * a + 255 * inv + 127) // 255,
        (b * a + 255 * inv + 127) // 255,
    )


def _decode_png_rgb(data: bytes) -> Optional[tuple[bytes, int, int]]:
    """Decode common 8-bit PNG types to raw RGB. Returns None if unsupported."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos = 8
    width = height = bit_depth = color_type = None
    interlace = 0
    idat = []
    palette = b""
    trns = b""
    while pos + 8 <= len(data):
        length = int.from_bytes(data[pos : pos + 4], "big")
        if pos + 12 + length > len(data):
            break
        ctype = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR" and len(chunk) >= 13:
            width, height, bit_depth, color_type, _comp, _filt, interlace = struct.unpack(
                ">IIBBBBB", chunk[:13]
            )
        elif ctype == b"PLTE":
            palette = chunk
        elif ctype == b"tRNS":
            trns = chunk
        elif ctype == b"IDAT":
            idat.append(chunk)
        elif ctype == b"IEND":
            break
    if not width or not height or not idat or interlace != 0 or bit_depth != 8:
        return None
    if color_type not in (0, 2, 3, 4, 6):
        return None
    try:
        raw = zlib.decompress(b"".join(idat))
    except Exception:
        return None
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    stride = width * channels
    rows = _unfilter_png_rows(raw, height, stride, channels)
    if rows is None:
        return None
    out = bytearray(width * height * 3)
    dst = 0
    if color_type == 2:
        for row in rows:
            out[dst : dst + stride] = row
            dst += stride
    elif color_type == 6:
        for row in rows:
            for i in range(0, stride, 4):
                r, g, b, a = row[i : i + 4]
                out[dst], out[dst + 1], out[dst + 2] = _composite_white(r, g, b, a)
                dst += 3
    elif color_type == 0:
        for row in rows:
            for v in row:
                out[dst : dst + 3] = bytes((v, v, v))
                dst += 3
    elif color_type == 4:
        for row in rows:
            for i in range(0, stride, 2):
                v, a = row[i], row[i + 1]
                c, _, _ = _composite_white(v, v, v, a)
                out[dst : dst + 3] = bytes((c, c, c))
                dst += 3
    else:
        if len(palette) < 3:
            return None
        for row in rows:
            for idx in row:
                base = idx * 3
                if base + 2 >= len(palette):
                    r = g = b = 0
                else:
                    r, g, b = palette[base], palette[base + 1], palette[base + 2]
                a = trns[idx] if idx < len(trns) else 255
                out[dst], out[dst + 1], out[dst + 2] = _composite_white(r, g, b, a)
                dst += 3
    return bytes(out), width, height


def _scale_rgb(rgb: bytes, width: int, height: int, max_w: int = 360, max_h: int = 480) -> tuple[bytes, int, int]:
    if width <= max_w and height <= max_h:
        return rgb, width, height
    scale = min(max_w / width, max_h / height)
    nw = max(1, int(width * scale))
    nh = max(1, int(height * scale))
    out = bytearray(nw * nh * 3)
    for y in range(nh):
        sy = min(height - 1, int(y / scale))
        for x in range(nw):
            sx = min(width - 1, int(x / scale))
            i = (sy * width + sx) * 3
            o = (y * nw + x) * 3
            out[o : o + 3] = rgb[i : i + 3]
    return bytes(out), nw, nh


def _via_pillow(data: bytes) -> Optional[tuple[str, bytes, int, int]]:
    try:
        from PIL import Image
    except Exception:
        return None
    try:
        image = Image.open(BytesIO(data))
        image = image.convert("RGB")
        image.thumbnail((360, 480))
        buf = BytesIO()
        image.save(buf, format="JPEG", quality=85)
        jpeg = buf.getvalue()
        return "DCTDecode", jpeg, image.size[0], image.size[1]
    except Exception:
        return None


def _load_poster_image(url: str) -> Optional[tuple[str, bytes, int, int]]:
    raw = str(url or "").strip()
    data = _fetch_bytes(raw) if raw else b""
    if not data and raw and not raw.startswith("http"):
        data = _fetch_bytes(_absolute_media_url(raw))
    if not data:
        return None
    if data[:2] == b"\xff\xd8":
        width, height = _jpeg_dimensions(data)
        return "DCTDecode", data, width, height
    png = _decode_png_rgb(data)
    if png:
        rgb, width, height = png
        rgb, width, height = _scale_rgb(rgb, width, height)
        return "FlateDecode", zlib.compress(rgb, 9), width, height
    return _via_pillow(data)


def _absolute_media_url(path: str) -> str:
    raw = str(path or "").strip()
    if not raw:
        return ""
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    origin = (
        os.getenv("PUBLIC_API_ORIGIN")
        or os.getenv("API_PUBLIC_ORIGIN")
        or "https://api.jodevents.com"
    ).rstrip("/")
    if raw.startswith("images/") or raw.startswith("./images/") or raw.startswith("/images/"):
        return "https://assets.jodevents.com/images/" + re.sub(r"^(\./)?/?images/", "", raw)
    if not raw.startswith("/"):
        raw = "/" + raw
    return origin + raw


def _assemble_pdf(object_bodies: list[bytes]) -> bytes:
    header = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
    chunks = [header]
    offsets = [0]
    pos = len(header)
    for body in object_bodies:
        offsets.append(pos)
        chunk = f"{len(chunks)} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
        chunks.append(chunk)
        pos += len(chunk)
    xref = [f"xref\n0 {len(object_bodies) + 1}\n".encode("ascii"), b"0000000000 65535 f \n"]
    for offset in offsets[1:]:
        xref.append(f"{offset:010d} 00000 n \n".encode("ascii"))
    trailer = (
        f"trailer\n<< /Size {len(object_bodies) + 1} /Root 1 0 R >>\n"
        f"startxref\n{pos}\n%%EOF\n"
    ).encode("ascii")
    return b"".join(chunks + xref + [trailer])


def _assemble_pdf_from_page_chunks(page_chunks: list[dict]) -> Optional[bytes]:
    """Build one PDF from one or more page chunks ({ops, xobjects})."""
    if not page_chunks:
        return None
    if len(page_chunks) == 1:
        chunk = page_chunks[0]
        stream = "\n".join(chunk["ops"]).encode("latin-1", "replace")
        page_w = float(chunk.get("page_w") or 595)
        page_h = float(chunk.get("page_h") or 842)
        xobjects = chunk.get("xobjects") or {}
        xobject_refs = []
        image_objects = []
        next_obj = 7
        for name, (payload, width, height, pdf_filter) in xobjects.items():
            xobject_refs.append(f"/{name} {next_obj} 0 R")
            image_objects.append(_image_xobject(payload, width, height, pdf_filter))
            next_obj += 1
        xobject_dict = f"/XObject << {' '.join(xobject_refs)} >>" if xobject_refs else ""
        extra = str(chunk.get("resource_extra") or "")
        resources = (
            f"<< /Font << /F1 4 0 R /F2 5 0 R >> {xobject_dict} {extra} >>".encode("ascii")
        )
        contents_obj = f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream"
        page_obj = (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "
            + f"{page_w:.1f} {page_h:.1f}".encode("ascii")
            + b"] /Resources "
            + resources
            + b" /Contents 6 0 R >>"
        )
        objects = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            page_obj,
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            contents_obj,
        ]
        objects.extend(image_objects)
        return _assemble_pdf(objects)

    objects: list[bytes] = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"",  # Pages — filled after page objects are known
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    page_obj_ids: list[int] = []
    for chunk in page_chunks:
        page_obj_id = len(objects) + 1
        contents_obj_id = page_obj_id + 1
        page_obj_ids.append(page_obj_id)

        xobject_refs = []
        image_objects = []
        for name, (payload, width, height, pdf_filter) in (chunk.get("xobjects") or {}).items():
            img_id = contents_obj_id + 1 + len(image_objects)
            xobject_refs.append(f"/{name} {img_id} 0 R")
            image_objects.append(_image_xobject(payload, width, height, pdf_filter))

        stream = "\n".join(chunk["ops"]).encode("latin-1", "replace")
        page_w = float(chunk.get("page_w") or 595)
        page_h = float(chunk.get("page_h") or 842)
        contents_obj = f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream"
        xobject_dict = f"/XObject << {' '.join(xobject_refs)} >>" if xobject_refs else ""
        extra = str(chunk.get("resource_extra") or "")
        resources = f"<< /Font << /F1 3 0 R /F2 4 0 R >> {xobject_dict} {extra} >>".encode("ascii")
        page_obj = (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "
            + f"{page_w:.1f} {page_h:.1f}".encode("ascii")
            + b"] /Resources "
            + resources
            + f" /Contents {contents_obj_id} 0 R >>".encode("ascii")
        )
        objects.append(page_obj)
        objects.append(contents_obj)
        objects.extend(image_objects)

    kids = " ".join(f"{obj_id} 0 R" for obj_id in page_obj_ids)
    objects[1] = f"<< /Type /Pages /Kids [{kids}] /Count {len(page_obj_ids)} >>".encode("ascii")
    return _assemble_pdf(objects)


def _image_xobject(payload: bytes, width: int, height: int, pdf_filter: str = "DCTDecode") -> bytes:
    return (
        b"<< /Type /XObject /Subtype /Image "
        + f"/Width {width} /Height {height} ".encode("ascii")
        + b"/ColorSpace /DeviceRGB /BitsPerComponent 8 "
        + f"/Filter /{pdf_filter} ".encode("ascii")
        + f"/Length {len(payload)} >>\nstream\n".encode("ascii")
        + payload
        + b"\nendstream"
    )


def _draw_image(name: str, x: float, y: float, w: float, h: float) -> str:
    return f"q {w:.1f} 0 0 {h:.1f} {x:.1f} {y:.1f} cm /{name} Do Q"


def _round_rect_path(x: float, y: float, w: float, h: float, r: float) -> str:
    r = min(r, w / 2.0, h / 2.0)
    k = 0.552284749831 * r
    return (
        f"{x + r:.2f} {y:.2f} m "
        f"{x + w - r:.2f} {y:.2f} l "
        f"{x + w - r + k:.2f} {y:.2f} {x + w:.2f} {y + r - k:.2f} {x + w:.2f} {y + r:.2f} c "
        f"{x + w:.2f} {y + h - r:.2f} l "
        f"{x + w:.2f} {y + h - r + k:.2f} {x + w - r + k:.2f} {y + h:.2f} {x + w - r:.2f} {y + h:.2f} c "
        f"{x + r:.2f} {y + h:.2f} l "
        f"{x + r - k:.2f} {y + h:.2f} {x:.2f} {y + h - r + k:.2f} {x:.2f} {y + h - r:.2f} c "
        f"{x:.2f} {y + r:.2f} l "
        f"{x:.2f} {y + r - k:.2f} {x + r - k:.2f} {y:.2f} {x + r:.2f} {y:.2f} c h"
    )


def _cover_image(
    name: str,
    box_x: float,
    box_y: float,
    box_w: float,
    box_h: float,
    img_w: int,
    img_h: int,
    radius: float = 6.0,
) -> str:
    if img_w <= 0 or img_h <= 0:
        return ""
    scale = max(box_w / img_w, box_h / img_h)
    dw, dh = img_w * scale, img_h * scale
    x = box_x + (box_w - dw) / 2.0
    y = box_y + (box_h - dh) / 2.0
    clip = _round_rect_path(box_x, box_y, box_w, box_h, radius)
    return f"q {clip} W n {_draw_image(name, x, y, dw, dh)} Q"


def _tj_right(right_x: float, y: float, text: str, char_w: float) -> str:
    return f"1 0 0 1 {right_x - max(1, len(text)) * char_w:.1f} {y:.1f} Tm ({_pdf_escape(text)}) Tj"


def _tj_center(center_x: float, y: float, text: str, char_w: float) -> str:
    width = max(1, len(text)) * char_w
    return f"1 0 0 1 {center_x - width / 2.0:.1f} {y:.1f} Tm ({_pdf_escape(text)}) Tj"


def pdf_page_count(data: bytes) -> int:
    """Count PDF page objects. The Pages parent dictionary is not a page."""
    if not data:
        return 0
    import re
    return len(re.findall(br"/Type\s*/Page(?!s)", data))


def guest_label_for_index(index: int) -> str:
    """No Guest labels — each ticket shows its own attendee name."""
    return ""


def registration_contact(
    form_name: str = "",
    form_email: str = "",
    form_phone: str = "",
    saved_name: str = "",
    saved_email: str = "",
    saved_phone: str = "",
) -> tuple:
    """Name, email, and phone for a ticket.

    Each field uses the registration-form answer when that answer exists.
    The saved booking value is only the checkout copy of the same form.
    A login profile name, email, or phone is never read here.
    """
    name = str(form_name or "").strip() or str(saved_name or "").strip() or ""
    email = str(form_email or "").strip() or str(saved_email or "").strip()
    phone = str(form_phone or "").strip() or str(saved_phone or "").strip()
    return name, email, phone


def ticket_attendee_name(form_name: str = "", receiver_name: str = "") -> str:
    """Ticket face name. Registration-form answer first, then the name saved from that form."""
    name, _, _ = registration_contact(form_name, saved_name=receiver_name)
    return name


def _compact_event_id(value) -> str:
    return str(value or "").replace("-", "").strip().lower()


def _this_event_is_action360(event_id, public_title="", host_title="", official_host=None) -> bool:
    """True only when THIS booking/event is Action 360.

    The catalog (public) title is the booking's event. A wrong host row whose
    title is Action 360 must never reclassify Pongal Vizha or any other event.
    """
    try:
        from Utils.action360_registration import is_action360_title
    except Exception:
        return False
    pub_is_a360 = is_action360_title(public_title)
    host_is_a360 = is_action360_title(host_title)
    if public_title and not pub_is_a360:
        return False
    if pub_is_a360 or host_is_a360:
        return True
    compact = _compact_event_id(event_id)
    if not compact or official_host is None:
        return False
    official_ids = {
        _compact_event_id(getattr(official_host, "event_id", None)),
        _compact_event_id(getattr(official_host, "linked_event_id", None)),
    }
    official_ids.discard("")
    if compact not in official_ids:
        return False
    # Same UUID as Action 360, but the titles belong to another event.
    if public_title or host_title:
        return False
    return True


def layout_belongs_to_event(layout, event_id) -> bool:
    """True only when a layout was stamped for this exact event."""
    if not isinstance(layout, dict):
        return False
    stamped = _compact_event_id(layout.get("event_id"))
    wanted = _compact_event_id(event_id)
    if stamped and wanted and stamped == wanted:
        return True
    linked = _compact_event_id(layout.get("linked_event_id"))
    return bool(linked and wanted and linked == wanted)


def _layout_usable_for_event(layout, *, is_action360: bool) -> bool:
    """Reject another conference's canvas. Pongal must not print Action 360 art."""
    if not _layout_has_placed_canvas(layout):
        return False
    if not is_action360 and _canvas_looks_like_action360(layout):
        return False
    return True


def _form_identity_for_booking(booking, db) -> tuple:
    if db is None or booking is None:
        return "", "", ""
    try:
        from APIs.bookings import _form_attendee_for_booking
        name, email, phone = _form_attendee_for_booking(db, booking)
        return (name or "").strip(), (email or "").strip(), (phone or "").strip()
    except Exception:
        return "", "", ""


def attendee_display_name(name: str, index: int = 0) -> str:
    """Ticket face name — never appends Guest labels."""
    return _ascii_text(name, "")


def ticket_pdf_filename(booking_id, kind: str = "ticket", *, ticket_index: int = 0) -> str:
    prefix = "JOD-Invoice" if str(kind).strip().lower() == "invoice" else "JOD-Ticket"
    short = _short_booking_id(booking_id)
    if int(ticket_index) == -1:
        return f"{prefix}-{short}-All.pdf"
    guest = guest_label_for_index(ticket_index).replace(" ", "")
    if guest:
        return f"{prefix}-{short}-{guest}.pdf"
    return f"{prefix}-{short}.pdf"


def _ordered_booking_tickets(booking, db=None) -> list:
    tickets = list(getattr(booking, "tickets", None) or [])
    if not tickets and db is not None:
        try:
            from APIs.bookings import _booking_tickets

            tickets = _booking_tickets(booking, db=db)
        except Exception:
            tickets = []
    tickets = [t for t in tickets if (getattr(t, "qr_token", None) or "").strip()]
    try:
        tickets.sort(key=lambda t: (getattr(t, "created_at", None) or "", str(getattr(t, "ticket_id", ""))))
    except Exception:
        pass
    return tickets


def _resolve_per_ticket_context(booking, qr_token: str = "", db=None) -> dict:
    """Map a booking + optional QR token to single-ticket PDF fields."""
    tickets = _ordered_booking_tickets(booking, db=db)
    booking_qty = max(1, int(getattr(booking, "quantity", 1) or 1))
    total = float(getattr(booking, "total_price", 0) or 0)
    gst = float(getattr(booking, "gst_amount", 0) or 0)

    token = (qr_token or "").strip()
    index = 0
    if token:
        for i, ticket in enumerate(tickets):
            if (getattr(ticket, "qr_token", None) or "").strip() == token:
                index = i
                break
    elif tickets:
        token = (tickets[0].qr_token or "").strip()
        index = 0

    active = tickets[index] if tickets and 0 <= index < len(tickets) else (tickets[0] if tickets else None)
    multi = len(tickets) > 1 or (len(tickets) == 1 and booking_qty > 1)
    if multi and tickets:
        divisor = max(len(tickets), booking_qty)
        return {
            "qr_token": token,
            "ticket_index": index,
            "guest_label": "",
            "ticket": active,
            "quantity": 1,
            "total_price": total / divisor if divisor else total,
            "gst_amount": gst / divisor if divisor else gst,
            "ticket_count": len(tickets),
        }

    return {
        "qr_token": token,
        "ticket_index": 0,
        "guest_label": "",
        "ticket": active,
        "quantity": booking_qty,
        "total_price": total,
        "gst_amount": gst,
        "ticket_count": max(len(tickets), booking_qty),
    }


def _event_id_lookup_candidates(event_id) -> list:
    candidates = []
    if event_id is None:
        return candidates
    candidates.append(event_id)
    text_id = str(event_id).strip()
    if text_id and text_id not in {str(c) for c in candidates}:
        candidates.append(text_id)
    try:
        import uuid as _uuid
        parsed = _uuid.UUID(text_id)
        if parsed not in candidates:
            candidates.append(parsed)
    except Exception:
        pass
    return candidates


def _design_lookup_candidates(db, event_id) -> list:
    """Public Event.id, Hosting event_id, and linked ids for the same conference."""
    seen = set()
    out = []

    def _add(value) -> None:
        for cand in _event_id_lookup_candidates(value):
            key = _compact_event_id(cand)
            if not key or key in seen:
                continue
            seen.add(key)
            out.append(cand)

    _add(event_id)
    if db is None:
        return out
    try:
        from APIs.bookings import _related_event_id_keys

        for key in _related_event_id_keys(db, event_id) or []:
            _add(key)
    except Exception:
        pass
    try:
        from APIs.bookings import _lookup_host_event, _lookup_public_event
        from Utils.action360_registration import is_action360_title

        public = _lookup_public_event(db, event_id)
        host = _lookup_host_event(db, event_id)
        titles = [
            getattr(public, "title", "") if public is not None else "",
        ]
        wanted = _compact_event_id(event_id)
        if host is not None:
            host_ids = {
                _compact_event_id(getattr(host, "event_id", None)),
                _compact_event_id(getattr(host, "linked_event_id", None)),
            }
            host_ids.discard("")
            if wanted and wanted in host_ids:
                titles.append(getattr(host, "event_title", "") or "")
        if any(is_action360_title(title) for title in titles):
            from APIs.admin_landing import _find_a360_host_event

            a360_host = _find_a360_host_event(db)
            if a360_host is not None:
                _add(getattr(a360_host, "event_id", None))
                _add(getattr(a360_host, "linked_event_id", None))
    except Exception:
        pass
    return out


def _layout_has_placed_canvas(layout) -> bool:
    """True when the host actually placed canvas fields, not an empty template."""
    if not isinstance(layout, dict):
        return False
    elements = [el for el in (layout.get("canvas_elements") or []) if isinstance(el, dict)]
    if len(elements) < 2:
        return False
    placed = [
        el for el in elements
        if str(el.get("type") or "").strip().lower() not in {"", "jod_logo"}
    ]
    if not placed:
        return False
    mode = str(layout.get("canvas_mode") or "").strip().lower()
    try:
        version = int(layout.get("layout_version") or 0)
    except (TypeError, ValueError):
        version = 0
    return mode == "custom" or version >= 11 or bool(placed)


def _pick_design_canvas(design) -> Optional[dict]:
    """Prefer published canvas; use Admin Hosting draft when publish is empty."""
    if design is None:
        return None
    published = design.ticket_layout_json if isinstance(getattr(design, "ticket_layout_json", None), dict) else {}
    draft = design.ticket_layout_draft_json if isinstance(getattr(design, "ticket_layout_draft_json", None), dict) else {}
    if _layout_has_placed_canvas(published):
        return published
    if _layout_has_placed_canvas(draft):
        return draft
    return published or None


def _canvas_has_a360_club(layout) -> bool:
    """True when Admin Hosting placed the Action 360 Club field on this canvas."""
    if not isinstance(layout, dict):
        return False
    for el in (layout.get("canvas_elements") or []):
        if not isinstance(el, dict):
            continue
        blob = " ".join(
            [
                str(el.get("form_question_id") or ""),
                str(el.get("formQuestionId") or ""),
                str(el.get("id") or ""),
                str(el.get("form_label") or ""),
                str(el.get("formLabel") or ""),
            ]
        ).lower().replace("-", "_")
        if "a360_club" in blob or "a360_position" in blob:
            return True
    return False


def _compact_brand_text(value) -> str:
    return "".join(ch for ch in str(value or "").lower() if ch.isalnum())


def _canvas_looks_like_action360(layout) -> bool:
    """True when this canvas is the Action 360 conference ticket, not another host's art."""
    if not isinstance(layout, dict):
        return False
    if _canvas_has_a360_club(layout):
        return True
    blobs = [
        layout.get("background_image"),
        layout.get("backgroundImage"),
        layout.get("template_id"),
        layout.get("name"),
        layout.get("title"),
    ]
    for el in (layout.get("canvas_elements") or []):
        if not isinstance(el, dict):
            continue
        blobs.extend(
            [
                el.get("text"),
                el.get("label"),
                el.get("form_label"),
                el.get("formLabel"),
            ]
        )
    return any("action360" in _compact_brand_text(blob) for blob in blobs)


def _a360_canvas_score(layout, updated_at=None) -> tuple:
    """Rank Action 360 canvases so the new Admin Hosting design beats the old QR-only ticket."""
    if not _layout_has_placed_canvas(layout):
        return (-1, 0, 0, 0, 0, 0.0)
    els = [el for el in (layout.get("canvas_elements") or []) if isinstance(el, dict)]
    types = {str(el.get("type") or "").strip().lower() for el in els}
    qr_right = 0
    for el in els:
        if str(el.get("type") or "").strip().lower() != "qr":
            continue
        try:
            if float(el.get("x") or 0) >= 48:
                qr_right = 1
        except (TypeError, ValueError):
            pass
    ts = 0.0
    if updated_at is not None:
        try:
            ts = float(updated_at.timestamp())
        except Exception:
            ts = 0.0
    return (
        1 if _canvas_has_a360_club(layout) else 0,
        1 if "ticket_type" in types else 0,
        1 if "name" in types else 0,
        qr_right,
        1 if str(layout.get("background_image") or "").strip() else 0,
        ts,
    )


def _richer_a360_canvas(published, draft, updated_at=None) -> Optional[dict]:
    """Use draft when it is the newer Action 360 design, even if publish already has fields."""
    pub = published if isinstance(published, dict) else {}
    dr = draft if isinstance(draft, dict) else {}
    pub_score = _a360_canvas_score(pub, updated_at)
    draft_score = _a360_canvas_score(dr, updated_at)
    if draft_score > pub_score:
        return dr or None
    if pub_score[0] >= 0 and pub:
        return pub
    return dr or pub or None


def _stamp_a360_pick(layout, entry) -> Optional[dict]:
    if not isinstance(layout, dict):
        return None
    out = dict(layout)
    if isinstance(entry, dict):
        out["_a360_template_id"] = entry.get("template_id")
        out["_a360_host_event_id"] = entry.get("host_event_id")
        out["_a360_linked_event_id"] = entry.get("linked_event_id")
    return out


def _choose_a360_canvas(entries, owner_email=None, official_host_id=None) -> Optional[dict]:
    """Pick the newest Action 360 canvas that belongs to the official host.

    Never use another organizer's ticket (Pongal, invited admins). Among this
    host's rows, the new portrait canvas (ticket type, name, club, QR right)
    beats an older QR-only design even if that older design sits on the
    official Action 360 hosting row.
    """
    try:
        from Utils.action360_registration import is_action360_title
    except Exception:
        return None
    owner = str(owner_email or "").strip().lower()
    official = _compact_event_id(official_host_id)

    def _owner_ok(entry) -> bool:
        email = str((entry or {}).get("organizer_email") or "").strip().lower()
        if owner and email and email != owner:
            return False
        return True

    def _entry_layout(entry):
        return _richer_a360_canvas(
            entry.get("published"),
            entry.get("draft"),
            entry.get("updated_at"),
        )

    def _looks_like_new_a360(layout) -> bool:
        if not isinstance(layout, dict):
            return False
        types = {
            str(el.get("type") or "").strip().lower()
            for el in (layout.get("canvas_elements") or [])
            if isinstance(el, dict)
        }
        return "ticket_type" in types and "name" in types

    best_layout = None
    best_score = None
    best_entry = None
    for entry in entries or []:
        if not isinstance(entry, dict) or not _owner_ok(entry):
            continue
        title = entry.get("title") or ""
        layout = _entry_layout(entry)
        if not _layout_has_placed_canvas(layout):
            continue
        is_official_row = official and _compact_event_id(entry.get("host_event_id")) == official
        if not is_action360_title(title) and not is_official_row:
            if not (_canvas_has_a360_club(layout) and _looks_like_new_a360(layout)):
                continue
        score = _a360_canvas_score(layout, entry.get("updated_at"))
        if best_score is None or score > best_score:
            best_score = score
            best_layout = layout
            best_entry = entry
            continue
        if score == best_score and is_official_row:
            best_layout = layout
            best_entry = entry
    if not best_layout:
        return None
    return _stamp_a360_pick(best_layout, best_entry)


def a360_host_ticket_layout(db, event_id=None) -> Optional[dict]:
    """Admin Hosting canvas for Action 360 website tickets.

    Uses the official super-admin Action 360 hosting row. Other hosts' ticket
    designs (Pongal, invited admins) must never be substituted.
    """
    if db is None:
        return None
    try:
        from APIs.admin_landing import _find_a360_host_event
        from Models.event_design import EventDesign
        from Models.event_management import EventManagement
        from Services.ticket_templates import normalize_ticket_layout
        from Utils.action360_registration import is_action360_title
    except Exception:
        return None

    official_host = None
    official_email = ""
    try:
        official_host = _find_a360_host_event(db)
    except Exception:
        official_host = None
    try:
        from APIs.admin_access import super_admin_email

        official_email = (
            (getattr(official_host, "organizer_email", None) or "").strip().lower()
            or (super_admin_email() or "").strip().lower()
        )
    except Exception:
        official_email = (getattr(official_host, "organizer_email", None) or "").strip().lower()

    if event_id is not None:
        public_title = ""
        host_title = ""
        try:
            from APIs.bookings import _lookup_host_event, _lookup_public_event

            public = _lookup_public_event(db, event_id)
            booking_host = _lookup_host_event(db, event_id)
            public_title = getattr(public, "title", "") if public is not None else ""
            wanted = _compact_event_id(event_id)
            if booking_host is not None:
                host_ids = {
                    _compact_event_id(getattr(booking_host, "event_id", None)),
                    _compact_event_id(getattr(booking_host, "linked_event_id", None)),
                }
                host_ids.discard("")
                if wanted and wanted in host_ids:
                    host_title = getattr(booking_host, "event_title", "") or ""
        except Exception:
            public_title = ""
            host_title = ""
        if not _this_event_is_action360(event_id, public_title, host_title, official_host):
            return None

    entries = []
    seen = set()

    def _host_email(host) -> str:
        return (getattr(host, "organizer_email", None) or "").strip().lower() if host is not None else ""

    def _add_design(design, host=None) -> None:
        if design is None:
            return
        host = host or getattr(design, "event_management", None)
        email = _host_email(host)
        if official_email and email and email != official_email:
            return
        key = _compact_event_id(getattr(design, "event_id", None) or getattr(design, "design_id", None))
        if not key or key in seen:
            return
        seen.add(key)
        entries.append(
            {
                "title": getattr(host, "event_title", "") if host is not None else "",
                "published": design.ticket_layout_json if isinstance(getattr(design, "ticket_layout_json", None), dict) else {},
                "draft": design.ticket_layout_draft_json if isinstance(getattr(design, "ticket_layout_draft_json", None), dict) else {},
                "updated_at": getattr(design, "updated_at", None),
                "template_id": getattr(design, "ticket_template_id", None),
                "host_event_id": getattr(host, "event_id", None) if host is not None else getattr(design, "event_id", None),
                "linked_event_id": getattr(host, "linked_event_id", None) if host is not None else None,
                "organizer_email": email,
            }
        )

    def _design_for_host(host) -> None:
        if host is None:
            return
        if official_email and _host_email(host) and _host_email(host) != official_email:
            return
        design = None
        own_ids = [getattr(host, "event_id", None)]
        linked = getattr(host, "linked_event_id", None)
        if linked:
            own_ids.append(linked)
        for cand in own_ids:
            if not cand:
                continue
            try:
                design = db.query(EventDesign).filter(EventDesign.event_id == cand).first()
            except Exception:
                design = None
            if design:
                break
        _add_design(design, host)

    _design_for_host(official_host)
    try:
        titled_hosts = (
            db.query(EventManagement)
            .order_by(EventManagement.updated_at.desc())
            .limit(80)
            .all()
        )
    except Exception:
        titled_hosts = []
    for host in titled_hosts:
        if is_action360_title(getattr(host, "event_title", "")):
            _design_for_host(host)

    try:
        recent = (
            db.query(EventDesign)
            .order_by(EventDesign.updated_at.desc())
            .limit(40)
            .all()
        )
    except Exception:
        recent = []
    for design in recent:
        published = design.ticket_layout_json if isinstance(getattr(design, "ticket_layout_json", None), dict) else {}
        draft = design.ticket_layout_draft_json if isinstance(getattr(design, "ticket_layout_draft_json", None), dict) else {}
        if not (_canvas_has_a360_club(published) or _canvas_has_a360_club(draft)):
            continue
        host = None
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == design.event_id).first()
        except Exception:
            host = None
        if host is not None and not is_action360_title(getattr(host, "event_title", "")):
            if official_email and _host_email(host) != official_email:
                continue
        _add_design(design, host)

    picked = _choose_a360_canvas(
        entries,
        owner_email=official_email,
        official_host_id=getattr(official_host, "event_id", None),
    )
    if not _layout_has_placed_canvas(picked):
        return None
    template_id = picked.pop("_a360_template_id", None)
    host_event_id = picked.pop("_a360_host_event_id", None)
    linked_from_pick = picked.pop("_a360_linked_event_id", None)
    layout = normalize_ticket_layout(
        picked,
        template_id=template_id,
        is_premium=True,
    )
    stamp = str(
        event_id
        or getattr(official_host, "linked_event_id", None)
        or getattr(official_host, "event_id", None)
        or host_event_id
        or ""
    )
    if stamp:
        layout["event_id"] = stamp
    linked = str(
        getattr(official_host, "linked_event_id", None)
        or linked_from_pick
        or ""
    ).strip()
    if linked:
        layout["linked_event_id"] = linked
    return layout


def _own_host_for_event(db, event_id):
    """Hosting row for this booking only — never another conference."""
    if db is None or event_id is None:
        return None
    try:
        from APIs.bookings import _lookup_host_event, _lookup_public_event, _pick_linked_host_event, _titles_match
        from Models.event_management import EventManagement
        from Utils.action360_registration import is_action360_title
    except Exception:
        return None
    public_title = ""
    try:
        public = _lookup_public_event(db, event_id)
        public_title = getattr(public, "title", "") if public is not None else ""
    except Exception:
        public_title = ""

    def _host_ok(candidate) -> bool:
        if candidate is None:
            return False
        host_title = getattr(candidate, "event_title", "") or ""
        if public_title and not is_action360_title(public_title) and is_action360_title(host_title):
            return False
        if is_action360_title(host_title) and not _this_event_is_action360(
            event_id, public_title, host_title, None
        ):
            return False
        wanted = _compact_event_id(event_id)
        own = {
            _compact_event_id(getattr(candidate, "event_id", None)),
            _compact_event_id(getattr(candidate, "linked_event_id", None)),
        }
        own.discard("")
        return not wanted or wanted in own

    try:
        host = _lookup_host_event(db, event_id)
    except Exception:
        host = None
    if _host_ok(host):
        return host

    if public_title:
        try:
            rows = (
                db.query(EventManagement)
                .order_by(EventManagement.updated_at.desc())
                .limit(80)
                .all()
            )
            titled = [
                row for row in rows
                if _titles_match(getattr(row, "event_title", None), public_title)
                and not (
                    is_action360_title(getattr(row, "event_title", None) or "")
                    and not is_action360_title(public_title)
                )
            ]
            picked = _pick_linked_host_event(db, titled, event_id)
            if picked is not None and not (
                is_action360_title(getattr(picked, "event_title", None) or "")
                and public_title
                and not is_action360_title(public_title)
            ):
                return picked
        except Exception:
            pass
    return None


def _own_event_id_set(event_id, host=None, public=None) -> set:
    ids = {_compact_event_id(event_id)}
    if host is not None:
        ids.add(_compact_event_id(getattr(host, "event_id", None)))
        ids.add(_compact_event_id(getattr(host, "linked_event_id", None)))
    if public is not None:
        ids.add(_compact_event_id(getattr(public, "id", None)))
    ids.discard("")
    return ids


def _published_ticket_layout_for_event(db, event_id) -> Optional[dict]:
    """Load the ticket canvas saved for this event's hosting row.

    Action 360 bookings use the official Action 360 canvas. Every other event
    (Pongal Vizha, invited hosts) uses only its own EventDesign — never a
    related-id walk onto another conference.
    """
    if db is None or event_id is None:
        return None
    try:
        from Models.event_design import EventDesign
        from Models.organizer_accounts import OrganizerAccount
        from Services.ticket_templates import is_premium_tier, normalize_ticket_layout
    except Exception:
        return None

    public = None
    try:
        from APIs.bookings import _lookup_public_event

        public = _lookup_public_event(db, event_id)
    except Exception:
        public = None
    host = _own_host_for_event(db, event_id)
    public_title = getattr(public, "title", "") if public is not None else ""
    host_title = getattr(host, "event_title", "") if host is not None else ""
    official = None
    try:
        from APIs.admin_landing import _find_a360_host_event

        official = _find_a360_host_event(db)
    except Exception:
        official = None
    is_a360 = _this_event_is_action360(event_id, public_title, host_title, official)

    if is_a360:
        a360_layout = a360_host_ticket_layout(db, event_id)
        if _layout_usable_for_event(a360_layout, is_action360=True):
            a360_layout["event_id"] = str(event_id)
            return a360_layout

    allowed = _own_event_id_set(event_id, host, public)
    search = []
    if host is not None:
        search.append(getattr(host, "event_id", None))
        search.append(getattr(host, "linked_event_id", None))
    search.append(event_id)
    if public is not None:
        search.append(getattr(public, "id", None))

    design = None
    seen = set()
    for sid in search:
        key = _compact_event_id(sid)
        if not key or key not in allowed or key in seen:
            continue
        seen.add(key)
        row = None
        for cand in _event_id_lookup_candidates(sid):
            try:
                row = db.query(EventDesign).filter(EventDesign.event_id == cand).first()
            except Exception:
                row = None
            if row is not None:
                break
        if row is None:
            continue
        if _compact_event_id(getattr(row, "event_id", None)) not in allowed:
            continue
        canvas = _pick_design_canvas(row)
        if not _layout_usable_for_event(canvas, is_action360=is_a360):
            continue
        stamped = _compact_event_id((canvas or {}).get("event_id"))
        if stamped and stamped not in allowed:
            continue
        design = row
        break

    if design is None:
        return None

    premium = False
    try:
        email = (getattr(host, "organizer_email", None) or "").strip().lower() if host is not None else ""
        org = db.query(OrganizerAccount).filter(OrganizerAccount.email == email).first() if email else None
        premium = is_premium_tier(getattr(org, "subscription_tier", None) if org else None)
    except Exception:
        premium = False

    canvas = _pick_design_canvas(design)
    layout = normalize_ticket_layout(
        canvas if isinstance(canvas, dict) else {},
        template_id=getattr(design, "ticket_template_id", None),
        is_premium=premium,
    )
    if not _layout_usable_for_event(layout, is_action360=is_a360):
        return None
    layout["event_id"] = str(event_id)
    if host is not None and getattr(host, "linked_event_id", None):
        layout["linked_event_id"] = str(host.linked_event_id)
    return layout


_CANVAS_CSS = {
    "midnight": (760.0, 280.0),
    "sunset": (820.0, 250.0),
    "vip_gold": (820.0, 240.0),
}
_CANVAS_HIDDEN = {
    "midnight": {"poster", "badge", "qty", "footer"},
    "sunset": {"poster", "badge", "qty", "footer"},
    "vip_gold": {"poster", "badge", "qty", "footer", "stub"},
}
_CANVAS_FLAGS = {
    "date": "show_date",
    "time": "show_time",
    "venue": "show_venue",
    "ticket_type": "show_ticket_type",
    "seat": "show_seat",
    "name": "show_attendee_name",
    "phone": "show_attendee_phone",
    "email": "show_attendee_email",
    "qr": "show_qr",
    "price": "show_price",
    "qty": "show_qty",
    "organizer": "show_organizer",
    "ticket_id": "show_ticket_id",
    "jod_logo": "show_jod_logo",
}
_CENTER_TYPES = {"qty", "ticket_type", "seat", "booking_id", "footer", "badge"}


def canvas_page_metrics(template_id: str):
    """Page size matches the designer card, so the ticket is not letterboxed on A4."""
    css_w, css_h = _CANVAS_CSS.get(str(template_id or ""), (340.0, 520.0))
    long_side = 760.0
    scale = long_side / max(css_w, css_h, 1.0)
    page_w = css_w * scale
    page_h = css_h * scale
    return page_w, page_h, 0.0, 0.0, page_w, page_h, css_h


def _ellipse_path(cx: float, cy: float, rx: float, ry: float) -> str:
    k = 0.5522847498
    return (
        f"{cx + rx:.2f} {cy:.2f} m "
        f"{cx + rx:.2f} {cy + ry * k:.2f} {cx + rx * k:.2f} {cy + ry:.2f} {cx:.2f} {cy + ry:.2f} c "
        f"{cx - rx * k:.2f} {cy + ry:.2f} {cx - rx:.2f} {cy + ry * k:.2f} {cx - rx:.2f} {cy:.2f} c "
        f"{cx - rx:.2f} {cy - ry * k:.2f} {cx - rx * k:.2f} {cy - ry:.2f} {cx:.2f} {cy - ry:.2f} c "
        f"{cx + rx * k:.2f} {cy - ry:.2f} {cx + rx:.2f} {cy - ry * k:.2f} {cx + rx:.2f} {cy:.2f} c h"
    )


def _midnight_resources(card_x: float, card_y: float, card_w: float, card_h: float) -> str:
    """Diagonal purple gradient plus soft glows, matching the Midnight Stage preview."""
    return (
        "/Shading << /Sh1 << /ShadingType 2 /ColorSpace /DeviceRGB "
        f"/Coords [{card_x:.2f} {card_y:.2f} {card_x + card_w:.2f} {card_y + card_h * 0.62:.2f}] "
        "/Function << /FunctionType 2 /Domain [0 1] "
        "/C0 [0.298 0.114 0.584] /C1 [0.486 0.227 0.929] /N 1 >> "
        "/Extend [true true] >> >> "
        "/ExtGState << "
        "/GsGlow << /Type /ExtGState /ca 0.50 /CA 0.50 >> "
        "/GsMist << /Type /ExtGState /ca 0.22 /CA 0.22 >> "
        "/GsRing << /Type /ExtGState /CA 0.20 >> "
        ">>"
    )


def _paint_midnight_face(ops, card_x: float, card_y: float, card_w: float, card_h: float) -> None:
    """Rings, perforation, and edge notches from the Midnight Stage preview."""
    radius = max(8.0, card_h * (22.0 / 280.0))
    unit = card_h / 280.0
    ops.extend([
        "q",
        f"{_round_rect_path(card_x, card_y, card_w, card_h, radius)} W n",
        "/Sh1 sh",
        "/GsGlow gs",
        "0.298 0.114 0.584 rg",
        f"{_ellipse_path(card_x + card_w * 0.08, card_y - card_h * 0.08, card_w * 0.42, card_h * 0.42)} f",
        "/GsMist gs",
        "1 1 1 rg",
        f"{_ellipse_path(card_x + card_w * 0.92, card_y + card_h * 1.08, card_w * 0.34, card_h * 0.46)} f",
        "0.769 0.710 0.992 rg",
        f"{_ellipse_path(card_x + card_w * 0.62, card_y, card_w * 0.22, card_h * 0.28)} f",
        "/GsRing gs",
        "1 1 1 RG",
        f"{18.0 * unit:.2f} w",
        f"{_ellipse_path(card_x + card_w - card_w * (100.0 / 760.0), card_y + card_h - card_h * (20.0 / 280.0), card_w * (140.0 / 760.0), card_h * (90.0 / 280.0))} S",
        f"{_ellipse_path(card_x + card_w * (246.8 / 760.0), card_y + card_h - card_h * (290.0 / 280.0), card_w * (110.0 / 760.0), card_h * (70.0 / 280.0))} S",
        "Q",
    ])
    perf_x = card_x + card_w * 0.73
    ops.extend([
        "[3 2.2] 0 d",
        "1 1 1 RG",
        f"{max(1.0, 1.6 * unit):.2f} w",
        f"{perf_x:.2f} {card_y + 14.0 * unit:.2f} m {perf_x:.2f} {card_y + card_h - 14.0 * unit:.2f} l S",
        "[] 0 d",
        "0.071 0.031 0.122 rg",
        f"{_ellipse_path(card_x, card_y + card_h / 2.0, 16.0 * unit, 16.0 * unit)} f",
        f"{_ellipse_path(perf_x, card_y + card_h, 13.0 * unit, 13.0 * unit)} f",
        f"{_ellipse_path(perf_x, card_y, 13.0 * unit, 13.0 * unit)} f",
    ])


def canvas_element_box(el, card_x: float, card_y: float, card_w: float, card_h: float):
    """Map a canvas percentage box onto PDF points. Canvas y grows downward."""
    x_pct = float(el.get("x") or 0)
    y_pct = float(el.get("y") or 0)
    w_pct = float(el.get("w") or 10)
    h_pct = float(el.get("h") or 6)
    x = card_x + (x_pct / 100.0) * card_w
    w = max(1.0, (w_pct / 100.0) * card_w)
    h = max(1.0, (h_pct / 100.0) * card_h)
    top = card_y + card_h - (y_pct / 100.0) * card_h
    return x, top - h, w, h


def _canvas_align(el) -> str:
    align = str(el.get("align") or "").strip().lower()
    if align in {"left", "center", "right"}:
        return align
    return "center" if str(el.get("type") or "") in _CENTER_TYPES else "left"


def _canvas_font_px(el, template_id: str) -> float:
    try:
        saved = float(el.get("fontSize") or 0)
    except (TypeError, ValueError):
        saved = 0
    if saved >= 6:
        return saved
    etype = str(el.get("type") or "")
    if template_id == "sunset" and etype == "ticket_type":
        return 28
    if template_id == "sunset" and etype == "title":
        return 10
    if template_id == "vip_gold" and etype == "ticket_type":
        return 28
    if template_id == "vip_gold" and etype == "title":
        return 12
    # Keep in step with defaultFontPx() in frontend/js/ticket-canvas.js.
    if template_id == "midnight" and etype == "name":
        return 18
    if template_id == "midnight" and etype == "ticket_type":
        return 16
    if template_id == "midnight" and etype == "title":
        return 12
    if etype in {"ticket_type", "title", "name"}:
        return 16
    if etype in {"stub", "badge"}:
        return 10
    return 12


def _split_to_width(text: str, max_chars: int) -> list[str]:
    """Wrap the whole string. Long words continue on the next line instead of being cut."""
    max_chars = max(4, int(max_chars))
    words = _ascii_text(text, "").split()
    lines: list[str] = []
    current = ""
    for word in words:
        pieces = [word[i:i + max_chars] for i in range(0, len(word), max_chars)] or [word]
        for piece in pieces:
            trial = (current + " " + piece).strip()
            if current and len(trial) > max_chars:
                lines.append(current)
                current = piece
            else:
                current = trial
    if current:
        lines.append(current)
    return lines or [""]


# Standard 14 font widths (1/1000 em) for ASCII 32..126. /F1 is Helvetica-Bold, /F2 is Helvetica.
_HELVETICA_WIDTHS = (
    278, 278, 355, 556, 556, 889, 667, 222, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    222, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
)
_HELVETICA_BOLD_WIDTHS = (
    278, 333, 474, 556, 556, 889, 722, 278, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
    975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
    278, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
    611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
)
# Same line height as the designer's sized text (.tc-node.has-font-size: line-height 1.15).
_TEXT_LINE_HEIGHT = 1.15
_CAP_HEIGHT = 0.718


def text_width(text: str, size: float, font: str = "/F2") -> float:
    table = _HELVETICA_BOLD_WIDTHS if font == "/F1" else _HELVETICA_WIDTHS
    total = 0
    for ch in str(text or ""):
        code = ord(ch)
        total += table[code - 32] if 32 <= code <= 126 else 556
    return total * float(size) / 1000.0


def _wrap_to_width(text: str, max_w: float, size: float, font: str) -> tuple[list[str], bool]:
    """Word-wrap by measured width. A word wider than the box continues on the next line.

    Returns (lines, split_word) so callers can shrink the type instead of breaking a word.
    """
    words = _ascii_text(text, "").split()
    lines: list[str] = []
    current = ""
    split_word = False
    for word in words:
        trial = f"{current} {word}" if current else word
        if text_width(trial, size, font) <= max_w:
            current = trial
            continue
        if current:
            lines.append(current)
            current = ""
        piece = ""
        for ch in word:
            if piece and text_width(piece + ch, size, font) > max_w:
                lines.append(piece)
                piece = ch
                split_word = True
            else:
                piece += ch
        current = piece
    if current:
        lines.append(current)
    return lines or [""], split_word


def _draw_text_box(ops, text, x, y, w, h, size, rgb, align, font="/F1", nowrap=False):
    """Draw the full string inside the canvas box, shrinking the type so nothing is clipped.

    nowrap matches designer rows (white-space: nowrap): one line, shrunk to the box width.
    """
    text = _ascii_text(text, "")
    if not text or w < 4 or h < 4:
        return
    size = min(72.0, max(6.0, float(size or 10)))
    inner_w = max(2.0, w - 2.0)
    if nowrap:
        while size > 5.0 and (text_width(text, size, font) > inner_w or size * _TEXT_LINE_HEIGHT > h + 0.01):
            size = max(5.0, size - 0.35)
        lines = [text]
    else:
        lines, split_word = _wrap_to_width(text, inner_w, size, font)
        while size > 5.0 and (len(lines) * size * _TEXT_LINE_HEIGHT > h + 0.01 or (split_word and size > 6.0)):
            size = max(5.0, size - 0.35)
            lines, split_word = _wrap_to_width(text, inner_w, size, font)
    line_h = size * _TEXT_LINE_HEIGHT
    # Keep every line. A tiny box packs the lines tighter instead of dropping the rest of the name.
    if len(lines) * line_h > h:
        line_h = max(size, h / len(lines))
    block = line_h * len(lines)
    block_top = y + h - max(0.0, (h - block) / 2.0)
    ops.append("BT")
    ops.append(f"{font} {size:.2f} Tf {rgb} rg")
    for index, line in enumerate(lines):
        slot_mid = block_top - index * line_h - line_h / 2.0
        baseline = slot_mid - size * _CAP_HEIGHT / 2.0
        line_w = text_width(line, size, font)
        if align == "center":
            line_x = x + (w - line_w) / 2.0
        elif align == "right":
            line_x = x + w - 1.0 - line_w
        else:
            line_x = x + 1.0
        ops.append(f"1 0 0 1 {line_x:.2f} {baseline:.2f} Tm ({_pdf_escape(line)}) Tj")
    ops.append("ET")


_ROW_LABELS = {"name": "Name", "phone": "Phone", "email": "Email", "price": "Price"}


def _rotation_matrix(deg: float, cx: float, cy: float) -> str:
    """Designer rotation is clockwise on screen (y down). PDF y points up, so the angle flips."""
    import math
    rad = math.radians(-float(deg))
    cos_r, sin_r = math.cos(rad), math.sin(rad)
    e = cx - cx * cos_r + cy * sin_r
    f = cy - cx * sin_r - cy * cos_r
    return f"{cos_r:.5f} {sin_r:.5f} {-sin_r:.5f} {cos_r:.5f} {e:.2f} {f:.2f} cm"


def _close_rotation(ops: list, pending) -> None:
    if not pending:
        return
    start, matrix = pending
    if len(ops) > start:
        ops.insert(start, f"q {matrix}")
        ops.append("Q")


def _coerce_pdf_answer(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        parts = [_coerce_pdf_answer(v) for v in value]
        return ", ".join(p for p in parts if p)
    if isinstance(value, dict):
        for key in ("value", "answer", "text", "label", "name"):
            if value.get(key) is not None and str(value.get(key)).strip():
                return _coerce_pdf_answer(value.get(key))
        return ""
    text = str(value).strip()
    if not text or text.lower() in {"none", "null", "[object object]"}:
        return ""
    return text


def _show_label_enabled(el: dict, default: bool = True) -> bool:
    raw = el.get("showLabel", el.get("show_label", default))
    if raw is False or raw == 0:
        return False
    if isinstance(raw, str) and raw.strip().lower() in {"false", "0", "no", "off"}:
        return False
    if raw is True or raw == 1:
        return True
    if isinstance(raw, str) and raw.strip().lower() in {"true", "1", "yes", "on"}:
        return True
    return bool(default)


def _normalize_answer_key(value: str) -> str:
    import re
    return re.sub(r"[^a-z0-9]+", "", str(value or "").strip().lower())


def _is_placeholder_answer(value: str, *, keep_categories: bool = False) -> bool:
    text = str(value or "").strip().lower()
    if keep_categories:
        try:
            from Utils.action360_registration import CATEGORIES_WITHOUT_CLUB

            if text in CATEGORIES_WITHOUT_CLUB:
                return False
        except Exception:
            if text in {"ann", "guest", "interactor"}:
                return False
    return text in {"", "sample", "your text", "field", "attendee name", "guest", "n/a", "-", "none", "null"}


def _is_club_canvas_element(el: dict) -> bool:
    if not isinstance(el, dict):
        return False
    blob = _normalize_answer_key(
        " ".join(
            [
                _form_question_id_from_element(el),
                str(el.get("form_label") or el.get("formLabel") or ""),
                str(el.get("id") or ""),
            ]
        )
    )
    return "club" in blob


def _club_fallback_from_answers(answers: Optional[dict]) -> str:
    if not isinstance(answers, dict):
        return ""
    try:
        from Utils.action360_registration import club_display_value
    except Exception:
        return ""
    club = ""
    position = ""
    for key in ("a360_club", "Club", "Club Name", "club", "Rotary Club"):
        club = _coerce_pdf_answer(answers.get(key))
        if club:
            break
    for key in ("a360_position", "Position", "position", "Designation"):
        position = _coerce_pdf_answer(answers.get(key))
        if position:
            break
    return club_display_value(club, position)


def _label_lookup_variants(label: str) -> list:
    raw = str(label or "").strip()
    if not raw:
        return []
    out = [raw, raw.lower(), _normalize_answer_key(raw)]
    no_paren = re.sub(r"\([^)]*\)", " ", raw)
    no_paren = re.sub(r"\s+", " ", no_paren).strip()
    if no_paren and no_paren != raw:
        out.extend([no_paren, no_paren.lower(), _normalize_answer_key(no_paren)])
    before_colon = raw.split(":", 1)[0].strip()
    if before_colon and before_colon != raw:
        out.extend([before_colon, before_colon.lower(), _normalize_answer_key(before_colon)])
    return [x for x in out if x]


def _soft_key_match(a: str, b: str) -> bool:
    if not a or not b:
        return False
    if a == b:
        return True
    if len(a) >= 5 and b.startswith(a):
        return True
    if len(b) >= 5 and a.startswith(b):
        return True
    return False


def _form_question_id_from_element(el: dict) -> str:
    if not isinstance(el, dict):
        return ""
    qid = str(el.get("form_question_id") or el.get("formQuestionId") or "").strip()
    if qid:
        return qid
    eid = str(el.get("id") or "").strip()
    if eid.lower().startswith("form_") and len(eid) > 5:
        return eid[5:].strip()
    return ""


def _semantic_form_answer(answers: Optional[dict], el: dict) -> str:
    """Match Club / Position / Food canvas fields even when question ids differ."""
    if not isinstance(answers, dict) or not isinstance(el, dict):
        return ""
    blob = _normalize_answer_key(
        " ".join(
            [
                _form_question_id_from_element(el),
                str(el.get("form_label") or el.get("formLabel") or ""),
                str(el.get("id") or ""),
                str(el.get("text") or ""),
            ]
        )
    )
    groups = (
        ("club", ("a360_club", "Club", "Club Name", "Club Name (Club ID)", "club", "Rotary Club", "District and Club")),
        ("position", ("a360_position", "Position", "Designation")),
        ("food", ("a360_food", "Food preference", "Food", "Meal")),
        ("name", ("a360_name", "Name", "Attendee Name", "Full Name", "Member Full Name")),
        ("tickettype", ("_ticket_type", "Ticket Type", "ticket_type")),
    )
    for token, keys in groups:
        if token not in blob:
            continue
        keep_categories = token == "club"
        for key in keys:
            text = _coerce_pdf_answer(answers.get(key))
            if text and not _is_placeholder_answer(text, keep_categories=keep_categories):
                return text
        if token == "club":
            fallback = _club_fallback_from_answers(answers)
            if fallback and not _is_placeholder_answer(fallback, keep_categories=True):
                return fallback
    return ""


def _answer_for_form_field(answers: Optional[dict], el: dict) -> str:
    """Resolve a registration answer for a canvas form field element."""
    if not isinstance(answers, dict) or not isinstance(el, dict):
        return ""
    qid = _form_question_id_from_element(el)
    label = str(el.get("form_label") or el.get("formLabel") or "").strip()
    label_variants = _label_lookup_variants(label)
    keys = []
    if qid:
        bare = qid[2:] if qid.startswith("q_") else qid
        keys.extend([qid, bare, f"q_{bare}", _normalize_answer_key(qid)])
    keys.extend(label_variants)
    keep_categories = _is_club_canvas_element(el)
    for key in keys:
        if not key:
            continue
        text = _coerce_pdf_answer(answers.get(key))
        if text and not _is_placeholder_answer(text, keep_categories=keep_categories):
            return text
    label_norms = [_normalize_answer_key(v) for v in label_variants if v]
    for key, val in answers.items():
        if str(key).startswith("_"):
            continue
        text = _coerce_pdf_answer(val)
        if not text or _is_placeholder_answer(text, keep_categories=keep_categories):
            continue
        key_s = str(key).strip()
        key_norm = _normalize_answer_key(key_s)
        if qid and key_s.replace("q_", "", 1) == qid.replace("q_", "", 1):
            return text
        if qid and _soft_key_match(key_norm, _normalize_answer_key(qid)):
            return text
        for label_norm in label_norms:
            if _soft_key_match(key_norm, label_norm):
                return text
    return _semantic_form_answer(answers, el)


def _render_canvas_ticket(
    *,
    layout: dict,
    style: str,
    page_rgb,
    card_rgb,
    accent_rgb,
    text_rgb,
    muted_rgb,
    title: str,
    date_label: str,
    venue_label: str,
    type_label: str,
    seat_label: str,
    guest_name: str,
    guest_email: str,
    guest_phone: str,
    qty: int,
    total: float,
    booking_label: str,
    custom_footer: str,
    qr_jpeg: bytes,
    poster,
    logo,
    show_qr: bool,
    organizer_name: str = "",
    form_answers: Optional[dict] = None,
) -> Optional[dict]:
    """Place every host canvas element on a ticket with the same proportions."""
    elements = [el for el in (layout.get("canvas_elements") or []) if isinstance(el, dict)]
    if not elements:
        return None
    custom = str(layout.get("canvas_mode") or "") == "custom"
    custom_orient = "landscape"
    eticket = False
    template_id = "custom" if custom else str(layout.get("template_id") or "classic")
    if layout.get("text_color"):
        text_rgb = hex_to_rgb01_safe(layout.get("text_color"))
    if custom:
        orient = "portrait" if str(layout.get("orientation") or "") == "portrait" else "landscape"
        custom_orient = orient
        eticket = orient == "portrait" and str(layout.get("card_style") or "") == "eticket"
        if orient == "portrait":
            page_w, page_h, css_h = 570.0, 760.0, 760.0
            page_rgb = hex_to_rgb01_safe("#1f2023" if eticket else "#dbe7ff")
        else:
            page_w, page_h, css_h = 760.0, 291.2, 291.2
            page_rgb = hex_to_rgb01_safe("#ffffff")
        card_x, card_y, card_w, card_h = 0.0, 0.0, page_w, page_h
        card_rgb = hex_to_rgb01_safe(layout.get("card_color") or "#ffffff")
        if not layout.get("text_color"):
            text_rgb = hex_to_rgb01_safe("#111111")
        hidden = set()
        from Services.ticket_templates import logo_variant_for_color
        variant = "black" if layout.get("background_image") else logo_variant_for_color(layout.get("card_color") or "#ffffff")
        chosen = _load_jod_logo_image(variant)
        if chosen:
            logo = chosen
    else:
        if layout.get("card_color") and template_id not in {"midnight", "sunset", "vip_gold"}:
            card_rgb = hex_to_rgb01_safe(layout.get("card_color"))
        page_w, page_h, card_x, card_y, card_w, card_h, css_h = canvas_page_metrics(template_id)
        hidden = set(_CANVAS_HIDDEN.get(template_id, set()))
        if template_id not in {"midnight", "sunset"}:
            hidden.add("stub")

    def _rgb(rgb):
        return f"{rgb[0]:.3f} {rgb[1]:.3f} {rgb[2]:.3f}"

    text_paint = _rgb(text_rgb)
    # E-ticket designer greys venue, quantity, seat and row labels with #4b5563; other cards use the text color.
    eticket_muted = _rgb(hex_to_rgb01_safe("#4b5563"))
    radius = max(8.0, card_h * (22.0 / 280.0)) if template_id == "midnight" else (8.0 if template_id == "vip_gold" else 12.0)
    ops = [
        f"{_rgb(page_rgb)} rg 0 0 {page_w:.1f} {page_h:.1f} re f",
        f"{_rgb(card_rgb)} rg",
        f"{_round_rect_path(card_x, card_y, card_w, card_h, radius)} f",
    ]
    resource_extra = ""
    xobjects: dict[str, tuple[bytes, int, int, str]] = {}
    image_seq = 0
    # Draw host background photo under accents/text so PDF matches the canvas preview.
    if custom and layout.get("background_image"):
        bg = _load_poster_image(str(layout.get("background_image") or ""))
        if not bg:
            bg = _load_poster_image(_absolute_media_url(str(layout.get("background_image") or "")))
        if bg:
            filt, payload, iw, ih = bg[0], bg[1], bg[2], bg[3]
            xobjects["ImB"] = (payload, iw, ih, filt)
            ops.append(_cover_image("ImB", card_x, card_y, card_w, card_h, iw, ih, radius))
    artwork = bool(custom and str(layout.get("background_image") or "").strip())
    if custom and not artwork:
        accent = hex_to_rgb01_safe(
            layout.get("accent_color") or ("#5b9dff" if custom_orient == "portrait" else "#e48aa8")
        )
        if custom_orient == "landscape":
            ops.append(f"{_rgb(accent)} RG 10.0 w")
            ops.append(f"{_round_rect_path(card_x + 6, card_y + 6, card_w - 12, card_h - 12, 16)} S")
            perf_x = card_x + card_w * 0.70
            ops.append(f"{_rgb(accent)} RG 1.3 w [3 3.5] 0 d")
            ops.append(f"{perf_x:.1f} {card_y + card_h * 0.1:.1f} m {perf_x:.1f} {card_y + card_h * 0.9:.1f} l S")
            ops.append("[] 0 d")
        elif eticket:
            pass
        else:
            band_h = max(16.0, card_h * 0.04)
            top = card_y + card_h - band_h
            ops.extend([
                "q",
                f"{card_x:.1f} {top:.1f} {card_w:.1f} {band_h:.1f} re W n",
                f"{_rgb(accent)} rg {card_x:.1f} {top:.1f} {card_w:.1f} {band_h:.1f} re f",
                "1 1 1 RG 2.2 w",
            ])
            stripe_x = card_x - band_h
            while stripe_x < card_x + card_w + band_h:
                ops.append(f"{stripe_x:.1f} {card_y + card_h:.1f} m {stripe_x + band_h:.1f} {top:.1f} l S")
                stripe_x += 18.0
            ops.append("Q")
        notch_r = 12.0 if custom_orient == "landscape" else min(16.0, card_h * 0.035)
        if eticket:
            # Cut-outs at the header/body break and at the perforation (25% and 82.5% from the top).
            notch_points = [(nx, card_y + card_h * frac) for frac in (0.75, 0.175) for nx in (card_x, card_x + card_w)]
        else:
            notch_y = card_y + card_h * (0.50 if custom_orient == "landscape" else 0.38)
            notch_points = [(card_x, notch_y), (card_x + card_w, notch_y)]
        for notch_x, notch_y in notch_points:
            ops.append(f"{_rgb(page_rgb)} rg")
            ops.append(f"{_ellipse_path(notch_x, notch_y, notch_r, notch_r)} f")
            if custom_orient == "landscape":
                clip_x = card_x if notch_x <= card_x else card_x + card_w * 0.5
                ops.extend([
                    "q",
                    f"{clip_x:.1f} {card_y:.1f} {card_w * 0.5:.1f} {card_h:.1f} re W n",
                    f"{_rgb(accent)} RG 8 w",
                    f"{_ellipse_path(notch_x, notch_y, notch_r, notch_r)} S",
                    "Q",
                ])
    elif template_id == "midnight":
        resource_extra = _midnight_resources(card_x, card_y, card_w, card_h)
        _paint_midnight_face(ops, card_x, card_y, card_w, card_h)
    elif template_id == "vip_gold":
        gold_w = card_w * 0.68
        ops.extend([
            "q",
            f"{_round_rect_path(card_x, card_y, card_w, card_h, radius)} W n",
            "0.93 0.78 0.35 rg",
            f"{card_x:.1f} {card_y:.1f} {gold_w:.1f} {card_h:.1f} re f",
            "0.04 0.04 0.04 rg",
            f"{card_x + gold_w:.1f} {card_y:.1f} {card_w - gold_w:.1f} {card_h:.1f} re f",
            "Q",
        ])
    elif template_id == "sunset":
        stub_w = card_w * 0.26
        ops.extend([
            "q",
            f"{_round_rect_path(card_x, card_y, card_w, card_h, radius)} W n",
            "1.00 0.48 0.10 rg",
            f"{card_x:.1f} {card_y:.1f} {card_w:.1f} {card_h:.1f} re f",
            "0.78 0.18 0.08 rg",
            f"{card_x + card_w - stub_w:.1f} {card_y:.1f} {stub_w:.1f} {card_h:.1f} re f",
            "Q",
        ])
    elif template_id in {"concert", "festival", "neon_night"}:
        ops.extend([
            "q",
            f"{_round_rect_path(card_x, card_y, card_w, card_h, radius)} W n",
            f"{_rgb(accent_rgb)} rg",
            f"{card_x:.1f} {card_y:.1f} {max(8.0, card_w * 0.025):.1f} {card_h:.1f} re f",
            "Q",
        ])
    elif template_id == "minimal":
        ops.extend([
            f"{_rgb(accent_rgb)} rg",
            f"{card_x + 16:.1f} {card_y + card_h - 14:.1f} {min(88.0, card_w * 0.28):.1f} 3.5 re f",
        ])
    else:
        ops.extend([
            "q",
            f"{_round_rect_path(card_x, card_y, card_w, card_h, radius)} W n",
            f"{_rgb(accent_rgb)} rg",
            f"{card_x:.1f} {card_y:.1f} {card_w:.1f} 5 re f",
            "Q",
        ])

    price_text = _money(total)
    qty_text = "1 Ticket" if qty == 1 else f"{qty} Tickets"
    date_value = date_label
    time_value = ""
    # Only peel time into a separate field when the layout actually has a time block.
    # Default e-ticket shows date + start time on the same date line.
    canvas_els = layout.get("canvas_elements") if isinstance(layout.get("canvas_elements"), list) else []
    has_time_el = any(isinstance(el, dict) and el.get("type") == "time" for el in canvas_els)
    if custom and has_time_el and date_label.count(",") >= 3:
        date_value, time_value = date_label.rsplit(",", 1)
        date_value = date_value.strip()
        time_value = time_value.strip()
    booking_text = booking_label if template_id in {"midnight", "sunset", "vip_gold", "custom"} else f"BOOKING ID: #{booking_label}"
    values = {
        "title": title,
        "badge": "E-Ticket",
        "date": date_value,
        "time": time_value or "Time TBA",
        "venue": venue_label,
        "qty": qty_text,
        "ticket_type": type_label,
        "seat": seat_label,
        "name": guest_name,
        "phone": guest_phone,
        "email": guest_email,
        "booking_id": booking_text,
        "ticket_id": f"TICKET-{booking_label}",
        "organizer": _ascii_text(organizer_name, "") or "Organizer",
        "price": price_text if template_id in {"midnight", "sunset", "vip_gold", "custom"} else f"Price  {price_text}",
        "footer": custom_footer,
    }
    plain_types = {"midnight", "sunset", "vip_gold"}
    if template_id == "midnight":
        for key in ("ticket_type", "title"):
            if values.get(key):
                values[key] = values[key].upper()
        guest_name_text = values.get("name") or ""
        # Never re-apply legacy "(Guest)" labels on ticket faces.
        if guest_name_text.upper().endswith(" (GUEST)"):
            guest_name_text = guest_name_text[:-8].strip()
        if guest_name_text:
            values["name"] = guest_name_text.upper()

    pending_rotation = None
    for el in elements:
        _close_rotation(ops, pending_rotation)
        pending_rotation = None
        etype = str(el.get("type") or "").strip().lower()
        if not etype or etype in hidden:
            continue
        flag = _CANVAS_FLAGS.get(etype)
        # Custom canvases already chose which fields to place. Flag defaults from
        # e-ticket/reference layouts must not hide those placed fields.
        if flag and not custom and not bool(layout.get(flag, True)):
            continue
        x, y, w, h = canvas_element_box(el, card_x, card_y, card_w, card_h)
        try:
            rotation = float(el.get("rotation") or 0)
        except (TypeError, ValueError):
            rotation = 0.0
        if abs(rotation) > 0.01:
            pending_rotation = (len(ops), _rotation_matrix(rotation, x + w / 2.0, y + h / 2.0))
        own = str(el.get("color") or "").strip()
        paint = text_paint
        if own.startswith("#"):
            paint = _rgb(hex_to_rgb01_safe(own))
        size = _canvas_font_px(el, template_id) * (card_h / css_h)
        align = _canvas_align(el)

        if etype in {"line", "dashed_line"}:
            color = _rgb(hex_to_rgb01_safe(own or "#94a3b8"))
            if etype == "dashed_line":
                ops.append("[3 2] 0 d")
            ops.extend([
                f"{color} RG {max(1.0, min(w, h) * 0.35):.1f} w",
                (
                    f"{x + w / 2.0:.1f} {y:.1f} m {x + w / 2.0:.1f} {y + h:.1f} l S"
                    if h > w * 1.4
                    else f"{x:.1f} {y + h / 2.0:.1f} m {x + w:.1f} {y + h / 2.0:.1f} l S"
                ),
            ])
            if etype == "dashed_line":
                ops.append("[] 0 d")
            continue
        if etype == "rectangle":
            color = _rgb(hex_to_rgb01_safe(own or "#38bdf8"))
            ops.extend([
                f"{color} RG 1.2 w",
                f"{x:.1f} {y:.1f} {w:.1f} {h:.1f} re S",
            ])
            continue
        if etype == "circle":
            color = _rgb(hex_to_rgb01_safe(own or "#22d3ee"))
            fill = str(el.get("fill") or "").strip()
            ops.append(f"{color} RG 1.2 w")
            if fill.startswith("#"):
                ops.append(f"{_rgb(hex_to_rgb01_safe(fill))} rg")
                ops.append(_ellipse_path(x + w / 2.0, y + h / 2.0, w / 2.0, h / 2.0) + " B")
            else:
                ops.append(_ellipse_path(x + w / 2.0, y + h / 2.0, max(1.0, w / 2.0), max(1.0, h / 2.0)) + " S")
            continue
        if etype == "qr":
            if not show_qr:
                continue
            pad = 3.0
            if qr_jpeg:
                qw, qh = _jpeg_dimensions(qr_jpeg)
                xobjects["ImQ"] = (qr_jpeg, qw, qh, "DCTDecode")
                side = min(w, h) - pad * 2
                qx = x + (w - side) / 2.0
                qy = y + (h - side) / 2.0
                if template_id in {"sunset", "vip_gold"}:
                    ops.append(f"1 1 1 rg {qx - 2:.1f} {qy - 2:.1f} {side + 4:.1f} {side + 4:.1f} re f")
                ops.append(_draw_image("ImQ", qx, qy, side, side))
            continue
        if etype == "jod_logo":
            if custom and layout.get("background_image"):
                ops.append(f"1 1 1 rg {x:.1f} {y:.1f} {w:.1f} {h:.1f} re f")
            if logo:
                filt, payload, lw, lh = logo
                xobjects["ImL"] = (payload, lw, lh, filt)
                aspect = (lw / float(lh)) if lh else 3.0
                draw_h = min(h * 0.8, w / aspect)
                draw_w = draw_h * aspect
                ops.append(_draw_image("ImL", x + (w - draw_w) / 2.0, y + (h - draw_h) / 2.0, draw_w, draw_h))
            else:
                _draw_text_box(ops, "JOD Events", x, y, w, h, size, paint, "center")
            continue
        if etype in {"poster", "image", "organizer_logo"}:
            image = poster if etype == "poster" else None
            if etype in {"image", "organizer_logo"}:
                image = _load_poster_image(_absolute_media_url(str(el.get("src") or "")))
            if image:
                filt, payload, iw, ih, = image[0], image[1], image[2], image[3]
                image_seq += 1
                name = f"ImC{image_seq}"
                xobjects[name] = (payload, iw, ih, filt)
                ops.append(_cover_image(name, x, y, w, h, iw, ih, 4))
            continue
        if etype == "text":
            weight = "/F1" if str(el.get("fontWeight") or "") in {"600", "700", "800"} else "/F2"
            form_qid = _form_question_id_from_element(el)
            form_label = str(el.get("form_label") or el.get("formLabel") or "").strip()
            raw_text = str(el.get("text") or "").strip()
            if form_qid or form_label:
                label = form_label
                club_field = _is_club_canvas_element(el)
                answered = _answer_for_form_field(form_answers, el)
                if club_field and (
                    not answered
                    or _is_placeholder_answer(answered, keep_categories=True)
                ):
                    answered = _club_fallback_from_answers(form_answers) or answered
                value = answered or ""
                if label and value.lower().startswith(label.lower() + ":"):
                    value = value[len(label) + 1 :].strip()
                elif not label and ":" in value:
                    left, right = value.split(":", 1)
                    if 0 < len(left.strip()) < 48:
                        label = left.strip()
                        value = right.strip()
                if _is_placeholder_answer(value, keep_categories=club_field):
                    value = answered or ""
                value = _ascii_text(value, "")
                label = _ascii_text(label, "")
                if not value:
                    continue
                # Without a real form_label, keep value-only (avoid printing "Field").
                show_form_label = bool(label) and _show_label_enabled(el, True)
                if show_form_label:
                    label_w = min(w * 0.45, text_width(label, size, "/F1") + 2.0)
                    gap = 12.0 * (card_h / css_h)
                    label_paint = eticket_muted if eticket else paint
                    value_align = "right" if align == "right" else ("center" if align == "center" else "left")
                    if align == "left":
                        _draw_text_box(ops, label, x, y, label_w, h, size, label_paint, "left", "/F1", nowrap=True)
                        _draw_text_box(
                            ops,
                            value,
                            x + label_w + gap,
                            y,
                            max(4.0, w - label_w - gap),
                            h,
                            size,
                            paint,
                            "left",
                            weight,
                            nowrap=True,
                        )
                    else:
                        _draw_text_box(ops, label, x, y, label_w, h, size, label_paint, "left", "/F1", nowrap=True)
                        _draw_text_box(
                            ops,
                            value,
                            x + label_w + gap,
                            y,
                            max(4.0, w - label_w - gap),
                            h,
                            size,
                            paint,
                            value_align,
                            weight,
                            nowrap=True,
                        )
                else:
                    _draw_text_box(ops, value, x, y, w, h, size, paint, align, weight, nowrap=True)
            else:
                _draw_text_box(ops, raw_text, x, y, w, h, size, paint, align, weight)
            continue
        if etype == "stub":
            stub = str(el.get("text") or "").strip() or " ".join(part for part in (type_label, title) if part)
            if template_id == "midnight":
                stub = stub.upper()
            stub = _ascii_text(stub, "")[:80]
            if not stub:
                continue
            cx = x + w / 2.0
            cy = y + h / 2.0
            char_w = max(3.0, size * 0.52)
            text_w = len(stub) * char_w
            ops.extend([
                "BT",
                f"/F1 {max(7.0, size):.1f} Tf {paint} rg",
                f"0 1 -1 0 {cx:.1f} {cy - text_w / 2.0:.1f} Tm ({_pdf_escape(stub)}) Tj",
                "ET",
            ])
            continue
        value = values.get(etype, "")
        if not value:
            continue
        show_field_label = _show_label_enabled(el, True)
        if etype in _ROW_LABELS and template_id not in plain_types:
            row_value = price_text if etype == "price" else value
            if not show_field_label:
                # Value only — honor the element's alignment like other plain fields.
                _draw_text_box(ops, row_value, x, y, w, h, size, paint, align or "left", "/F1", nowrap=True)
                continue
            # Designer rows: label + value. Left align keeps them together; otherwise value can sit right.
            label = "Total Amount" if (eticket and etype == "price") else _ROW_LABELS[etype]
            label_paint = eticket_muted if (eticket and etype != "price") else paint
            label_size = size
            label_w = min(w * 0.45, text_width(label, label_size, "/F1") + 2.0)
            gap = 12.0 * (card_h / css_h)
            value_align = "left" if align in {"", "left"} else align
            _draw_text_box(ops, label, x, y, label_w, h, label_size, label_paint, "left", "/F1", nowrap=True)
            _draw_text_box(
                ops,
                row_value,
                x + label_w + gap,
                y,
                max(4.0, w - label_w - gap),
                h,
                size,
                paint,
                "right" if value_align == "right" else "left",
                "/F1",
                nowrap=True,
            )
            continue
        if eticket and etype == "booking_id" and show_field_label:
            value = f"BOOKING ID: #{value}"
        if custom and custom_orient == "landscape" and etype == "ticket_type":
            value = value.upper()
        chosen_weight = str(el.get("fontWeight") or "")
        if chosen_weight in {"400", "500"}:
            font = "/F2"
        elif chosen_weight in {"600", "700", "800"} or etype in {"title", "ticket_type", "name", "booking_id", "price", "ticket_id"}:
            font = "/F1"
        else:
            font = "/F2"
        use_paint = eticket_muted if eticket and etype in {"venue", "qty", "seat"} else paint
        _draw_text_box(ops, value, x, y, w, h, size, use_paint, align, font)
    _close_rotation(ops, pending_rotation)

    return {
        "ops": ops,
        "xobjects": xobjects,
        "page_w": page_w,
        "page_h": page_h,
        "resource_extra": resource_extra,
    }


def hex_to_rgb01_safe(hex_color: str):
    from Services.ticket_templates import hex_to_rgb01
    return hex_to_rgb01(hex_color)


def build_mticket_pdf_bytes(
    *,
    booking_id,
    event_name: str,
    event_date=None,
    venue: str = "",
    language: str = "English",
    event_format: str = "Live Event",
    ticket_type: str = "General Admission",
    quantity: int = 1,
    total_price: float = 0,
    gst_amount: float = 0,
    qr_token: str = "",
    poster_url: str = "",
    seat_number: str = "General Admission",
    payment_mode: str = "",
    include_qr: bool = True,
    ticket_layout: Optional[dict] = None,
    attendee_name: str = "",
    attendee_email: str = "",
    attendee_phone: str = "",
    attendee_guest_label: str = "",
    organizer_name: str = "",
    form_answers: Optional[dict] = None,
    _return_page_chunk: bool = False,
) -> Optional[bytes | dict]:
    """One-page M-ticket PDF. Returns None if assembly fails."""
    try:
        from Services.ticket_templates import (
            DEFAULT_LAYOUT,
            get_template,
            hex_to_rgb01,
            normalize_ticket_layout,
        )

        layout = normalize_ticket_layout(
            ticket_layout if isinstance(ticket_layout, dict) else DEFAULT_LAYOUT,
            is_premium=True,
        )
        tmpl = get_template(layout.get("template_id"))
        pdf_theme = tmpl.get("pdf") or {}
        page_rgb = pdf_theme.get("page_rgb", (0.97, 0.97, 0.98))
        card_rgb = pdf_theme.get("card_rgb", (1, 1, 1))
        accent_rgb = hex_to_rgb01(layout.get("accent_color") or tmpl["preview"]["accent"])
        text_rgb = pdf_theme.get("text_rgb", (0.07, 0.09, 0.15))
        muted_rgb = pdf_theme.get("muted_rgb", (0.42, 0.45, 0.50))
        style = str(pdf_theme.get("style") or "classic")

        custom_layout = str(layout.get("canvas_mode") or "") == "custom"
        show_venue = bool(layout.get("show_venue", True)) or custom_layout
        show_date = bool(layout.get("show_date", True)) or custom_layout
        show_price = bool(layout.get("show_price", True)) or custom_layout
        show_seat = bool(layout.get("show_seat", True)) or custom_layout
        show_ticket_type = bool(layout.get("show_ticket_type", True)) or custom_layout
        show_jod_logo = bool(layout.get("show_jod_logo", True))
        allow_attendee_name = bool(layout.get("show_attendee_name", True)) or custom_layout
        show_attendee_name = allow_attendee_name and bool(str(attendee_name or "").strip())
        show_attendee_email = (
            bool(layout.get("show_attendee_email", True)) or custom_layout
        ) and bool(str(attendee_email or "").strip())
        show_attendee_phone = (
            bool(layout.get("show_attendee_phone", True)) or custom_layout
        ) and bool(str(attendee_phone or "").strip())
        custom_footer = _ascii_text(layout.get("custom_footer") or "", "")
        headline_override = _ascii_text(layout.get("headline_override") or "", "")
        ticket_type_override = _ascii_text(layout.get("ticket_type_override") or "", "")
        guest_name = _ascii_text(attendee_name, "") if show_attendee_name else ""
        guest_email = _ascii_text(attendee_email, "") if show_attendee_email else ""
        guest_phone = _ascii_text(attendee_phone, "") if show_attendee_phone else ""
        guest_sub_label = _ascii_text(attendee_guest_label, "") if attendee_guest_label else ""
        attendee_rows: list[tuple[str, str]] = []
        name_value = guest_name
        if guest_name or (guest_sub_label and allow_attendee_name):
            if guest_sub_label and guest_name:
                name_value = f"{guest_name} ({guest_sub_label})"
            else:
                name_value = guest_name or guest_sub_label
            attendee_rows.append(("Name", name_value))
        if guest_phone:
            attendee_rows.append(("Phone", guest_phone))
        if guest_email:
            attendee_rows.append(("Email", guest_email))
        attendee_h = (10.0 + len(attendee_rows) * 14.0) if attendee_rows else 0.0

        title = _ascii_text(headline_override or event_name, "JOD Events") or "JOD Events"
        date_label = _ascii_text(_format_event_date(event_date), "Date TBA") if show_date else ""
        venue_label = _ascii_text(venue, "Venue details at location") if show_venue else ""
        format_label = _ascii_text(
            f"{language or 'English'}, {event_format or 'Live Event'}",
            "English, Live Event",
        )
        type_label = _ascii_text(ticket_type or ticket_type_override, "Standard Access") if show_ticket_type else ""
        seat_label = _ascii_text(seat_number, "General Admission") if show_seat else ""
        qty = max(1, int(quantity or 1))
        total = float(total_price or 0)
        gst = float(gst_amount or 0)
        if gst <= 0 and total > 0:
            gst = round(total * 0.18, 2)
        subtotal = max(0.0, total - gst)
        booking_label = f"JOD-{_short_booking_id(booking_id)}"
        show_qr = bool(include_qr and layout.get("show_qr", True))
        qr_jpeg = _fetch_qr_jpeg(qr_token) if show_qr else b""
        poster = _load_poster_image(_absolute_media_url(poster_url)) if poster_url else None
        badge_label = "Invoice" if not show_qr else "E-Ticket"
        logo = _load_jod_logo_image() if show_jod_logo else None
        if isinstance(layout.get("canvas_elements"), list) and layout.get("canvas_elements"):
            canvas_chunk = _render_canvas_ticket(
                layout=layout,
                style=style,
                page_rgb=page_rgb,
                card_rgb=card_rgb,
                accent_rgb=accent_rgb,
                text_rgb=text_rgb,
                muted_rgb=muted_rgb,
                title=title,
                date_label=date_label,
                venue_label=venue_label,
                type_label=type_label,
                seat_label=seat_label,
                guest_name=name_value,
                guest_email=guest_email,
                guest_phone=guest_phone,
                qty=qty,
                total=total,
                booking_label=booking_label,
                custom_footer=custom_footer,
                qr_jpeg=qr_jpeg,
                poster=poster,
                logo=logo,
                show_qr=show_qr,
                organizer_name=organizer_name,
                form_answers=form_answers if isinstance(form_answers, dict) else None,
            )
            if canvas_chunk:
                if _return_page_chunk:
                    return canvas_chunk
                return _assemble_pdf_from_page_chunks([canvas_chunk])

        poster_w, poster_h = 88.0, 110.0
        qr_size = 180.0
        header_h = poster_h
        seating_h = 58.0 if (show_ticket_type or show_seat) else 18.0
        qr_block_h = (qr_size + 44.0) if show_qr else 0.0
        totals_h = 0.0
        if show_price:
            totals_h = 86.0 if payment_mode else 70.0
        brand_h = 42.0 if show_jod_logo else (22.0 if custom_footer else 8.0)
        pad_x, pad_y = 22.0, 20.0
        card_w = 451.0
        card_h = (
            pad_y * 2
            + header_h
            + 18
            + seating_h
            + attendee_h
            + (16 if show_qr else 8)
            + qr_block_h
            + 18
            + totals_h
            + brand_h
        )
        card_x = (595.0 - card_w) / 2.0
        card_y = max(36.0, (842.0 - card_h) / 2.0)
        inner_x = card_x + pad_x
        inner_right = card_x + card_w - pad_x
        y = card_y + card_h - pad_y

        def _rgb(rgb):
            return f"{rgb[0]:.3f} {rgb[1]:.3f} {rgb[2]:.3f}"

        ops = [
            f"{_rgb(page_rgb)} rg 0 0 595 842 re f",
            f"{_rgb(card_rgb)} rg 0.83 0.85 0.88 RG 1 w",
            f"{_round_rect_path(card_x, card_y, card_w, card_h, 12)} B",
        ]

        # Accent marks clipped to the rounded card so corners stay clean.
        ops.append("q")
        ops.append(f"{_round_rect_path(card_x, card_y, card_w, card_h, 12)} W n")
        if style in ("concert", "festival", "neon_night"):
            ops.extend([
                f"{_rgb(accent_rgb)} rg",
                f"{card_x:.1f} {card_y:.1f} 10 {card_h:.1f} re f",
            ])
        elif style in ("midnight", "sunset", "vip_gold"):
            pass
        elif style == "minimal":
            # Larger short rule, inset past corner radius (matches canvas preview).
            ops.extend([
                f"{_rgb(accent_rgb)} rg",
                f"{inner_x:.1f} {card_y + card_h - pad_y - 6:.1f} 88 3.5 re f",
            ])
        else:
            # Classic bottom bar — drawn inside the clipped card.
            ops.extend([
                f"{_rgb(accent_rgb)} rg",
                f"{card_x:.1f} {card_y:.1f} {card_w:.1f} 5 re f",
            ])
        ops.append("Q")

        xobjects: dict[str, tuple[bytes, int, int, str]] = {}
        poster_box_x, poster_box_y = inner_x, y - poster_h
        if poster:
            filt, payload, pw, ph = poster
            xobjects["ImP"] = (payload, pw, ph, filt)
            ops.append(_cover_image("ImP", poster_box_x, poster_box_y, poster_w, poster_h, pw, ph, 8))
        else:
            muted_soft = tuple(min(1.0, c + 0.35) for c in muted_rgb)
            ops.extend([
                f"{_rgb(muted_soft)} rg",
                f"{_round_rect_path(poster_box_x, poster_box_y, poster_w, poster_h, 8)} f",
            ])

        text_x = inner_x + poster_w + 12
        title_lines = _wrap_text(title, 30, 2)
        venue_lines = _split_to_width(venue_label, 42)[:6] if venue_label else []
        ops.extend([
            "BT",
            f"/F1 15 Tf {_rgb(text_rgb)} rg",
            f"1 0 0 1 {text_x:.1f} {y - 16:.1f} Tm ({_pdf_escape(title_lines[0])}) Tj",
        ])
        cursor = y - 16
        if len(title_lines) > 1:
            cursor -= 16
            ops.append(f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(title_lines[1])}) Tj")
        cursor -= 15
        ops.extend([
            f"/F2 9 Tf {_rgb(muted_rgb)} rg",
            f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(format_label[:42])}) Tj",
        ])
        if date_label:
            cursor -= 14
            ops.extend([
                f"/F1 10 Tf {_rgb(text_rgb)} rg",
                f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(date_label[:44])}) Tj",
            ])
        if venue_lines:
            ops.append(f"/F2 8 Tf {_rgb(muted_rgb)} rg")
            for line in venue_lines:
                cursor -= 11
                ops.append(f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(line)}) Tj")
        ops.extend([
            f"/F1 8 Tf {_rgb(muted_rgb)} rg",
            _tj_right(inner_right, y - 16, badge_label, 5.1),
            "ET",
        ])

        block_top = poster_box_y - 16
        center_x = card_x + card_w / 2.0
        ops.extend([
            f"{_rgb(muted_rgb)} RG 0.7 w",
            f"{inner_x:.1f} {block_top + 8:.1f} m {inner_right:.1f} {block_top + 8:.1f} l S",
            "BT",
            f"/F2 9 Tf {_rgb(muted_rgb)} rg",
            _tj_center(center_x, block_top - 6, f"{qty} Ticket" if qty == 1 else f"{qty} Tickets", 4.8),
        ])
        if type_label:
            type_size = 11 if len(type_label) > 28 else 14
            type_char = 5.6 if len(type_label) > 28 else 8.0
            ops.extend([
                f"/F1 {type_size} Tf {_rgb(text_rgb)} rg",
                _tj_center(center_x, block_top - 26, type_label, type_char),
            ])
        if seat_label:
            ops.extend([
                f"/F2 10 Tf {_rgb(muted_rgb)} rg",
                _tj_center(center_x, block_top - 42, seat_label, 5.5),
            ])
        ops.append("ET")

        attendee_top = block_top - (58.0 if (show_ticket_type or show_seat) else 20.0)
        if attendee_rows:
            ops.append("BT")
            cursor_a = attendee_top
            for label, value in attendee_rows:
                ops.extend([
                    f"/F2 9 Tf {_rgb(muted_rgb)} rg",
                    f"1 0 0 1 {inner_x:.1f} {cursor_a:.1f} Tm ({_pdf_escape(label)}) Tj",
                    f"/F1 9 Tf {_rgb(text_rgb)} rg",
                    _tj_right(inner_right, cursor_a, value, 4.6 if len(value) > 28 else 5.0),
                ])
                cursor_a -= 13
            ops.append("ET")
            qr_anchor = cursor_a - 14
        else:
            qr_anchor = block_top - 58

        if show_qr:
            qr_top = qr_anchor
            qr_x = card_x + (card_w - qr_size) / 2.0
            qr_y = qr_top - qr_size
            if qr_jpeg:
                qw, qh = _jpeg_dimensions(qr_jpeg)
                xobjects["ImQ"] = (qr_jpeg, qw, qh, "DCTDecode")
                ops.append(_draw_image("ImQ", qr_x, qr_y, qr_size, qr_size))
            else:
                ops.extend([
                    f"0.97 0.98 0.99 rg {_rgb(muted_rgb)} RG 0.8 w",
                    f"{qr_x:.1f} {qr_y:.1f} {qr_size:.1f} {qr_size:.1f} re B",
                    f"BT /F2 11 Tf {_rgb(muted_rgb)} rg",
                    f"1 0 0 1 {qr_x + 48:.1f} {qr_y + 90:.1f} Tm ({_pdf_escape('QR pending')}) Tj ET",
                ])
            booking_text = f"BOOKING ID: #{booking_label}"
            booking_w = len(booking_text) * 6.35
            ops.extend([
                "BT",
                f"/F1 11 Tf {_rgb(text_rgb)} rg",
                f"1 0 0 1 {card_x + (card_w - booking_w) / 2.0:.1f} {qr_y - 22:.1f} Tm ({_pdf_escape(booking_text)}) Tj",
                "ET",
            ])
            policy_y = qr_y - 38
        else:
            policy_y = qr_anchor - 8

        divider_y = policy_y
        if show_price:
            ops.extend([
                "[5 4] 0 d 0.80 0.83 0.86 RG 1 w",
                f"{inner_x:.1f} {divider_y:.1f} m {inner_right:.1f} {divider_y:.1f} l S",
                "[] 0 d",
            ])
            ops.extend([
                "BT",
                f"/F1 11 Tf {_rgb(text_rgb)} rg",
                f"1 0 0 1 {inner_x:.1f} {divider_y - 22:.1f} Tm ({_pdf_escape('Price')}) Tj",
                _tj_right(inner_right, divider_y - 22, _money(total), 6.4),
                f"/F2 9 Tf {_rgb(muted_rgb)} rg",
                f"1 0 0 1 {inner_x:.1f} {divider_y - 40:.1f} Tm ({_pdf_escape(f'Ticket price (x{qty})')}) Tj",
                _tj_right(inner_right, divider_y - 40, _money(subtotal), 5.2),
                f"1 0 0 1 {inner_x:.1f} {divider_y - 54:.1f} Tm ({_pdf_escape('Convenience fee & GST (18%)')}) Tj",
                _tj_right(inner_right, divider_y - 54, _money(gst), 5.2),
            ])
            if payment_mode:
                ops.extend([
                    f"1 0 0 1 {inner_x:.1f} {divider_y - 70:.1f} Tm ({_pdf_escape('Payment Mode')}) Tj",
                    _tj_right(inner_right, divider_y - 70, _ascii_text(payment_mode)[:28], 5.2),
                ])
            ops.append("ET")
            brand_top = divider_y - (88.0 if payment_mode else 72.0)
        else:
            brand_top = divider_y

        if show_jod_logo or custom_footer:
            ops.extend([
                f"{_rgb(muted_rgb)} RG 0.6 w",
                f"{inner_x:.1f} {brand_top:.1f} m {inner_right:.1f} {brand_top:.1f} l S",
            ])
            if show_jod_logo and logo:
                filt, payload, lw, lh = logo
                xobjects["ImL"] = (payload, lw, lh, filt)
                logo_h = 28.0
                aspect = (lw / float(lh)) if lh else 3.0
                logo_w = min(140.0, logo_h * aspect)
                logo_x = center_x - logo_w / 2.0
                logo_y = brand_top - 8 - logo_h
                ops.append(_draw_image("ImL", logo_x, logo_y, logo_w, logo_h))
                if custom_footer:
                    ops.extend([
                        "BT",
                        f"/F2 8 Tf {_rgb(muted_rgb)} rg",
                        _tj_center(center_x, logo_y - 12, custom_footer[:48], 4.2),
                        "ET",
                    ])
            elif show_jod_logo:
                ops.extend([
                    "BT",
                    f"/F1 10 Tf {_rgb(accent_rgb)} rg",
                    _tj_center(center_x, brand_top - 16, "JOD Events", 5.8),
                    "ET",
                ])
            elif custom_footer:
                ops.extend([
                    "BT",
                    f"/F2 8 Tf {_rgb(muted_rgb)} rg",
                    _tj_center(center_x, brand_top - 14, custom_footer[:48], 4.2),
                    "ET",
                ])

        if _return_page_chunk:
            return {"ops": ops, "xobjects": xobjects}
        return _assemble_pdf_from_page_chunks([{"ops": ops, "xobjects": xobjects}])
    except Exception:
        return None


def build_mticket_pdf_from_booking(
    booking,
    qr_token: str = "",
    db=None,
    include_qr: bool = True,
    *,
    ticket_index: Optional[int] = None,
    _return_page_chunk: bool = False,
) -> Optional[bytes | dict]:
    """Build one M-ticket PDF from a Booking ORM row (per unique QR when qty > 1)."""
    event = getattr(booking, "event", None)
    ctx = _resolve_per_ticket_context(booking, qr_token=qr_token, db=db)
    token = ctx["qr_token"]
    poster = ""
    if event is not None:
        poster = getattr(event, "card_image", None) or getattr(event, "image_url", None) or ""
    qty = max(1, int(ctx.get("quantity") or 1))
    total = float(ctx.get("total_price") or 0)
    gst = float(ctx.get("gst_amount") or 0)
    guest_label = ""
    idx = int(ticket_index if ticket_index is not None else ctx.get("ticket_index") or 0)
    active_ticket = ctx.get("ticket")
    event_date = None
    public_start = getattr(event, "start_date", None) if event is not None else None
    if db is not None:
        try:
            from APIs.bookings import _event_schedule_display
            start_display, _, _, _ = _event_schedule_display(
                db,
                getattr(booking, "event_id", None),
                public_start,
                getattr(event, "end_date", None) if event is not None else None,
            )
            event_date = start_display
        except Exception:
            event_date = None
    if not event_date:
        try:
            from Utils.datetimes import format_utc_naive_as_ist_when
            event_date = format_utc_naive_as_ist_when(public_start) or public_start
        except Exception:
            event_date = public_start

    event_id = getattr(booking, "event_id", None)
    ticket_layout = _published_ticket_layout_for_event(db, event_id)
    if ticket_layout and not layout_belongs_to_event(ticket_layout, event_id):
        ticket_layout = None
    form_name, form_email, form_phone = _form_identity_for_booking(booking, db)
    ticket_name = (getattr(active_ticket, "attendee_name", None) or "").strip() if active_ticket else ""
    ticket_email = (getattr(active_ticket, "attendee_email", None) or "").strip() if active_ticket else ""
    ticket_phone = (getattr(active_ticket, "attendee_phone", None) or "").strip() if active_ticket else ""
    attendee_name, attendee_email, attendee_phone = registration_contact(
        ticket_name or form_name,
        ticket_email or form_email,
        ticket_phone or form_phone,
        getattr(booking, "receiver_name", None) if not ticket_name else ticket_name,
        getattr(booking, "receiver_email", None) if not ticket_email else ticket_email,
        getattr(booking, "receiver_phone", None) if not ticket_phone else ticket_phone,
    )
    form_answers = {}
    if db is not None:
        try:
            from APIs.bookings import _form_answers_for_booking
            form_answers = _form_answers_for_booking(db, booking, ticket_index=idx) or {}
        except Exception:
            form_answers = {}
    issued_ticket_type = (
        getattr(active_ticket, "ticket_type", None)
        or getattr(booking, "ticket_type", None)
        or "General Admission"
    )
    try:
        from Utils.action360_registration import enrich_ticket_answers

        form_answers = enrich_ticket_answers(
            form_answers,
            name=attendee_name,
            email=attendee_email,
            phone=attendee_phone,
            ticket_type=issued_ticket_type,
        )
    except Exception:
        pass

    return build_mticket_pdf_bytes(
        booking_id=getattr(booking, "booking_id", ""),
        event_name=getattr(event, "title", None) if event is not None else "JOD Events",
        event_date=event_date,
        venue=(getattr(event, "venue", None) or getattr(event, "location", None) or "") if event is not None else "",
        language=getattr(event, "language", None) if event is not None else "English",
        event_format=getattr(event, "event_format", None) if event is not None else "Live Event",
        ticket_type=issued_ticket_type,
        quantity=qty,
        total_price=total,
        gst_amount=gst,
        qr_token=token,
        poster_url=poster,
        seat_number=getattr(booking, "seat_number", None) or "General Admission",
        payment_mode=getattr(booking, "payment_mode", None) or "",
        include_qr=include_qr,
        ticket_layout=ticket_layout,
        attendee_name=attendee_name,
        attendee_email=attendee_email,
        attendee_phone=attendee_phone,
        attendee_guest_label=guest_label,
        organizer_name=(getattr(event, "organizer_name", None) or "") if event is not None else "",
        form_answers=form_answers,
        _return_page_chunk=_return_page_chunk,
    )


def build_combined_mticket_pdf_from_booking(
    booking,
    db=None,
    include_qr: bool = True,
) -> Optional[bytes]:
    """One PDF with one page per unique QR ticket (primary + Guest 1, Guest 2, …)."""
    tickets = [
        ticket for ticket in _ordered_booking_tickets(booking, db=db)
        if (getattr(ticket, "qr_token", None) or "").strip()
    ]
    if len(tickets) <= 1:
        result = build_mticket_pdf_from_booking(
            booking,
            qr_token=(tickets[0].qr_token if tickets else ""),
            db=db,
            include_qr=include_qr,
        )
        return result if isinstance(result, bytes) else None

    chunks: list[dict] = []
    for index, ticket in enumerate(tickets):
        token = (getattr(ticket, "qr_token", None) or "").strip()
        if not token:
            continue
        chunk = build_mticket_pdf_from_booking(
            booking,
            qr_token=token,
            db=db,
            include_qr=include_qr,
            ticket_index=index,
            _return_page_chunk=True,
        )
        if isinstance(chunk, dict):
            chunks.append(chunk)
    if not chunks:
        return None
    return _assemble_pdf_from_page_chunks(chunks)


def build_all_mticket_pdfs_from_booking(
    booking,
    db=None,
    include_qr: bool = True,
) -> List[Tuple[str, bytes, str]]:
    """Build one PDF per unique QR ticket (primary + Guest 1, Guest 2, …)."""
    tickets = _ordered_booking_tickets(booking, db=db)
    booking_qty = max(1, int(getattr(booking, "quantity", 1) or 1))
    if not tickets:
        pdf = build_mticket_pdf_from_booking(booking, db=db, include_qr=include_qr)
        if not pdf:
            return []
        return [(ticket_pdf_filename(booking.booking_id), pdf, "application/pdf")]

    if len(tickets) == 1 and booking_qty <= 1:
        pdf = build_mticket_pdf_from_booking(booking, qr_token=tickets[0].qr_token, db=db, include_qr=include_qr)
        if not pdf:
            return []
        return [(ticket_pdf_filename(booking.booking_id), pdf, "application/pdf")]

    out: List[Tuple[str, bytes, str]] = []
    for index, ticket in enumerate(tickets):
        token = (getattr(ticket, "qr_token", None) or "").strip()
        if not token:
            continue
        pdf = build_mticket_pdf_from_booking(booking, qr_token=token, db=db, include_qr=include_qr)
        if not pdf:
            continue
        filename = ticket_pdf_filename(booking.booking_id, ticket_index=index)
        out.append((filename, pdf, "application/pdf"))
    return out


def build_ticket_pdf_bytes(
    *,
    booking_id,
    event_name: str,
    event_date=None,
    qr_token: str,
    venue: str = "",
    language: str = "English",
    event_format: str = "Live Event",
    ticket_type: str = "General Admission",
    quantity: int = 1,
    total_price: float = 0,
    gst_amount: float = 0,
    poster_url: str = "",
    seat_number: str = "General Admission",
    payment_mode: str = "",
    include_qr: bool = True,
) -> Optional[bytes]:
    """Compatibility wrapper — same M-ticket PDF as email and download."""
    return build_mticket_pdf_bytes(
        booking_id=booking_id,
        event_name=event_name,
        event_date=event_date,
        venue=venue,
        language=language,
        event_format=event_format,
        ticket_type=ticket_type,
        quantity=quantity,
        total_price=total_price,
        gst_amount=gst_amount,
        qr_token=qr_token,
        poster_url=poster_url,
        seat_number=seat_number,
        payment_mode=payment_mode,
        include_qr=include_qr,
    )


# Admin portal download only — fixed 85mm x 130mm card on A4, attendee name instead of prices.
_ADMIN_CARD_W = 85.0 * 72.0 / 25.4  # ≈ 240.94 pt
_ADMIN_CARD_H = 130.0 * 72.0 / 25.4  # ≈ 368.50 pt
_ADMIN_TAGLINE = "PEOPLE | EVENTS | POSSIBILITIES"


def _load_image_from_bytes(data: bytes, max_w: int = 360, max_h: int = 480) -> Optional[tuple[str, bytes, int, int]]:
    if not data:
        return None
    if data[:2] == b"\xff\xd8":
        width, height = _jpeg_dimensions(data)
        return "DCTDecode", data, width, height
    png = _decode_png_rgb(data)
    if png:
        rgb, width, height = png
        rgb, width, height = _scale_rgb(rgb, width, height, max_w=max_w, max_h=max_h)
        return "FlateDecode", zlib.compress(rgb, 9), width, height
    return _via_pillow(data)


def _admin_logo_candidates(variant: str = "black") -> list[str]:
    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.abspath(os.path.join(here, "..", ".."))
    if str(variant or "black") == "white":
        names = ("JOD Events Logo White.png", "JOD Events Logo.png")
    else:
        names = ("JOD Events Logo.png", "jod-logo.png", "JOD Logo.png")
    paths = []
    for name in names:
        paths.append(os.path.join(repo_root, "frontend", "images", name))
        paths.append(os.path.join(here, "assets", name))
    env_logo = (os.getenv("JOD_TICKET_LOGO_PATH") or "").strip()
    if env_logo and str(variant or "black") != "white":
        paths.insert(0, env_logo)
    return paths


def _load_jod_logo_image(variant: str = "black") -> Optional[tuple[str, bytes, int, int]]:
    """Load the black or white JOD Events wordmark (local file, then CDN fallback)."""
    for path in _admin_logo_candidates(variant):
        try:
            if path and os.path.isfile(path):
                with open(path, "rb") as fh:
                    loaded = _load_image_from_bytes(fh.read(), max_w=420, max_h=180)
                if loaded:
                    return loaded
        except Exception:
            continue
    if str(variant or "black") == "white":
        return _load_jod_logo_image("black")
    for url in (
        "https://assets.jodevents.com/images/JOD%20Events%20Logo.png",
        "https://jodevents.com/images/JOD%20Events%20Logo.png",
    ):
        loaded = _load_image_from_bytes(_fetch_bytes(url), max_w=420, max_h=180)
        if loaded:
            return loaded
    return None


def _admin_footer_shapes(card_x: float, card_y: float, card_w: float, shape_h: float = 22.0) -> list[str]:
    """Darker orange corner shapes at the card bottom only (no light shade band)."""
    left = (
        f"{card_x:.2f} {card_y:.2f} m "
        f"{card_x + 78:.2f} {card_y:.2f} l "
        f"{card_x + 58:.2f} {card_y + shape_h * 0.55:.2f} "
        f"{card_x + 30:.2f} {card_y + shape_h * 0.35:.2f} "
        f"{card_x:.2f} {card_y + shape_h:.2f} c h"
    )
    right = (
        f"{card_x + card_w:.2f} {card_y:.2f} m "
        f"{card_x + card_w - 78:.2f} {card_y:.2f} l "
        f"{card_x + card_w - 58:.2f} {card_y + shape_h * 0.55:.2f} "
        f"{card_x + card_w - 30:.2f} {card_y + shape_h * 0.35:.2f} "
        f"{card_x + card_w:.2f} {card_y + shape_h:.2f} c h"
    )
    clip = _round_rect_path(card_x, card_y, card_w, _ADMIN_CARD_H, 10)
    return [
        f"q {clip} W n",
        "1.00 0.62 0.20 rg",
        f"{left} f",
        "0.98 0.52 0.12 rg",
        f"{right} f",
        "Q",
    ]


def build_admin_mticket_pdf_bytes(
    *,
    booking_id,
    event_name: str,
    event_date=None,
    venue: str = "",
    language: str = "English",
    event_format: str = "Live Event",
    ticket_type: str = "General Admission",
    quantity: int = 1,
    qr_token: str = "",
    poster_url: str = "",
    seat_number: str = "General Admission",
    attendee_name: str = "",
) -> Optional[bytes]:
    """Admin-only ticket PDF: 85x130mm card, brand footer + attendee name (no prices)."""
    try:
        title = _ascii_text(event_name, "JOD Events") or "JOD Events"
        date_label = _ascii_text(_format_event_date(event_date), "Date TBA")
        venue_label = _ascii_text(venue, "Venue details at location")
        format_label = _ascii_text(
            f"{language or 'English'}, {event_format or 'Live Event'}",
            "English, Live Event",
        )
        type_label = _ascii_text(ticket_type, "Standard Access")
        seat_label = _ascii_text(seat_number, "General Admission")
        qty = max(1, int(quantity or 1))
        booking_label = f"JOD-{_short_booking_id(booking_id)}"
        guest_name = _ascii_text(attendee_name, "Guest") or "Guest"
        qr_jpeg = _fetch_qr_jpeg(qr_token) if (qr_token or "").strip() else b""
        poster = _load_poster_image(_absolute_media_url(poster_url)) if poster_url else None
        logo = _load_jod_logo_image()

        card_w, card_h = _ADMIN_CARD_W, _ADMIN_CARD_H
        card_x = (595.0 - card_w) / 2.0
        card_y = max(36.0, (842.0 - card_h) / 2.0)
        pad_x, pad_y = 14.0, 12.0
        inner_x = card_x + pad_x
        inner_right = card_x + card_w - pad_x
        poster_w, poster_h = 54.0, 68.0
        qr_size = 96.0
        y = card_y + card_h - pad_y
        center_x = card_x + card_w / 2.0

        ops = [
            "0.97 0.97 0.98 rg 0 0 595 842 re f",
            "1 1 1 rg 0.83 0.85 0.88 RG 1 w",
            f"{_round_rect_path(card_x, card_y, card_w, card_h, 10)} B",
        ]
        # Low orange corner shapes only — leave white space above for the name.
        shape_h = 16.0
        ops.extend(_admin_footer_shapes(card_x, card_y, card_w, shape_h=shape_h))

        xobjects: dict[str, tuple[bytes, int, int, str]] = {}
        poster_box_x, poster_box_y = inner_x, y - poster_h
        if poster:
            filt, payload, pw, ph = poster
            xobjects["ImP"] = (payload, pw, ph, filt)
            ops.append(_cover_image("ImP", poster_box_x, poster_box_y, poster_w, poster_h, pw, ph, 6))
        else:
            ops.extend([
                "0.90 0.91 0.93 rg",
                f"{_round_rect_path(poster_box_x, poster_box_y, poster_w, poster_h, 6)} f",
            ])

        text_x = inner_x + poster_w + 10
        title_lines = _wrap_text(title, 20, 2)
        venue_lines = _wrap_text(venue_label, 24, 2)
        # Header: poster + event details only (no E-Ticket badge).
        ops.extend([
            "BT",
            "/F1 11 Tf 0.07 0.09 0.15 rg",
            f"1 0 0 1 {text_x:.1f} {y - 12:.1f} Tm ({_pdf_escape(title_lines[0])}) Tj",
        ])
        cursor = y - 12
        if len(title_lines) > 1:
            cursor -= 12
            ops.append(f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(title_lines[1])}) Tj")
        cursor -= 12
        ops.extend([
            "/F2 7 Tf 0.42 0.45 0.50 rg",
            f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(format_label[:30])}) Tj",
        ])
        cursor -= 11
        ops.extend([
            "/F1 8 Tf 0.07 0.09 0.15 rg",
            f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(date_label[:32])}) Tj",
        ])
        cursor -= 10
        ops.extend([
            "/F2 7 Tf 0.42 0.45 0.50 rg",
            f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(venue_lines[0])}) Tj",
        ])
        if len(venue_lines) > 1:
            cursor -= 9
            ops.append(f"1 0 0 1 {text_x:.1f} {cursor:.1f} Tm ({_pdf_escape(venue_lines[1])}) Tj")
        ops.append("ET")

        block_top = poster_box_y - 10
        ops.extend([
            "0.89 0.91 0.94 RG 0.7 w",
            f"{inner_x:.1f} {block_top + 5:.1f} m {inner_right:.1f} {block_top + 5:.1f} l S",
            "BT",
            "/F2 8 Tf 0.42 0.45 0.50 rg",
            _tj_center(center_x, block_top - 4, f"{qty} Ticket(s)", 4.2),
            "/F1 12 Tf 0.07 0.09 0.15 rg",
            _tj_center(center_x, block_top - 20, type_label[:26], 6.8),
            "/F2 8 Tf 0.42 0.45 0.50 rg",
            _tj_center(center_x, block_top - 34, seat_label[:26], 4.5),
            "ET",
        ])

        qr_top = block_top - 44
        qr_x = card_x + (card_w - qr_size) / 2.0
        qr_y = qr_top - qr_size
        if qr_jpeg:
            qw, qh = _jpeg_dimensions(qr_jpeg)
            xobjects["ImQ"] = (qr_jpeg, qw, qh, "DCTDecode")
            ops.append(_draw_image("ImQ", qr_x, qr_y, qr_size, qr_size))
        else:
            ops.extend([
                "0.97 0.98 0.99 rg 0.82 0.84 0.86 RG 0.8 w",
                f"{qr_x:.1f} {qr_y:.1f} {qr_size:.1f} {qr_size:.1f} re B",
                "BT /F2 9 Tf 0.42 0.45 0.50 rg",
                f"1 0 0 1 {qr_x + 24:.1f} {qr_y + 50:.1f} Tm ({_pdf_escape('QR pending')}) Tj ET",
            ])
        booking_text = f"BOOKING ID: #{booking_label}"
        booking_w = len(booking_text) * 5.2
        ops.extend([
            "BT",
            "/F1 9 Tf 0.07 0.09 0.15 rg",
            f"1 0 0 1 {card_x + (card_w - booking_w) / 2.0:.1f} {qr_y - 14:.1f} Tm ({_pdf_escape(booking_text)}) Tj",
            "ET",
        ])

        # Brand footer: dashed rule → logo → tagline → dashed rule → name → orange shapes.
        brand_top = qr_y - 24
        ops.extend([
            "[4 3] 0 d 0.80 0.83 0.86 RG 0.9 w",
            f"{inner_x:.1f} {brand_top:.1f} m {inner_right:.1f} {brand_top:.1f} l S",
            "[] 0 d",
        ])

        logo_draw_h = 24.0
        logo_y = brand_top - 6 - logo_draw_h
        if logo:
            filt, payload, lw, lh = logo
            xobjects["ImL"] = (payload, lw, lh, filt)
            aspect = (lw / float(lh)) if lh else 2.6
            logo_draw_w = min(108.0, logo_draw_h * aspect)
            logo_x = center_x - logo_draw_w / 2.0
            ops.append(_draw_image("ImL", logo_x, logo_y, logo_draw_w, logo_draw_h))
            tagline_y = logo_y - 10
        else:
            ops.extend([
                "BT",
                "/F1 14 Tf 0.07 0.09 0.15 rg",
                _tj_center(center_x, brand_top - 16, "JOD", 8.4),
                "/F2 7 Tf 0.20 0.22 0.26 rg",
                _tj_center(center_x, brand_top - 28, "E V E N T S", 4.0),
                "ET",
            ])
            tagline_y = brand_top - 40

        ops.extend([
            "BT",
            "/F2 6 Tf 0.35 0.38 0.42 rg",
            _tj_center(center_x, tagline_y, _ADMIN_TAGLINE, 3.35),
            "ET",
        ])

        name_max_chars = 18
        name_lines = _wrap_text(guest_name, name_max_chars, 2)
        name_font = 15 if max(len(line) for line in name_lines) <= 16 else 12
        name_char_w = 8.6 if name_font >= 15 else 6.8
        name_gap = 16 if name_font >= 15 else 14
        # Keep dashed line close under the tagline, and pin the name low so
        # there is a clear white gap between the rule and the name.
        name_rule_y = tagline_y - 8.0
        ascent = name_font * 0.78
        gap_below_rule = 26.0
        gap_above_shape = 6.0
        low_baseline = card_y + shape_h + gap_above_shape
        high_limit = name_rule_y - gap_below_rule - ascent
        if len(name_lines) == 1:
            name_top = min(low_baseline, high_limit)
        else:
            block = name_gap * (len(name_lines) - 1)
            name_top = min(low_baseline + block, high_limit + block)
            last_baseline = name_top - block
            if last_baseline < low_baseline:
                name_top = low_baseline + block

        ops.extend([
            "[4 3] 0 d 0.80 0.83 0.86 RG 0.9 w",
            f"{inner_x:.1f} {name_rule_y:.1f} m {inner_right:.1f} {name_rule_y:.1f} l S",
            "[] 0 d",
        ])
        ops.append("BT")
        ops.append(f"/F1 {name_font} Tf 0.07 0.09 0.15 rg")
        for i, line in enumerate(name_lines):
            ops.append(_tj_center(center_x, name_top - i * name_gap, line, name_char_w))
        ops.append("ET")

        stream = "\n".join(ops).encode("latin-1", "replace")
        xobject_refs = []
        image_objects = []
        next_obj = 7
        for name, (payload, width, height, pdf_filter) in xobjects.items():
            xobject_refs.append(f"/{name} {next_obj} 0 R")
            image_objects.append(_image_xobject(payload, width, height, pdf_filter))
            next_obj += 1
        xobject_dict = f"/XObject << {' '.join(xobject_refs)} >>" if xobject_refs else ""
        resources = (
            f"<< /Font << /F1 4 0 R /F2 5 0 R >> {xobject_dict} >>".encode("ascii")
        )
        contents_obj = f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream"
        page_obj = (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources "
            + resources
            + b" /Contents 6 0 R >>"
        )
        objects = [
            b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            page_obj,
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            contents_obj,
        ]
        objects.extend(image_objects)
        return _assemble_pdf(objects)
    except Exception:
        return None


def build_admin_mticket_pdf_from_booking(
    booking,
    *,
    attendee_name: str = "",
    qr_token: str = "",
    db=None,
) -> Optional[bytes]:
    """Build the host/admin ticket PDF using the **host-designed layout** (same M-ticket
    renderer as the user-facing download).  Falls back to the legacy 85x130mm admin card
    only when no host design exists for the event.
    """
    event = getattr(booking, "event", None)
    token = (qr_token or "").strip()
    if not token:
        tickets = list(getattr(booking, "tickets", None) or [])
        for ticket in tickets:
            if (getattr(ticket, "qr_token", None) or "").strip():
                token = ticket.qr_token.strip()
                break
    poster = ""
    if event is not None:
        poster = getattr(event, "card_image", None) or getattr(event, "image_url", None) or ""
    qty = max(1, int(getattr(booking, "quantity", 1) or 1))
    total = float(getattr(booking, "total_price", 0) or 0)
    gst = float(getattr(booking, "gst_amount", 0) or 0)
    event_date = None
    public_start = getattr(event, "start_date", None) if event is not None else None
    if db is not None:
        try:
            from APIs.bookings import _event_schedule_display
            start_display, _, _, _ = _event_schedule_display(
                db,
                getattr(booking, "event_id", None),
                public_start,
                getattr(event, "end_date", None) if event is not None else None,
            )
            event_date = start_display
        except Exception:
            event_date = None
    if not event_date:
        try:
            from Utils.datetimes import format_utc_naive_as_ist_when
            event_date = format_utc_naive_as_ist_when(public_start) or public_start
        except Exception:
            event_date = public_start

    form_name, form_email, form_phone = _form_identity_for_booking(booking, db)
    guest, guest_email, guest_phone = registration_contact(
        form_name or attendee_name,
        form_email,
        form_phone,
        getattr(booking, "receiver_name", None),
        getattr(booking, "receiver_email", None),
        getattr(booking, "receiver_phone", None),
    )

    # ── Load this event's published ticket layout only ─────────────────────────
    event_id = getattr(booking, "event_id", None)
    ticket_layout = _published_ticket_layout_for_event(db, event_id)
    if ticket_layout and not layout_belongs_to_event(ticket_layout, event_id):
        ticket_layout = None
    has_host_design = bool(ticket_layout)

    # ── Use host-designed M-ticket renderer when a design is available ─────────
    if has_host_design:
        designed = build_mticket_pdf_from_booking(
            booking, qr_token=token, db=db, include_qr=bool(token)
        )
        return designed if isinstance(designed, bytes) else None

    # ── Fallback: legacy 85x130mm admin card (no host design configured) ──────
    return build_admin_mticket_pdf_bytes(
        booking_id=getattr(booking, "booking_id", ""),
        event_name=getattr(event, "title", None) if event is not None else "JOD Events",
        event_date=event_date,
        venue=(getattr(event, "venue", None) or getattr(event, "location", None) or "") if event is not None else "",
        language=getattr(event, "language", None) if event is not None else "English",
        event_format=getattr(event, "event_format", None) if event is not None else "Live Event",
        ticket_type=getattr(booking, "ticket_type", None) or "General Admission",
        quantity=qty,
        qr_token=token,
        poster_url=poster,
        seat_number=getattr(booking, "seat_number", None) or "General Admission",
        attendee_name=guest,
    )


def admin_ticket_pdf_filename(booking_id) -> str:
    short = _short_booking_id(booking_id)
    return f"JOD-Admin-Ticket-{short}.pdf"


def host_ticket_pdf_filename(booking_id) -> str:
    short = _short_booking_id(booking_id)
    return f"JOD-Host-Ticket-{short}.pdf"


# Shared staff layout alias (admin + host): name + logo, no prices.
build_staff_mticket_pdf_from_booking = build_admin_mticket_pdf_from_booking
build_staff_mticket_pdf_bytes = build_admin_mticket_pdf_bytes
