"""Interakt webhook signature verification and HTTP handling."""

from __future__ import annotations

import json
import os
import unittest
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from APIs.interakt_webhooks import router
from Models.base import get_db
from Services.interakt_webhook import (
    generate_signature,
    parse_callback_ids,
    reset_seen_events,
    signatures_match,
    webhook_secret,
)

OFFICIAL_SECRET = "examplekey"
OFFICIAL_BODY = '{"foo":1,"bar":2}'
OFFICIAL_SIGNATURE = "sha256=b84783d10ede5bd6ed771e8b16fbe5a7093340159d6e49ec4248350b6ec2c7b4"


def _status_payload(event_type: str, status: str, message_id: str, callback: str = "") -> bytes:
    body = {
        "version": "1.0",
        "type": event_type,
        "data": {
            "customer": {"id": "cust-1", "channel_phone_number": "919876543210", "traits": {}},
            "message": {
                "id": message_id,
                "message_status": status,
                "channel_failure_reason": None,
                "channel_error_code": None,
                "meta_data": {"source": "PublicInterakt", "source_data": {"callback_data": callback}},
            },
        },
    }
    return json.dumps(body, separators=(",", ":")).encode("utf-8")


class InteraktSignature(unittest.TestCase):
    def test_official_sample_vector(self):
        self.assertEqual(generate_signature(OFFICIAL_SECRET, OFFICIAL_BODY), OFFICIAL_SIGNATURE)
        self.assertTrue(signatures_match(OFFICIAL_SECRET, OFFICIAL_BODY, OFFICIAL_SIGNATURE))

    def test_invalid_signature_rejected(self):
        self.assertFalse(
            signatures_match(OFFICIAL_SECRET, OFFICIAL_BODY, "sha256=" + ("ab" * 32))
        )

    def test_missing_signature_rejected(self):
        self.assertFalse(signatures_match(OFFICIAL_SECRET, OFFICIAL_BODY, ""))

    def test_callback_ids(self):
        booking_id, ref = parse_callback_ids(
            "booking:7c9df206-3fcb-48da-a800-c9c51afd7c04 JOD-7C9DF206"
        )
        self.assertEqual(booking_id, "7c9df206-3fcb-48da-a800-c9c51afd7c04")
        self.assertEqual(ref, "JOD-7C9DF206")


class InteraktWebhookHTTP(unittest.TestCase):
    def setUp(self):
        reset_seen_events()
        self.secret = OFFICIAL_SECRET
        self.env = patch.dict(os.environ, {"INTERAKT_WEBHOOK_SECRET": self.secret}, clear=False)
        self.env.start()
        app = FastAPI()
        app.include_router(router, prefix="/api/webhooks")

        def _db():
            yield MagicMock()

        app.dependency_overrides[get_db] = _db
        self.client = TestClient(app)

    def tearDown(self):
        self.env.stop()
        reset_seen_events()

    def _post(self, body: bytes, signature: str | None = None):
        headers = {"Content-Type": "application/json"}
        if signature is not None:
            headers["Interakt-Signature"] = signature
        return self.client.post("/api/webhooks/interakt", content=body, headers=headers)

    def test_valid_signature_accepted(self):
        body = _status_payload("message_api_sent", "Sent", "msg-valid")
        res = self._post(body, generate_signature(self.secret, body))
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json().get("ok"))

    def test_invalid_signature_rejected(self):
        body = _status_payload("message_api_sent", "Sent", "msg-bad")
        res = self._post(body, "sha256=" + ("cd" * 32))
        self.assertEqual(res.status_code, 401)

    def test_missing_signature_rejected(self):
        body = _status_payload("message_api_sent", "Sent", "msg-nosig")
        res = self._post(body, signature=None)
        self.assertEqual(res.status_code, 401)

    def test_malformed_payload_safe(self):
        body = b"{not-json"
        res = self._post(body, generate_signature(self.secret, body))
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json().get("ignored"))

    def test_duplicate_event_not_reprocessed(self):
        body = _status_payload("message_api_delivered", "Delivered", "msg-dup")
        sig = generate_signature(self.secret, body)
        first = self._post(body, sig)
        second = self._post(body, sig)
        self.assertEqual(first.status_code, 200)
        self.assertFalse(first.json().get("duplicate"))
        self.assertEqual(second.status_code, 200)
        self.assertTrue(second.json().get("duplicate"))

    def test_supported_delivery_statuses(self):
        cases = (
            ("message_api_sent", "Sent"),
            ("message_api_delivered", "Delivered"),
            ("message_api_read", "Read"),
            ("message_api_failed", "Failed"),
        )
        for event_type, status in cases:
            with self.subTest(event_type=event_type):
                reset_seen_events()
                body = _status_payload(event_type, status, f"msg-{status.lower()}")
                res = self._post(body, generate_signature(self.secret, body))
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.json().get("type"), event_type)

    def test_unknown_event_handled(self):
        body = json.dumps({"type": "account_alerts", "data": {}}).encode("utf-8")
        res = self._post(body, generate_signature(self.secret, body))
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json().get("ok"))

    def test_older_status_does_not_override_read(self):
        read_body = _status_payload("message_api_read", "Read", "msg-order")
        sent_body = _status_payload("message_api_sent", "Sent", "msg-order")
        read_res = self._post(read_body, generate_signature(self.secret, read_body))
        sent_res = self._post(sent_body, generate_signature(self.secret, sent_body))
        self.assertFalse(read_res.json().get("duplicate"))
        self.assertTrue(sent_res.json().get("duplicate"))

    def test_get_not_allowed(self):
        res = self.client.get("/api/webhooks/interakt")
        self.assertEqual(res.status_code, 405)

    def test_missing_secret_fails_closed(self):
        with patch.dict(os.environ, {"INTERAKT_WEBHOOK_SECRET": ""}, clear=False):
            self.assertEqual(webhook_secret(), "")
            body = _status_payload("message_api_sent", "Sent", "msg-nosecret")
            res = self._post(body, generate_signature(self.secret, body))
            self.assertEqual(res.status_code, 503)
