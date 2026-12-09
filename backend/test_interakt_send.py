"""Interakt template-send payload and HTTP handling. No live WhatsApp."""

from __future__ import annotations

import os
import unittest
from unittest.mock import MagicMock, patch

from Services.interakt import (
    INTERAKT_MESSAGE_URL,
    build_template_payload,
    interakt_configured,
    send_interakt_template,
    split_phone,
)
from Services.whatsapp import (
    public_ticket_pdf_url,
    send_booking_confirmation_whatsapp,
    whatsapp_template_configured,
)


class InteraktPayloadTests(unittest.TestCase):
    def test_split_phone_strips_country_code(self):
        with patch.dict(os.environ, {"INTERAKT_COUNTRY_CODE": "+91"}, clear=False):
            self.assertEqual(split_phone("9876543210"), ("+91", "9876543210"))
            self.assertEqual(split_phone("+91 98765 43210"), ("+91", "9876543210"))
            self.assertEqual(split_phone("919876543210"), ("+91", "9876543210"))

    def test_not_configured_without_key_and_template(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertFalse(interakt_configured())
            self.assertFalse(whatsapp_template_configured())

    def test_configured_with_interakt_only(self):
        with patch.dict(
            os.environ,
            {"INTERAKT_API_KEY": "test-key", "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation"},
            clear=True,
        ):
            self.assertTrue(interakt_configured())
            self.assertTrue(whatsapp_template_configured())

    def test_public_ticket_pdf_url(self):
        with patch.dict(os.environ, {"PUBLIC_API_ORIGIN": "https://api.jodevents.com"}, clear=False):
            self.assertEqual(
                public_ticket_pdf_url("abc123"),
                "https://api.jodevents.com/api/tickets/public/abc123/pdf",
            )

    def test_document_header_payload(self):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "INTERAKT_TEMPLATE_LANG": "en",
                "INTERAKT_COUNTRY_CODE": "+91",
                "INTERAKT_BODY_KEYS": "name,event_name,event_date",
            },
            clear=False,
        ):
            payload = build_template_payload(
                to_phone="9876543210",
                merge_info={
                    "name": "Guest",
                    "event_name": "ACTION 360",
                    "event_date": "TBA",
                    "booking_ref": "JOD-7C9DF206",
                },
                document_url="https://assets.jodevents.com/images/uploads/ticket_pdf/demo.pdf",
                document_filename="JOD-7C9DF206.pdf",
                callback_data="7c9df206-3fcb-48da-a800-c9c51afd7c04 JOD-7C9DF206",
            )
        self.assertEqual(payload["countryCode"], "+91")
        self.assertEqual(payload["phoneNumber"], "9876543210")
        self.assertEqual(payload["type"], "Template")
        self.assertEqual(payload["template"]["name"], "ticket_pdf_confirmation")
        self.assertEqual(payload["template"]["languageCode"], "en")
        self.assertEqual(
            payload["template"]["headerValues"],
            ["https://assets.jodevents.com/images/uploads/ticket_pdf/demo.pdf"],
        )
        self.assertEqual(payload["template"]["fileName"], "JOD-7C9DF206.pdf")
        self.assertEqual(
            payload["template"]["bodyValues"],
            ["Guest", "ACTION 360", "TBA"],
        )
        self.assertNotIn("buttonValues", payload["template"])

    def test_body_values_collapse_extra_spaces(self):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "INTERAKT_BODY_KEYS": "name,event_name,event_date",
            },
            clear=False,
        ):
            payload = build_template_payload(
                to_phone="9876543210",
                merge_info={
                    "name": "Satheeshkumar M",
                    "event_name": "Mannum Manamum   RI District 3234 Pongal Vizha",
                    "event_date": "Sat, Jan 9, 2027, 08:30 AM",
                },
            )
        self.assertEqual(
            payload["template"]["bodyValues"],
            ["Satheeshkumar M", "Mannum Manamum RI District 3234 Pongal Vizha", "Sat, Jan 9, 2027, 08:30 AM"],
        )


