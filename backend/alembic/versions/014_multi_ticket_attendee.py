"""Multi-ticket registration group + per-ticket attendee fields.

Revision ID: 014_multi_ticket_attendee
Revises: 013_registration_data_mapping
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "014_multi_ticket_attendee"
down_revision: Union[str, None] = "013_registration_data_mapping"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _add_col(table: str, column: sa.Column) -> None:
	inspector = sa.inspect(op.get_bind())
	if table not in inspector.get_table_names():
		return
	existing = {c["name"] for c in inspector.get_columns(table)}
	if column.name in existing:
		return
	op.add_column(table, column)


def upgrade() -> None:
	_add_col("form_submissions", sa.Column("group_id", sa.String(length=64), nullable=True))
	_add_col("form_submissions", sa.Column("attendee_index", sa.Integer(), nullable=True))
	_add_col("form_submissions", sa.Column("is_buyer", sa.Boolean(), nullable=True))
	_add_col("tickets", sa.Column("attendee_name", sa.String(length=200), nullable=True))
	_add_col("tickets", sa.Column("attendee_email", sa.String(length=255), nullable=True))
	_add_col("tickets", sa.Column("attendee_phone", sa.String(length=50), nullable=True))
	_add_col("tickets", sa.Column("form_submission_id", sa.Integer(), nullable=True))
	_add_col("tickets", sa.Column("attendee_index", sa.Integer(), nullable=True))
	bind = op.get_bind()
	inspector = sa.inspect(bind)
	if "form_submissions" in inspector.get_table_names():
		indexes = {ix["name"] for ix in inspector.get_indexes("form_submissions")}
		if "ix_form_submissions_group_id" not in indexes:
			op.create_index("ix_form_submissions_group_id", "form_submissions", ["group_id"])
	if "tickets" in inspector.get_table_names():
		indexes = {ix["name"] for ix in inspector.get_indexes("tickets")}
		if "ix_tickets_form_submission_id" not in indexes:
			op.create_index("ix_tickets_form_submission_id", "tickets", ["form_submission_id"])


def downgrade() -> None:
	bind = op.get_bind()
	inspector = sa.inspect(bind)
	if "tickets" in inspector.get_table_names():
		indexes = {ix["name"] for ix in inspector.get_indexes("tickets")}
		if "ix_tickets_form_submission_id" in indexes:
			op.drop_index("ix_tickets_form_submission_id", table_name="tickets")
		cols = {c["name"] for c in inspector.get_columns("tickets")}
		for name in ("attendee_index", "form_submission_id", "attendee_phone", "attendee_email", "attendee_name"):
			if name in cols:
				op.drop_column("tickets", name)
	if "form_submissions" in inspector.get_table_names():
		indexes = {ix["name"] for ix in inspector.get_indexes("form_submissions")}
		if "ix_form_submissions_group_id" in indexes:
			op.drop_index("ix_form_submissions_group_id", table_name="form_submissions")
		cols = {c["name"] for c in inspector.get_columns("form_submissions")}
		for name in ("is_buyer", "attendee_index", "group_id"):
			if name in cols:
				op.drop_column("form_submissions", name)
