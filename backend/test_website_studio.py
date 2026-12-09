"""Who can open the website studio in Admin Hosting, and which slug they own."""
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from APIs.admin_access import (
    A360_LANDING_SLUG,
    can_use_website_studio,
    is_super_admin,
    is_website_site_slug,
    owns_website_studio,
    website_studio_slug,
)
from Utils.event_slug import is_reserved_event_slug


class WebsiteStudioAccess(unittest.TestCase):
    def test_super_admin_can_use_studio(self):
        with patch.dict(os.environ, {"ADMIN_EMAIL": "githubjodbs@gmail.com"}):
            user = SimpleNamespace(email="githubjodbs@gmail.com")
            self.assertTrue(is_super_admin(user))
            self.assertTrue(can_use_website_studio(user))

    def test_developer_jodbs_can_use_studio_without_access_tab(self):
        with patch.dict(os.environ, {"ADMIN_EMAIL": "githubjodbs@gmail.com"}):
            user = SimpleNamespace(email="Developer.Jodbs@gmail.com")
            self.assertFalse(is_super_admin(user))
            self.assertTrue(can_use_website_studio(user))

    def test_other_invited_admin_cannot_use_studio(self):
        with patch.dict(os.environ, {"ADMIN_EMAIL": "githubjodbs@gmail.com"}):
            user = SimpleNamespace(email="other.admin@gmail.com")
            self.assertFalse(is_super_admin(user))
            self.assertFalse(can_use_website_studio(user))

    def test_env_extra_email_can_use_studio(self):
        with patch.dict(
            os.environ,
            {
                "ADMIN_EMAIL": "githubjodbs@gmail.com",
                "A360_STUDIO_EMAILS": " extra.editor@jodbs.com ",
            },
        ):
            user = SimpleNamespace(email="extra.editor@jodbs.com")
            self.assertTrue(can_use_website_studio(user))

    def test_githubjodbs_keeps_action_360_slug(self):
        with patch.dict(os.environ, {"ADMIN_EMAIL": "githubjodbs@gmail.com"}):
            owner = SimpleNamespace(email="githubjodbs@gmail.com")
            other = SimpleNamespace(email="developer.jodbs@gmail.com")
            self.assertEqual(website_studio_slug(owner), A360_LANDING_SLUG)
            self.assertEqual(website_studio_slug(other), "site-developer-jodbs")
            self.assertNotEqual(website_studio_slug(owner), website_studio_slug(other))
            self.assertTrue(owns_website_studio(owner, "action-360"))
            self.assertFalse(owns_website_studio(other, "action-360"))
            self.assertTrue(owns_website_studio(other, "site-developer-jodbs"))
            self.assertFalse(owns_website_studio(owner, "site-developer-jodbs"))

    def test_site_slugs_are_reserved_from_event_urls(self):
        self.assertTrue(is_website_site_slug("site-developer-jodbs"))
        self.assertFalse(is_website_site_slug("action-360"))
        self.assertTrue(is_reserved_event_slug("site-developer-jodbs"))
        self.assertTrue(is_reserved_event_slug("action-360"))

    def test_other_admin_defaults_are_not_action360(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _defaults_for_slug, _is_action360_seed, _sanitize_landing

        site = _defaults_for_slug("site-developer-jodbs")
        a360 = _defaults_for_slug("action-360")
        self.assertFalse(_is_action360_seed(site))
        self.assertNotIn("Action 360", json.dumps(site))
        self.assertIn("Action 360", json.dumps(a360))
        cleaned = _sanitize_landing(DEFAULT_CONTENT, "site-developer-jodbs")
        self.assertFalse(_is_action360_seed(cleaned))
        self.assertNotIn("action-360", json.dumps(cleaned).lower())
        self.assertIn("action-360", json.dumps(_sanitize_landing(DEFAULT_CONTENT, "action-360")).lower())

    def test_a360_keeps_header_logos(self):
        from APIs.admin_landing import DEFAULT_CONTENT, _sanitize_landing

        cleaned = _sanitize_landing(DEFAULT_CONTENT, "action-360")
        srcs = [row["src"] for row in cleaned["header"]["logos"]]
        self.assertEqual(len(srcs), 3)
        self.assertTrue(all("action-360/header" in src for src in srcs))

    def test_a360_empty_header_logos_can_be_removed(self):
        from APIs.admin_landing import _sanitize_landing

        cleaned = _sanitize_landing({"header": {"logos": []}}, "action-360")
        self.assertEqual(cleaned["header"]["logos"], [])

    def test_a360_keeps_custom_hero_image(self):
        from APIs.admin_landing import _sanitize_landing

        cleaned = _sanitize_landing(
            {
                "hero": {
                    "banner_mode": "image",
                    "banner_url": "/api/media/landing/hero.png",
                }
            },
            "action-360",
        )
        self.assertEqual(cleaned["hero"]["banner_url"], "/api/media/landing/hero.png")
        self.assertEqual(cleaned["hero"]["banner_mode"], "image")

    def test_about_slides_can_grow(self):
        from APIs.admin_landing import _sanitize_landing

        slides = [{"title": "One"}, {"title": "Two"}, {"title": "Three"}, {"title": "Four"}, {"title": "Five"}]
        cleaned = _sanitize_landing({"about": {"slides": slides}}, "action-360")
        self.assertEqual(len(cleaned["about"]["slides"]), 5)
        self.assertEqual(cleaned["about"]["slides"][4]["title"], "Five")

    def test_site_header_logo_upload_is_kept(self):
        from APIs.admin_landing import _sanitize_landing

        cleaned = _sanitize_landing(
            {
                "page_title": "Club night",
                "header": {
                    "logos": [
                        {"src": "/api/media/landing/club-logo.png", "alt": "Club"},
                        {"src": "", "alt": ""},
                        {"src": "", "alt": ""},
                    ]
                },
            },
            "site-developer-jodbs",
        )
        logos = cleaned["header"]["logos"]
        self.assertEqual(logos[0]["src"], "/api/media/landing/club-logo.png")
        self.assertEqual(logos[0]["alt"], "Club")
        self.assertEqual(logos[1]["src"], "")
        self.assertNotIn("action-360", json.dumps(cleaned).lower())

    def test_site_keeps_uploads_when_action360_text_remains(self):
        from APIs.admin_landing import _has_custom_media, _sanitize_landing

        payload = {
            "page_title": "Action 360 alumni night",
            "header": {
                "logos": [
                    {"src": "https://assets.jodevents.com/images/uploads/club.png", "alt": "Club"},
                    {"src": "images/action-360/header/logo-dsj-tribe-clear.png", "alt": "Old"},
                ]
            },
            "hero": {
                "banner_mode": "image",
                "banner_url": "/api/media/landing/hero.png",
            },
            "about": {
                "slides": [
                    {
                        "title": "Hello",
                        "src": "/api/media/landing/about.png",
                        "cta_href": "action-360-register.html",
                    }
                ]
            },
            "registration": {
                "price_label": "Main ticket",
                "register_cta": "Book a seat",
                "conference_price": 2500,
            },
        }
        self.assertTrue(_has_custom_media(payload))
        cleaned = _sanitize_landing(payload, "site-developer-jodbs")
        self.assertEqual(cleaned["page_title"], "Action 360 alumni night")
        self.assertEqual(cleaned["header"]["logos"][0]["src"], "https://assets.jodevents.com/images/uploads/club.png")
        self.assertEqual(cleaned["header"]["logos"][1]["src"], "")
        self.assertEqual(cleaned["hero"]["banner_url"], "/api/media/landing/hero.png")
        self.assertEqual(cleaned["about"]["slides"][0]["src"], "/api/media/landing/about.png")
        self.assertEqual(cleaned["about"]["slides"][0]["cta_href"], "")
        self.assertEqual(cleaned["registration"]["price_label"], "Main ticket")
        self.assertEqual(cleaned["registration"]["register_cta"], "Book a seat")
        self.assertEqual(cleaned["registration"]["conference_price"], 2500)

    def test_clean_url_allows_cdn_hosts(self):
        from APIs.admin_landing import _clean_url

        self.assertEqual(
            _clean_url("https://assets.jodevents.com/images/uploads/a.jpg"),
            "https://assets.jodevents.com/images/uploads/a.jpg",
        )
        self.assertEqual(
            _clean_url("https://pub-abc123.r2.dev/images/uploads/a.jpg"),
            "https://pub-abc123.r2.dev/images/uploads/a.jpg",
        )
        self.assertEqual(_clean_url("https://evil.example/x.jpg"), "")

    def test_footer_giant_wordmark_is_kept(self):
        from APIs.admin_landing import _sanitize_landing

        a360 = _sanitize_landing({"footer": {"giant": "action 360"}}, "action-360")
        self.assertEqual(a360["footer"]["giant"], "action 360")
        site = _sanitize_landing({"footer": {"giant": "Club Night"}}, "site-developer-jodbs")
        self.assertEqual(site["footer"]["giant"], "Club Night")
