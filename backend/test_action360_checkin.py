"""Action 360: separate tickets per session and volunteer check-in.

Youth Conference, Pre-conference, and Main Conference each get their own ticket
QR. Scanning a ticket into the wrong session is rejected; a duplicate scan of
the same session is rejected; one attendee with all three add-ons can check in
to all three sessions independently.

Uses a throwaway SQLite file. No production DB, email, or Razorpay calls.
"""
import os
import shutil
import tempfile
import unittest
import uuid
from datetime import datetime
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import Models  # noqa: F401
from Authentication.dependencies import get_current_user
from Models.base import Base, get_db
from Models.booking import Booking
from Models.event import Event
from Models.event_management import EventManagement
from Models.event_session import EventSession, EventSessionCheckin
from Models.event_volunteer import EventVolunteer
from Models.ticket import Ticket
from Models.user import User
from Services import event_sessions as svc

from APIs.admin_landing import (
    A360_SESSIONS,
    A360_TICKET_MAIN,
    A360_TICKET_PRE,
    A360_TICKET_YOUTH,
    DEFAULT_CONTENT,
    _a360_ticket_lines,
    _ensure_a360_sessions,
)


YOUTH_OPEN = datetime(2027, 3, 6, 9, 30)
PRE_OPEN = datetime(2027, 3, 6, 18, 30)
MAIN_OPEN = datetime(2027, 3, 7, 9, 0)
TOO_EARLY = datetime(2027, 3, 6, 6, 0)