class InteraktSendHTTP(unittest.TestCase):
    @patch("Services.interakt.httpx.post")
    def test_valid_send_uses_basic_auth_and_returns_id(self, mock_post):
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.text = '{"result":true,"message":"Message created successfully","id":"msg-1"}'
        mock_res.json.return_value = {
            "result": True,
            "message": "Message created successfully",
            "id": "msg-1",
        }
        mock_post.return_value = mock_res
        with patch.dict(
            os.environ,
            {"INTERAKT_API_KEY": "test-key", "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation"},
            clear=False,
        ):
            sent, channel, message_id = send_interakt_template(
                "9876543210",
                merge_info={"name": "Guest", "event_name": "E", "event_date": "TBA", "booking_ref": "JOD-ABC"},
                document_url="https://assets.jodevents.com/ticket.pdf",
                document_filename="ticket.pdf",
            )
        self.assertTrue(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertEqual(message_id, "msg-1")
        args, kwargs = mock_post.call_args
        self.assertEqual(args[0], INTERAKT_MESSAGE_URL)
        self.assertEqual(kwargs["headers"]["Authorization"], "Basic test-key")
        self.assertEqual(kwargs["json"]["template"]["headerValues"][0], "https://assets.jodevents.com/ticket.pdf")

    @patch("Services.interakt.httpx.post")
    def test_missing_pdf_does_not_call_api(self, mock_post):
        with patch.dict(
            os.environ,
            {"INTERAKT_API_KEY": "test-key", "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation"},
            clear=False,
        ):
            sent, channel, message_id = send_interakt_template("9876543210", document_url="")
        self.assertFalse(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertIsNone(message_id)
        mock_post.assert_not_called()

    @patch("Services.interakt.httpx.post")
    def test_api_error_returns_false(self, mock_post):
        mock_res = MagicMock()
        mock_res.status_code = 401
        mock_res.text = '{"result":false,"message":"Invalid API key"}'
        mock_res.json.return_value = {"result": False, "message": "Invalid API key"}
        mock_post.return_value = mock_res
        with patch.dict(
            os.environ,
            {"INTERAKT_API_KEY": "bad-key", "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation"},
            clear=False,
        ):
            sent, channel, message_id = send_interakt_template(
                "9876543210",
                document_url="https://assets.jodevents.com/ticket.pdf",
            )
        self.assertFalse(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertIsNone(message_id)

    @patch("Services.whatsapp._publish_ticket_pdf", return_value="https://assets.jodevents.com/ticket.pdf")
    @patch("Services.interakt.httpx.post")
    @patch("Services.whatsapp.httpx.post")
    def test_booking_send_prefers_interakt_over_zoho(self, zoho_post, interakt_post, _publish):
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.text = '{"result":true,"id":"msg-pref"}'
        mock_res.json.return_value = {"result": True, "id": "msg-pref"}
        interakt_post.return_value = mock_res
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "ZOHO_CPAAS_API_KEY": "tok",
                "ZOHO_CPAAS_WHATSAPP_FROM": "+919876500000",
                "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_KEY": "zoho-key",
            },
            clear=False,
        ):
            sent, channel, _link, message_id = send_booking_confirmation_whatsapp(
                "9876543210",
                name="Guest",
                event_name="ACTION 360",
                event_date="TBA",
                booking_id="7c9df206-3fcb-48da-a800-c9c51afd7c04",
                attachment_bytes=b"%PDF-1.4 demo",
                attachment_filename="ticket.pdf",
            )
        self.assertTrue(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertEqual(message_id, "msg-pref")
        interakt_post.assert_called_once()
        zoho_post.assert_not_called()

    @patch("Services.whatsapp._publish_ticket_pdf", return_value="")
    @patch("Services.interakt.httpx.post")
    def test_booking_send_uses_public_pdf_url_when_r2_missing(self, interakt_post, _publish):
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.text = '{"result":true,"id":"msg-public"}'
        mock_res.json.return_value = {"result": True, "id": "msg-public"}
        interakt_post.return_value = mock_res
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "PUBLIC_API_ORIGIN": "https://api.jodevents.com",
            },
            clear=True,
        ):
            sent, channel, _link, message_id = send_booking_confirmation_whatsapp(
                "9876543210",
                name="Guest",
                event_name="ACTION 360",
                event_date="TBA",
                booking_id="7c9df206-3fcb-48da-a800-c9c51afd7c04",
                ticket_url="https://jodevents.com/ticket-details.html?token=abc123",
                attachment_bytes=b"%PDF-1.4 demo",
            )
        self.assertTrue(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertEqual(message_id, "msg-public")
        header = interakt_post.call_args.kwargs["json"]["template"]["headerValues"][0]
        self.assertEqual(header, "https://api.jodevents.com/api/tickets/public/abc123/pdf")

    @patch("Services.whatsapp._publish_ticket_pdf", return_value="")
    @patch("Services.whatsapp.send_whatsapp_template", return_value=(True, "zepto-template", "https://wa.me/x", "zoho-1"))
    @patch("Services.interakt.httpx.post")
    def test_interakt_configured_does_not_call_zoho(self, interakt_post, send_zoho, _publish):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "ZOHO_CPAAS_API_KEY": "tok",
                "ZOHO_CPAAS_WHATSAPP_FROM": "+919876500000",
                "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_KEY": "zoho-key",
            },
            clear=True,
        ):
            sent, channel, _link, message_id = send_booking_confirmation_whatsapp(
                "9876543210",
                name="Guest",
                event_name="Event",
                event_date="TBA",
                booking_id="abc",
                attachment_bytes=b"%PDF-1.4 demo",
            )
        self.assertFalse(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertIsNone(message_id)
        interakt_post.assert_not_called()
        send_zoho.assert_not_called()


if __name__ == "__main__":
    unittest.main()
