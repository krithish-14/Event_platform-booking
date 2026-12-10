"""
Attendee payments: UPI proof upload + Razorpay Standard Checkout.
"""

import logging
import os
import secrets
from typing import Optional

import razorpay
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, text
from sqlalchemy.orm import Session

from Authentication.dependencies import get_current_user
from Models.base import get_db
from Models.event_management import EventManagement
from Models.form_submissions import FormSubmission
from Models.payment_proof import PaymentProof
from Models.user import User
from Services.file_storage import store_bytes
from Services.rate_limit import limit_payment
from Utils.categories import is_allowed_image_bytes, is_allowed_image_filename
from Utils.datetimes import utc_now
from Utils.text_sanitize import sanitize_text

logger = logging.getLogger(__name__)

router = APIRouter()
# Mounted at /api so POST /api/create-order and /api/verify-payment match the Standard Checkout guide.
razorpay_router = APIRouter()


def _auto_issue_and_deliver(
    db: Session,
    row: PaymentProof,
    submission_id: Optional[int] = None,
    also_emails: Optional[list] = None,
    notify_emails: Optional[list] = None,
) -> dict:
    """
    Mint unique QR tickets, then deliver via email / WhatsApp / website.
    Delivery failures must not hide a successfully minted ticket.
    """
    from APIs.admin import (
        _deliver_ticket,
        _issue_tickets_from_payment,
        payment_already_has_issued_qr,
    )
    from Services.whatsapp import should_send_ticket_whatsapp

    already_issued = False
    try:
        already_issued = payment_already_has_issued_qr(db, row)
    except Exception:
        already_issued = (getattr(row, "status", None) or "").strip().lower() == "qr_ready"

    booking = None
    try:
        booking = _issue_tickets_from_payment(db, row, submission_id=submission_id)
    except Exception:
        logger.exception("Auto QR issue failed for payment_proof id=%s", getattr(row, "id", None))
        try:
            db.rollback()
        except Exception:
            pass
        return {
            "booking_id": None,
            "qr_token": None,
            "ticket_url": None,
            "qr_image_url": None,
            "email_sent": False,
            "whatsapp_sent": False,
            "status": getattr(row, "status", None) or "payment_submitted",
            "delivery": None,
        }

    primary = None
    try:
        tickets = list(getattr(booking, "tickets", None) or [])
        primary = next((t for t in tickets if (getattr(t, "qr_token", None) or "").strip()), None)
    except Exception:
        primary = None
    token = getattr(primary, "qr_token", None) if primary is not None else None

    delivery = None
    try:
        delivery = _deliver_ticket(
            booking,
            row.attendee_phone or getattr(booking, "receiver_phone", None) or "",
            db=db,
            also_emails=also_emails,
            notify_emails=notify_emails,
            send_whatsapp=should_send_ticket_whatsapp(already_issued=already_issued, resend=False),
        )
        token = token or delivery.get("qr_token")
    except Exception:
        logger.exception(
            "Ticket delivery failed after issue for payment_proof id=%s booking=%s",
            getattr(row, "id", None),
            getattr(booking, "booking_id", None),
        )
        delivery = None

    return {
        "booking_id": str(booking.booking_id) if booking is not None else None,
        "qr_token": token,
        "ticket_url": (delivery or {}).get("ticket_url"),
        "qr_image_url": (delivery or {}).get("qr_image_url"),
        "email_sent": bool((delivery or {}).get("email_sent")),
        "email_to": (delivery or {}).get("email_to") or "",
        "whatsapp_sent": bool((delivery or {}).get("whatsapp_sent")),
        "status": "qr_ready" if token else (getattr(row, "status", None) or "payment_submitted"),
        "delivery": delivery,
    }


def _razorpay_credentials() -> tuple[str, str]:
    key_id = (os.getenv("RAZORPAY_KEY_ID") or "").strip()
    key_secret = (os.getenv("RAZORPAY_KEY_SECRET") or "").strip()
    if not key_id or not key_secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Razorpay is not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server.",
        )
    return key_id, key_secret


def _razorpay_client() -> tuple[razorpay.Client, str]:
    key_id, key_secret = _razorpay_credentials()
    return razorpay.Client(auth=(key_id, key_secret)), key_id


class CreateOrderRequest(BaseModel):
    amount: int = Field(..., description="Amount in paise (minimum 100)")
    currency: str = Field(default="INR", max_length=8)
    receipt: Optional[str] = Field(default=None, max_length=40)
    event_id: Optional[str] = Field(default=None, max_length=255)
    ticket_type: Optional[str] = Field(default=None, max_length=100)
    offer_id: Optional[str] = Field(default=None, max_length=64)
    quantity: Optional[int] = Field(default=1, ge=1, le=100000)
    coupon_code: Optional[str] = Field(default=None, max_length=40)
    access_key: Optional[str] = Field(default=None, max_length=64)


class CouponCheckRequest(BaseModel):
    event_id: str = Field(..., min_length=1, max_length=255)
    ticket_type: Optional[str] = Field(default=None, max_length=100)
    offer_id: Optional[str] = Field(default=None, max_length=64)
    quantity: Optional[int] = Field(default=1, ge=1, le=100000)
    coupon_code: str = Field(..., min_length=1, max_length=40)
    access_key: Optional[str] = Field(default=None, max_length=64)


class VerifyPaymentRequest(BaseModel):
    razorpay_order_id: str = Field(..., min_length=1, max_length=120)
    razorpay_payment_id: str = Field(..., min_length=1, max_length=120)
    razorpay_signature: str = Field(..., min_length=1, max_length=255)
    event_id: Optional[str] = Field(default=None, max_length=255)
    ticket_type: Optional[str] = Field(default=None, max_length=100)
    offer_id: Optional[str] = Field(default=None, max_length=64)
    quantity: Optional[int] = Field(default=1, ge=1, le=100000)
    amount: Optional[float] = Field(default=None, description="Amount in rupees for recording")
    attendee_name: Optional[str] = Field(default=None, max_length=120)
    attendee_phone: Optional[str] = Field(default=None, max_length=40)
    coupon_code: Optional[str] = Field(default=None, max_length=40)
    access_key: Optional[str] = Field(default=None, max_length=64)


class ClaimFreeTicketRequest(BaseModel):
    event_id: str = Field(..., min_length=1, max_length=255)
    ticket_type: Optional[str] = Field(default="General Admission", max_length=100)
    offer_id: Optional[str] = Field(default=None, max_length=64)
    quantity: Optional[int] = Field(default=1, ge=1, le=100000)
    attendee_name: Optional[str] = Field(default=None, max_length=120)
    attendee_phone: Optional[str] = Field(default=None, max_length=40)
    coupon_code: Optional[str] = Field(default=None, max_length=40)
    access_key: Optional[str] = Field(default=None, max_length=64)


