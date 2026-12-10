"""Tests for public PDF URL validation before Interakt sends."""

from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from Services.pdf_url_validate import validate_public_pdf_url


class PdfUrlValidateTests(unittest.TestCase):
    def test_rejects_empty_and_http(self):
        self.assertFalse(validate_public_pdf_url("").ok)
        self.assertEqual(validate_public_pdf_url("http://example.com/a.pdf").reason, "url_must_be_https")
        self.assertEqual(
            validate_public_pdf_url("https://api.jodevents.com/api/tickets/public/x/pdf").reason,
            "cloudflare_api_host_refused",
        )

    @patch("Services.pdf_url_validate.httpx.Client")
    def test_ok_pdf(self, client_cls):
        client = MagicMock()
        client_cls.return_value.__enter__.return_value = client
        head = MagicMock()
        head.status_code = 200
        head.url = "https://assets.jodevents.com/tickets/a.pdf"
        head.headers = {"content-type": "application/pdf", "content-length": "1200"}
        head.text = ""
        client.head.return_value = head
        stream = MagicMock()
        stream.__enter__.return_value = stream
        stream.status_code = 200
        stream.url = head.url
        stream.headers = head.headers
        stream.iter_bytes.return_value = [b"%PDF-1.4xxxx"]
        client.stream.return_value = stream
        result = validate_public_pdf_url("https://assets.jodevents.com/tickets/a.pdf")
        self.assertTrue(result.ok)

    @patch("Services.pdf_url_validate.httpx.Client")
    def test_cloudflare_challenge(self, client_cls):
        client = MagicMock()
        client_cls.return_value.__enter__.return_value = client
        head = MagicMock()
        head.status_code = 200
        head.url = "https://assets.jodevents.com/tickets/a.pdf"
        head.headers = {"content-type": "text/html"}
        head.text = "<html>Just a moment... cloudflare challenge-platform</html>"
        client.head.return_value = head
        result = validate_public_pdf_url("https://assets.jodevents.com/tickets/a.pdf")
        self.assertFalse(result.ok)
        self.assertEqual(result.reason, "cloudflare_challenge")

    @patch("Services.pdf_url_validate.httpx.Client")
    def test_invalid_content_type(self, client_cls):
        client = MagicMock()
        client_cls.return_value.__enter__.return_value = client
        head = MagicMock()
        head.status_code = 200
        head.url = "https://assets.jodevents.com/tickets/a.pdf"
        head.headers = {"content-type": "text/plain", "content-length": "20"}
        head.text = "hello"
        client.head.return_value = head
        stream = MagicMock()
        stream.__enter__.return_value = stream
        stream.status_code = 200
        stream.url = head.url
        stream.headers = head.headers
        stream.iter_bytes.return_value = [b"not-a-pdf"]
        client.stream.return_value = stream
        result = validate_public_pdf_url("https://assets.jodevents.com/tickets/a.pdf")
        self.assertFalse(result.ok)
        self.assertIn(result.reason, ("invalid_content_type", "invalid_pdf_magic", "cloudflare_challenge"))


if __name__ == "__main__":
    unittest.main()
