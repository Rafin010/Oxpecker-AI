"""prescription test priority system tables

Revision ID: c8d4a2e9b110
Revises: 2fd367800eba
Create Date: 2026-12-18 20:30:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


revision: str = 'c8d4a2e9b110'
down_revision: Union[str, None] = '2fd367800eba'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'diagnostic_test_prices',
        sa.Column('id', sa.String(length=64), primary_key=True),
        sa.Column('code', sa.String(length=64), nullable=False, unique=True),
        sa.Column('name_en', sa.String(length=255), nullable=False),
        sa.Column('name_bn', sa.String(length=255), nullable=True),
        sa.Column('aliases', sa.JSON(), nullable=True),
        sa.Column('department', sa.String(length=120), nullable=True),
        sa.Column('min_price_bdt', sa.Integer(), nullable=False),
        sa.Column('max_price_bdt', sa.Integer(), nullable=False),
        sa.Column('source_name', sa.String(length=255), nullable=False),
        sa.Column('is_verified', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('is_active', sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_diagnostic_test_prices_code', 'diagnostic_test_prices', ['code'], unique=True)
    op.create_index('ix_diagnostic_test_prices_name_en', 'diagnostic_test_prices', ['name_en'], unique=False)

    op.create_table(
        'prescription_test_analyses',
        sa.Column('id', sa.String(length=64), primary_key=True),
        sa.Column('owner_id', sa.String(length=191), nullable=False),
        sa.Column('health_pass_card_id', sa.String(length=191), nullable=True),
        sa.Column('medical_document_id', sa.String(length=191), nullable=True),
        sa.Column('patient_age', sa.Integer(), nullable=True),
        sa.Column('patient_sex', sa.String(length=32), nullable=True),
        sa.Column('chief_complaint', sa.Text(), nullable=True),
        sa.Column('diagnosis', sa.Text(), nullable=True),
        sa.Column('tests_json', sa.JSON(), nullable=False),
        sa.Column('medicines_json', sa.JSON(), nullable=False),
        sa.Column('included_test_ids', sa.JSON(), nullable=True),
        sa.Column('image_quality', sa.JSON(), nullable=True),
        sa.Column('raw_ocr_text', sa.Text(), nullable=True),
        sa.Column('provider', sa.String(length=128), nullable=True),
        sa.Column('emergency_flag', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('emergency_message_bn', sa.Text(), nullable=True),
        sa.Column('disclaimer_bn', sa.Text(), nullable=False),
        sa.Column('saved_to_health_id', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index('ix_prescription_test_analyses_owner_id', 'prescription_test_analyses', ['owner_id'], unique=False)
    op.create_index('ix_prescription_test_analyses_health_pass_card_id', 'prescription_test_analyses', ['health_pass_card_id'], unique=False)


def downgrade() -> None:
    op.drop_index('ix_prescription_test_analyses_health_pass_card_id', table_name='prescription_test_analyses')
    op.drop_index('ix_prescription_test_analyses_owner_id', table_name='prescription_test_analyses')
    op.drop_table('prescription_test_analyses')
    op.drop_index('ix_diagnostic_test_prices_name_en', table_name='diagnostic_test_prices')
    op.drop_index('ix_diagnostic_test_prices_code', table_name='diagnostic_test_prices')
    op.drop_table('diagnostic_test_prices')