def _ticket_label(item: dict) -> str:
    return str(
        item.get("name")
        or item.get("ticket_name")
        or item.get("title")
        or item.get("type")
        or item.get("ticket_type")
        or ""
    ).strip()


def _ticket_unit_price(item: dict) -> Optional[float]:
    for key in ("price", "amount", "ticket_price", "unit_price"):
        if key not in item or item.get(key) is None:
            continue
        try:
            return float(item.get(key) or 0)
        except (TypeError, ValueError):
            return None
    return None


def _resolve_ticket_unit_price(db: Session, event_id: str, ticket_type: str) -> float:
    """Server-side unit price for a ticket tier. Prefer host tickets_json, then catalog."""
    from Models.event import Event
    from APIs.events import _host_tickets_for_event, _parse_json_field

    wanted = (ticket_type or "").strip().lower()
    tiers: list = []
    host_tiers = _host_tickets_for_event(db, event_id)
    if isinstance(host_tiers, list):
        tiers.extend([t for t in host_tiers if isinstance(t, dict)])

    event = None
    try:
        event = db.query(Event).filter(Event.id == event_id).first()
    except Exception:
        db.rollback()
        event = None
    if event is None:
        try:
            from sqlalchemy import cast, String
            event = db.query(Event).filter(cast(Event.id, String) == str(event_id)).first()
        except Exception:
            db.rollback()
            event = None

    if event is not None:
        catalog = _parse_json_field(getattr(event, "ticket_types", None))
        if isinstance(catalog, list):
            for item in catalog:
                if isinstance(item, dict):
                    tiers.append(item)

    exact_prices = []
    fuzzy_prices = []
    for item in tiers:
        label = _ticket_label(item).lower()
        if not label:
            continue
        price = _ticket_unit_price(item)
        if price is None:
            continue
        if wanted and label == wanted:
            exact_prices.append(price)
        elif wanted and (wanted in label or label in wanted):
            fuzzy_prices.append(price)

    if exact_prices:
        return float(min(exact_prices))
    if fuzzy_prices:
        return float(min(fuzzy_prices))

    # Named tiers exist but none matched — do not fall back (avoids free-claim of paid tiers).
    named_tiers = [t for t in tiers if _ticket_label(t)]
    if named_tiers and wanted:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Ticket type '{ticket_type}' was not found for this event.",
        )

    if event is not None and getattr(event, "price", None) is not None:
        try:
            return float(event.price or 0)
        except (TypeError, ValueError):
            return 0.0
    return 0.0


def _compact_id(value) -> str:
    return str(value or "").replace("-", "").strip().lower()


def _form_answers(submission) -> dict:
    raw = getattr(submission, "answers_json", None) if submission is not None else None
    if isinstance(raw, str):
        try:
            import json
            raw = json.loads(raw)
        except Exception:
            raw = {}
    return raw if isinstance(raw, dict) else {}


def _latest_host_form_submission(
    db: Session,
    event_id: str,
    user: User,
    ticket_type: Optional[str] = None,
    *,
    unpaid_only: bool = True,
) -> Optional[FormSubmission]:
    """Latest host registration form for this account + event (prefer unpaid)."""
    from APIs.bookings import _stored_event_matches

    login_email = sanitize_text(getattr(user, "email", None) or "", max_length=255).lower()
    customer_id = str(getattr(user, "customer_id", None) or "").strip()
    owner_filters = []
    if login_email:
        owner_filters.append(func.lower(FormSubmission.user_email) == login_email)
    if customer_id:
        owner_filters.append(FormSubmission.customer_id == customer_id)
    if not owner_filters:
        return None
    try:
        rows = (
            db.query(FormSubmission)
            .filter(or_(*owner_filters))
            .order_by(FormSubmission.submission_time.desc())
            .all()
        )
    except Exception:
        db.rollback()
        return None

    matches = []
    for row in rows:
        try:
            if not _stored_event_matches(db, row.event_id, event_id):
                continue
        except Exception:
            db.rollback()
            if _compact_id(row.event_id) != _compact_id(event_id):
                continue
        status_val = (row.status or "").strip().lower()
        if status_val in ("cancelled", "canceled", "refunded", "superseded"):
            continue
        # Multi-ticket groups: checkout binds to the buyer (once-form) row only.
        is_buyer = getattr(row, "is_buyer", None)
        att_idx = getattr(row, "attendee_index", None)
        if is_buyer is False or (att_idx is not None and int(att_idx or 0) > 0):
            continue
        if unpaid_only:
            if status_val == "paid":
                continue
            try:
                from Utils.form_submission_query import form_submission_booking_id
                if form_submission_booking_id(db, getattr(row, "id", None)):
                    continue
            except Exception:
                db.rollback()
        matches.append(row)
    if not matches:
        return None

    want = (ticket_type or "").strip().lower()
    if want:
        typed = []
        for row in matches:
            answers = _form_answers(row)
            label = str(
                row.ticket_type
                or answers.get("_ticket_type")
                or answers.get("ticket_type")
                or answers.get("Ticket Type")
                or answers.get("Ticket")
                or ""
            ).strip().lower()
            if label == want or (label and (want in label or label in want)):
                typed.append(row)
        if typed:
            return typed[0]
    return matches[0]


def _resolve_host_form_for_checkout(
    db: Session,
    current_user: User,
    *,
    event_id: str,
    ticket_type: Optional[str] = None,
) -> Optional[FormSubmission]:
    """Unpaid form for this event first; otherwise latest form (re-buy / race safe)."""
    form = _latest_host_form_submission(
        db, event_id, current_user, ticket_type=None, unpaid_only=True
    )
    if form is None and ticket_type:
        form = _latest_host_form_submission(
            db, event_id, current_user, ticket_type, unpaid_only=True
        )
    if form is None:
        form = _latest_host_form_submission(
            db, event_id, current_user, ticket_type=None, unpaid_only=False
        )
    return form


