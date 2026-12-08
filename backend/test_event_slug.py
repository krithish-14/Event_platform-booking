"""Public event title slugs: /{slug} instead of /event-details?id=<uuid>."""
import os
import shutil
import tempfile
import unittest
import uuid
from datetime import datetime, timedelta

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import Models  # noqa: F401
from Models.base import Base, get_db
from Models.event import Event
from Utils.event_slug import (
    canonical_public_path,
    ensure_event_slug,
    looks_like_event_uuid,
    slugify_event_title,
    unique_event_slug,
)


class EventSlug(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        url = "sqlite:///" + os.path.join(self.tmp, "events.db").replace("\\", "/")
        self.engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 8})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autocommit=False, autoflush=False)
        self.db = self.Session()
        self.start = datetime.utcnow() + timedelta(days=3)
        from APIs.events import router as events_router

        app = FastAPI()
        app.include_router(events_router, prefix="/api/events")

        def _db():
            session = self.Session()
            try:
                yield session
            finally:
                session.close()

        app.dependency_overrides[get_db] = _db
        self.client = TestClient(app)

    def tearDown(self):
        self.db.close()
        self.engine.dispose()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _event(self, title, **extra):
        row = Event(
            id=uuid.uuid4(),
            title=title,
            start_date=self.start,
            end_date=self.start + timedelta(hours=3),
            is_published=True,
            is_cancelled=False,
            category="Workshops",
            venue="Chennai",
            location="Chennai",
            **extra,
        )
        self.db.add(row)
        self.db.commit()
        self.db.refresh(row)
        return row

    def test_slugify_title(self):
        self.assertEqual(
            slugify_event_title("RI District 3234 Pongal Vizha"),
            "ri-district-3234-pongal-vizha",
        )
        self.assertTrue(looks_like_event_uuid("28a77c91-9b3f-4cc2-80c4-6bae064dcfad"))
        self.assertFalse(looks_like_event_uuid("ri-district-3234-pongal-vizha"))

    def test_reserved_slug_is_prefixed(self):
        event = self._event("About")
        slug = unique_event_slug(self.db, event.title, event.id)
        self.assertEqual(slug, "event-about")

    def test_duplicate_titles_get_unique_slugs(self):
        first = self._event("Pongal Vizha")
        second = self._event("Pongal Vizha")
        a = ensure_event_slug(self.db, first)
        b = ensure_event_slug(self.db, second)
        self.db.commit()
        self.assertEqual(a, "pongal-vizha")
        self.assertNotEqual(a, b)
        self.assertTrue(b.startswith("pongal-vizha-"))

    def test_public_api_by_slug_and_uuid(self):
        event = self._event("RI District 3234 Pongal Vizha")
        ensure_event_slug(self.db, event)
        self.db.commit()
        event_id = str(event.id)
        self.assertEqual(canonical_public_path(event), "/ri-district-3234-pongal-vizha")
        self.db.close()
        by_id = self.client.get("/api/events/public/%s" % event_id)
        self.assertEqual(by_id.status_code, 200, by_id.text)
        self.assertEqual(by_id.json()["slug"], "ri-district-3234-pongal-vizha")
        by_slug = self.client.get("/api/events/public/ri-district-3234-pongal-vizha")
        self.assertEqual(by_slug.status_code, 200, by_slug.text)
        self.assertEqual(by_slug.json()["id"], event_id)
        listed = self.client.get("/api/events/public")
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertTrue(any(row.get("slug") == "ri-district-3234-pongal-vizha" for row in listed.json()))

    def test_missing_slug_is_assigned_on_read(self):
        event = self._event("Makeup Boutique Workshop Live")
        self.assertFalse(event.slug)
        event_id = str(event.id)
        self.db.close()
        res = self.client.get("/api/events/public/%s" % event_id)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["slug"], "makeup-boutique-workshop-live")


if __name__ == "__main__":
    unittest.main()
