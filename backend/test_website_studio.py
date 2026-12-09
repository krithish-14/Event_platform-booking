"""Who can open the website studio in Admin Hosting, and which slug they own."""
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