def _attendee_from_host_form(
    db: Session,
    current_user: User,
    *,
    event_id: str,
    ticket_type: Optional[str],
    payload_name: Optional[str] = None,  # ignored: ticket name is the host form, never a profile field
    payload_phone: Optional[str] = None,
    unpaid_only: bool = True,
    require_form: bool = True,
) -> tuple[str, str, str, str, Optional[FormSubmission]]:
    """
    Ticket name + delivery email come ONLY from the host form answers.
    Never use profile full_name / login email for the ticket.
    Returns (name, delivery_email, phone, login_email, submission).
    """
    from APIs.admin import NAME_KEYS, PHONE_KEYS, EMAIL_KEYS, _answer_value
    from APIs.forms import _pick_answer
    from Utils.text_sanitize import looks_like_email, looks_like_person_name

    login_email = sanitize_text(current_user.email or "", max_length=255).lower()
    if not login_email:
        raise HTTPException(status_code=400, detail="Your account has no email address.")

    if unpaid_only:
        submission = _resolve_host_form_for_checkout(
            db, current_user, event_id=event_id, ticket_type=ticket_type
        )
        # Prefer unpaid; _resolve already falls back to latest when unpaid missing.
    else:
        submission = _latest_host_form_submission(
            db, event_id, current_user, ticket_type, unpaid_only=False
        )
    if submission is None and require_form:
        raise HTTPException(
            status_code=400,
            detail="Submit the host registration form with attendee name and email before booking.",
        )

    from Utils.form_contact import form_contact

    answers = _form_answers(submission)
    # Once-section (shared) drives account / payment / delivery identity.
    if isinstance(answers.get("_shared_answers"), dict) and answers.get("_shared_answers"):
        answers = {**answers, **answers["_shared_answers"]}
    form_name, form_email, form_phone = form_contact(answers)
    form_email = form_email or _answer_value(answers, EMAIL_KEYS) or _pick_answer(
        answers, "email", "e-mail", "mail id", "mailid"
    )
    form_phone = form_phone or _answer_value(answers, PHONE_KEYS) or _pick_answer(
        answers, "phone", "mobile", "whatsapp", "contact number"
    )

    name = sanitize_text(form_name or "", max_length=120)
    delivery_email = sanitize_text(form_email or "", max_length=255).lower()
    if require_form:
        if not name or not looks_like_person_name(name):
            raise HTTPException(
                status_code=400,
                detail="Host form must include the attendee name. Profile name is not used for tickets.",
            )
        if not delivery_email or not looks_like_email(delivery_email):
            raise HTTPException(
                status_code=400,
                detail="Host form must include the attendee email. Profile email is not used for tickets.",
            )
    else:
        # A missing form name stays blank here. Callers must not substitute the profile name.
        name = name or "Guest"
        delivery_email = delivery_email or ""

    phone = sanitize_text(form_phone or payload_phone or "N/A", max_length=40) or "N/A"
    return name, delivery_email, phone, login_email, submission


