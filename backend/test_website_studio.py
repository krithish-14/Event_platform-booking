"""Who can open the Action 360 website studio in Admin Hosting."""
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from APIs.admin_access import can_use_website_studio, is_super_admin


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
