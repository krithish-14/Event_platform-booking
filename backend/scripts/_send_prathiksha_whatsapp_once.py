"""One-shot live Interakt send for Prathiksha using the DNS-only PDF URL.

Does not print API keys. Uses registration-form phone only.
"""
from __future__ import annotations

import os
import time

os.chdir("/var/www/Event_platform-booking/backend")

from dotenv import load_dotenv

load_dotenv(".env")

from Models.base import get_session_factory
from Models.booking import Booking
from Models.ticket import Ticket
from Services.ticket_pdf import build_mticket_pdf_from_booking
from Services.ticket_pdf_cache import load_ticket_pdf, store_ticket_pdf
from Services.whatsapp import (
    booking_confirmation_merge_info,
    public_ticket_pdf_url,
    send_booking_confirmation_whatsapp,
)


TOKEN = "JOD-TKT-1F4AE8DF993F13D91B45BAB7F7D8A058"


def main() -> None:
    db = get_session_factory()()
    ticket = db.query(Ticket).filter(Ticket.qr_token == TOKEN).first()
    if ticket is None:
        raise SystemExit("ticket_not_found")
    booking = db.query(Booking).filter(Booking.booking_id == ticket.booking_id).first()
    if booking is None:
        raise SystemExit("booking_not_found")

    phone = (booking.receiver_phone or "").strip()
    name = (booking.receiver_name or ticket.attendee_name or "Guest").strip()
    event_name = booking.event.title if booking.event else "your event"
    event_date = "TBA"
    try:
        from Utils.datetimes import format_utc_naive_as_ist_when

        event_date = format_utc_naive_as_ist_when(getattr(booking.event, "start_date", None)) or "TBA"
    except Exception:
        event_date = "TBA"

    pdf = build_mticket_pdf_from_booking(booking, qr_token=TOKEN, db=db, include_qr=True)
    if not pdf:
        raise SystemExit("pdf_build_failed")
    store_ticket_pdf(TOKEN, pdf)
    cached = load_ticket_pdf(TOKEN)
    pdf_url = public_ticket_pdf_url(TOKEN)
    print(f"phone_last4={phone[-4:] if len(phone) >= 4 else ''}")
    print(f"name={name}")
    print(f"pdf_bytes={len(pdf)} cache_bytes={len(cached)}")
    print(f"pdf_url={pdf_url}")
    print(f"origin={os.getenv('TICKET_PDF_PUBLIC_ORIGIN')}")

    ticket_url = f"https://jodevents.com/ticket-details.html?token={TOKEN}"
    sent, channel, link, message_id = send_booking_confirmation_whatsapp(
        phone,
        name=name,
        event_name=event_name,
        event_date=event_date,
        booking_id=booking.booking_id,
        ticket_url=ticket_url,
        ticket_type=booking.ticket_type or "Ticket",
        attachment_bytes=pdf,
        attachment_filename=f"{TOKEN}.pdf",
    )
    print(f"sent={sent} channel={channel} message_id={message_id or ''}")
    print(f"wa_link_set={bool(link)}")
    # Give Meta a moment to fetch.
    time.sleep(8)
    print("done")


if __name__ == "__main__":
    main()