def _record_razorpay_payment(
    db: Session,
    current_user: User,
    *,
    event_id: Optional[str],
    ticket_type: Optional[str],
    quantity: Optional[int],
    amount_rupees: Optional[float],
    payment_id: str,
    attendee_name: Optional[str],
    attendee_phone: Optional[str],
    quote=None,
    razorpay_order_id: Optional[str] = None,
) -> tuple[PaymentProof, Optional[int]]:
    """Record Razorpay payment. Returns (proof, host_form_submission_id)."""
    event_key = sanitize_text(event_id or "", max_length=255) or None
    if not event_key:
        raise HTTPException(status_code=400, detail="Missing event_id. Tickets require a host-form submission for that event.")
    ticket = sanitize_text(ticket_type or "General Admission", max_length=100) or "General Admission"
    buyer_cid = str(getattr(current_user, "customer_id", None) or "").strip() or None

    submission = _resolve_host_form_for_checkout(
        db, current_user, event_id=event_key, ticket_type=ticket
    )
    submission_id = getattr(submission, "id", None) if submission is not None else None

    # Always prefer a payment row keyed to this host form.
    if submission is not None:
        from APIs.admin import _ensure_payment_proof_for_submission, _form_guest_identity
        try:
            # Soft-extract first so ensure can succeed after we patch answers gaps.
            answers = _form_answers(submission)
            form_name, form_email, form_phone = _form_guest_identity(answers)
            row = None
            try:
                row = _ensure_payment_proof_for_submission(
                    db, submission, buyer_customer_id=buyer_cid
                )
            except HTTPException as exc:
                # If form email/name missing from answers, still record with extracted fields when possible.
                if not (form_name and form_email and "@" in form_email):
                    raise exc
                qty = _clamp_purchase_quantity(db, event_key, quantity)
                amount_val = float(amount_rupees or 0)
                row = PaymentProof(
                    customer_id=buyer_cid or submission.customer_id,
                    event_id=event_key,
                    ticket_type=ticket,
                    amount=amount_val,
                    quantity=qty,
                    attendee_name=sanitize_text(form_name, max_length=120),
                    attendee_email=sanitize_text(form_email, max_length=255).lower(),
                    attendee_phone=sanitize_text(form_phone or "N/A", max_length=40) or "N/A",
                    bank_name="Razorpay",
                    transaction_id=payment_id,
                    status="payment_submitted",
                    created_at=utc_now(),
                )
                db.add(row)
                if quote is not None:
                    from Services.ticket_pricing import apply_quote_to_proof
                    apply_quote_to_proof(row, quote)
                db.commit()
                db.refresh(row)
                try:
                    from APIs.admin import _collapse_duplicate_form_payments
                    _collapse_duplicate_form_payments(db, row, submission_id=submission_id)
                except Exception:
                    logger.exception("Could not collapse duplicate FORM payment for submission %s", submission_id)
                return row, submission_id

            qty = _clamp_purchase_quantity(db, event_key, quantity)
            amount_val = float(amount_rupees or 0)
            row.bank_name = "Razorpay"
            row.transaction_id = payment_id
            row.amount = amount_val
            row.quantity = qty
            row.ticket_type = ticket
            row.customer_id = buyer_cid or row.customer_id or submission.customer_id
            row.event_id = event_key or row.event_id
            if form_name:
                row.attendee_name = sanitize_text(form_name, max_length=120)
            if form_email and "@" in form_email:
                row.attendee_email = sanitize_text(form_email, max_length=255).lower()
            if form_phone:
                row.attendee_phone = sanitize_text(form_phone, max_length=40) or row.attendee_phone
            row.status = "payment_submitted"
            if quote is not None:
                from Services.ticket_pricing import apply_quote_to_proof
                apply_quote_to_proof(row, quote)
            db.commit()
            db.refresh(row)
            try:
                from APIs.admin import _collapse_duplicate_form_payments
                _collapse_duplicate_form_payments(db, row, submission_id=submission_id)
            except Exception:
                logger.exception("Could not collapse duplicate FORM payment for submission %s", submission_id)
            return row, submission_id
        except HTTPException:
            pass
        except Exception:
            logger.exception("ensure payment from form failed; falling back")
            try:
                db.rollback()
            except Exception:
                pass

    name, delivery_email, phone, _login, submission = _attendee_from_host_form(
        db,
        current_user,
        event_id=event_key,
        ticket_type=ticket,
        payload_name=attendee_name,
        payload_phone=attendee_phone,
        unpaid_only=True,
        require_form=True,
    )
    submission_id = getattr(submission, "id", None) if submission is not None else submission_id
    qty = _clamp_purchase_quantity(db, event_key, quantity)
    amount_val = float(amount_rupees or 0)
    if quote is not None:
        from Services.ticket_pricing import apply_quote_to_proof
        qty = int(quote.attendee_count)
        amount_val = float(quote.total_rupees)
        ticket = quote.offer_name or ticket
    else:
        apply_quote_to_proof = None

    def _stamp_quote(proof_row):
        if quote is not None and apply_quote_to_proof is not None:
            apply_quote_to_proof(proof_row, quote)

    if payment_id:
        dup = (
            db.query(PaymentProof)
            .filter(PaymentProof.transaction_id == payment_id)
            .order_by(PaymentProof.created_at.desc())
            .first()
        )
        if dup is not None:
            dup.attendee_name = name
            dup.attendee_email = delivery_email
            dup.attendee_phone = phone
            dup.bank_name = "Razorpay"
            dup.ticket_type = ticket
            dup.amount = amount_val
            dup.quantity = qty
            dup.customer_id = buyer_cid or dup.customer_id
            dup.event_id = event_key or dup.event_id
            dup.status = "payment_submitted"
            _stamp_quote(dup)
            db.commit()
            db.refresh(dup)
            try:
                from APIs.admin import _collapse_checkout_order_stubs, _collapse_duplicate_form_payments
                _collapse_duplicate_form_payments(db, dup, submission_id=submission_id)
                _collapse_checkout_order_stubs(
                    db,
                    keep=dup,
                    razorpay_order_id=sanitize_text(razorpay_order_id or "", max_length=120),
                    attendee_email=delivery_email,
                    event_id=event_key,
                )
            except Exception:
                logger.exception("Could not collapse duplicate FORM payment for submission %s", submission_id)
            return dup, submission_id

    order_key = sanitize_text(razorpay_order_id or "", max_length=120)
    if order_key:
        reserved = (
            db.query(PaymentProof)
            .filter(PaymentProof.transaction_id == order_key)
            .order_by(PaymentProof.created_at.desc())
            .first()
        )
        # Upgrade any order_* stub (not only checkout_reserved) so Pending checkout
        # rows do not remain after a successful pay_*.
        if reserved is not None:
            reserved.attendee_name = name
            reserved.attendee_email = delivery_email
            reserved.attendee_phone = phone
            reserved.bank_name = "Razorpay"
            reserved.ticket_type = ticket
            reserved.amount = amount_val
            reserved.quantity = qty
            reserved.customer_id = buyer_cid or reserved.customer_id
            reserved.event_id = event_key or reserved.event_id
            reserved.transaction_id = payment_id
            reserved.status = "payment_submitted"
            _stamp_quote(reserved)
            db.commit()
            db.refresh(reserved)
            try:
                from APIs.admin import _collapse_duplicate_form_payments, _collapse_checkout_order_stubs
                _collapse_duplicate_form_payments(db, reserved, submission_id=submission_id)
                _collapse_checkout_order_stubs(
                    db,
                    keep=reserved,
                    razorpay_order_id=order_key,
                    attendee_email=delivery_email,
                    event_id=event_key,
                )
            except Exception:
                logger.exception("Could not collapse checkout stubs for order %s", order_key)
            return reserved, submission_id

    # Prefer upgrading the form's existing FORM-* row instead of creating a second payment.
    if submission_id is not None:
        try:
            from APIs.admin import (
                _collapse_checkout_order_stubs,
                _collapse_duplicate_form_payments,
                _payment_by_form_submission_id,
            )
            existing_form_proof = _payment_by_form_submission_id(db, submission_id)
            if existing_form_proof is not None:
                existing_form_proof.attendee_name = name
                existing_form_proof.attendee_email = delivery_email
                existing_form_proof.attendee_phone = phone
                existing_form_proof.bank_name = "Razorpay"
                existing_form_proof.ticket_type = ticket
                existing_form_proof.amount = amount_val
                existing_form_proof.quantity = qty
                existing_form_proof.customer_id = buyer_cid or existing_form_proof.customer_id
                existing_form_proof.event_id = event_key or existing_form_proof.event_id
                existing_form_proof.transaction_id = payment_id
                existing_form_proof.status = "payment_submitted"
                _stamp_quote(existing_form_proof)
                db.commit()
                db.refresh(existing_form_proof)
                _collapse_duplicate_form_payments(db, existing_form_proof, submission_id=submission_id)
                _collapse_checkout_order_stubs(
                    db,
                    keep=existing_form_proof,
                    razorpay_order_id=order_key,
                    attendee_email=delivery_email,
                    event_id=event_key,
                )
                return existing_form_proof, submission_id
        except Exception:
            logger.exception("Could not upgrade FORM payment to Razorpay for submission %s", submission_id)
            try:
                db.rollback()
            except Exception:
                pass

    row = PaymentProof(
        customer_id=buyer_cid,
        event_id=event_key,
        ticket_type=ticket,
        amount=amount_val,
        quantity=qty,
        attendee_name=name,
        attendee_email=delivery_email,
        attendee_phone=phone,
        bank_name="Razorpay",
        transaction_id=payment_id,
        screenshot_file_id=None,
        status="payment_submitted",
        created_at=utc_now(),
    )
    _stamp_quote(row)
    db.add(row)
    db.commit()
    db.refresh(row)
    try:
        from APIs.admin import _collapse_checkout_order_stubs, _collapse_duplicate_form_payments
        _collapse_duplicate_form_payments(db, row, submission_id=submission_id)
        _collapse_checkout_order_stubs(
            db,
            keep=row,
            razorpay_order_id=order_key,
            attendee_email=delivery_email,
            event_id=event_key,
        )
    except Exception:
        logger.exception("Could not collapse duplicate FORM payment for submission %s", submission_id)
    return row, submission_id


def _find_open_payment_proof(
    db: Session,
    event_key: str,
    current_user: User,
    login_email: str,
) -> Optional[PaymentProof]:
    """Latest unfinished payment proof for this buyer + event (not qr_ready).

    Match by buyer customer_id only. Do not match attendee_email to login email —
    guest tickets store the host-form email on the proof.
    """
    customer_id = str(getattr(current_user, "customer_id", None) or "").strip()
    if not customer_id:
        return None
    rows = (
        db.query(PaymentProof)
        .filter(PaymentProof.event_id == event_key)
        .order_by(PaymentProof.created_at.desc())
        .all()
    )
    for row in rows:
        if (row.status or "").strip().lower() == "qr_ready":
            continue
        if str(row.customer_id or "") == customer_id:
            return row
    return None


