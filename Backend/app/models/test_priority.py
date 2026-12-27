"""SQLAlchemy models for Prescription Test Priority System ("টেস্ট যাচাই")."""
from __future__ import annotations

import uuid
from sqlalchemy import Boolean, DateTime, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.models.base import Base


class DiagnosticTestPrice(Base):
    __tablename__ = "diagnostic_test_prices"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: str(uuid.uuid4()))
    code: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    name_en: Mapped[str] = mapped_column(String(255), index=True, nullable=False)
    name_bn: Mapped[str | None] = mapped_column(String(255), nullable=True)
    aliases: Mapped[list | None] = mapped_column(JSON, nullable=True)
    department: Mapped[str | None] = mapped_column(String(120), nullable=True)
    min_price_bdt: Mapped[int] = mapped_column(Integer, nullable=False)
    max_price_bdt: Mapped[int] = mapped_column(Integer, nullable=False)
    source_name: Mapped[str] = mapped_column(String(255), nullable=False)
    is_verified: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[DateTime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[DateTime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class PrescriptionTestAnalysisRecord(Base):
    __tablename__ = "prescription_test_analyses"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=lambda: f"rxtest-{uuid.uuid4().hex[:16]}")
    owner_id: Mapped[str] = mapped_column(String(191), index=True, nullable=False)
    health_pass_card_id: Mapped[str | None] = mapped_column(String(191), index=True, nullable=True)
    medical_document_id: Mapped[str | None] = mapped_column(String(191), index=True, nullable=True)
    patient_age: Mapped[int | None] = mapped_column(Integer, nullable=True)
    patient_sex: Mapped[str | None] = mapped_column(String(32), nullable=True)
    chief_complaint: Mapped[str | None] = mapped_column(Text, nullable=True)
    diagnosis: Mapped[str | None] = mapped_column(Text, nullable=True)
    tests_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    medicines_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    included_test_ids: Mapped[list | None] = mapped_column(JSON, nullable=True)
    image_quality: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    raw_ocr_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    provider: Mapped[str | None] = mapped_column(String(128), nullable=True)
    emergency_flag: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    emergency_message_bn: Mapped[str | None] = mapped_column(Text, nullable=True)
    disclaimer_bn: Mapped[str] = mapped_column(Text, nullable=False)
    saved_to_health_id: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[DateTime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[DateTime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
