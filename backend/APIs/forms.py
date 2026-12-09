"""
FastAPI Router for Dynamic Registration Form Builder & Attendee Submissions.
"""
import io
import csv
import logging
import re
from datetime import datetime
from typing import Optional, List, Dict, Any
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, insert as sa_insert, or_, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from pydantic import BaseModel, EmailStr, field_validator

from Models import get_db, FormDefinition, FormSubmission, EventRegistrationForm
from Authentication.dependencies import get_current_user, get_current_user_optional
from Models.user import User
from Utils.datetimes import ist_display, json_datetime, utc_now
from Utils.form_submission_query import (
	fetch_form_submissions,
	form_submission_booking_id,
	form_submission_by_id,
	hydrate_customers,
	parse_answers_json,
)

try:
	from Utils.text_sanitize import pick_attendee_identity
except ImportError:
	def pick_attendee_identity(*, names=(), emails=(), phones=()):
		email = next((str(v).strip() for v in emails if v and "@" in str(v)), "")
		name = next((str(v).strip() for v in names if v), "") or (
			email.split("@")[0].replace(".", " ").title() if email else "Guest"
		)
		phone = next((str(v).strip() for v in phones if v), "")
		return name, email, phone

logger = logging.getLogger("jod")

router = APIRouter(prefix="/api/forms", tags=["Dynamic Form Builder"])


def _host_event_type(db: Session, event_id) -> Optional[str]:
	"""Return EventManagement.event_type for a public/host event id, if any."""
	if not event_id:
		return None
	from Models.event_management import EventManagement
	import uuid as _uuid

	candidates = [event_id, str(event_id)]
	try:
		candidates.append(_uuid.UUID(str(event_id)))
	except Exception:
		pass
	seen = set()
	for cand in candidates:
		key = str(cand)
		if key in seen:
			continue
		seen.add(key)
		try:
			host = db.query(EventManagement).filter(EventManagement.event_id == cand).first()
		except Exception:
			host = None
		if host and getattr(host, "event_type", None):
			return str(host.event_type)
	return None


class FormSaveRequest(BaseModel):
	organizer_email: EmailStr
	event_id: Optional[str] = None
	form_title: str = "Event Registration Form"
	form_description: Optional[str] = None
	# Flat question list (legacy) or sectioned schema {_jod_schema:2, sections:[...]}
	schema_json: Any
	theme_json: Optional[Dict[str, Any]] = None


class SubmissionRequest(BaseModel):
	form_id: Optional[int] = None
	organizer_email: Optional[str] = None
	event_id: Optional[str] = None
	user_email: EmailStr
	answers_json: Optional[Dict[str, Any]] = None
	# Multi-ticket group: once-section + N repeat attendees
	shared_answers: Optional[Dict[str, Any]] = None
	attendees: Optional[List[Dict[str, Any]]] = None
	quantity: Optional[int] = None
	group_id: Optional[str] = None
	ticket_type: Optional[str] = None
	ticket_price: Optional[float] = None

	@field_validator("form_id", mode="before")
	@classmethod
	def coerce_form_id(cls, value: Any) -> Optional[int]:
		"""Host forms use UUID ids; submissions.form_id is an integer. Ignore non-integers."""
		if value is None or value == "":
			return None
		if isinstance(value, bool):
			return None
		if isinstance(value, int):
			return value if value > 0 else None
		if isinstance(value, float) and value.is_integer() and value > 0:
			return int(value)
		text = str(value).strip()
		if text.isdigit():
			parsed = int(text)
			return parsed if parsed > 0 else None
		return None

	@field_validator("ticket_type", mode="before")
	@classmethod
	def coerce_ticket_type(cls, value: Any) -> Optional[str]:
		if value is None:
			return None
		text = str(value).strip()
		return text[:100] if text else None


def _integer_form_id_for_event(db: Session, event_id: Optional[str], requested: Optional[int] = None) -> Optional[int]:
	"""Map an event (and optional client form_id) onto form_definitions.id."""
	if requested:
		exists = db.query(FormDefinition.id).filter(FormDefinition.id == requested).first()
		if exists:
			return requested
	event_key = str(event_id or "").strip()
	if not event_key:
		return requested
	form = (
		db.query(FormDefinition)
		.filter(FormDefinition.event_id == event_key)
		.order_by(
			FormDefinition.is_published.desc(),
			FormDefinition.version.desc(),
			FormDefinition.id.desc(),
		)
		.first()
	)
	if form:
		return form.id
	compact = event_key.replace("-", "").lower()
	for row in (
		db.query(FormDefinition)
		.filter(FormDefinition.event_id.isnot(None))
		.order_by(FormDefinition.id.desc())
		.all()
	):
		stored = str(row.event_id or "").strip()
		if stored.lower() == event_key.lower() or stored.replace("-", "").lower() == compact:
			return row.id
	return requested


def _submission_payload(row: FormSubmission, message: str, *, group_id: Optional[str] = None, quantity: Optional[int] = None) -> dict:
	payload = {
		"message": message,
		"submission_id": row.id,
		"status": getattr(row, "status", None) or "payment_pending",
		"submitted_at": json_datetime(getattr(row, "submission_time", None)),
	}
	gid = group_id or getattr(row, "group_id", None)
	if gid:
		payload["group_id"] = gid
	if quantity is not None:
		payload["quantity"] = int(quantity)
	return payload


def _merge_group_answers(shared: Dict[str, Any], attendee: Dict[str, Any], *, index: int, group_id: str) -> Dict[str, Any]:
	shared = dict(shared or {})
	attendee = dict(attendee or {})
	merged = dict(shared)
	merged.update(attendee)
	merged["_shared_answers"] = shared
	merged["_attendee_answers"] = attendee
	merged["_group_id"] = group_id
	merged["_attendee_index"] = int(index)
	return merged


def _buyer_email_from_shared(shared: Dict[str, Any], fallback: str = "") -> str:
	from Utils.form_contact import pick_attendee_email
	email = (pick_attendee_email(shared) or "").strip().lower()
	if email and "@" in email:
		return email
	for key in ("_contact_email", "email", "Email", "Email Address", "q_email"):
		val = str((shared or {}).get(key) or "").strip().lower()
		if val and "@" in val and "guest.com" not in val:
			return val
	fb = (fallback or "").strip().lower()
	return fb if fb and "@" in fb else ""