def _record_free_payment(
    db: Session,
    current_user: User,
    *,
    event_id: str,
    ticket_type: Optional[str],
    quantity: Optional[int],
    attendee_name: Optional[str],
    attendee_phone: Optional[str],
    quote=None,
) -> PaymentProof:
    """One free claim / host form => one PaymentProof (keyed to that form when present)."""
    event_key = sanitize_text(event_id or "", max_length=255)
    if not event_key:
        raise HTTPException(status_code=400, detail="Missing event for free ticket claim.")
    ticket = sanitize_text(ticket_type or "General Admission", max_length=100) or "General Admission"
    name, delivery_email, phone, _login_email, submission = _attendee_from_host_form(
        db,
        current_user,
        event_id=event_key,
        ticket_type=ticket,
        payload_name=attendee_name,
        payload_phone=attendee_phone,
    )
    if submission is not None and getattr(submission, "id", None) is not None:
        from APIs.admin import _ensure_payment_proof_for_submission
        return _ensure_payment_proof_for_submission(db, submission)

    if quote is not None:
        qty = int(quote.attendee_count)
        ticket = quote.offer_name or ticket
    else:
        qty = _clamp_purchase_quantity(db, event_key, quantity)
    free_txn = f"FREE-{secrets.token_hex(8).upper()}"
    row = PaymentProof(
        customer_id=current_user.customer_id,
        event_id=event_key,
        ticket_type=ticket,
        amount=0.0,
        quantity=qty,
        attendee_name=name,
        attendee_email=delivery_email,
        attendee_phone=phone,
        bank_name="Free",
        transaction_id=free_txn,
        screenshot_file_id=None,
        status="payment_submitted",
        created_at=utc_now(),
    )
    if quote is not None:
        from Services.ticket_pricing import apply_quote_to_proof
        apply_quote_to_proof(row, quote)
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


