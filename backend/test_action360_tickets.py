"""Action 360 issued tickets use canvas fields and separate youth/pre lines."""
import unittest

from Services.ticket_pdf import _answer_for_form_field, build_mticket_pdf_bytes
from Utils.action360_registration import (
    club_display_value,
    enrich_ticket_answers,
    field_answers,
    is_action360_title,
)


class Action360TicketFields(unittest.TestCase):
    def test_title_matches_without_spaces(self):
        self.assertTrue(is_action360_title("ACTION360"))
        self.assertTrue(is_action360_title("Action 360 Conference"))
        self.assertFalse(is_action360_title("Rotary Institute"))
        self.assertFalse(is_action360_title("RI District 3234 Pongal Vizha"))
        self.assertFalse(is_action360_title("Mannum Manamum Soil and Soul"))

    def test_pongal_event_is_not_treated_as_action360(self):
        from types import SimpleNamespace
        from Services.ticket_pdf import _this_event_is_action360

        official = SimpleNamespace(event_id="a360-host", linked_event_id="a360-public")
        self.assertFalse(_this_event_is_action360(
            "pongal-host",
            public_title="RI District 3234 Pongal Vizha",
            host_title="Mannum Manamum Soil and Soul",
            official_host=official,
        ))
        self.assertFalse(_this_event_is_action360(
            "a360-public",
            public_title="RI District 3234 Pongal Vizha",
            host_title="Pongal Vizha",
            official_host=official,
        ))
        self.assertTrue(_this_event_is_action360(
            "a360-host",
            public_title="ACTION 360 Conference",
            host_title="ACTION 360 Conference",
            official_host=official,
        ))
        self.assertFalse(_this_event_is_action360(
            "pongal-public",
            public_title="RI District 3234 Pongal Vizha",
            host_title="ACTION 360 Conference",
            official_host=official,
        ))

    def test_pongal_rejects_action360_club_canvas(self):
        from Services.ticket_pdf import _layout_usable_for_event

        pongal = {
            "canvas_mode": "custom",
            "layout_version": 11,
            "canvas_elements": [
                {"type": "qr"},
                {"type": "text", "form_question_id": "q_name", "form_label": "Member Full Name"},
            ],
        }
        leaked = {
            "canvas_mode": "custom",
            "layout_version": 11,
            "canvas_elements": [
                {"type": "name"},
                {"type": "text", "form_question_id": "a360_club", "form_label": "Club"},
            ],
        }
        branded = {
            "canvas_mode": "custom",
            "layout_version": 11,
            "background_image": "/media/ACTION360-poster.png",
            "canvas_elements": [
                {"type": "qr"},
                {"type": "text", "text": "ACTION 360"},
            ],
        }
        self.assertTrue(_layout_usable_for_event(pongal, is_action360=False))
        self.assertFalse(_layout_usable_for_event(leaked, is_action360=False))
        self.assertFalse(_layout_usable_for_event(branded, is_action360=False))
        self.assertTrue(_layout_usable_for_event(leaked, is_action360=True))

    def test_own_event_ids_do_not_include_foreign_host(self):
        from types import SimpleNamespace
        from Services.ticket_pdf import _own_event_id_set

        host = SimpleNamespace(event_id="pongal-host", linked_event_id="pongal-public")
        public = SimpleNamespace(id="pongal-public")
        ids = _own_event_id_set("pongal-public", host, public)
        self.assertEqual(ids, {"pongalhost", "pongalpublic"})
        self.assertNotIn("a360host", ids)

    def test_field_answers_alias_club_and_ticket_type(self):
        answers = field_answers(
            name="Priya Shah",
            club="Rotary Club of Panaji",
            ticket_type="Youth conference",
            source="web",
        )
        self.assertEqual(answers["_source"], "web")
        self.assertEqual(answers["Source"], "web")
        self.assertEqual(answers["a360_club"], "Rotary Club of Panaji")
        self.assertEqual(answers["Club Name"], "Rotary Club of Panaji")
        self.assertEqual(answers["Name"], "Priya Shah")
        self.assertEqual(answers["_ticket_type"], "Youth conference")

    def test_ann_and_guest_print_category_when_club_is_empty(self):
        self.assertEqual(club_display_value("", "ANN"), "ANN")
        self.assertEqual(club_display_value("", "Guest"), "Guest")
        self.assertEqual(club_display_value("Rotary Club of Margao", "ANN"), "Rotary Club of Margao")
        self.assertEqual(club_display_value("", "Rotarian"), "")
        self.assertEqual(club_display_value("", "Annette"), "")

        ann = field_answers(name="Asha Rao", position="ANN")
        self.assertEqual(ann["a360_club"], "ANN")
        self.assertEqual(ann["Club Name"], "ANN")
        self.assertNotIn("Rotary Club of Panaji", ann.values())

        guest = field_answers(name="Ravi Kumar", position="Guest")
        self.assertEqual(guest["a360_club"], "Guest")
        self.assertEqual(guest["Club"], "Guest")

        rotarian = field_answers(name="Priya Shah", position="Rotarian")
        self.assertNotIn("a360_club", rotarian)

        reprinted = enrich_ticket_answers({"a360_position": "ANN", "Position": "ANN"}, name="Asha Rao")
        self.assertEqual(reprinted["a360_club"], "ANN")

    def test_enrich_does_not_overwrite_real_answers(self):
        merged = enrich_ticket_answers(
            {"Club": "Rotary Club of Panaji"},
            name="Priya Shah",
            club="Other Club",
            ticket_type="Conference",
        )
        self.assertEqual(merged["Club"], "Rotary Club of Panaji")
        self.assertEqual(merged["Name"], "Priya Shah")
        self.assertEqual(merged["_ticket_type"], "Conference")

    def test_youth_and_pre_are_separate_lines_with_attendee_data(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _a360_ticket_lines

        lines = _a360_ticket_lines(
            DEFAULT_CONTENT,
            qty=2,
            youth=True,
            pre=True,
            primary_name="Priya Shah",
            club="Rotary Club of Panaji",
            extras=[{"name": "Arun Mehta", "club": "Rotary Club of Margao", "youth": True, "pre": False}],
        )
        types = [row["ticket_type"] for row in lines]
        self.assertEqual(len(lines), 5)
        self.assertIn("Main Conference", types)
        self.assertIn("Youth Conference", types)
        self.assertIn("Pre-conference", types)
        self.assertTrue(any("youth" in t.lower() for t in types))
        self.assertTrue(any("pre" in t.lower() for t in types))
        priya = [row for row in lines if row["attendee_name"] == "Priya Shah"]
        arun = [row for row in lines if row["attendee_name"] == "Arun Mehta"]
        self.assertEqual(len(priya), 3)
        self.assertEqual(len(arun), 2)
        self.assertTrue(all(row["club"] == "Rotary Club of Panaji" for row in priya))
        self.assertTrue(all(row["club"] == "Rotary Club of Margao" for row in arun))

    def test_extra_attendee_keeps_contact_and_category(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _a360_ticket_lines

        lines = _a360_ticket_lines(
            DEFAULT_CONTENT,
            qty=2,
            youth=False,
            pre=False,
            primary_name="Priya Shah",
            club="Rotary Club of Panaji",
            position="Rotarian",
            email="priya@example.com",
            phone="9876543210",
            gstin="27AAAAA0000A1Z5",
            company="Shah & Co",
            extras=[
                {
                    "name": "Arun Mehta",
                    "club": "",
                    "position": "Guest",
                    "food": "Vegetarian",
                    "email": "arun@example.com",
                    "phone": "9123456789",
                    "youth": False,
                    "pre": False,
                }
            ],
        )
        priya = [row for row in lines if row["attendee_name"] == "Priya Shah"][0]
        arun = [row for row in lines if row["attendee_name"] == "Arun Mehta"][0]
        self.assertEqual(priya["position"], "Rotarian")
        self.assertEqual(priya["gstin"], "27AAAAA0000A1Z5")
        self.assertEqual(priya["company"], "Shah & Co")
        self.assertEqual(arun["email"], "arun@example.com")
        self.assertEqual(arun["phone"], "9123456789")
        self.assertEqual(arun["position"], "Guest")
        self.assertEqual(arun["club"], "Guest")
        self.assertFalse(arun.get("gstin"))

    def test_published_prices_are_conference_rates(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _sanitize_content

        reg = DEFAULT_CONTENT["registration"]
        self.assertEqual(reg["conference_price"], 4999)
        self.assertEqual(reg["youth_price"], 1999)
        self.assertEqual(reg["pre_price"], 1499)
        cleaned = _sanitize_content({
            "registration": {"conference_price": 1, "youth_price": 3, "pre_price": 2},
        })
        self.assertEqual(cleaned["registration"]["conference_price"], 4999)
        self.assertEqual(cleaned["registration"]["youth_price"], 1999)
        self.assertEqual(cleaned["registration"]["pre_price"], 1499)
        self.assertEqual(len(cleaned["registration"]["points"]), 3)
        self.assertIn("Youth conference", cleaned["registration"]["points"][1])
        self.assertIn("Pre-conference", cleaned["registration"]["points"][2])
        old_fee = _sanitize_content(
            {
                "about": {
                    "slides": [
                        {
                            "title": "Action 360 Conference",
                            "meta": "Rotary District 3234",
                            "desc": "Welcome\n\nRegistration Fee: ₹4,999",
                        }
                    ]
                }
            }
        )
        self.assertIn("₹4,237 + GST 18% (₹762)", old_fee["about"]["slides"][0]["desc"])
        self.assertIn("Total: ₹4,999", old_fee["about"]["slides"][0]["desc"])

    def test_about_redesign_replaces_legacy_slides(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _is_legacy_about, _sanitize_content

        self.assertTrue(_is_legacy_about([{"title": "Action 360 Conference", "meta": "6 & 7 March 2027"}]))
        self.assertFalse(_is_legacy_about(DEFAULT_CONTENT["about"]["slides"]))
        cleaned = _sanitize_content({"about": {"slides": [{"title": "Action 360 Conference", "meta": "6 & 7 March 2027", "desc": "A two-day Rotary District Conference."}]}})
        titles = [row["title"] for row in cleaned["about"]["slides"]]
        self.assertEqual(titles[0], "Action 360 Conference")
        self.assertEqual(titles[1], "Conference Venue")
        self.assertEqual(titles[2], "Morning Session")
        self.assertEqual(titles[3], "Afternoon & Evening Sessions")
        self.assertIn("4,999", cleaned["about"]["slides"][0]["desc"])
        self.assertIn("GST 18%", cleaned["about"]["slides"][0]["desc"])
        self.assertIn("4,237", cleaned["about"]["slides"][0]["desc"])
        self.assertEqual(cleaned["hero"]["banner_mode"], "image")
        self.assertIn("hero/banner.jpg", cleaned["hero"]["banner_url"])

    def test_venue_rewrites_itc_hotel_to_grand_chola(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _sanitize_content

        self.assertIn("Grand Chola", DEFAULT_CONTENT["venue"]["slides"][0]["title"])
        self.assertEqual(
            DEFAULT_CONTENT["venue"]["maps_url"],
            "https://maps.app.goo.gl/3VsAEMbGWnXndu5C8",
        )
        cleaned = _sanitize_content(
            {
                "venue": {
                    "slides": [
                        {
                            "title": "ITC Hotel",
                            "lead": "Action 360 Conference is hosted at ITC Hotel — a landmark setting.",
                            "alt": "ITC Hotel exterior at dusk",
                            "src": "images/venue/venue-1.png",
                        }
                    ]
                }
            }
        )
        first = cleaned["venue"]["slides"][0]
        self.assertEqual(first["title"], "ITC Grand Chola")
        self.assertIn("Grand Chola", first["lead"])
        self.assertNotIn("Luxury Collection", first["title"])
        self.assertEqual(cleaned["venue"]["maps_url"], "https://maps.app.goo.gl/3VsAEMbGWnXndu5C8")
        self.assertEqual(cleaned["registration"]["ticket_title"], "Action 360 Rotary International District 3234")
        self.assertEqual(cleaned["registration"]["date_line"], "7th · March · 2027")
        self.assertEqual(cleaned["footer"]["title"], "Rotary Office Address")
        self.assertIn("Thousand Lights", cleaned["footer"]["copy"])
        self.assertIn("Sire Mansion", cleaned["footer"]["copy"])
        self.assertEqual(
            cleaned["registration"]["points"],
            [
                "Main Conference — 7th March 2027",
                "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
                "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)",
            ],
        )
        self.assertEqual(
            cleaned["registration"]["youth_label"],
            "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
        )
        self.assertEqual(
            cleaned["registration"]["pre_label"],
            "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)",
        )

    def test_checkin_sessions_match_action_360_schedule(self):
        from APIs.admin_landing import A360_SESSIONS

        names = [row["session_name"] for row in A360_SESSIONS]
        self.assertEqual(names, ["Youth Conference", "Pre-conference", "Main Conference"])
        by_name = {row["session_name"]: row for row in A360_SESSIONS}
        self.assertEqual(str(by_name["Youth Conference"]["session_date"]), "2027-03-06")
        self.assertEqual(by_name["Youth Conference"]["start_time"], "09:00")
        self.assertEqual(by_name["Youth Conference"]["end_time"], "17:00")
        self.assertEqual(by_name["Pre-conference"]["start_time"], "18:00")
        self.assertEqual(by_name["Pre-conference"]["end_time"], "22:30")
        self.assertEqual(str(by_name["Main Conference"]["session_date"]), "2027-03-07")
        self.assertEqual(by_name["Main Conference"]["start_time"], "08:30")
        self.assertEqual(by_name["Main Conference"]["end_time"], "20:30")

    def test_record_source_tags_a360_group_and_name(self):
        from APIs.admin import _record_source

        self.assertEqual(_record_source({"_source": "web"}), "web")
        self.assertEqual(_record_source({}, {"group_id": "a360_pay_abc_0"}), "web")
        self.assertEqual(_record_source({"a360_name": "Priya Shah"}), "web")
        self.assertEqual(_record_source({"Name": "Host form guest"}), "")

    def test_payment_family_key_groups_razorpay_indexes(self):
        from APIs.bookings import _payment_family_key

        self.assertEqual(_payment_family_key("pay_ABC"), "pay_ABC")
        self.assertEqual(_payment_family_key("pay_ABC-1"), "pay_ABC")
        self.assertEqual(_payment_family_key("pay_ABC-12"), "pay_ABC")

    def test_canvas_club_field_uses_registration_answer(self):
        el = {
            "type": "text",
            "id": "form_a360_club",
            "form_question_id": "a360_club",
            "form_label": "Club",
            "text": "Rotary Club of Panaji",
        }
        answers = field_answers(name="Priya Shah", club="Rotary Club of Margao")
        self.assertEqual(_answer_for_form_field(answers, el), "Rotary Club of Margao")

    def test_canvas_club_field_uses_category_when_club_missing(self):
        el = {
            "type": "text",
            "id": "form_a360_club",
            "form_question_id": "a360_club",
            "form_label": "Club",
            "text": "Rotary Club of Panaji",
        }
        guest = field_answers(name="Ravi Kumar", position="Guest")
        self.assertEqual(_answer_for_form_field(guest, el), "Guest")
        ann = field_answers(name="Asha Rao", position="ANN")
        self.assertEqual(_answer_for_form_field(ann, el), "ANN")
        old_ann = {"a360_position": "ANN", "Position": "ANN", "Name": "Asha Rao"}
        self.assertEqual(_answer_for_form_field(old_ann, el), "ANN")

    def test_custom_canvas_prints_name_and_type_even_if_flags_off(self):
        layout = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "frame": "edited",
            "show_jod_logo": False,
            "show_qr": False,
            "show_attendee_name": False,
            "show_ticket_type": False,
            "canvas_elements": [
                {"id": "ticket_type", "type": "ticket_type", "x": 8, "y": 72, "w": 40, "h": 6},
                {"id": "name", "type": "name", "x": 8, "y": 80, "w": 40, "h": 6},
                {
                    "id": "form_a360_club",
                    "type": "text",
                    "x": 8,
                    "y": 88,
                    "w": 40,
                    "h": 6,
                    "form_question_id": "a360_club",
                    "form_label": "Club",
                    "text": "Sample",
                    "showLabel": False,
                },
            ],
        }
        pdf = build_mticket_pdf_bytes(
            booking_id="a360-1",
            event_name="Action 360",
            ticket_layout=layout,
            include_qr=False,
            attendee_name="Priya Shah",
            ticket_type="Youth conference",
            form_answers=field_answers(name="Priya Shah", club="Rotary Club of Panaji"),
        )
        text = pdf.decode("latin-1")
        self.assertIn("(Priya Shah)", text)
        self.assertIn("(Youth conference)", text)
        self.assertIn("(Rotary Club of Panaji)", text)
        self.assertNotIn("(Sample)", text)

    def test_custom_canvas_prints_ann_and_guest_not_sample_club(self):
        layout = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "frame": "edited",
            "show_jod_logo": False,
            "show_qr": False,
            "show_attendee_name": False,
            "show_ticket_type": False,
            "canvas_elements": [
                {
                    "id": "form_a360_club",
                    "type": "text",
                    "x": 8,
                    "y": 88,
                    "w": 40,
                    "h": 6,
                    "form_question_id": "a360_club",
                    "form_label": "Club",
                    "text": "Rotary Club of Panaji",
                    "showLabel": False,
                },
            ],
        }
        guest_pdf = build_mticket_pdf_bytes(
            booking_id="a360-guest",
            event_name="Action 360",
            ticket_layout=layout,
            include_qr=False,
            attendee_name="Ravi Kumar",
            ticket_type="Main Conference",
            form_answers=field_answers(name="Ravi Kumar", position="Guest"),
        ).decode("latin-1")
        self.assertIn("(Guest)", guest_pdf)
        self.assertNotIn("(Rotary Club of Panaji)", guest_pdf)
        self.assertNotIn("(Sample)", guest_pdf)

        ann_pdf = build_mticket_pdf_bytes(
            booking_id="a360-ann",
            event_name="Action 360",
            ticket_layout=layout,
            include_qr=False,
            attendee_name="Asha Rao",
            ticket_type="Main Conference",
            form_answers=field_answers(name="Asha Rao", position="ANN"),
        ).decode("latin-1")
        self.assertIn("(ANN)", ann_pdf)
        self.assertNotIn("(Rotary Club of Panaji)", ann_pdf)

    def test_website_ignores_canvas_saved_on_other_host_row(self):
        from datetime import datetime
        from Services.ticket_pdf import _choose_a360_canvas

        old = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "background_image": "/api/media/old",
            "canvas_elements": [
                {"id": "qr", "type": "qr", "x": 33.0, "y": 75.8, "w": 34.0, "h": 13.7},
                {"id": "jod_logo", "type": "jod_logo", "x": 35.0, "y": 88.0, "w": 30.0, "h": 8.0},
                {
                    "id": "form_q_1",
                    "type": "text",
                    "form_question_id": "q_1795068039918",
                    "form_label": "Member Full Name",
                    "x": 29,
                    "y": 65,
                    "w": 38,
                    "h": 5,
                },
                {
                    "id": "form_q_2",
                    "type": "text",
                    "form_question_id": "q_1795068029041",
                    "form_label": "Club Name (Club ID)",
                    "x": 33,
                    "y": 70,
                    "w": 31,
                    "h": 5,
                },
            ],
        }
        new = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "background_image": "/api/media/new",
            "canvas_elements": [
                {"id": "qr", "type": "qr", "x": 57.0, "y": 70.5, "w": 30.7, "h": 17.4},
                {"id": "jod_logo", "type": "jod_logo", "x": 35.0, "y": 88.0, "w": 30.0, "h": 8.0},
                {"id": "name", "type": "name", "x": 13.5, "y": 76.7, "w": 34.1, "h": 5.0},
                {"id": "ticket_type", "type": "ticket_type", "x": 0.6, "y": 70.5, "w": 60.0, "h": 5.0},
                {
                    "id": "form_a360_club",
                    "type": "text",
                    "form_question_id": "a360_club",
                    "form_label": "Club",
                    "x": 13.5,
                    "y": 83.0,
                    "w": 34.1,
                    "h": 5.0,
                },
            ],
        }
        picked = _choose_a360_canvas(
            [
                {
                    "title": "ACTION 360 - Rotary International District 3234 Conference",
                    "published": old,
                    "draft": old,
                    "updated_at": datetime(2026, 12, 3, 12, 17, 11),
                    "organizer_email": "owner@example.com",
                    "host_event_id": "a360-host",
                },
                {
                    "title": "My New Event",
                    "published": new,
                    "draft": new,
                    "updated_at": datetime(2026, 12, 5, 13, 3, 45),
                    "organizer_email": "owner@example.com",
                    "host_event_id": "new-event",
                },
            ],
            owner_email="owner@example.com",
            official_host_id="a360-host",
        )
        self.assertIsNotNone(picked)
        self.assertEqual(picked["background_image"], "/api/media/old")
        self.assertEqual(picked.get("_a360_host_event_id"), "a360-host")

    def test_official_row_uses_new_draft_over_old_published(self):
        from datetime import datetime
        from Services.ticket_pdf import _choose_a360_canvas

        old = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "background_image": "/api/media/old",
            "canvas_elements": [
                {"id": "qr", "type": "qr", "x": 33.0, "y": 75.8, "w": 34.0, "h": 13.7},
                {"id": "jod_logo", "type": "jod_logo"},
            ],
        }
        new = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "background_image": "/api/media/new",
            "canvas_elements": [
                {"id": "qr", "type": "qr", "x": 57.0, "y": 70.5, "w": 30.7, "h": 17.4},
                {"id": "name", "type": "name"},
                {"id": "ticket_type", "type": "ticket_type"},
                {"id": "form_a360_club", "type": "text", "form_question_id": "a360_club"},
            ],
        }
        picked = _choose_a360_canvas(
            [
                {
                    "title": "ACTION 360 Conference",
                    "published": old,
                    "draft": new,
                    "updated_at": datetime(2026, 12, 8, 14, 0, 0),
                    "organizer_email": "owner@example.com",
                    "host_event_id": "a360-host",
                }
            ],
            owner_email="owner@example.com",
            official_host_id="a360-host",
        )
        self.assertEqual(picked["background_image"], "/api/media/new")
        self.assertIn("ticket_type", [el.get("type") for el in picked["canvas_elements"]])

    def test_other_host_pongal_canvas_is_not_used_for_action360(self):
        from datetime import datetime
        from Services.ticket_pdf import _choose_a360_canvas

        a360 = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "background_image": "/api/media/a360",
            "canvas_elements": [
                {"id": "qr", "type": "qr", "x": 57.0, "y": 70.5, "w": 30.7, "h": 17.4},
                {"id": "name", "type": "name", "x": 13.5, "y": 76.7, "w": 34.1, "h": 5.0},
                {"id": "ticket_type", "type": "ticket_type", "x": 0.6, "y": 70.5, "w": 60.0, "h": 5.0},
                {
                    "id": "form_a360_club",
                    "type": "text",
                    "form_question_id": "a360_club",
                    "form_label": "Club",
                },
            ],
        }
        pongal = {
            "canvas_mode": "custom",
            "orientation": "portrait",
            "layout_version": 11,
            "background_image": "/api/media/pongal",
            "canvas_elements": [
                {"id": "qr", "type": "qr", "x": 33.0, "y": 75.8, "w": 34.0, "h": 13.7},
                {
                    "id": "form_q_1",
                    "type": "text",
                    "form_question_id": "a360_club",
                    "form_label": "Club Name (Club ID)",
                },
                {
                    "id": "form_q_2",
                    "type": "text",
                    "form_question_id": "q_name",
                    "form_label": "Member Full Name",
                },
            ],
        }
        picked = _choose_a360_canvas(
            [
                {
                    "title": "ACTION 360 - Rotary International District 3234 Conference",
                    "published": a360,
                    "draft": a360,
                    "updated_at": datetime(2026, 12, 3, 12, 17, 11),
                    "organizer_email": "owner@example.com",
                    "host_event_id": "a360-host",
                },
                {
                    "title": "Mannum Manamum Soil and Soul",
                    "published": pongal,
                    "draft": pongal,
                    "updated_at": datetime(2026, 12, 8, 13, 3, 45),
                    "organizer_email": "pongal-host@example.com",
                    "host_event_id": "pongal-host",
                },
            ],
            owner_email="owner@example.com",
            official_host_id="a360-host",
        )
        self.assertIsNotNone(picked)
        self.assertEqual(picked["background_image"], "/api/media/a360")
        self.assertEqual(picked.get("_a360_host_event_id"), "a360-host")

    def test_host_canvas_prefers_draft_when_published_is_empty(self):
        from types import SimpleNamespace
        from Services.ticket_pdf import _layout_has_placed_canvas, _pick_design_canvas

        published = {"canvas_mode": "custom", "canvas_elements": [{"type": "jod_logo"}]}
        draft = {
            "canvas_mode": "custom",
            "layout_version": 11,
            "orientation": "portrait",
            "canvas_elements": [
                {"type": "ticket_type", "x": 8, "y": 72, "w": 40, "h": 6},
                {"type": "name", "x": 8, "y": 80, "w": 40, "h": 6},
                {"type": "qr", "x": 55, "y": 72, "w": 36, "h": 22},
            ],
        }
        self.assertFalse(_layout_has_placed_canvas(published))
        self.assertTrue(_layout_has_placed_canvas(draft))
        picked = _pick_design_canvas(SimpleNamespace(ticket_layout_json=published, ticket_layout_draft_json=draft))
        self.assertEqual(picked, draft)

    def test_foreign_ticket_layout_stamp_is_rejected(self):
        from types import SimpleNamespace
        from APIs.host_events_api import _ticket_layout_stamp_ok

        event = SimpleNamespace(event_id="a360-host", linked_event_id="public-a360")
        self.assertTrue(_ticket_layout_stamp_ok({"event_id": "a360-host"}, event))
        self.assertTrue(_ticket_layout_stamp_ok({"event_id": "public-a360"}, event))
        self.assertTrue(_ticket_layout_stamp_ok({}, event))
        self.assertFalse(_ticket_layout_stamp_ok({"event_id": "pongal-host"}, event))

    def test_host_canvas_stamp_survives_normalize(self):
        from types import SimpleNamespace
        from APIs.host_events_api import _bind_ticket_layout_to_host_event
        from Services.ticket_templates import normalize_ticket_layout

        event = SimpleNamespace(event_id="host-event-id", linked_event_id="public-event-id")
        layout = _bind_ticket_layout_to_host_event({"canvas_mode": "custom"}, event)
        self.assertEqual(layout["event_id"], "host-event-id")
        self.assertEqual(layout["linked_event_id"], "public-event-id")
        saved = normalize_ticket_layout(layout, template_id="classic", is_premium=True)
        self.assertEqual(saved.get("event_id"), "host-event-id")
        self.assertEqual(saved.get("linked_event_id"), "public-event-id")

    def test_additional_ticket_email_also_copies_primary(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _a360_notify_emails, _a360_ticket_lines

        self.assertEqual(
            _a360_notify_emails(extra_email="arun@example.com", buyer_email="priya@example.com"),
            ["arun@example.com", "priya@example.com"],
        )
        self.assertEqual(
            _a360_notify_emails(extra_email="priya@example.com", buyer_email="priya@example.com"),
            ["priya@example.com"],
        )
        self.assertEqual(
            _a360_notify_emails(extra_email="", buyer_email="priya@example.com"),
            ["priya@example.com"],
        )
        self.assertEqual(
            _a360_notify_emails(extra_email="not-an-email", buyer_email="priya@example.com"),
            ["priya@example.com"],
        )
        lines = _a360_ticket_lines(
            DEFAULT_CONTENT,
            qty=2,
            youth=False,
            pre=False,
            primary_name="Priya Shah",
            email="priya@example.com",
            extras=[{"name": "Guest Friend", "position": "Guest", "email": "arun@example.com"}],
        )
        extra = [row for row in lines if row.get("is_extra")]
        self.assertEqual(len(extra), 1)
        self.assertEqual(extra[0]["email"], "arun@example.com")
        self.assertEqual(extra[0]["position"], "Guest")
        self.assertFalse(lines[0].get("is_extra"))

    def test_extra_youth_is_kept_even_when_qty_is_one(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _a360_ticket_lines, _extras_from_notes, _merge_a360_extras

        lines = _a360_ticket_lines(
            DEFAULT_CONTENT,
            qty=1,
            youth=False,
            pre=False,
            primary_name="Priya Shah",
            email="priya@example.com",
            extras=[
                {
                    "name": "Guest Friend",
                    "position": "Guest",
                    "email": "arun@example.com",
                    "youth": True,
                    "pre": False,
                }
            ],
        )
        extra = [row for row in lines if row.get("is_extra")]
        extra_types = [row["ticket_type"] for row in extra]
        self.assertEqual(len(extra), 2)
        self.assertTrue(any("youth" in t.lower() for t in extra_types))
        self.assertTrue(any("main" in t.lower() for t in extra_types))
        stored = _extras_from_notes(
            {
                "ex0": '{"n":"Guest Friend","e":"arun@example.com","y":1,"p":0}',
            }
        )
        self.assertEqual(stored[0]["email"], "arun@example.com")
        self.assertTrue(stored[0]["youth"])
        merged = _merge_a360_extras(
            [{"name": "Guest Friend", "email": "", "youth": False}],
            {"ex0": '{"n":"Guest Friend","e":"arun@example.com","y":1,"p":0}'},
        )
        self.assertEqual(merged[0]["email"], "arun@example.com")
        self.assertTrue(merged[0]["youth"])

    def test_gstin_requires_company_name(self):
        from fastapi import HTTPException
        from APIs.admin_landing import _validate_a360_billing

        self.assertEqual(_validate_a360_billing("", ""), ("", ""))
        gstin, company = _validate_a360_billing("27AAAAA0000A1Z5", "Shah & Co")
        self.assertEqual(gstin, "27AAAAA0000A1Z5")
        self.assertEqual(company, "Shah & Co")
        with self.assertRaises(HTTPException):
            _validate_a360_billing("27AAAAA0000A1Z5", "")
        with self.assertRaises(HTTPException):
            _validate_a360_billing("", "Shah & Co")

    def test_pongal_host_is_not_action360_checkin_workspace(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        from APIs.host_events_api import _a360_checkin_workspace

        pongal = SimpleNamespace(
            event_id="pongal-host",
            linked_event_id="pongal-public",
            event_title="RI District 3234 Pongal Vizha",
            organizer_email="admin@jod.com",
        )
        a360 = SimpleNamespace(
            event_id="a360-host",
            linked_event_id="a360-public",
            event_title="ACTION 360 Conference",
            organizer_email="admin@jod.com",
        )
        with patch("APIs.admin_landing._find_a360_host_event", return_value=a360):
            self.assertFalse(_a360_checkin_workspace(None, pongal, current_user=SimpleNamespace(email="admin@jod.com")))
            self.assertTrue(_a360_checkin_workspace(None, a360, current_user=SimpleNamespace(email="admin@jod.com")))

    def test_checkin_details_fill_empty_ticket_fields(self):
        from types import SimpleNamespace
        from APIs.host_events_api import _with_checkin_details

        event = SimpleNamespace(
            event_title="RI District 3234 Pongal Vizha",
            event_start_date=None,
            event_start_time=None,
            venue="Injambakkam, Chennai",
            address="",
        )
        ticket = SimpleNamespace(
            seat_number="A12",
            ticket_type="General Admission",
            attendee_name="Test ananda",
            attendee_email="se@example.com",
            event_id="pongal-public",
            booking=None,
            event=None,
        )
        payload = {"success": True, "ticket_type": "", "attendee_name": "Test ananda"}
        out = _with_checkin_details(payload, None, event, ticket=ticket)
        self.assertEqual(out["event_title"], "RI District 3234 Pongal Vizha")
        self.assertEqual(out["ticket_type"], "General Admission")
        self.assertEqual(out["seat_number"], "A12")
        self.assertEqual(out["venue"], "Injambakkam, Chennai")


if __name__ == "__main__":
    unittest.main()
