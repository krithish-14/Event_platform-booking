"""Unit tests for WhatsApp delivery status persistence helpers."""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock

from Models.whatsapp_delivery import STATUS_DELIVERED, STATUS_QUEUED, STATUS_READ, STATUS_SENT
from Services.whatsapp_delivery_store import apply_webhook_status, delivery_allows_retry


class WhatsAppDeliveryStoreTests(unittest.TestCase):
    def test_rank_does_not_downgrade_delivered_to_sent(self):
        db = MagicMock()
        row = SimpleNamespace(
            booking_id="b1",
            provider_message_id="m1",
            delivery_status=STATUS_DELIVERED,
            sent_at=None,
            delivered_at=None,
            read_at=None,
            failed_at=None,
            failure_code=None,
            failure_reason=None,
        )
        db.query.return_value.filter.return_value.order_by.return_value.first.return_value = row
        out = apply_webhook_status(db, message_id="m1", status="sent")
        self.assertEqual(out.delivery_status, STATUS_DELIVERED)

    def test_read_upgrades_from_queued(self):
        db = MagicMock()
        row = SimpleNamespace(
            booking_id="b1",
            provider_message_id="m1",
            delivery_status=STATUS_QUEUED,
            sent_at=None,
            delivered_at=None,
            read_at=None,
            failed_at=None,
            failure_code=None,
            failure_reason=None,
        )
        db.query.return_value.filter.return_value.order_by.return_value.first.return_value = row
        out = apply_webhook_status(db, message_id="m1", status="read")
        self.assertEqual(out.delivery_status, STATUS_READ)
        self.assertIsNotNone(out.read_at)

    def test_permanent_invalid_user_not_retriable(self):
        row = SimpleNamespace(
            delivery_status="FAILED",
            retry_count=0,
            failure_code="1013",
            failure_reason="Recipient is not a valid WhatsApp user",
        )
        self.assertFalse(delivery_allows_retry(row, max_attempts=3))

    def test_media_timeout_is_retriable(self):
        row = SimpleNamespace(
            delivery_status="FAILED",
            retry_count=1,
            failure_code="131053",
            failure_reason="media upload timeout",
        )
        self.assertTrue(delivery_allows_retry(row, max_attempts=3))


if __name__ == "__main__":
    unittest.main()