async def claim_free_ticket(
    payload: ClaimFreeTicketRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Issue and deliver a free ticket without Razorpay. Paid tickets must use checkout."""
    limit_payment(request)
    event_id = sanitize_text(payload.event_id or "", max_length=255)
    if not event_id:
        raise HTTPException(status_code=400, detail="Missing event_id.")
    from Services.event_service import assert_ticket_sales_open
    assert_ticket_sales_open(db, event_id)
    ticket_type = sanitize_text(payload.ticket_type or "General Admission", max_length=100) or "General Admission"
    quote = _checkout_quote(
        db,
        event_id,
        payload.offer_id or "",
        ticket_type,
        payload.quantity or 1,
        coupon_code=payload.coupon_code,
        access_key=payload.access_key,
    )
    qty = quote.attendee_count
    if quote.total_paise > 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This ticket is not free. Please complete payment via Razorpay.",
        )

    pending_form = _latest_host_form_submission(
        db, event_id, current_user, ticket_type=None, unpaid_only=True
    )
    if pending_form is None:
        # Re-deliver only the latest form's own payment row (not any older guest).
        latest_form = _latest_host_form_submission(
            db, event_id, current_user, ticket_type=None, unpaid_only=False
        )
        if latest_form is not None and getattr(latest_form, "id", None) is not None:
            from APIs.admin import _ensure_payment_proof_for_submission, _payment_by_form_submission_id
            existing_ready = _payment_by_form_submission_id(db, latest_form.id)
            if existing_ready is None:
                existing_ready = _ensure_payment_proof_for_submission(db, latest_form)
            if existing_ready is not None and (existing_ready.status or "").strip().lower() == "qr_ready":
                ticket = _auto_issue_and_deliver(db, existing_ready, submission_id=latest_form.id)
                return {
                    "success": True,
                    "message": (
                        "Your free ticket is already ready — check email, WhatsApp, and Your Orders."
                        if ticket.get("qr_token")
                        else "Your free ticket is being prepared; contact support if it does not appear shortly."
                    ),
                    "payment_id": existing_ready.id,
                    "status": ticket.get("status") or existing_ready.status,
                    "free": True,
                    **ticket,
                }

    row = _record_free_payment(
        db,
        current_user,
        event_id=event_id,
        ticket_type=ticket_type,
        quantity=qty,
        attendee_name=payload.attendee_name,
        attendee_phone=payload.attendee_phone,
        quote=quote,
    )
    if row is not None and quote.total_paise == 0:
        from Services.ticket_pricing import apply_quote_to_proof
        apply_quote_to_proof(row, quote)
        db.commit()
        db.refresh(row)
    submission_id = getattr(pending_form, "id", None) if pending_form is not None else None
    if submission_id is None and row is not None:
        # FREE-FORM-{id} txn encodes the submission id.
        txn = (row.transaction_id or "")
        if txn.startswith("FREE-FORM-") or txn.startswith("FORM-"):
            try:
                submission_id = int(txn.rsplit("-", 1)[-1])
            except (TypeError, ValueError):
                submission_id = None
    ticket = _auto_issue_and_deliver(db, row, submission_id=submission_id)
    message = (
        "Free ticket confirmed. Your QR ticket is ready — check email, WhatsApp, and Your Orders."
        if ticket.get("qr_token")
        else "Free ticket recorded. Your ticket is being prepared; contact support if it does not appear shortly."
    )
    return {
        "success": True,
        "message": message,
        "payment_id": row.id,
        "status": ticket.get("status") or row.status,
        "free": True,
        **ticket,
    }


def _clamp_purchase_quantity(db: Session, event_id: str, requested) -> int:
    try:
        qty = int(requested or 1)
    except (TypeError, ValueError):
        qty = 1
    qty = max(1, qty)
    host = None
    if event_id:
        try:
            host = db.query(EventManagement).filter(EventManagement.event_id == event_id).first()
        except Exception:
            # Non-UUID / invalid event ids must not abort payment recording after a valid signature.
            db.rollback()
            host = None
    meta = {}
    if host and isinstance(getattr(host, "policies_json", None), dict):
        meta = host.policies_json.get("_ticket_purchase") or {}
    mode = str(meta.get("mode") or "single").strip().lower()
    if mode != "multiple":
        return 1
    try:
        limit = int(meta.get("per_person_limit") or 2)
    except (TypeError, ValueError):
        limit = 2
    limit = max(2, min(limit, 20))
    return min(qty, limit)


def _checkout_quote(db, event_id, offer_id, ticket_type, quantity, client_rupees=None, enforce_client=False, coupon_code=None, access_key=None):
    from Services.ticket_pricing import apply_coupon, assert_client_amount, calculate_order_price
    quote = calculate_order_price(
        db,
        event_id,
        offer_id=offer_id or "",
        ticket_name=ticket_type or "",
        purchase_quantity=int(quantity or 1),
        access_key=str(access_key or "")[:64],
    )
    if coupon_code:
        quote = apply_coupon(db, event_id, quote, coupon_code)
    if enforce_client:
        assert_client_amount(quote, client_rupees)
    return quote


@router.post("/proof", status_code=status.HTTP_201_CREATED)
async def submit_payment_proof(
    request: Request,
    event_id: str = Form(...),
    ticket_type: str = Form("General Admission"),
    offer_id: str = Form(""),
    amount: float = Form(0),
    quantity: int = Form(1),
    attendee_name: str = Form(...),
    attendee_email: str = Form(...),
    attendee_phone: str = Form(...),
    bank_name: str = Form(""),
    transaction_id: str = Form(...),
    screenshot: UploadFile = File(...),
    coupon_code: str = Form(""),
    access_key: str = Form(""),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    limit_payment(request)
    event_key = sanitize_text(event_id or "", max_length=255)
    if not event_key:
        raise HTTPException(status_code=400, detail="Missing event_id.")
    from Services.event_service import assert_ticket_sales_open
    assert_ticket_sales_open(db, event_key)
    ticket = sanitize_text(ticket_type or "General Admission", max_length=100) or "General Admission"
    # Always take name/email from host form — never profile / form-posted profile copy alone.
    name, email, phone, _login, submission = _attendee_from_host_form(
        db,
        current_user,
        event_id=event_key,
        ticket_type=ticket,
        payload_name=attendee_name,
        payload_phone=attendee_phone,
        unpaid_only=True,
        require_form=True,
    )
    bank = sanitize_text(bank_name, max_length=120)
    txn = sanitize_text(transaction_id, max_length=80)
    if not name or not email or not phone or not txn:
        raise HTTPException(status_code=400, detail="Please fill name, email, phone number, and transaction ID.")

    data = await screenshot.read()
    if not data:
        raise HTTPException(status_code=400, detail="Please upload a payment screenshot.")
    filename = os.path.basename(screenshot.filename or "payment-screenshot.png")
    if not is_allowed_image_filename(filename):
        raise HTTPException(status_code=400, detail="Screenshot must be a JPG, PNG, or WEBP image.")
    content_type = (screenshot.content_type or "").lower()
    if not is_allowed_image_bytes(data, content_type):
        raise HTTPException(status_code=400, detail="Screenshot is not a valid image file.")

    stored = store_bytes(
        db,
        data=data,
        filename=screenshot.filename or "payment-screenshot.png",
        content_type=content_type or "image/png",
        kind="payment_proof",
        purpose="payment_screenshot",
        owner_customer_id=current_user.customer_id,
        owner_email=email,
    )

    from Services.ticket_pricing import apply_quote_to_proof
    quote = _checkout_quote(
        db,
        event_key,
        offer_id,
        ticket,
        quantity,
        client_rupees=amount,
        enforce_client=True,
        coupon_code=sanitize_text(coupon_code or "", max_length=40),
        access_key=access_key,
    )

    if submission is not None and getattr(submission, "id", None) is not None:
        from APIs.admin import _ensure_payment_proof_for_submission
        row = _ensure_payment_proof_for_submission(db, submission)
        row.bank_name = bank or row.bank_name
        row.transaction_id = txn
        apply_quote_to_proof(row, quote)
        row.screenshot_file_id = stored.id
        row.attendee_name = name
        row.attendee_email = email
        row.attendee_phone = phone
        row.status = "payment_submitted"
        db.commit()
        db.refresh(row)
        ticket_info = _auto_issue_and_deliver(db, row, submission_id=submission.id)
        message = (
            "Payment received. Your QR ticket is ready — check email, WhatsApp, and Your Orders."
            if ticket_info.get("qr_token")
            else "Payment received. Your ticket is being prepared; contact support if it does not appear shortly."
        )
        return {
            "message": message,
            "payment_id": row.id,
            "status": ticket_info.get("status") or row.status,
            **ticket_info,
        }

    existing = (
        db.query(PaymentProof)
        .filter(
            PaymentProof.event_id == str(event_key),
            func.lower(PaymentProof.attendee_email) == email,
        )
        .order_by(PaymentProof.created_at.desc())
        .first()
    )
    if existing and (existing.status or "") != "qr_ready":
        existing.attendee_name = name
        existing.attendee_phone = phone
        existing.bank_name = bank
        existing.transaction_id = txn
        existing.ticket_type = ticket
        apply_quote_to_proof(existing, quote)
        existing.screenshot_file_id = stored.id
        existing.customer_id = current_user.customer_id
        existing.status = "payment_submitted"
        existing.created_at = utc_now()
        db.commit()
        db.refresh(existing)
        try:
            db.execute(text("UPDATE payment_proofs SET booking_id = NULL WHERE id = :id"), {"id": existing.id})
            db.commit()
        except Exception:
            db.rollback()
        row = existing
    else:
        row = PaymentProof(
            customer_id=current_user.customer_id,
            event_id=str(event_key),
            ticket_type=ticket,
            amount=float(quote.total_rupees),
            quantity=int(quote.attendee_count),
            attendee_name=name,
            attendee_email=email,
            attendee_phone=phone,
            bank_name=bank,
            transaction_id=txn,
            screenshot_file_id=stored.id,
            status="payment_submitted",
            created_at=utc_now(),
        )
        apply_quote_to_proof(row, quote)
        db.add(row)
        db.commit()
        db.refresh(row)

    ticket_info = _auto_issue_and_deliver(db, row, submission_id=getattr(submission, "id", None) if submission else None)
    message = (
        "Payment received. Your QR ticket is ready — check email, WhatsApp, and Your Orders."
        if ticket_info.get("qr_token")
        else "Payment received. Your ticket is being prepared; contact support if it does not appear shortly."
    )
    return {
        "message": message,
        "payment_id": row.id,
        "status": ticket_info.get("status") or row.status,
        **ticket_info,
    }


async def create_razorpay_order(
    payload: CreateOrderRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Create a Razorpay order. Amount must be in paise (min 100)."""
    limit_payment(request)
    amount_paise = int(payload.amount or 0)
    event_id = sanitize_text(payload.event_id or "", max_length=255)
    checkout_quote = None
    if event_id:
        checkout_quote = _checkout_quote(
            db,
            event_id,
            payload.offer_id or "",
            payload.ticket_type or "",
            payload.quantity or 1,
            coupon_code=payload.coupon_code,
            access_key=payload.access_key,
        )
        amount_paise = int(checkout_quote.total_paise)
    if amount_paise < 100:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Amount must be at least 100 paise (₹1).",
        )
    event_id = sanitize_text(payload.event_id or "", max_length=255)
    if event_id:
        from Services.event_service import assert_ticket_sales_open
        assert_ticket_sales_open(db, event_id)
    currency = (payload.currency or "INR").strip().upper() or "INR"
    receipt = sanitize_text(payload.receipt or "", max_length=40)
    if not receipt:
        receipt = f"jod_{secrets.token_hex(6)}"

    client, key_id = _razorpay_client()
    try:
        order = client.order.create(
            {
                "amount": amount_paise,
                "currency": currency,
                "receipt": receipt,
                "payment_capture": 1,
                "notes": {
                    "event_id": sanitize_text(payload.event_id or "", max_length=255),
                    "ticket_type": sanitize_text(payload.ticket_type or "", max_length=100),
                    "quantity": str(checkout_quote.purchase_quantity if checkout_quote else (payload.quantity or 1)),
                    "attendee_count": str(checkout_quote.attendee_count if checkout_quote else (payload.quantity or 1)),
                    "offer_id": (checkout_quote.offer_id if checkout_quote else "") or "",
                    "coupon_code": (checkout_quote.coupon_code if checkout_quote else "") or "",
                    "customer_id": getattr(current_user, "customer_id", None) or "",
                },
            }
        )
    except razorpay.errors.BadRequestError as exc:
        logger.warning("Razorpay create order bad request: %s", exc)
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        message = str(exc).lower()
        if "authentication" in message or "auth" in message or "401" in message:
            logger.error("Razorpay authentication failed while creating order")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Razorpay authentication failed. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
            ) from exc
        logger.exception("Razorpay create order failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not create Razorpay order. Please try again.",
        ) from exc

    if checkout_quote is not None and event_id and order.get("id"):
        try:
            buyer_email = sanitize_text(getattr(current_user, "email", "") or "", max_length=255) or "pending@checkout.local"
            reserved = PaymentProof(
                customer_id=getattr(current_user, "customer_id", None),
                event_id=event_id,
                ticket_type=checkout_quote.offer_name[:100],
                amount=checkout_quote.total_rupees,
                quantity=checkout_quote.attendee_count,
                attendee_name="Pending checkout",
                attendee_email=buyer_email,
                attendee_phone="N/A",
                bank_name="Razorpay",
                transaction_id=str(order.get("id"))[:120],
                screenshot_file_id=None,
                status="checkout_reserved",
                created_at=utc_now(),
            )
            from Services.ticket_pricing import apply_quote_to_proof
            apply_quote_to_proof(reserved, checkout_quote)
            db.add(reserved)
            db.commit()
        except Exception:
            logger.exception("Could not store the checkout price snapshot")
            try:
                db.rollback()
            except Exception:
                pass

    return {
        "order_id": order.get("id"),
        "amount": order.get("amount"),
        "currency": order.get("currency") or currency,
        "key_id": key_id,
        "receipt": order.get("receipt") or receipt,
    }