def _insert_form_submission(db: Session, values: Dict[str, Any]) -> FormSubmission:
	"""Insert without booking_id so PostgreSQL never receives VARCHAR into a UUID column."""
	table = FormSubmission.__table__
	optional_omit_if_none = {"customer_id", "ticket_type", "ticket_price", "event_id"}
	clean = {
		key: val
		for key, val in values.items()
		if key != "booking_id" and (val is not None or key not in optional_omit_if_none)
	}
	result = db.execute(sa_insert(table).values(**clean).returning(table.c.id))
	new_id = result.scalar_one()
	db.commit()
	row = form_submission_by_id(db, new_id)
	if row is not None:
		return row
	from types import SimpleNamespace
	return SimpleNamespace(
		id=new_id,
		status=clean.get("status") or "payment_pending",
		submission_time=clean.get("submission_time"),
		answers_json=clean.get("answers_json") or {},
	)


def _update_form_submission_row(
	db: Session,
	submission_id: int,
	*,
	answers: Dict[str, Any],
	status: str,
	form_id: Optional[int],
	event_id: Optional[str],
	customer_id: Optional[str],
	ticket_type: Optional[str],
	ticket_price: Optional[float],
	clear_booking_id: bool = False,
) -> None:
	import json as json_lib

	params = {
		"id": submission_id,
		"answers": json_lib.dumps(answers or {}),
		"status": status,
		"form_id": form_id,
		"event_id": event_id,
		"ticket_type": ticket_type,
		"ticket_price": ticket_price,
		"customer_id": customer_id,
	}
	sets = [
		"answers_json = CAST(:answers AS jsonb)",
		"status = :status",
		"form_id = COALESCE(:form_id, form_id)",
		"event_id = COALESCE(:event_id, event_id)",
		"ticket_type = COALESCE(:ticket_type, ticket_type)",
		"ticket_price = COALESCE(:ticket_price, ticket_price)",
	]
	if customer_id:
		sets.append("customer_id = COALESCE(customer_id, :customer_id)")
	if clear_booking_id:
		sets.append("booking_id = NULL")
	sql = "UPDATE form_submissions SET " + ", ".join(sets) + " WHERE id = :id"
	try:
		db.execute(text(sql), params)
		db.commit()
		return
	except Exception:
		db.rollback()
	params["answers"] = json_lib.dumps(answers or {})
	sql_json = sql.replace("CAST(:answers AS jsonb)", "CAST(:answers AS json)")
	db.execute(text(sql_json), params)
	db.commit()


