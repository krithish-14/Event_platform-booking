"""Singleton CMS pages for admin-hosted landings (Action 360, etc.)."""

from datetime import datetime

from sqlalchemy import Column, DateTime, String, Text

from Models.base import Base, JSONType


class AdminLandingPage(Base):
    __tablename__ = "admin_landing_pages"

    slug = Column(String(80), primary_key=True)
    title = Column(String(300), nullable=True)
    draft_json = Column(JSONType, nullable=True)
    published_json = Column(JSONType, nullable=True)
    published_at = Column(DateTime, nullable=True)
    updated_by_email = Column(String(255), nullable=True)
    updated_by_customer_id = Column(String(50), nullable=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=True)

    def __repr__(self):
        return f"<AdminLandingPage(slug={self.slug})>"
