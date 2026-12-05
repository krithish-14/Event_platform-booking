"""Action 360 issued tickets use canvas fields and separate youth/pre lines."""
import unittest

from Services.ticket_pdf import _answer_for_form_field, build_mticket_pdf_bytes
from Utils.action360_registration import enrich_ticket_answers, field_answers, is_action360_title


class Action360TicketFields(unittest.TestCase):
    def test_title_matches_without_spaces(self):
        self.assertTrue(is_action360_title("ACTION360"))
        self.assertTrue(is_action360_title("Action 360 Conference"))
        self.assertFalse(is_action360_title("Rotary Institute"))

    def test_field_answers_alias_club_and_ticket_type(self):
        answers = field_answers(
            name="Priya Shah",
            club="Rotary Club of Panaji",
            ticket_type="Youth conference",
        )
        self.assertEqual(answers["a360_club"], "Rotary Club of Panaji")
        self.assertEqual(answers["Club Name"], "Rotary Club of Panaji")
        self.assertEqual(answers["Name"], "Priya Shah")
        self.assertEqual(answers["_ticket_type"], "Youth conference")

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
        self.assertTrue(any("youth" in t.lower() for t in types))
        self.assertTrue(any("pre" in t.lower() for t in types))
        priya = [row for row in lines if row["attendee_name"] == "Priya Shah"]
        arun = [row for row in lines if row["attendee_name"] == "Arun Mehta"]
        self.assertEqual(len(priya), 3)
        self.assertEqual(len(arun), 2)
        self.assertTrue(all(row["club"] == "Rotary Club of Panaji" for row in priya))
        self.assertTrue(all(row["club"] == "Rotary Club of Margao" for row in arun))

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


if __name__ == "__main__":
    unittest.main()