async def verify_razorpay_payment(
    payload: VerifyPaymentRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Verify Razorpay checkout signature (HMAC-SHA256 of order_id|payment_id)."""
    limit_payment(request)
    order_id = (payload.razorpay_order_id or "").strip()
    payment_id = (payload.razorpay_payment_id or "").strip()
    signature = (payload.razorpay_signature or "").strip()
    if not order_id or not payment_id or not signature:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing razorpay_order_id, razorpay_payment_id, or razorpay_signature.",
        )

    client, _key_id = _razorpay_client()
    try:
        client.utility.verify_payment_signature(
            {
                "razorpay_order_id": order_id,
                "razorpay_payment_id": payment_id,
                "razorpay_signature": signature,
            }
        )
    except razorpay.errors.SignatureVerificationError as exc:
        logger.warning("Razorpay signature mismatch for order %s", order_id)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Payment signature verification failed. Payment was not marked as paid.",
        ) from exc
    except Exception as exc:
        message = str(exc).lower()
        if "signature" in message:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Payment signature verification failed. Payment was not marked as paid.",
            ) from exc
        logger.exception("Razorpay verify failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not verify payment. Please contact support with your payment ID.",
        ) from exc

    amount_rupees = payload.amount
    if amount_rupees is None:
        amount_rupees = 0.0
    event_key = sanitize_text(payload.event_id or "", max_length=255)
    checkout_quote = None
    if event_key:
        reserved = (
            db.query(PaymentProof)
            .filter(PaymentProof.transaction_id == order_id)
            .order_by(PaymentProof.created_at.desc())
            .first()
        )
        if reserved is not None and (reserved.status or "") == "checkout_reserved" and getattr(reserved, "total_amount_paise", None) is not None:
            from Services.ticket_pricing import assert_client_amount, quote_from_proof
            checkout_quote = quote_from_proof(reserved)
            assert_client_amount(checkout_quote, amount_rupees)
        else:
            checkout_quote = _checkout_quote(
                db,
                event_key,
                payload.offer_id or "",
                payload.ticket_type or "",
                payload.quantity or 1,
                client_rupees=amount_rupees,
                enforce_client=True,
                coupon_code=payload.coupon_code,
                access_key=payload.access_key,
            )
        amount_rupees = checkout_quote.total_rupees
        try:
            remote = client.payment.fetch(payment_id)
            remote_amount = int(remote.get("amount") or 0)
            remote_currency = str(remote.get("currency") or "INR").strip().upper()
            remote_order = str(remote.get("order_id") or "")
            if remote_order and remote_order != order_id:
                raise HTTPException(status_code=400, detail="Payment does not belong to this order.")
            if remote_amount != int(checkout_quote.total_paise) or remote_currency != "INR":
                raise HTTPException(status_code=400, detail="Payment amount does not match this order.")
        except HTTPException:
            raise
        except Exception:
            logger.warning("Could not fetch Razorpay payment %s to compare the amount", payment_id)

    # Signature OK — money was taken. Always return success so the client reaches thank-you.
    row = None
    submission_id = None
    ticket: dict = {
        "booking_id": None,
        "qr_token": None,
        "ticket_url": None,
        "qr_image_url": None,
        "email_sent": False,
        "whatsapp_sent": False,
        "status": "payment_submitted",
        "delivery": None,
    }
    try:
        row, submission_id = _record_razorpay_payment(
            db,
            current_user,
            event_id=payload.event_id,
            ticket_type=payload.ticket_type,
            quantity=payload.quantity,
            amount_rupees=amount_rupees,
            payment_id=payment_id,
            attendee_name=payload.attendee_name,
            attendee_phone=payload.attendee_phone,
            quote=checkout_quote,
            razorpay_order_id=order_id,
        )
        ticket = _auto_issue_and_deliver(db, row, submission_id=submission_id)
    except HTTPException as exc:
        logger.warning(
            "Razorpay payment %s verified but ticket pipeline failed: %s",
            payment_id,
            getattr(exc, "detail", exc),
        )
        try:
            existing = (
                db.query(PaymentProof)
                .filter(PaymentProof.transaction_id == payment_id)
                .order_by(PaymentProof.created_at.desc())
                .first()
            )
            if existing is not None:
                row = existing
                ticket = _auto_issue_and_deliver(db, row, submission_id=submission_id)
            else:
                event_key = sanitize_text(payload.event_id or "", max_length=255) or "unknown"
                form = _resolve_host_form_for_checkout(
                    db,
                    current_user,
                    event_id=event_key,
                    ticket_type=payload.ticket_type,
                )
                answers = _form_answers(form)
                from APIs.admin import PHONE_KEYS, EMAIL_KEYS, _answer_value
                from APIs.forms import _pick_answer
                from Utils.form_contact import form_contact
                form_name, form_email, form_phone = form_contact(answers)
                form_email = form_email or _answer_value(answers, EMAIL_KEYS) or _pick_answer(
                    answers, "email", "e-mail", "mail id"
                )
                form_phone = form_phone or _answer_value(answers, PHONE_KEYS) or _pick_answer(
                    answers, "phone", "mobile", "whatsapp"
                )
                if form_name and form_email and "@" in str(form_email):
                    row = PaymentProof(
                        customer_id=current_user.customer_id,
                        event_id=event_key,
                        ticket_type=sanitize_text(
                            payload.ticket_type or "General Admission", max_length=100
                        ),
                        amount=float(amount_rupees or 0),
                        quantity=_clamp_purchase_quantity(db, event_key, payload.quantity),
                        attendee_name=sanitize_text(form_name, max_length=120),
                        attendee_email=sanitize_text(form_email, max_length=255).lower(),
                        attendee_phone=sanitize_text(form_phone or "N/A", max_length=40) or "N/A",
                        bank_name="Razorpay",
                        transaction_id=payment_id,
                        status="payment_submitted",
                        created_at=utc_now(),
                    )
                    db.add(row)
                    if checkout_quote is not None:
                        from Services.ticket_pricing import apply_quote_to_proof
                        apply_quote_to_proof(row, checkout_quote)
                    db.commit()
                    db.refresh(row)
                    submission_id = getattr(form, "id", None) if form is not None else None
                    ticket = _auto_issue_and_deliver(db, row, submission_id=submission_id)
        except Exception:
            logger.exception("Razorpay fallback record/issue failed for %s", payment_id)
            try:
                db.rollback()
            except Exception:
                pass
    except Exception:
        logger.exception("Razorpay post-verify pipeline failed for %s", payment_id)
        try:
            db.rollback()
        except Exception:
            pass

    has_qr = bool(ticket.get("qr_token"))
    message = (
        "Payment verified. Your QR ticket is ready — check email, WhatsApp, and Your Orders."
        if has_qr
        else (
            "Payment verified. Your ticket is being prepared — open Your Orders shortly, "
            f"or contact support with payment ID {payment_id}."
        )
    )
    return {
        "success": True,
        "message": message,
        "payment_id": getattr(row, "id", None),
        "status": ticket.get("status") or getattr(row, "status", None) or "payment_submitted",
        "razorpay_payment_id": payment_id,
        "razorpay_order_id": order_id,
        **ticket,
    }


def _local_bypass_or_404(request: Request) -> None:
    from Services.runtime_env import local_dev_bypass_enabled, request_is_loopback

    client_host = request.client.host if request.client else ""
    if not local_dev_bypass_enabled() or not request_is_loopback(client_host):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found.")


async def local_dev_flags(request: Request):
    """Tell the local site whether OTP and Razorpay can be skipped. Live always says no."""
    _local_bypass_or_404(request)
    return {"publish_otp_required": False, "payment_required": False}


async def complete_local_checkout(
    payload: CreateOrderRequest,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Issue the ticket without Razorpay. Refuses every request that is not local."""
    _local_bypass_or_404(request)
    limit_payment(request)
    event_id = sanitize_text(payload.event_id or "", max_length=255)
    if not event_id:
        raise HTTPException(status_code=400, detail="Missing event. Go back and book again.")
    from Services.event_service import assert_ticket_sales_open
    assert_ticket_sales_open(db, event_id)
    checkout_quote = _checkout_quote(
        db,
        event_id,
        payload.offer_id or "",
        payload.ticket_type or "",
        payload.quantity or 1,
        coupon_code=payload.coupon_code,
        access_key=payload.access_key,
    )
    payment_id = "LOCAL-" + secrets.token_hex(8).upper()
    row, submission_id = _record_razorpay_payment(
        db,
        current_user,
        event_id=event_id,
        ticket_type=payload.ticket_type,
        quantity=payload.quantity,
        amount_rupees=checkout_quote.total_rupees,
        payment_id=payment_id,
        attendee_name=None,
        attendee_phone=None,
        quote=checkout_quote,
    )
    ticket = _auto_issue_and_deliver(db, row, submission_id=submission_id)
    has_qr = bool(ticket.get("qr_token"))
    return {
        "success": True,
        "message": (
            "Local checkout skipped Razorpay. Your ticket is ready."
            if has_qr
            else "Local checkout skipped Razorpay. Your ticket is being prepared."
        ),
        "payment_id": getattr(row, "id", None),
        "status": ticket.get("status") or getattr(row, "status", None) or "payment_submitted",
        "razorpay_payment_id": payment_id,
        "local_bypass": True,
        **ticket,
    }


async def check_coupon(payload: CouponCheckRequest, request: Request, db: Session = Depends(get_db)):
    """Preview a coupon on the selected ticket. Checkout re-checks the code before charging."""
    limit_payment(request)
    event_id = sanitize_text(payload.event_id or "", max_length=255)
    quote = _checkout_quote(
        db,
        event_id,
        payload.offer_id or "",
        sanitize_text(payload.ticket_type or "", max_length=100),
        payload.quantity or 1,
        coupon_code=sanitize_text(payload.coupon_code or "", max_length=40),
        access_key=payload.access_key,
    )
    from Services.ticket_pricing import _load_event_coupons, paise_to_rupees
    note = next(
        (c.get("note") or "" for c in _load_event_coupons(db, event_id) if c.get("code") == quote.coupon_code),
        "",
    )
    return {
        "code": quote.coupon_code,
        "discount": paise_to_rupees(quote.discount_paise),
        "total": quote.total_rupees,
        "note": note,
    }


# Same handlers under /api/payments/* and /api/* for the Standard Checkout guide paths.
router.add_api_route("/create-order", create_razorpay_order, methods=["POST"], status_code=200)
router.add_api_route("/verify-payment", verify_razorpay_payment, methods=["POST"], status_code=200)
router.add_api_route("/claim-free-ticket", claim_free_ticket, methods=["POST"], status_code=200)
razorpay_router.add_api_route("/create-order", create_razorpay_order, methods=["POST"], status_code=200)
razorpay_router.add_api_route("/verify-payment", verify_razorpay_payment, methods=["POST"], status_code=200)
razorpay_router.add_api_route("/claim-free-ticket", claim_free_ticket, methods=["POST"], status_code=200)
razorpay_router.add_api_route("/coupons/check", check_coupon, methods=["POST"], status_code=200)
razorpay_router.add_api_route("/dev/local-flags", local_dev_flags, methods=["GET"], status_code=200)
razorpay_router.add_api_route("/dev/complete-checkout", complete_local_checkout, methods=["POST"], status_code=200)