class Action360CheckinTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        url = "sqlite:///" + os.path.join(self.tmp, "a360.db").replace("\\", "/")
        self.engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 30})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autocommit=False, autoflush=False)

        from APIs.event_sessions import router as sessions_router
        from APIs.tickets import router as tickets_router
        from APIs.volunteers import router as volunteers_router

        app = FastAPI()
        app.include_router(sessions_router, prefix="/api/events")
        app.include_router(tickets_router, prefix="/api/tickets")
        app.include_router(volunteers_router, prefix="/api/volunteers")

        def _db():
            db = self.Session()
            try:
                yield db
            finally:
                db.close()

        self.current = {"user": None}
        app.dependency_overrides[get_db] = _db
        app.dependency_overrides[get_current_user] = lambda: self.current["user"]
        self.client = TestClient(app)

        db = self.Session()
        self.host = self._user(db, "CUST-A360H1", "host@example.com", "A360 Host")
        self.volunteer_user = self._user(db, "CUST-A360V1", "vol@example.com", "Gate Volunteer")
        self.event_id = uuid.uuid4()
        host_event = EventManagement(
            event_id=self.event_id,
            event_title="Action 360 Conference",
            organizer_email="host@example.com",
            customer_id="CUST-A360H1",
            host_id="HST-A36001",
            event_status="published",
            venue="ITC Grand Chola",
            address="Guindy, Chennai",
            tickets_json=[
                {"name": A360_TICKET_MAIN},
                {"name": A360_TICKET_YOUTH},
                {"name": A360_TICKET_PRE},
            ],
        )
        db.add(host_event)
        db.add(Event(
            id=self.event_id,
            title="Action 360 Conference",
            start_date=datetime(2027, 3, 6, 9, 0),
            customer_id="CUST-A360H1",
        ))
        db.commit()
        _ensure_a360_sessions(db, host_event)
        db.add(EventVolunteer(
            event_id=self.event_id,
            customer_id=self.volunteer_user.customer_id,
            invited_email="vol@example.com",
            volunteer_name="Gate Volunteer",
            status="ACTIVE",
        ))
        db.commit()
        db.close()
        self.as_user(self.host)
        self.sessions = self._sessions()

    def tearDown(self):
        self.client.close()
        self.engine.dispose()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _user(self, db, cid, email, name):
        user = User(customer_id=cid, email=email, username=email.split("@")[0], full_name=name, hashed_password="x")
        db.add(user)
        db.commit()
        db.refresh(user)
        db.expunge(user)
        return user

    def as_user(self, user):
        self.current["user"] = user

    def _sessions(self):
        db = self.Session()
        rows = (
            db.query(EventSession)
            .filter(EventSession.event_id == self.event_id, EventSession.deleted_at.is_(None))
            .order_by(EventSession.position.asc())
            .all()
        )
        out = {row.session_name: str(row.session_id) for row in rows}
        db.close()
        return out

    def issue_ticket(self, ticket_type, attendee_name="Priya Shah"):
        db = self.Session()
        booking = Booking(
            customer_id="CUST-ATT360",
            event_id=self.event_id,
            ticket_type=ticket_type,
            quantity=1,
            total_price=0,
            status="CONFIRMED",
            receiver_name=attendee_name,
            receiver_email="priya@example.com",
        )
        db.add(booking)
        db.flush()
        token = f"JOD-A360-{uuid.uuid4().hex.upper()}"
        db.add(Ticket(
            booking_id=booking.booking_id,
            event_id=self.event_id,
            customer_id="CUST-ATT360",
            ticket_type=ticket_type,
            qr_token=token,
            ticket_status="VALID",
        ))
        db.commit()
        db.close()
        return token

    def checkin(self, session_name, token, at, as_volunteer=False):
        session_id = self.sessions[session_name]
        if as_volunteer:
            self.as_user(self.volunteer_user)
            with mock.patch.object(svc, "now_ist", return_value=at):
                body = self.client.post("/api/volunteers/verify-ticket", json={
                    "event_id": str(self.event_id),
                    "session_id": session_id,
                    "qr_token": token,
                    "method": "QR",
                }).json()
            self.as_user(self.host)
            return body
        with mock.patch.object(svc, "now_ist", return_value=at):
            return self.client.post(
                f"/api/events/{self.event_id}/sessions/{session_id}/check-in",
                json={"qr_token": token},
            ).json()

    def test_checkout_issues_three_separate_session_tickets(self):
        lines = _a360_ticket_lines(
            DEFAULT_CONTENT,
            qty=1,
            youth=True,
            pre=True,
            primary_name="Priya Shah",
            club="Rotary Club of Chennai",
        )
        types = [row["ticket_type"] for row in lines]
        self.assertEqual(types, [A360_TICKET_MAIN, A360_TICKET_YOUTH, A360_TICKET_PRE])
        self.assertEqual(len(set(types)), 3)
        self.assertTrue(all(row["quantity"] == 1 for row in lines))
        self.assertTrue(all(row["attendee_name"] == "Priya Shah" for row in lines))

    def test_extra_attendee_only_gets_selected_session_tickets(self):
        lines = _a360_ticket_lines(
            DEFAULT_CONTENT,
            qty=2,
            youth=True,
            pre=False,
            primary_name="Priya Shah",
            extras=[{"name": "Arun Mehta", "youth": False, "pre": True}],
        )
        by_name = {}
        for row in lines:
            by_name.setdefault(row["attendee_name"], []).append(row["ticket_type"])
        self.assertEqual(by_name["Priya Shah"], [A360_TICKET_MAIN, A360_TICKET_YOUTH])
        self.assertEqual(by_name["Arun Mehta"], [A360_TICKET_MAIN, A360_TICKET_PRE])

    def test_ensure_sessions_creates_youth_pre_and_main(self):
        self.assertEqual(
            list(self.sessions),
            ["Youth Conference", "Pre-conference", "Main Conference"],
        )
        listed = self.client.get(f"/api/events/{self.event_id}/sessions").json()["sessions"]
        self.assertEqual([row["session_name"] for row in listed], list(self.sessions))
        self.assertTrue(all(row["eligibility_mode"] == "ticket_types" for row in listed))
        self.assertTrue(all(row["status"] == "active" for row in listed))

    def test_each_ticket_checks_in_only_to_its_own_session(self):
        youth = self.issue_ticket(A360_TICKET_YOUTH)
        pre = self.issue_ticket(A360_TICKET_PRE)
        main = self.issue_ticket(A360_TICKET_MAIN)

        self.assertTrue(self.checkin("Youth Conference", youth, YOUTH_OPEN)["success"])
        self.assertTrue(self.checkin("Pre-conference", pre, PRE_OPEN)["success"])
        self.assertTrue(self.checkin("Main Conference", main, MAIN_OPEN)["success"])

        self.assertEqual(self.checkin("Main Conference", youth, MAIN_OPEN)["error_code"], "SESSION_NOT_ELIGIBLE")
        self.assertEqual(self.checkin("Youth Conference", pre, YOUTH_OPEN)["error_code"], "SESSION_NOT_ELIGIBLE")
        self.assertEqual(self.checkin("Pre-conference", main, PRE_OPEN)["error_code"], "SESSION_NOT_ELIGIBLE")
        self.assertEqual(self.checkin("Main Conference", pre, MAIN_OPEN)["error_code"], "SESSION_NOT_ELIGIBLE")

    def test_hyphen_and_spacing_aliases_still_match(self):
        youth = self.issue_ticket("Youth conference")
        pre = self.issue_ticket("Pre conference")
        main = self.issue_ticket("Main conference")
        self.assertTrue(self.checkin("Youth Conference", youth, YOUTH_OPEN)["success"])
        self.assertTrue(self.checkin("Pre-conference", pre, PRE_OPEN)["success"])
        self.assertTrue(self.checkin("Main Conference", main, MAIN_OPEN)["success"])

    def test_duplicate_scan_is_rejected_per_session(self):
        token = self.issue_ticket(A360_TICKET_YOUTH)
        first = self.checkin("Youth Conference", token, YOUTH_OPEN)
        self.assertTrue(first["success"], first)
        dup = self.checkin("Youth Conference", token, YOUTH_OPEN)
        self.assertFalse(dup["success"])
        self.assertEqual(dup["error_code"], "ALREADY_CHECKED_IN")

    def test_one_attendee_with_three_tickets_checks_into_all_sessions(self):
        youth = self.issue_ticket(A360_TICKET_YOUTH, "Priya Shah")
        pre = self.issue_ticket(A360_TICKET_PRE, "Priya Shah")
        main = self.issue_ticket(A360_TICKET_MAIN, "Priya Shah")
        self.assertTrue(self.checkin("Youth Conference", youth, YOUTH_OPEN, as_volunteer=True)["success"])
        self.assertTrue(self.checkin("Pre-conference", pre, PRE_OPEN, as_volunteer=True)["success"])
        self.assertTrue(self.checkin("Main Conference", main, MAIN_OPEN, as_volunteer=True)["success"])

        db = self.Session()
        self.assertEqual(db.query(EventSessionCheckin).count(), 3)
        used = db.query(Ticket).filter(Ticket.ticket_status == "USED").count()
        db.close()
        self.assertEqual(used, 3)

        overview = self.client.get(f"/api/events/{self.event_id}/sessions").json()
        by_name = {row["session_name"]: row for row in overview["sessions"]}
        self.assertEqual(by_name["Youth Conference"]["checked_in_count"], 1)
        self.assertEqual(by_name["Pre-conference"]["checked_in_count"], 1)
        self.assertEqual(by_name["Main Conference"]["checked_in_count"], 1)
        self.assertEqual(overview["unique_checked_in"], 3)
        self.assertEqual(overview["total_session_checkins"], 3)

    def test_volunteer_selected_youth_rejects_main_ticket(self):
        token = self.issue_ticket(A360_TICKET_MAIN)
        body = self.checkin("Youth Conference", token, YOUTH_OPEN, as_volunteer=True)
        self.assertFalse(body.get("success"), body)
        self.assertEqual(body.get("error_code"), "SESSION_NOT_ELIGIBLE")
        self.assertEqual(body.get("session_name"), "Youth Conference")

    def test_volunteer_auto_picks_the_matching_session_ticket(self):
        token = self.issue_ticket(A360_TICKET_MAIN)
        self.as_user(self.volunteer_user)
        with mock.patch.object(svc, "now_ist", return_value=MAIN_OPEN):
            body = self.client.post("/api/volunteers/verify-ticket", json={
                "event_id": str(self.event_id),
                "qr_token": token,
                "method": "QR",
            }).json()
        self.assertTrue(body.get("success"), body)
        self.assertEqual(body.get("session_name"), "Main Conference")

    def test_checkin_window_does_not_expire_ticket(self):
        token = self.issue_ticket(A360_TICKET_YOUTH)
        early = self.checkin("Youth Conference", token, TOO_EARLY)
        self.assertTrue(early.get("success"), early)
        self.assertEqual(early.get("session_name"), "Youth Conference")

    def test_ticket_type_key_treats_hyphen_as_space(self):
        self.assertEqual(svc._ticket_type_key("Pre-conference"), svc._ticket_type_key("Pre conference"))
        self.assertEqual(svc._ticket_type_key("Youth Conference"), svc._ticket_type_key("youth  conference"))
        self.assertNotEqual(svc._ticket_type_key(A360_TICKET_YOUTH), svc._ticket_type_key(A360_TICKET_MAIN))
        self.assertNotEqual(svc._ticket_type_key(A360_TICKET_PRE), svc._ticket_type_key(A360_TICKET_MAIN))

    def test_session_specs_cover_issued_ticket_names(self):
        issued = {svc._ticket_type_key(name) for name in (A360_TICKET_YOUTH, A360_TICKET_PRE, A360_TICKET_MAIN)}
        covered = set()
        for spec in A360_SESSIONS:
            allowed = {svc._ticket_type_key(item) for item in spec["eligible_ticket_types"]}
            covered |= allowed
        self.assertTrue(issued <= covered)


if __name__ == "__main__":
    unittest.main()