@router.post("/save-draft")
def save_form_draft(
    payload: FormSaveRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
	"""Save or update draft registration form schema. No OTP — OTP is only for event publish."""
	email = current_user.email.lower().strip()

	form = None
	if payload.event_id:
		form = db.query(FormDefinition).filter(
			FormDefinition.organizer_email == email,
			FormDefinition.event_id == str(payload.event_id),
		).order_by(FormDefinition.version.desc(), FormDefinition.id.desc()).first()
	if not form:
		# Only reuse an unscoped/latest form when it belongs to this event (or has no event yet).
		candidate = db.query(FormDefinition).filter(
		FormDefinition.organizer_email == email
	).order_by(FormDefinition.id.desc()).first()
		if candidate:
			if not payload.event_id or not candidate.event_id or str(candidate.event_id) == str(payload.event_id):
				form = candidate

	was_published = bool(form and form.is_published)

	if not form:
		form = FormDefinition(
			organizer_email=email,
			event_id=payload.event_id,
			form_title=payload.form_title,
			form_description=payload.form_description,
			version=1,
			is_published=False,
			schema_json=payload.schema_json,
			theme_json=payload.theme_json or {}
		)
		db.add(form)
	else:
		form.form_title = payload.form_title
		form.form_description = payload.form_description
		form.schema_json = payload.schema_json
		if payload.event_id:
			form.event_id = payload.event_id
		if payload.theme_json:
			form.theme_json = payload.theme_json
		form.updated_at = datetime.utcnow()
		# Updating a live form must not unpublish it (attendees keep seeing the latest schema).
		if was_published:
			form.is_published = True

	# If the host event is already published, keep FormDefinition live after edits.
	if payload.event_id:
		try:
			from Models.event_management import EventManagement
			import uuid as _uuid
			eid = _uuid.UUID(str(payload.event_id))
			host = db.query(EventManagement).filter(EventManagement.event_id == eid).first()
			if host and (host.event_status or "").lower() == "published" and form.schema_json:
				form.is_published = True
		except Exception:
			pass

	db.commit()
	db.refresh(form)

	# Mirror schema into host registration table for Buy Ticket lookups.
	if payload.event_id:
		try:
			import uuid as _uuid
			eid = _uuid.UUID(str(payload.event_id))
			reg = db.query(EventRegistrationForm).filter(EventRegistrationForm.event_id == eid).first()
			if not reg:
				reg = EventRegistrationForm(
					form_id=_uuid.uuid4(),
					event_id=eid,
				)
				db.add(reg)
			reg.questions_json = payload.schema_json
			reg.settings_json = payload.theme_json or {}
			reg.form_json = {
				"form_title": payload.form_title,
				"form_description": payload.form_description or "",
				"schema": payload.schema_json,
				"theme_json": payload.theme_json or {},
			}
			if form.is_published:
				reg.published = True
			reg.updated_at = datetime.utcnow()
			db.commit()
		except Exception:
			db.rollback()

	return {
		"message": "Form draft saved successfully!",
		"form_id": form.id,
		"version": form.version,
		"is_published": form.is_published,
		"updated_at": form.updated_at.isoformat()
	}


@router.get("/get-form")
def get_form_definition(
    email: str = Query(..., description="Organizer email address"),
    event_id: Optional[str] = Query(None, description="Optional host event UUID"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
	"""Fetch form definition & draft schema for the logged-in organizer."""
	email_clean = current_user.email.lower().strip()
	if email and email.lower().strip() != email_clean:
		raise HTTPException(status_code=403, detail="You can only load your own registration form.")
	form = None
	if event_id:
		form = db.query(FormDefinition).filter(
			FormDefinition.organizer_email == email_clean,
			FormDefinition.event_id == str(event_id),
		).order_by(FormDefinition.version.desc(), FormDefinition.id.desc()).first()
	if not form:
		form = db.query(FormDefinition).filter(
			FormDefinition.organizer_email == email_clean
		).order_by(FormDefinition.id.desc()).first()

	if not form:
		# Return default initial schema if no form created yet
		return {
			"exists": False,
			"form_title": "Event Registration Form",
			"form_description": "Please complete the registration form below to confirm your seat.",
			"version": 1,
			"is_published": False,
			"schema_json": [
				{
					"id": "q_name",
					"type": "short_answer",
					"title": "Full Name",
					"placeholder": "Enter your full name",
					"required": True,
					"help_text": "Enter full name as on government ID."
				},
				{
					"id": "q_email",
					"type": "email",
					"title": "Email Address",
					"placeholder": "example@domain.com",
					"required": True
				},
				{
					"id": "q_phone",
					"type": "phone",
					"title": "Mobile Phone Number",
					"placeholder": "9876543210",
					"required": True
				},
				{
					"id": "q_food",
					"type": "radio",
					"title": "Dietary Preference",
					"required": False,
					"options": ["Vegetarian", "Non-Vegetarian", "Vegan"]
				}
			],
			"theme_json": {
				"primary_color": "#2563eb",
				"bg_color": "#f8fafc",
				"font_family": "Grift",
				"border_radius": "8px"
			}
		}

	return {
		"exists": True,
		"form_id": form.id,
		"form_title": form.form_title,
		"form_description": form.form_description,
		"version": form.version,
		"is_published": form.is_published,
		"schema_json": form.schema_json,
		"theme_json": form.theme_json or {
			"primary_color": "#2563eb",
			"bg_color": "#f8fafc",
			"font_family": "Grift",
			"border_radius": "8px"
		}
	}


@router.get("/get-form-by-id")
def get_form_by_id(
	form_id: int = Query(..., description="Form ID integer"),
	mode: Optional[str] = Query(None, description="View mode, e.g. readOnly"),
	db: Session = Depends(get_db),
	current_user: Optional[User] = Depends(get_current_user_optional),
):
	"""Fetch a published form, or a host-only unpublished preview."""
	form = db.query(FormDefinition).filter(
		FormDefinition.id == form_id
	).first()

	if not form:
		raise HTTPException(status_code=404, detail="Form not found.")

	if not form.is_published:
		owner_email = (form.organizer_email or "").lower().strip()
		user_email = (current_user.email or "").lower().strip() if current_user else ""
		if mode != "readOnly" or not user_email or user_email != owner_email:
			raise HTTPException(status_code=404, detail="This form has not been published yet.")

	return {
		"exists": True,
		"form_id": form.id,
		"form_title": form.form_title,
		"form_description": form.form_description,
		"version": form.version,
		"is_published": form.is_published,
		"organizer_email": form.organizer_email,
		"event_id": form.event_id,
		"event_type": _host_event_type(db, form.event_id),
		"schema_json": form.schema_json,
		"theme_json": form.theme_json or {
			"primary_color": "#2563eb",
			"page_bg_color": "#f8fafc",
			"card_bg_color": "#ffffff",
			"border_radius": "8px",
			"banner_url": "",
			"page_bg_url": ""
		},
		"published_at": form.updated_at.isoformat() if form.updated_at else None
	}


@router.get("/get-form-by-event")
def get_form_by_event(
	event_id: str = Query(..., description="Public event UUID"),
	db: Session = Depends(get_db),
):
	"""Fetch the published registration form for a specific event."""
	import uuid as _uuid
	from Models.event import Event

	def _form_definition_payload(form: FormDefinition):
		return {
			"exists": True,
			"source": "form_definitions",
			"form_id": form.id,
			"event_id": form.event_id,
			"event_type": _host_event_type(db, form.event_id),
			"organizer_email": form.organizer_email,
			"form_title": form.form_title,
			"form_description": form.form_description,
			"version": form.version,
			"is_published": True,
			"schema_json": form.schema_json,
			"theme_json": form.theme_json or {},
		}

	def _host_form_payload(reg: EventRegistrationForm, eid: str):
		title = "Event Registration"
		desc = "Please complete the registration form to confirm your booking."
		meta = reg.form_json if isinstance(reg.form_json, dict) else {}
		if meta.get("form_title"):
			title = str(meta.get("form_title"))
		if meta.get("form_description"):
			desc = str(meta.get("form_description"))
		int_form_id = _integer_form_id_for_event(db, eid)
		return {
			"exists": True,
			"source": "event_registration_forms",
			"form_id": int_form_id if int_form_id is not None else str(reg.form_id),
			"registration_form_id": str(reg.form_id),
			"event_id": eid,
			"event_type": _host_event_type(db, eid),
			"form_title": title,
			"form_description": desc,
			"version": 1,
			"is_published": True,
			"schema_json": reg.questions_json,
			"theme_json": reg.settings_json or meta.get("theme_json") or {},
		}

	# Prefer FormDefinition linked to event_id
	form = db.query(FormDefinition).filter(
		FormDefinition.event_id == event_id,
		FormDefinition.is_published == True,
	).order_by(FormDefinition.version.desc()).first()

	if form:
		return _form_definition_payload(form)

	# Fallback: host-events registration form table (explicitly published)
	try:
		eid = _uuid.UUID(event_id)
	except Exception:
		eid = None

	if eid is not None:
		reg = db.query(EventRegistrationForm).filter(
			EventRegistrationForm.event_id == eid,
			EventRegistrationForm.published == True,
		).first()
		if reg and reg.questions_json:
			return _host_form_payload(reg, event_id)

		# Heal: live public events should expose their saved host form even if
		# the dashboard previously saved it only as a draft.
		public_event = db.query(Event).filter(
			Event.id == eid,
			Event.is_published == True,
			Event.is_cancelled == False,
		).first()
		if public_event:
			draft_form = db.query(FormDefinition).filter(
				FormDefinition.event_id == event_id,
			).order_by(FormDefinition.version.desc(), FormDefinition.id.desc()).first()
			if draft_form and draft_form.schema_json:
				if not draft_form.is_published:
					draft_form.is_published = True
					draft_form.updated_at = datetime.utcnow()
					db.commit()
					db.refresh(draft_form)
				return _form_definition_payload(draft_form)

			draft_reg = db.query(EventRegistrationForm).filter(
				EventRegistrationForm.event_id == eid,
			).first()
			if draft_reg and draft_reg.questions_json:
				if not draft_reg.published:
					draft_reg.published = True
					draft_reg.updated_at = datetime.utcnow()
					db.commit()
					db.refresh(draft_reg)
				return _host_form_payload(draft_reg, event_id)

	raise HTTPException(status_code=404, detail="No published registration form found for this event.")




@router.post("/publish")
def publish_form(
	payload: FormSaveRequest,
	db: Session = Depends(get_db),
	current_user: User = Depends(get_current_user),
):
	"""Publish current registration form version for attendees."""
	email = current_user.email.lower().strip()

	form = None
	if payload.event_id:
		form = db.query(FormDefinition).filter(
			FormDefinition.organizer_email == email,
			FormDefinition.event_id == payload.event_id,
		).order_by(FormDefinition.version.desc(), FormDefinition.id.desc()).first()
	if not form:
		form = db.query(FormDefinition).filter(
			FormDefinition.organizer_email == email
		).order_by(FormDefinition.id.desc()).first()

	if not form:
		form = FormDefinition(
			organizer_email=email,
			event_id=payload.event_id,
			form_title=payload.form_title,
			form_description=payload.form_description,
			version=1,
			is_published=True,
			schema_json=payload.schema_json,
			theme_json=payload.theme_json or {}
		)
		db.add(form)
	else:
		form.form_title = payload.form_title
		form.form_description = payload.form_description
		form.schema_json = payload.schema_json
		if payload.event_id:
			form.event_id = payload.event_id
		if payload.theme_json:
			form.theme_json = payload.theme_json
		form.version += 1
		form.is_published = True
		form.updated_at = datetime.utcnow()

	db.commit()
	db.refresh(form)

	# Keep host registration form table in sync for Buy Ticket lookups.
	if payload.event_id:
		try:
			import uuid as _uuid
			eid = _uuid.UUID(str(payload.event_id))
			reg = db.query(EventRegistrationForm).filter(EventRegistrationForm.event_id == eid).first()
			if not reg:
				reg = EventRegistrationForm(
					form_id=_uuid.uuid4(),
					event_id=eid,
				)
				db.add(reg)
			reg.questions_json = payload.schema_json
			reg.settings_json = payload.theme_json or {}
			reg.form_json = {
				"form_title": payload.form_title,
				"form_description": payload.form_description or "",
				"schema": payload.schema_json,
				"theme_json": payload.theme_json or {},
			}
			reg.published = True
			reg.updated_at = datetime.utcnow()
			db.commit()
		except Exception:
			db.rollback()

	return {
		"message": f"Form version {form.version} published live for attendees!",
		"form_id": form.id,
		"version": form.version,
		"is_published": True
	}


@router.post("/submissions")
def submit_attendee_response(
	payload: SubmissionRequest,
	db: Session = Depends(get_db),
	current_user: Optional[User] = Depends(get_current_user_optional),
):
	"""Submit an attendee registration response. Marks payment as pending until booking is paid."""
	raw_email = ""
	if current_user and getattr(current_user, "email", None):
		raw_email = current_user.email
	elif payload.user_email:
		raw_email = str(payload.user_email)
	user_email = raw_email.lower().strip()
	if not user_email or "@" not in user_email:
		raise HTTPException(status_code=400, detail="A valid email is required to book this ticket.")

	customer_id = getattr(current_user, "customer_id", None) if current_user else None
	if customer_id:
		customer_id = str(customer_id).strip() or None
	event_id_str = str(payload.event_id).strip() if payload.event_id else None
	if event_id_str:
		from Services.event_service import assert_ticket_sales_open
		assert_ticket_sales_open(db, event_id_str)
	form_id = _integer_form_id_for_event(db, event_id_str, payload.form_id) or 1

	shared_answers = dict(payload.shared_answers or {})
	attendee_list = payload.attendees if isinstance(payload.attendees, list) else None
	legacy_answers = dict(payload.answers_json or {})
	qty = max(1, int(payload.quantity or 0) or 1)
	if attendee_list is not None:
		qty = max(1, len(attendee_list) or qty)
		if not attendee_list:
			attendee_list = [{} for _ in range(qty)]
		elif len(attendee_list) < qty:
			attendee_list = list(attendee_list) + [{} for _ in range(qty - len(attendee_list))]
		else:
			attendee_list = list(attendee_list)[:qty]
	elif shared_answers and qty > 1:
		attendee_list = [dict(legacy_answers) for _ in range(qty)]
	else:
		# Single-form legacy path
		attendee_list = None
		shared_answers = {}

	if attendee_list is not None:
		# Buyer email must come from the once (shared) section only.
		buyer_from_shared = _buyer_email_from_shared(shared_answers, user_email)
		if buyer_from_shared:
			user_email = buyer_from_shared
		answers = _merge_group_answers(shared_answers, attendee_list[0] if attendee_list else {}, index=0, group_id="pending")
	else:
		answers = legacy_answers

	def _validate_mapped(ans: Dict[str, Any]) -> None:
		if not event_id_str:
			return
		try:
			from Services.dropdown_service import validate_mapped_answers, DropdownServiceError
			expected_hash = None
			if isinstance(ans.get("_data_mapping_hash"), str):
				expected_hash = ans.get("_data_mapping_hash")
			validate_mapped_answers(
				db,
				event_id=event_id_str,
				answers=ans,
				expected_hash=expected_hash,
			)
		except DropdownServiceError as exc:
			raise HTTPException(status_code=exc.status_code, detail=exc.message)
		except HTTPException:
			raise
		except Exception:
			logger.exception("data_mapping_validation_failed")
			raise HTTPException(
				status_code=status.HTTP_400_BAD_REQUEST,
				detail="Could not validate registration dropdown selections.",
			)

	# Smart Data Mapping — validate Excel-connected dropdown selections
	_validate_mapped(answers if attendee_list is None else {**shared_answers, **(attendee_list[0] if attendee_list else {})})
	if attendee_list is not None:
		for att in attendee_list[1:]:
			_validate_mapped({**shared_answers, **(att or {})})

	ticket_type = (payload.ticket_type or "").strip() or None
	ticket_price = payload.ticket_price
	meta_source = answers if attendee_list is None else {**shared_answers, **(attendee_list[0] if attendee_list else {})}
	if not ticket_type:
		ticket_type = str(
			meta_source.get("_ticket_type")
			or meta_source.get("ticket_type")
			or meta_source.get("Ticket Type")
			or meta_source.get("Ticket")
			or ""
		).strip() or None
	if ticket_type:
		ticket_type = ticket_type[:100]
	if ticket_type and attendee_list is None:
		answers["_ticket_type"] = ticket_type
	if ticket_price is not None and attendee_list is None:
		answers["_ticket_price"] = ticket_price

	try:
		import uuid as uuid_mod

		# Multi-attendee group: create N rows; never fold into one unpaid row.
		if attendee_list is not None:
			group_id = (payload.group_id or "").strip() or f"grp_{uuid_mod.uuid4().hex[:16]}"
			# Abandon prior unpaid buyer-row for same email+event so checkout picks this group.
			if event_id_str:
				event_keys = {event_id_str.lower(), event_id_str.lower().replace("-", "")}
				for row in fetch_form_submissions(db):
					row_email = (getattr(row, "user_email", None) or "").lower().strip()
					if row_email != user_email:
						continue
					stored = str(getattr(row, "event_id", None) or "").strip().lower()
					if stored not in event_keys and stored.replace("-", "") not in event_keys:
						continue
					status_val = (getattr(row, "status", None) or "").lower()
					has_booking = bool(form_submission_booking_id(db, getattr(row, "id", None)))
					if status_val == "paid" or has_booking:
						continue
					try:
						db.execute(
							text("UPDATE form_submissions SET status = :st WHERE id = :id"),
							{"st": "superseded", "id": int(row.id)},
						)
						db.commit()
					except Exception:
						db.rollback()

			buyer_row = None
			for idx, att in enumerate(attendee_list):
				merged = _merge_group_answers(shared_answers, att or {}, index=idx, group_id=group_id)
				if ticket_type:
					merged["_ticket_type"] = ticket_type
				if ticket_price is not None:
					merged["_ticket_price"] = ticket_price
				if shared_answers.get("_data_mapping_hash"):
					merged["_data_mapping_hash"] = shared_answers.get("_data_mapping_hash")
				row_vals = {
					"form_id": form_id,
					"event_id": event_id_str,
					"customer_id": customer_id,
					"user_email": user_email,
					"ticket_type": ticket_type,
					"ticket_price": ticket_price,
					"form_version": 1,
					"answers_json": merged,
					"status": "payment_pending",
					"submission_time": utc_now(),
					"group_id": group_id,
					"attendee_index": idx,
					"is_buyer": idx == 0,
				}
				sub = _insert_form_submission(db, row_vals)
				if idx == 0:
					buyer_row = sub
			if buyer_row is None:
				raise HTTPException(status_code=500, detail="Could not create registration group.")
			_maybe_auto_issue_free_ticket(db, buyer_row)
			return _submission_payload(
				buyer_row,
				"Registration submitted successfully!",
				group_id=group_id,
				quantity=len(attendee_list),
			)

		existing = None
		if event_id_str:
			event_keys = {event_id_str.lower(), event_id_str.lower().replace("-", "")}
			candidates = []
			for row in fetch_form_submissions(db):
				row_email = (getattr(row, "user_email", None) or "").lower().strip()
				row_customer = str(getattr(row, "customer_id", None) or "").strip()
				# Prefer buyer / primary rows when reusing unpaid registrations.
				if getattr(row, "is_buyer", True) is False and getattr(row, "attendee_index", 0) not in (None, 0):
					continue
				if row_email != user_email and not (customer_id and row_customer == customer_id):
					continue
				candidates.append(row)
			candidates.sort(
				key=lambda row: getattr(row, "submission_time", None) or datetime.min,
				reverse=True,
			)
			for row in candidates:
				stored = str(row.event_id or "").strip().lower()
				if stored in event_keys or stored.replace("-", "") in event_keys:
					existing = row
					break

		if existing:
			status_val = (existing.status or "").lower()
			has_booking = bool(form_submission_booking_id(db, getattr(existing, "id", None)))
			# Paid / already-ticketed submissions stay closed; start a fresh registration
			# so one login can register multiple guests without overwriting prior rows.
			if status_val == "paid" or has_booking:
				existing = None
			else:
				_update_form_submission_row(
					db,
					existing.id,
					answers=answers,
					status="payment_pending",
					form_id=form_id,
					event_id=event_id_str,
					customer_id=customer_id,
					ticket_type=ticket_type,
					ticket_price=ticket_price,
					clear_booking_id=status_val in ("cancelled", "canceled", "refunded"),
				)
				existing.answers_json = answers
				existing.status = "payment_pending"
				existing.form_id = form_id
				if event_id_str:
					existing.event_id = event_id_str
				_maybe_auto_issue_free_ticket(db, existing)
				return _submission_payload(existing, "Registration submitted successfully!")

		sub = _insert_form_submission(
			db,
			{
				"form_id": form_id,
				"event_id": event_id_str,
				"customer_id": customer_id,
				"user_email": user_email,
				"ticket_type": ticket_type,
				"ticket_price": ticket_price,
				"form_version": 1,
				"answers_json": answers,
				"status": "payment_pending",
				"submission_time": utc_now(),
				"group_id": None,
				"attendee_index": 0,
				"is_buyer": True,
			},
		)
		_maybe_auto_issue_free_ticket(db, sub)
		return _submission_payload(sub, "Registration submitted successfully!")
	except HTTPException:
		raise
	except SQLAlchemyError:
		db.rollback()
		logger.exception("form_submission_failed")
		raise HTTPException(
			status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
			detail="Could not save your registration. Please try again.",
		)


INTERNAL_ANSWER_KEYS = {
	"_ticket_type",
	"_ticket_price",
	"ticket_type",
	"ticket_price",
}

_IDENTITY_COLUMN_EXACT = {
	"name",
	"full name",
	"your name",
	"attendee name",
	"participant name",
	"guest name",
	"email",
	"email address",
	"e mail",
	"e-mail",
	"mail id",
	"email id",
	"phone",
	"mobile",
	"whatsapp",
	"number",
	"phone number",
	"mobile number",
	"contact number",
	"contact",
	"what is your full name",
	"what is your name",
	"what is your email",
	"what is your email address",
}


def _normalize_column_title(title: Any) -> str:
	text = re.sub(r"[^a-z0-9\s]", " ", str(title or "").lower())
	return re.sub(r"\s+", " ", text).strip()


def _is_identity_column_title(title: Any) -> bool:
	"""True for name/email/phone fields already shown as fixed table columns."""
	key = _normalize_column_title(title)
	if not key or key in INTERNAL_ANSWER_KEYS:
		return True
	if key in _IDENTITY_COLUMN_EXACT:
		return True
	if key.startswith("what is your") and any(tok in key for tok in ("name", "email", "phone", "mobile")):
		return True
	return False


def _maybe_auto_issue_free_ticket(db: Session, sub: FormSubmission) -> None:
	"""₹0 host-form rows become Payment Data + QR using form guest name/email."""
	answers = parse_answers_json(getattr(sub, "answers_json", None))
	price = getattr(sub, "ticket_price", None)
	if price is None:
		try:
			from APIs.bookings import _ticket_from_answers
			_, price = _ticket_from_answers(answers)
		except Exception:
			price = answers.get("_ticket_price")
	try:
		amount = float(price if price is not None else 0)
	except (TypeError, ValueError):
		amount = 0.0
	if amount > 0.009:
		return
	try:
		from APIs.admin import (
			_deliver_ticket,
			_ensure_payment_proof_for_submission,
			_issue_tickets_from_payment,
			payment_already_has_issued_qr,
		)
		from Services.whatsapp import should_send_ticket_whatsapp
		proof = _ensure_payment_proof_for_submission(db, sub)
		already_issued = payment_already_has_issued_qr(db, proof)
		booking = _issue_tickets_from_payment(db, proof, submission_id=getattr(sub, "id", None))
		_deliver_ticket(
			booking,
			proof.attendee_phone or "",
			db=db,
			send_whatsapp=should_send_ticket_whatsapp(already_issued=already_issued, resend=False),
		)
	except Exception:
		logger.exception(
			"auto_free_ticket_from_form_failed submission_id=%s",
			getattr(sub, "id", None),
		)
		try:
			db.rollback()
		except Exception:
			pass


def _pretty_answer(value: Any) -> str:
	if value is None:
		return ""
	if isinstance(value, list):
		return ", ".join(str(item).strip() for item in value if str(item).strip())
	if isinstance(value, dict):
		return ", ".join(f"{k}: {v}" for k, v in value.items() if str(v).strip())
	return str(value).strip()


def _answers_dict(row: FormSubmission) -> dict:
	return parse_answers_json(getattr(row, "answers_json", None))


def _pick_answer(answers: dict, *needles: str) -> str:
	for key, val in answers.items():
		label = re.sub(r"\s+", " ", str(key or "")).strip().lower()
		if any(n in label for n in needles):
			text = _pretty_answer(val)
			if text:
				return text
	return ""


GENERIC_TICKET_LABELS = {
	"general admission",
	"general pass",
	"general",
	"ga",
	"standard access",
	"standard access pass",
	"standard",
	"access pass",
	"ticket",
}


def _is_generic_ticket(value: str) -> bool:
	label = re.sub(r"\s+", " ", str(value or "")).strip().lower()
	return (not label) or label in GENERIC_TICKET_LABELS


def _ticket_candidates_from_answers(answers: dict) -> List[str]:
	found: List[str] = []
	seen = set()

	def add(raw: Any) -> None:
		text = _pretty_answer(raw)
		if not text:
			return
		key = text.lower()
		if key in seen:
			return
		seen.add(key)
		found.append(text)

	for key in ("_ticket_type", "ticket_type", "Ticket Type", "Ticket", "Pass Type", "Pass"):
		direct = answers.get(key)
		if direct is not None:
			add(direct)
			continue
		match = next((k for k in answers.keys() if str(k).strip().lower() == key.lower()), None)
		if match:
			add(answers.get(match))

	for key, val in answers.items():
		label = re.sub(r"\s+", " ", str(key or "")).strip().lower()
		if any(skip in label for skip in ("price", "qty", "quantity", "amount", "passport", "password")):
			continue
		if "ticket" in label or re.search(r"\bpass(es)?\b", label):
			add(val)
	return found


def _lookup_related_ticket_data(db: Session, row: FormSubmission) -> tuple:
	found: List[str] = []
	prices: List[float] = []
	try:
		from APIs.bookings import _same_event_id
		from Models.booking import Booking
		from Models.payment_proof import PaymentProof
		from Models.ticket import Ticket
	except Exception:
		return found, prices

	def add_price(raw: Any) -> None:
		try:
			if raw is None or str(raw).strip() == "":
				return
			prices.append(float(raw))
		except (TypeError, ValueError):
			pass

	email = (row.user_email or "").lower().strip()
	customer_id = str(row.customer_id or "").strip()
	event_id = row.event_id

	bid = form_submission_booking_id(db, getattr(row, "id", None))
	if bid:
		booking = None
		try:
			from sqlalchemy import String, cast
			booking = (
				db.query(Booking)
				.filter(cast(Booking.booking_id, String) == str(bid))
				.first()
			)
		except Exception:
			booking = None
		if booking:
			found.append(booking.ticket_type)
			add_price(booking.total_price)
			try:
				for ticket in db.query(Ticket).filter(Ticket.booking_id == booking.booking_id).all():
					found.append(ticket.ticket_type)
			except Exception:
				pass

	if email:
		try:
			proofs = (
				db.query(PaymentProof)
				.filter(func.lower(PaymentProof.attendee_email) == email)
				.order_by(PaymentProof.created_at.desc())
				.all()
			)
			for proof in proofs:
				if event_id and proof.event_id and not _same_event_id(proof.event_id, event_id):
					continue
				found.append(proof.ticket_type)
				add_price(proof.amount)
		except Exception:
			pass

		try:
			owner_filters = [func.lower(Booking.receiver_email) == email]
			if customer_id:
				owner_filters.append(Booking.customer_id == customer_id)
			bookings = (
				db.query(Booking)
				.filter(or_(*owner_filters))
				.order_by(Booking.booked_at.desc())
				.all()
			)
			for booking in bookings:
				if event_id and booking.event_id and not _same_event_id(booking.event_id, event_id):
					continue
				found.append(booking.ticket_type)
				add_price(booking.total_price)
				try:
					for ticket in db.query(Ticket).filter(Ticket.booking_id == booking.booking_id).all():
						found.append(ticket.ticket_type)
				except Exception:
					pass
		except Exception:
			pass
	return found, prices


def _ticket_names_by_unique_price(event) -> dict:
	raw = getattr(event, "tickets_json", None) if event is not None else None
	if isinstance(raw, str):
		try:
			import json
			raw = json.loads(raw)
		except Exception:
			raw = []
	if not isinstance(raw, list):
		return {}
	grouped = {}
	for item in raw:
		if not isinstance(item, dict):
			continue
		name = str(item.get("name") or item.get("ticket_name") or item.get("type") or "").strip()
		if not name or _is_generic_ticket(name):
			continue
		try:
			price = float(item.get("price") or item.get("ticket_price") or 0)
		except (TypeError, ValueError):
			continue
		key = round(price, 2)
		grouped.setdefault(key, set()).add(name)
	return {price: next(iter(names)) for price, names in grouped.items() if len(names) == 1}


def _pick_best_ticket(candidates: List[Any]) -> str:
	cleaned = [str(item or "").strip() for item in candidates if str(item or "").strip()]
	for item in cleaned:
		if not _is_generic_ticket(item):
			return item
	return cleaned[0] if cleaned else ""


def _submission_ticket(
	db: Optional[Session],
	row: FormSubmission,
	answers: dict,
	cache: Optional[dict] = None,
	event=None,
) -> str:
	candidates = _ticket_candidates_from_answers(answers)
	if row.ticket_type:
		candidates.append(row.ticket_type)
	related_prices: List[float] = []
	if db is not None:
		cache = cache if cache is not None else {}
		key = (
			(row.user_email or "").lower().strip(),
			str(row.event_id or ""),
			str(row.id or ""),
		)
		if key not in cache:
			cache[key] = _lookup_related_ticket_data(db, row)
		related_names, related_prices = cache[key]
		candidates.extend(related_names)
	best = _pick_best_ticket(candidates)
	if best and not _is_generic_ticket(best):
		return best

	price_map = _ticket_names_by_unique_price(event)
	if price_map:
		price_candidates = []
		if row.ticket_price is not None:
			price_candidates.append(row.ticket_price)
		ans_price = answers.get("_ticket_price") or answers.get("ticket_price")
		if ans_price is not None:
			price_candidates.append(ans_price)
		price_candidates.extend(related_prices)
		for raw in price_candidates:
			try:
				mapped = price_map.get(round(float(raw), 2))
			except (TypeError, ValueError):
				mapped = None
			if mapped:
				return mapped
	return best


def _question_columns(db: Session, event, submissions: list) -> List[str]:
	titles: List[str] = []
	seen = set()

	def add_title(raw: Any) -> None:
		title = str(raw or "").strip()
		if not title or title.startswith("_"):
			return
		key = title.lower()
		if key in seen or key in INTERNAL_ANSWER_KEYS or _is_identity_column_title(title):
			return
		seen.add(key)
		titles.append(title)

	if event is not None:
		try:
			reg_form = (
				db.query(EventRegistrationForm)
				.filter(EventRegistrationForm.event_id == event.event_id)
				.first()
			)
		except Exception:
			reg_form = None
		questions = []
		if reg_form:
			try:
				from Utils.form_schema import flatten_questions
				raw = reg_form.questions_json
				if not raw and isinstance(reg_form.form_json, dict):
					raw = reg_form.form_json.get("schema") or reg_form.form_json.get("questions") or reg_form.form_json.get("fields")
				elif not raw and isinstance(reg_form.form_json, list):
					raw = reg_form.form_json
				questions = flatten_questions(raw)
			except Exception:
				if isinstance(reg_form.questions_json, list):
					questions = reg_form.questions_json
		for item in questions:
			if isinstance(item, dict):
				add_title(item.get("title") or item.get("label") or item.get("name") or item.get("id"))
			elif item:
				add_title(item)

		organizer_email = (getattr(event, "organizer_email", None) or "").lower().strip()
		if organizer_email:
			form_q = db.query(FormDefinition).filter(func.lower(FormDefinition.organizer_email) == organizer_email)
			form_def = None
			try:
				form_def = (
					form_q.filter(FormDefinition.event_id == str(event.event_id))
					.order_by(FormDefinition.id.desc())
					.first()
				)
			except Exception:
				form_def = None
			if form_def is None:
				form_def = form_q.order_by(FormDefinition.id.desc()).first()
			schema = form_def.schema_json if form_def else None
			if schema is not None:
				try:
					from Utils.form_schema import flatten_questions
					for item in flatten_questions(schema):
						if isinstance(item, dict):
							add_title(item.get("title") or item.get("label") or item.get("id"))
				except Exception:
					if isinstance(schema, list):
						for item in schema:
							if isinstance(item, dict):
								add_title(item.get("title") or item.get("label") or item.get("id"))

	for row in submissions:
		answers = _answers_dict(row)
		for key in answers.keys():
			add_title(key)
	return titles


def _extend_columns_from_items(columns: List[str], items: list) -> List[str]:
	seen = {str(col).strip().lower() for col in columns}
	extra: List[str] = []
	for item in items:
		for key in (item.get("answer_values") or {}):
			title = str(key or "").strip()
			if not title or title.lower() in seen or _is_identity_column_title(title):
				continue
			seen.add(title.lower())
			extra.append(title)
	return list(columns) + extra


def _serialize_submission(
	row: FormSubmission,
	columns: List[str],
	db: Optional[Session] = None,
	ticket_cache: Optional[dict] = None,
	event=None,
) -> dict:
	answers = _answers_dict(row)
	answer_values = {}
	for title in columns:
		direct = answers.get(title)
		if direct is None:
			match_key = next(
				(k for k in answers.keys() if str(k).strip().lower() == title.strip().lower()),
				None,
			)
			direct = answers.get(match_key) if match_key else ""
		answer_values[title] = _pretty_answer(direct)
	for key, val in answers.items():
		title = str(key or "").strip()
		if not title or title.startswith("_") or title.lower() in INTERNAL_ANSWER_KEYS:
			continue
		if _is_identity_column_title(title):
			continue
		if not any(title.lower() == col.lower() for col in columns):
			answer_values[title] = _pretty_answer(val)
	submitted = row.submission_time
	ticket_type = _submission_ticket(db, row, answers, ticket_cache, event)
	# Host-form guest fields win over login profile (one buyer, many guests).
	from Utils.form_contact import form_contact
	form_name, form_email, form_phone = form_contact(answers)
	name, email, phone = pick_attendee_identity(
		names=(form_name,),
		emails=(
			form_email,
			_pick_answer(answers, "email", "email address", "e-mail", "mail id", "email id"),
			row.user_email,
		),
		phones=(
			form_phone,
			_pick_answer(answers, "phone", "mobile", "whatsapp", "contact number", "number"),
		),
	)
	booking_id = None
	qr_token = None
	has_qr = False
	if db is not None:
		try:
			booking_id = form_submission_booking_id(db, getattr(row, "id", None))
		except Exception:
			booking_id = None
		if booking_id:
			try:
				from APIs.bookings import _lookup_booking_row
				booking = _lookup_booking_row(db, booking_id)
			except Exception:
				booking = None
			if booking is not None:
				for ticket in list(getattr(booking, "tickets", None) or []):
					token = (getattr(ticket, "qr_token", None) or "").strip()
					if token:
						qr_token = token
						has_qr = True
						break
				booking_id = str(getattr(booking, "booking_id", None) or booking_id)
	return {
		"id": row.id,
		"user_email": email or row.user_email or "",
		"attendee_name": name,
		"phone": phone,
		"ticket_type": ticket_type or row.ticket_type or "",
		"submitted_at": ist_display(submitted),
		"submitted_at_iso": json_datetime(submitted),
		"status": row.status or "submitted",
		"booking_id": booking_id,
		"has_qr": has_qr,
		"qr_token": qr_token,
		"answers": {k: v for k, v in answers.items() if not str(k).startswith("_")},
		"answer_values": answer_values,
	}


def _host_event_for_submissions(db: Session, email: str, event_id: Optional[str], current_user):
	from APIs.host_events_api import resolve_registrations_display_event

	return resolve_registrations_display_event(db, email, event_id, current_user)


@router.get("/submissions")
def get_form_submissions(
	email: Optional[str] = Query(None, description="Organizer email address"),
	event_id: Optional[str] = Query(None),
	db: Session = Depends(get_db),
	current_user: Optional[User] = Depends(get_current_user_optional)
):
	"""Fetch registrations for the host display event.

	Shows published/live data; until a new event is hosted live, keeps the last
	ended event. Draft working events do not clear this view.
	"""
	if not current_user:
		raise HTTPException(status_code=401, detail="Authentication required.")
	email_clean = (email or current_user.email or "").lower().strip()
	event = _host_event_for_submissions(db, email_clean, event_id, current_user)
	from APIs.host_events_api import _form_submissions_for_event, compute_event_lifecycle

	submissions = _form_submissions_for_event(db, event) if event else []
	submissions = sorted(
		submissions,
		key=lambda row: row.submission_time or datetime.min,
		reverse=True,
	)
	hydrate_customers(db, submissions)
	columns = _question_columns(db, event, submissions)
	ticket_cache = {}
	items = []
	for row in submissions:
		try:
			items.append(_serialize_submission(row, columns, db, ticket_cache, event))
		except Exception:
			logger.exception("form_submission_serialize_failed")
			answers = _answers_dict(row)
			items.append({
				"id": getattr(row, "id", None),
				"user_email": getattr(row, "user_email", None) or "",
				"attendee_name": getattr(row, "user_email", None) or "Guest",
				"phone": "",
				"ticket_type": getattr(row, "ticket_type", None) or "",
				"submitted_at": "",
				"submitted_at_iso": "",
				"status": getattr(row, "status", None) or "submitted",
				"answers": {k: v for k, v in answers.items() if not str(k).startswith("_")},
				"answer_values": {},
			})
	columns = _extend_columns_from_items(columns, items)
	total_count = len(items)
	paid_count = sum(1 for item in items if str(item.get("status") or "").lower() in ("paid", "completed", "confirmed"))

	return {
		"event_id": str(event.event_id) if event is not None else None,
		"event_title": getattr(event, "event_title", None) if event is not None else None,
		"lifecycle": compute_event_lifecycle(event) if event is not None else None,
		"columns": columns,
		"analytics": {
			"total_registrations": total_count,
			"completion_rate": f"{round((paid_count / total_count) * 100)}%" if total_count else "0%",
			"abandonment_rate": "0%",
			"avg_completion_time": "—"
		},
		"submissions": items
	}


@router.get("/submissions/{submission_id}/ticket-pdf")
def download_host_submission_ticket_pdf(
	submission_id: int,
	db: Session = Depends(get_db),
	current_user: User = Depends(get_current_user),
):
	"""Host ticket PDF — uses the host-designed M-ticket layout (same as user and admin downloads)."""
	from APIs.bookings import _lookup_booking_row
	from APIs.host_events_api import (
		_bound_email,
		_event_owned,
		_form_submissions_for_event,
		_lookup_event_by_id,
		resolve_host_identifiers,
		resolve_registrations_display_event,
	)
	row = form_submission_by_id(db, submission_id)
	if not row:
		raise HTTPException(status_code=404, detail="Registration not found.")

	email_clean = _bound_email(current_user.email, current_user)
	customer_id, host_id = resolve_host_identifiers(db, email_clean, current_user)
	event = _lookup_event_by_id(db, getattr(row, "event_id", None))
	if event is None:
		event = resolve_registrations_display_event(db, email_clean, None, current_user)
	if not event or not _event_owned(event, email_clean, customer_id, host_id, current_user):
		raise HTTPException(status_code=403, detail="You do not own this registration.")

	# Ensure the submission belongs to the host's display/working event family.
	owned_rows = {getattr(r, "id", None) for r in _form_submissions_for_event(db, event)}
	if submission_id not in owned_rows:
		# Also allow if the row's event_id is another owned event for this host.
		row_event = _lookup_event_by_id(db, getattr(row, "event_id", None))
		if not row_event or not _event_owned(row_event, email_clean, customer_id, host_id, current_user):
			raise HTTPException(status_code=403, detail="You do not own this registration.")

	booking_id = form_submission_booking_id(db, submission_id)
	booking = _lookup_booking_row(db, booking_id) if booking_id else None
	if not booking:
		raise HTTPException(
			status_code=400,
			detail="No ticket has been issued for this registration yet.",
		)
	from APIs.admin import issued_ticket_pdf_response
	return issued_ticket_pdf_response(db, booking)


@router.get("/export-csv")
def export_submissions_csv(
	email: Optional[str] = Query(None, description="Organizer email address"),
	event_id: Optional[str] = Query(None),
	db: Session = Depends(get_db),
	current_user: Optional[User] = Depends(get_current_user_optional),
):
	"""Export one registration per row, with form questions as readable columns."""
	if not current_user:
		raise HTTPException(status_code=401, detail="Authentication required.")
	email_clean = (email or current_user.email or "").lower().strip()
	event = _host_event_for_submissions(db, email_clean, event_id, current_user)
	from APIs.host_events_api import _form_submissions_for_event

	submissions = _form_submissions_for_event(db, event) if event else []
	submissions = sorted(
		submissions,
		key=lambda row: row.submission_time or datetime.min,
		reverse=True,
	)
	columns = _question_columns(db, event, submissions)
	ticket_cache = {}
	items = []
	for row in submissions:
		try:
			items.append(_serialize_submission(row, columns, db, ticket_cache, event))
		except Exception:
			logger.exception("form_submission_csv_serialize_failed")
	columns = _extend_columns_from_items(columns, items)

	output = io.StringIO()
	writer = csv.writer(output)
	header = [
		"Submission ID",
		"Submitted At",
		"Status",
		"Attendee Name",
		"Attendee Email",
		"Phone",
		"Ticket Type",
	] + columns
	writer.writerow(header)
	for item in items:
		writer.writerow([
			item["id"],
			item["submitted_at"],
			item["status"],
			item["attendee_name"],
			item["user_email"],
			item["phone"],
			item["ticket_type"],
		] + [item["answer_values"].get(col, "") for col in columns])

	filename = f"event_registrations_{datetime.now().strftime('%Y%m%d_%H%M%S')}.csv"
	return Response(
		content="\ufeff" + output.getvalue(),
		media_type="text/csv; charset=utf-8",
		headers={"Content-Disposition": f'attachment; filename="{filename}"'}
	)
