"""Host Event Day scanner: old tickets and session match on check-in.

Throwaway SQLite file with the real host-events router. No production DB.
"""
import os
import shutil
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import Models  # noqa: F401
from Authentication.dependencies import get_current_user, get_current_user_optional
from Models.base import Base, get_db
from Models.booking import Booking
from Models.event import Event
from Models.event_management import EventManagement
from Models.event_session import EventSession, EventSessionCheckin
from Models.event_attendance_checkins import EventAttendanceCheckin
from Models.ticket import Ticket
from Models.user import User
from APIs.tickets import extract_scan_token
from Services import event_sessions as svc


HOST_EMAIL = "host@example.com"


class ExtractScanTokenTests(unittest.TestCase):
    def test_plain_jod_token(self):
        self.assertEqual(extract_scan_token("JOD-TKT-5B9AA3395D1C9B12"), "JOD-TKT-5B9AA3395D1C9B12")

    def test_token_inside_ticket_url(self):
        url = "https://jodevents.in/ticket-details.html?token=JOD-TKT-5B9AA3395D1C9B12"
        self.assertEqual(extract_scan_token(url), "JOD-TKT-5B9AA3395D1C9B12")

    def test_token_embedded_in_noise(self):
        blob = "SCAN OK JOD-TKT-5B9AA3395D1C9B12 GATE-1"
        self.assertEqual(extract_scan_token(blob), "JOD-TKT-5B9AA3395D1C9B12")

    def test_lowercase_token_is_normalized(self):
        self.assertEqual(extract_scan_token("jod-tkt-5b9aa3395d1c9b12"), "JOD-TKT-5B9AA3395D1C9B12")


class HostScanLookupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        url = "sqlite:///" + os.path.join(self.tmp, "scan.db").replace("\\", "/")
        self.engine = create_engine(url, connect_args={"check_same_thread": False})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autocommit=False, autoflush=False)

        db = self.Session()
        self.host = User(
            customer_id="CUST-SCAN01", email=HOST_EMAIL, username="host",
            full_name="Scan Host", hashed_password="x",
        )
        db.add(self.host)
        db.add(User(
            customer_id="CUST-ATT001", email="old@example.com", username="oldatt",
            full_name="Old Attendee", hashed_password="x",
        ))
        db.add(User(
            customer_id="CUST-PUBLIC", email="public@example.com", username="pub",
            full_name="Public Catalog", hashed_password="x",
        ))
        db.add(User(
            customer_id="CUST-OTHER", email="other@example.com", username="other",
            full_name="Other Host", hashed_password="x",
        ))
        self.host_event_id = uuid.uuid4()
        self.public_event_id = uuid.uuid4()
        start = datetime.utcnow() + timedelta(days=1)
        db.add(EventManagement(
            event_id=self.host_event_id,
            customer_id="CUST-SCAN01",
            host_id="HST-SCAN01",
            organizer_email=HOST_EMAIL,
            event_title="Action 360 Conference",
            event_category="Conference",
            venue="ITC Grand Chola",
            event_status="published",
            published_at=datetime.utcnow(),
            event_start_date=start,
            event_end_date=start + timedelta(hours=8),
        ))
        db.add(Event(
            id=self.host_event_id,
            title="Action 360 Conference",
            venue="ITC Grand Chola",
            location="Chennai",
            start_date=start,
            end_date=start + timedelta(hours=8),
            is_published=True,
            is_cancelled=False,
            customer_id="CUST-SCAN01",
        ))
        db.add(Event(
            id=self.public_event_id,
            title="Action 360",
            venue="ITC Grand Chola",
            location="Chennai",
            start_date=start,
            end_date=start + timedelta(hours=8),
            is_published=True,
            is_cancelled=False,
            customer_id="CUST-PUBLIC",
        ))
        db.commit()
        db.refresh(self.host)
        db.expunge(self.host)
        db.close()

        from APIs.host_events_api import router as host_router

        app = FastAPI()
        app.include_router(host_router, prefix="/api/host-events")

        def _db():
            session = self.Session()
            try:
                yield session
            finally:
                session.close()

        self.current = self.host
        app.dependency_overrides[get_db] = _db
        app.dependency_overrides[get_current_user] = lambda: self.current
        app.dependency_overrides[get_current_user_optional] = lambda: self.current
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.engine.dispose()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def add_ticket(self, *, event_id, token, ticket_type="Main Conference", booking_event_id=None):
        db = self.Session()
        booking = Booking(
            customer_id="CUST-ATT001",
            event_id=booking_event_id or event_id,
            ticket_type=ticket_type,
            quantity=1,
            total_price=0,
            status="CONFIRMED",
            receiver_name="Old Attendee",
            receiver_email="old@example.com",
        )
        db.add(booking)
        db.flush()
        ticket = Ticket(
            booking_id=booking.booking_id,
            event_id=event_id,
            customer_id="CUST-ATT001",
            ticket_type=ticket_type,
            qr_token=token,
            ticket_status="VALID",
            attendee_name="Old Attendee",
        )
        db.add(ticket)
        db.commit()
        db.close()
        return token

    def add_session(self, name, ticket_types, start="09:00", end="17:00", position=1, eligibility_mode="ticket_types", event_id=None):
        db = self.Session()
        row = EventSession(
            event_id=event_id or self.host_event_id,
            position=position,
            session_name=name,
            session_date=datetime.utcnow().date(),
            start_time=start,
            end_time=end,
            venue_name="Hall 1",
            eligibility_mode=eligibility_mode,
            eligible_ticket_types=ticket_types or [],
            status="active",
        )
        db.add(row)
        db.commit()
        sid = str(row.session_id)
        db.close()
        return sid

    def scan(self, code, session_id=None):
        body = {
            "event_id": str(self.host_event_id),
            "organizer_email": HOST_EMAIL,
            "qr_token": code,
            "scan_method": "qr",
        }
        if session_id:
            body["session_id"] = session_id
        return self.client.post("/api/host-events/registrations/checkin", json=body)

    def test_rotary_host_title_finds_action360_catalog_ticket(self):
        """Production: hosting title omits 'Action 360'; QR lives on the catalog Event."""
        db = self.Session()
        host = db.query(EventManagement).filter(EventManagement.event_id == self.host_event_id).first()
        host.event_title = "Rotary International District 3234 Conference"
        public = db.query(Event).filter(Event.id == self.public_event_id).first()
        public.title = "ACTION 360 - Rotary International District 3234 Conference"
        db.commit()
        db.close()
        token = self.add_ticket(event_id=self.public_event_id, token="JOD-TKT-C79D4EA6FE29F8833F9E5510383752A4")
        res = self.scan(token)
        self.assertNotEqual(res.status_code, 404, res.text)
        self.assertTrue(res.json().get("valid"), res.json())

    def test_old_ticket_on_public_action360_event_is_found(self):
        token = self.add_ticket(event_id=self.public_event_id, token="JOD-TKT-5B9AA3395D1C9B12")
        res = self.scan(token)
        self.assertNotEqual(res.status_code, 404, res.text)
        body = res.json()
        self.assertNotEqual(body.get("detail"), "Ticket code not found for this event.")
        self.assertTrue(body.get("valid") or body.get("session_name") or body.get("error_code"), body)

    def test_url_qr_payload_finds_old_ticket(self):
        token = self.add_ticket(event_id=self.public_event_id, token="JOD-TKT-5B9AA3395D1C9B99")
        res = self.scan(f"https://jodevents.in/ticket-details.html?token={token}")
        self.assertNotEqual(res.status_code, 404, res.text)
        self.assertTrue(res.json().get("valid"), res.json())

    def test_lowercase_stored_token_is_found(self):
        self.add_ticket(event_id=self.public_event_id, token="jod-tkt-aa11bb22cc33dd44")
        res = self.scan("JOD-TKT-AA11BB22CC33DD44")
        self.assertNotEqual(res.status_code, 404, res.text)
        self.assertTrue(res.json().get("valid"), res.json())

    def test_booking_event_id_finds_ticket_when_ticket_event_differs(self):
        token = self.add_ticket(
            event_id=self.public_event_id,
            booking_event_id=self.host_event_id,
            token="JOD-TKT-BOOKINGEVENTID01",
        )
        res = self.scan(token)
        self.assertNotEqual(res.status_code, 404, res.text)
        self.assertTrue(res.json().get("valid"), res.json())

    def test_other_event_ticket_stays_not_found(self):
        other_id = uuid.uuid4()
        db = self.Session()
        db.add(Event(
            id=other_id, title="Some Other Fest", start_date=datetime.utcnow(),
            customer_id="CUST-OTHER", is_published=True,
        ))
        db.commit()
        db.close()
        self.add_ticket(event_id=other_id, token="JOD-TKT-WRONGEVENT0001")
        res = self.scan("JOD-TKT-WRONGEVENT0001")
        self.assertEqual(res.status_code, 404, res.text)

    @mock.patch.dict(os.environ, {"ADMIN_EMAIL": "owner@example.com"})
    def test_invited_admin_sandbox_cannot_check_in_a360_ticket(self):
        """Invited admins host a separate event website; A360 QRs stay on the main admin workspace."""
        db = self.Session()
        public = db.query(Event).filter(Event.id == self.public_event_id).first()
        public.title = "ACTION 360 - Rotary International District 3234 Conference"
        admin = User(
            customer_id="CUST-ADMIN1", email="admin@example.com", username="admin",
            full_name="Admin", hashed_password="x", is_admin=True,
        )
        db.add(admin)
        sandbox_id = uuid.uuid4()
        start = datetime.utcnow() + timedelta(days=1)
        db.add(EventManagement(
            event_id=sandbox_id,
            customer_id="CUST-ADMIN1",
            host_id="HST-ADMIN1",
            organizer_email="admin@example.com",
            event_title="Admin Sandbox Event",
            event_category="Workshop",
            venue="Office",
            event_status="published",
            published_at=datetime.utcnow(),
            event_start_date=start,
            event_end_date=start + timedelta(hours=2),
        ))
        db.commit()
        db.refresh(admin)
        db.expunge(admin)
        db.close()
        token = self.add_ticket(event_id=self.public_event_id, token="JOD-TKT-ADMINA360SCAN01")
        self.current = admin
        res = self.client.post("/api/host-events/registrations/checkin", json={
            "event_id": str(sandbox_id),
            "organizer_email": "admin@example.com",
            "qr_token": token,
            "scan_method": "qr",
        })
        self.assertEqual(res.status_code, 404, res.text)

    @mock.patch.dict(os.environ, {"ADMIN_EMAIL": "owner@example.com"})
    def test_invited_admin_checks_in_own_hosted_event_ticket(self):
        db = self.Session()
        admin = User(
            customer_id="CUST-ADMINOWN", email="admin-own@example.com", username="adminown",
            full_name="Invited Admin", hashed_password="x", is_admin=True,
        )
        db.add(admin)
        sandbox_id = uuid.uuid4()
        start = datetime.utcnow() + timedelta(days=1)
        db.add(EventManagement(
            event_id=sandbox_id,
            customer_id="CUST-ADMINOWN",
            host_id="HST-ADMINOWN",
            organizer_email="admin-own@example.com",
            event_title="Admin Two Gala",
            event_category="Gala",
            venue="Hall",
            event_status="published",
            published_at=datetime.utcnow(),
            event_start_date=start,
            event_end_date=start + timedelta(hours=2),
        ))
        db.add(Event(
            id=sandbox_id, title="Admin Two Gala", start_date=start,
            customer_id="CUST-ADMINOWN", is_published=True,
        ))
        db.commit()
        db.refresh(admin)
        db.expunge(admin)
        db.close()
        token = self.add_ticket(event_id=sandbox_id, token="JOD-TKT-INVITEDOWN00001", ticket_type="General")
        self.current = admin
        res = self.client.post("/api/host-events/registrations/checkin", json={
            "event_id": str(sandbox_id),
            "organizer_email": "admin-own@example.com",
            "qr_token": token,
            "scan_method": "qr",
        })
        self.assertNotEqual(res.status_code, 404, res.text)
        self.assertTrue(res.json().get("valid"), res.json())

    @mock.patch.dict(os.environ, {"ADMIN_EMAIL": "admin2@example.com"})
    def test_my_new_event_checks_in_every_a360_session_and_lists_attendees(self):
        """Main admin Event Day titled My New Event still checks Main / Youth / Pre QRs and lists them."""
        db = self.Session()
        public = db.query(Event).filter(Event.id == self.public_event_id).first()
        public.title = "ACTION 360 - Rotary International District 3234 Conference"
        admin = User(
            customer_id="CUST-ADMIN2", email="admin2@example.com", username="admin2",
            full_name="Admin Two", hashed_password="x", is_admin=True,
        )
        db.add(admin)
        sandbox_id = uuid.uuid4()
        start = datetime.utcnow() + timedelta(days=1)
        db.add(EventManagement(
            event_id=sandbox_id,
            customer_id="CUST-ADMIN2",
            host_id="HST-ADMIN2",
            organizer_email="admin2@example.com",
            event_title="My New Event",
            event_category="Conference",
            venue="ITC",
            event_status="published",
            published_at=datetime.utcnow(),
            event_start_date=start,
            event_end_date=start + timedelta(hours=8),
        ))
        db.commit()
        db.refresh(admin)
        db.expunge(admin)
        db.close()

        youth = self.add_session("Youth Conference", [], position=1, eligibility_mode="all_attendees", event_id=sandbox_id)
        pre = self.add_session("Pre-conference", [], position=2, eligibility_mode="all_attendees", event_id=sandbox_id)
        main = self.add_session("Main Conference", [], position=3, eligibility_mode="all_attendees", event_id=sandbox_id)
        tickets = {
            "Youth Conference": (youth, self.add_ticket(
                event_id=self.public_event_id, token="JOD-TKT-MYNEWYOUTH0001", ticket_type="Youth Conference",
            )),
            "Pre-conference": (pre, self.add_ticket(
                event_id=self.public_event_id, token="JOD-TKT-MYNEWPRE0000001", ticket_type="Pre-conference",
            )),
            "Main Conference": (main, self.add_ticket(
                event_id=self.public_event_id, token="JOD-TKT-MYNEWMAIN000001", ticket_type="Main Conference",
            )),
        }

        self.current = admin
        wrong = self.client.post("/api/host-events/registrations/checkin", json={
            "event_id": str(sandbox_id),
            "organizer_email": "admin2@example.com",
            "qr_token": tickets["Pre-conference"][1],
            "session_id": main,
            "scan_method": "qr",
        })
        self.assertFalse(wrong.json().get("valid"), wrong.json())
        self.assertEqual(wrong.json().get("error_code"), "SESSION_NOT_ELIGIBLE", wrong.json())

        names = []
        for session_name, (session_id, token) in tickets.items():
            res = self.client.post("/api/host-events/registrations/checkin", json={
                "event_id": str(sandbox_id),
                "organizer_email": "admin2@example.com",
                "qr_token": token,
                "session_id": session_id,
                "scan_method": "qr",
            })
            body = res.json()
            self.assertTrue(body.get("valid"), body)
            self.assertEqual(body.get("session_name"), session_name, body)
            names.append(session_name)

        att = self.client.get(
            f"/api/host-events/attendance?email=admin2@example.com&event_id={sandbox_id}"
        )
        self.assertEqual(att.status_code, 200, att.text)
        people = att.json().get("checked_in_attendees") or []
        listed = " ".join(
            f"{row.get('ticket_type') or ''} {row.get('session_name') or ''}"
            for row in people
        )
        for session_name in names:
            self.assertIn(session_name, listed)
        ticketed = [row for row in people if row.get("ticket_id")]
        self.assertGreaterEqual(len(ticketed), 3, att.json())
        self.assertGreaterEqual(att.json().get("checked_in") or 0, 3)

    def test_selected_youth_session_rejects_main_ticket(self):
        youth = self.add_session("Youth Conference", ["Youth Conference"], position=1)
        self.add_session("Main Conference", ["Main Conference"], position=2)
        token = self.add_ticket(
            event_id=self.public_event_id,
            token="JOD-TKT-MAININTOYOUTH01",
            ticket_type="Main Conference",
        )
        res = self.scan(token, session_id=youth)
        self.assertNotEqual(res.status_code, 404, res.text)
        body = res.json()
        self.assertFalse(body.get("valid"), body)
        self.assertEqual(body.get("error_code"), "SESSION_NOT_ELIGIBLE", body)
        self.assertEqual(body.get("session_name"), "Youth Conference", body)
        self.assertIn("not for this event", (body.get("message") or "").lower())
        self.assertIn("Main Conference", body.get("message") or "")
        self.assertEqual(body.get("ticket_type"), "Main Conference")

    def test_all_attendees_youth_still_rejects_main_ticket(self):
        youth = self.add_session("Youth Conference", [], position=1, eligibility_mode="all_attendees")
        self.add_session("Main Conference", [], position=2, eligibility_mode="all_attendees")
        token = self.add_ticket(
            event_id=self.public_event_id,
            token="JOD-TKT-MAINALLATTENDEE01",
            ticket_type="Main Conference",
        )
        res = self.scan(token, session_id=youth)
        body = res.json()
        self.assertFalse(body.get("valid"), body)
        self.assertEqual(body.get("error_code"), "SESSION_NOT_ELIGIBLE", body)
        self.assertIn("not for this event", (body.get("message") or "").lower())
        db = self.Session()
        self.assertEqual(db.query(EventSessionCheckin).count(), 0)
        db.close()

    def test_selected_youth_session_checks_in_youth_ticket(self):
        youth = self.add_session("Youth Conference", ["Youth Conference"], position=1)
        self.add_session("Main Conference", ["Main Conference"], position=2)
        token = self.add_ticket(
            event_id=self.public_event_id,
            token="JOD-TKT-YOUTHINTOYOUTH01",
            ticket_type="Youth Conference",
        )
        res = self.scan(token, session_id=youth)
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertTrue(body.get("valid"), body)
        self.assertEqual(body.get("session_name"), "Youth Conference", body)

    def test_checkin_saves_to_attendance_and_session_list(self):
        youth = self.add_session("Youth Conference", ["Youth Conference"], position=1)
        token = self.add_ticket(
            event_id=self.public_event_id,
            token="JOD-TKT-ATTENDLISTSAVE01",
            ticket_type="Youth Conference",
        )
        res = self.scan(token, session_id=youth)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertTrue(res.json().get("valid"), res.json())

        att = self.client.get(
            f"/api/host-events/attendance?email={HOST_EMAIL}&event_id={self.host_event_id}"
        )
        self.assertEqual(att.status_code, 200, att.text)
        people = att.json().get("checked_in_attendees") or []
        names = " ".join((row.get("attendee_name") or "") for row in people)
        self.assertTrue(people, att.json())
        self.assertIn("Old Attendee", names)

        db = self.Session()
        self.assertEqual(db.query(EventSessionCheckin).count(), 1)
        self.assertGreaterEqual(db.query(EventAttendanceCheckin).count(), 1)
        db.close()

    def test_unique_session_match_is_returned_on_scan(self):
        self.add_session("Youth Conference", ["Youth Conference", "Youth conference"], position=1)
        self.add_session("Main Conference", ["Main Conference", "Conference"], position=2)
        token = self.add_ticket(
            event_id=self.public_event_id,
            token="JOD-TKT-YOUTHSESSION01",
            ticket_type="Youth Conference",
        )
        with mock.patch.object(svc, "now_ist", return_value=datetime.combine(datetime.utcnow().date(), datetime.strptime("10:00", "%H:%M").time())):
            res = self.scan(token)
        self.assertNotEqual(res.status_code, 404, res.text)
        body = res.json()
        self.assertEqual(body.get("session_name"), "Youth Conference", body)
        self.assertIn("session_start_display", body)
        self.assertTrue(body.get("valid"), body)

    def test_ticket_type_still_checks_in_when_session_time_is_in_the_past(self):
        self.add_session("Main Conference", ["Main Conference"], start="09:00", end="10:00", position=1)
        token = self.add_ticket(
            event_id=self.public_event_id,
            token="JOD-TKT-MAINTIMECHANGE01",
            ticket_type="Main Conference",
        )
        res = self.scan(token)
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertTrue(body.get("valid"), body)
        self.assertEqual(body.get("session_name"), "Main Conference")


if __name__ == "__main__":
    unittest.main()
