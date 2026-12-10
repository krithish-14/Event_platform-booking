"""Interakt template-send payload and HTTP handling. No live WhatsApp."""

from __future__ import annotations

import os
import unittest
from unittest.mock import MagicMock, patch

from Services.interakt import (
    INTERAKT_MESSAGE_URL,
    INTERAKT_TRACK_USER_URL,
    InteraktBodyValidationError,
    build_template_payload,
    interakt_configured,
    sanitize_interakt_body_value,
    send_interakt_template,
    split_phone,
    validate_interakt_body_values,
)
from Services.whatsapp import (
    public_ticket_pdf_url,
    send_booking_confirmation_whatsapp,
    should_send_ticket_whatsapp,
    whatsapp_template_configured,
)

_sleep_patcher = None


def setUpModule():
    global _sleep_patcher
    _sleep_patcher = patch("Services.interakt.time.sleep")
    _sleep_patcher.start()


def tearDownModule():
    if _sleep_patcher is not None:
        _sleep_patcher.stop()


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
        with patch.dict(
            os.environ,
            {"PUBLIC_API_ORIGIN": "https://api.jodevents.com", "TICKET_PDF_PUBLIC_ORIGIN": ""},
            clear=False,
        ):
            os.environ.pop("TICKET_PDF_PUBLIC_ORIGIN", None)
            self.assertEqual(
                public_ticket_pdf_url("abc123"),
                "https://api.jodevents.com/api/tickets/public/abc123/pdf",
            )

    def test_public_ticket_pdf_url_uses_dns_only_origin(self):
        with patch.dict(
            os.environ,
            {"TICKET_PDF_PUBLIC_ORIGIN": "https://ticket-pdf.jodevents.com"},
            clear=False,
        ):
            self.assertEqual(
                public_ticket_pdf_url("JOD-TKT-1F4AE8DF993F13D91B45BAB7F7D8A058"),
                "https://ticket-pdf.jodevents.com/ticket-pdfs/JOD-TKT-1F4AE8DF993F13D91B45BAB7F7D8A058.pdf",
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
        for value in payload["template"]["bodyValues"]:
            validate_interakt_body_values([value], expected_count=1)


class InteraktBodySanitizeTests(unittest.TestCase):
    def test_sanitize_cases(self):
        cases = {
            "normal": ("ACTION 360", "ACTION 360"),
            "three_spaces": (
                "Mannum Manamum   RI District 3234 Pongal Vizha",
                "Mannum Manamum RI District 3234 Pongal Vizha",
            ),
            "ten_spaces": ("Mannum" + (" " * 10) + "Manamum", "Mannum Manamum"),
            "tabs": ("Mannum\tManamum\tPongal", "Mannum Manamum Pongal"),
            "newlines": ("Mannum\nManamum\nPongal", "Mannum Manamum Pongal"),
            "carriage_returns": ("Mannum\rManamum\rPongal", "Mannum Manamum Pongal"),
            "leading_trailing": ("  Mannum Manamum  ", "Mannum Manamum"),
            "mixed": ("  Mannum\t\n  Manamum   RI  ", "Mannum Manamum RI"),
            "tamil": ("பொங்கல்  விழா", "பொங்கல் விழா"),
            "emoji": ("Pongal 🎉 Vizha", "Pongal 🎉 Vizha"),
            "empty": ("", ""),
            "null": (None, ""),
            "numeric_booking_id": (860198230332, "860198230332"),
            "special_chars": ("Ri's Pongal & Vizha!", "Ri's Pongal & Vizha!"),
            "nbsp": ("Mannum\u00a0\u00a0Manamum", "Mannum Manamum"),
        }
        for label, (raw, expected) in cases.items():
            with self.subTest(label):
                self.assertEqual(sanitize_interakt_body_value(raw), expected)

    def test_validate_rejects_empty_and_wrong_count(self):
        with self.assertRaises(InteraktBodyValidationError):
            validate_interakt_body_values(["Guest", "Event"], expected_count=3)
        with self.assertRaises(InteraktBodyValidationError):
            validate_interakt_body_values(["Guest", "", "TBA"], expected_count=3)
        with self.assertRaises(InteraktBodyValidationError):
            validate_interakt_body_values(["Guest", "A  B", "TBA"], expected_count=3)

    def test_payload_keeps_pdf_header_and_template_order(self):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_TEMPLATE_NAME": "jod_ticket_confirmation",
                "INTERAKT_TEMPLATE_LANG": "en",
                "INTERAKT_BODY_KEYS": "name,event_name,event_date",
            },
            clear=False,
        ):
            payload = build_template_payload(
                to_phone="9876543210",
                merge_info={
                    "name": "Vidhya\tVijayakumar",
                    "event_name": "Mannum Manamum   RI District 3234 Pongal Vizha",
                    "event_date": "Sat, Jan 9, 2027, 08:30 AM",
                    "booking_ref": "JOD-4B114731",
                },
                document_url="https://api.jodevents.com/api/tickets/public/JOD-TKT-ABC/pdf",
                document_filename="ticket.pdf",
            )
        self.assertEqual(payload["template"]["name"], "jod_ticket_confirmation")
        self.assertEqual(payload["template"]["languageCode"], "en")
        self.assertEqual(
            payload["template"]["bodyValues"],
            [
                "Vidhya Vijayakumar",
                "Mannum Manamum RI District 3234 Pongal Vizha",
                "Sat, Jan 9, 2027, 08:30 AM",
            ],
        )
        self.assertEqual(
            payload["template"]["headerValues"],
            ["https://api.jodevents.com/api/tickets/public/JOD-TKT-ABC/pdf"],
        )
        validate_interakt_body_values(payload["template"]["bodyValues"], expected_count=3)

    def test_retry_guard_skips_duplicate_unless_explicit_resend(self):
        self.assertTrue(should_send_ticket_whatsapp(already_issued=False, resend=False))
        self.assertFalse(should_send_ticket_whatsapp(already_issued=True, resend=False))
        self.assertTrue(should_send_ticket_whatsapp(already_issued=True, resend=True))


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
        self.assertGreaterEqual(mock_post.call_count, 2)
        track_url, track_kwargs = mock_post.call_args_list[0]
        self.assertEqual(track_url[0], INTERAKT_TRACK_USER_URL)
        self.assertEqual(track_kwargs["json"]["phoneNumber"], "9876543210")
        self.assertTrue(track_kwargs["json"]["traits"]["whatsapp_opted_in"])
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
    def test_invalid_body_does_not_call_api(self, mock_post):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "jod_ticket_confirmation",
                "INTERAKT_BODY_KEYS": "name,event_name,event_date",
            },
            clear=False,
        ):
            sent, channel, message_id = send_interakt_template(
                "9876543210",
                merge_info={"name": "Guest", "event_name": "", "event_date": "TBA"},
                document_url="https://assets.jodevents.com/ticket.pdf",
            )
        self.assertFalse(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertIsNone(message_id)
        mock_post.assert_not_called()

    @patch("Services.interakt.httpx.post")
    def test_outgoing_body_values_are_sanitized_and_valid(self, mock_post):
        mock_res = MagicMock()
        mock_res.status_code = 201
        mock_res.text = '{"result":true,"id":"msg-clean"}'
        mock_res.json.return_value = {"result": True, "id": "msg-clean"}
        mock_post.return_value = mock_res
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "jod_ticket_confirmation",
                "INTERAKT_BODY_KEYS": "name,event_name,event_date",
            },
            clear=False,
        ):
            sent, _channel, message_id = send_interakt_template(
                "9876543210",
                merge_info={
                    "name": "Vidhya\nVijayakumar",
                    "event_name": "Mannum Manamum   RI District 3234 Pongal Vizha",
                    "event_date": "Sat, Jan 9, 2027, 08:30 AM",
                },
                document_url="https://api.jodevents.com/api/tickets/public/JOD-TKT-ABC/pdf",
            )
        self.assertTrue(sent)
        self.assertEqual(message_id, "msg-clean")
        body_values = mock_post.call_args.kwargs["json"]["template"]["bodyValues"]
        self.assertEqual(
            body_values,
            [
                "Vidhya Vijayakumar",
                "Mannum Manamum RI District 3234 Pongal Vizha",
                "Sat, Jan 9, 2027, 08:30 AM",
            ],
        )
        validate_interakt_body_values(body_values, expected_count=3)
        self.assertEqual(
            mock_post.call_args.kwargs["json"]["template"]["headerValues"][0],
            "https://api.jodevents.com/api/tickets/public/JOD-TKT-ABC/pdf",
        )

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
                merge_info={"name": "Guest", "event_name": "E", "event_date": "TBA"},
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
                "WHATSAPP_TICKET_PROVIDER": "interakt",
                "WHATSAPP_ENABLE_ZOHO_FALLBACK": "false",
                "ZOHO_CPAAS_API_KEY": "tok",
                "ZOHO_CPAAS_WHATSAPP_FROM": "+919876500000",
                "ZOHO_CPAAS_WHATSAPP_TICKET_TEMPLATE_KEY": "zoho-key",
            },
            clear=False,
        ):
            with patch("Services.pdf_url_validate.validate_public_pdf_url") as validate:
                validate.return_value = type(
                    "R",
                    (),
                    {"ok": True, "reason": "ok", "content_type": "application/pdf", "content_length": 12, "final_url": ""},
                )()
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
        self.assertGreaterEqual(interakt_post.call_count, 2)
        self.assertEqual(interakt_post.call_args.args[0], INTERAKT_MESSAGE_URL)
        zoho_post.assert_not_called()

    @patch("Services.whatsapp._publish_ticket_pdf", return_value="")
    @patch("Services.interakt.httpx.post")
    def test_booking_send_refuses_cloudflare_api_pdf_url(self, interakt_post, _publish):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "WHATSAPP_TICKET_PROVIDER": "interakt",
                "INTERAKT_TRACK_SETTLE_SECONDS": "0",
                "PUBLIC_API_ORIGIN": "https://api.jodevents.com",
            },
            clear=True,
        ):
            os.environ.pop("TICKET_PDF_PUBLIC_ORIGIN", None)
            with patch("Services.pdf_url_validate.validate_public_pdf_url") as validate:
                validate.return_value = type("R", (), {"ok": False, "reason": "cloudflare_api_host_refused"})()
                sent, channel, _link, message_id = send_booking_confirmation_whatsapp(
                    "9876543210",
                    name="Guest",
                    event_name="ACTION 360",
                    event_date="TBA",
                    booking_id="7c9df206-3fcb-48da-a800-c9c51afd7c04",
                    ticket_url="https://jodevents.com/ticket-details.html?token=JOD-TKT-ABC1234567890",
                    attachment_bytes=b"%PDF-1.4 demo",
                )
        self.assertFalse(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertIsNone(message_id)
        interakt_post.assert_not_called()

    @patch("Services.whatsapp._publish_ticket_pdf", return_value="")
    @patch("Services.interakt.httpx.post")
    def test_booking_send_uses_dns_only_pdf_origin(self, interakt_post, _publish):
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.text = '{"result":true,"id":"msg-dns"}'
        mock_res.json.return_value = {"result": True, "id": "msg-dns"}
        interakt_post.return_value = mock_res
        token = "JOD-TKT-1F4AE8DF993F13D91B45BAB7F7D8A058"
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "WHATSAPP_TICKET_PROVIDER": "interakt",
                "INTERAKT_TRACK_SETTLE_SECONDS": "0",
                "TICKET_PDF_PUBLIC_ORIGIN": "https://ticket-pdf.jodevents.com",
            },
            clear=True,
        ):
            with patch("Services.pdf_url_validate.validate_public_pdf_url") as validate:
                validate.return_value = type(
                    "R",
                    (),
                    {"ok": True, "reason": "ok", "content_type": "application/pdf", "content_length": 12, "final_url": ""},
                )()
                sent, channel, _link, message_id = send_booking_confirmation_whatsapp(
                    "9876543210",
                    name="Guest",
                    event_name="ACTION 360",
                    event_date="TBA",
                    booking_id="7c9df206-3fcb-48da-a800-c9c51afd7c04",
                    ticket_url=f"https://jodevents.com/ticket-details.html?token={token}",
                    attachment_bytes=b"%PDF-1.4 demo",
                )
        self.assertTrue(sent)
        self.assertEqual(channel, "interakt-template")
        self.assertEqual(message_id, "msg-dns")
        header = interakt_post.call_args.kwargs["json"]["template"]["headerValues"][0]
        self.assertEqual(header, f"https://ticket-pdf.jodevents.com/ticket-pdfs/{token}.pdf")

    @patch("Services.whatsapp._publish_ticket_pdf", return_value="")
    @patch("Services.whatsapp.send_whatsapp_template", return_value=(True, "zepto-template", "https://wa.me/x", "zoho-1"))
    @patch("Services.interakt.httpx.post")
    def test_default_provider_uses_zoho_when_both_configured(self, interakt_post, send_zoho, _publish):
        with patch.dict(
            os.environ,
            {
                "INTERAKT_API_KEY": "test-key",
                "INTERAKT_TEMPLATE_NAME": "ticket_pdf_confirmation",
                "WHATSAPP_TICKET_PROVIDER": "zoho",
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
        self.assertTrue(sent)
        self.assertEqual(channel, "zepto-template")
        self.assertEqual(message_id, "zoho-1")
        interakt_post.assert_not_called()
        send_zoho.assert_called_once()

    @patch("Services.whatsapp.httpx.post")
    def test_publish_ticket_pdf_via_worker(self, post):
        mock_res = MagicMock()
        mock_res.status_code = 200
        mock_res.content = b'{"url":"https://assets.jodevents.com/images/uploads/ticket_pdf/JOD-TKT-ABCDEF0123456789.pdf"}'
        mock_res.json.return_value = {
            "url": "https://assets.jodevents.com/images/uploads/ticket_pdf/JOD-TKT-ABCDEF0123456789.pdf",
            "bytes": 12,
        }
        post.return_value = mock_res
        with patch.dict(
            os.environ,
            {
                "TICKET_PDF_UPLOAD_URL": "https://jod-ticket-pdf-upload.example.workers.dev",
                "TICKET_PDF_UPLOAD_SECRET": "secret",
            },
            clear=False,
        ):
            from Services.whatsapp import _publish_ticket_pdf

            url = _publish_ticket_pdf(
                b"%PDF-1.4 demo",
                "ticket.pdf",
                token="JOD-TKT-ABCDEF0123456789",
            )
        self.assertTrue(url.startswith("https://assets.jodevents.com/"))
        post.assert_called_once()


class TicketPdfCacheTests(unittest.TestCase):
    def test_round_trip_and_reject_bad_token(self):
        import tempfile
        from pathlib import Path

        from Services.ticket_pdf_cache import load_ticket_pdf, store_ticket_pdf

        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"TICKET_PDF_CACHE_DIR": tmp}, clear=False):
                token = "JOD-TKT-1F4AE8DF993F13D91B45BAB7F7D8A058"
                payload = b"%PDF-1.4 cached"
                self.assertTrue(store_ticket_pdf(token, payload))
                self.assertEqual(load_ticket_pdf(token), payload)
                self.assertFalse(store_ticket_pdf("../secret", payload))
                self.assertEqual(load_ticket_pdf("../secret"), b"")
                self.assertTrue((Path(tmp) / f"{token}.pdf").is_file())


class PosterImageTests(unittest.TestCase):
    def test_jpeg_poster_is_thumbnailed(self):
        from io import BytesIO

        try:
            from PIL import Image
        except Exception:
            self.skipTest("Pillow is not installed")
        from Services.ticket_pdf import _via_pillow

        image = Image.new("RGB", (2000, 3000), (255, 0, 0))
        buf = BytesIO()
        image.save(buf, format="JPEG", quality=95)
        raw = buf.getvalue()
        via = _via_pillow(raw)
        self.assertIsNotNone(via)
        _filter, data, width, height = via
        self.assertLessEqual(width, 360)
        self.assertLessEqual(height, 480)
        self.assertLess(len(data), len(raw))


if __name__ == "__main__":
    unittest.main()
