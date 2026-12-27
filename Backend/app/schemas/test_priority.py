"""Pydantic schemas for Prescription Test Priority System ("টেস্ট যাচাই")."""
from __future__ import annotations

from typing import Any, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

TestPriorityLiteral = Literal["must", "needed", "optional", "review"]


class OcrLineInput(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)


class ExtractedTestItemSchema(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str = Field(..., min_length=1, max_length=64)
    nameEn: str = Field(..., min_length=1, max_length=255)
    nameBn: str = Field(..., min_length=1, max_length=255)
    reasonBn: str = Field(..., min_length=1, max_length=500)
    priority: TestPriorityLiteral
    confidence: float = Field(..., ge=0.0, le=1.0)
    sourceText: str = Field(..., min_length=1, max_length=500)
    costRangeBdt: Optional[list[int]] = None
    costSource: Optional[str] = None

    @field_validator("costRangeBdt")
    @classmethod
    def validate_cost_range(cls, value: Optional[list[int]]) -> Optional[list[int]]:
        if value is None:
            return None
        if len(value) != 2:
            raise ValueError("costRangeBdt must contain exactly [min, max] integers or be null.")
        low, high = int(value[0]), int(value[1])
        if low < 0 or high < 0 or low > high:
            raise ValueError("costRangeBdt bounds must satisfy 0 <= min <= max.")
        return [low, high]


class TestAnalyzeRequest(BaseModel):
    prescriptionId: Optional[str] = Field(default=None, max_length=128)
    rawText: Optional[str] = Field(default=None, max_length=15000)
    ocrItems: Optional[list[OcrLineInput]] = Field(default=None, max_length=60)
    imageBase64: Optional[str] = Field(default=None, max_length=22_000_000)
    mimeType: Optional[str] = Field(default=None, max_length=64)
    patientAge: Optional[int] = Field(default=None, ge=0, le=125)
    patientSex: Optional[str] = Field(default=None, max_length=32)
    chiefComplaint: Optional[str] = Field(default=None, max_length=500)
    diagnosis: Optional[str] = Field(default=None, max_length=500)
    medicines: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    consent: bool = True

    @model_validator(mode="after")
    def validate_payload_has_content(self) -> "TestAnalyzeRequest":
        if not self.consent:
            raise ValueError("Patient consent is required for prescription analysis.")
        has_text = bool(self.rawText and self.rawText.strip())
        has_ocr = bool(self.ocrItems and len(self.ocrItems) > 0)
        has_img = bool(self.imageBase64 and self.imageBase64.strip())
        if not (has_text or has_ocr or has_img):
            raise ValueError("Provide a prescription image/PDF, OCR lines, or prescription text.")
        if self.mimeType:
            allowed = {"image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"}
            if self.mimeType.lower() not in allowed:
                raise ValueError("Unsupported file format. Use JPEG, PNG, WEBP, or PDF.")
        return self


class TestPriorityResultSchema(BaseModel):
    model_config = ConfigDict(extra="allow")

    prescriptionId: str
    patientId: str
    tests: list[ExtractedTestItemSchema]
    medicines: list[dict[str, Any]] = Field(default_factory=list)
    disclaimerBn: str
    createdAt: str
    chiefComplaint: Optional[str] = None
    diagnosis: Optional[str] = None
    patientAge: Optional[int] = None
    patientSex: Optional[str] = None
    emergencyFlag: bool = False
    emergencyMessageBn: Optional[str] = None
    savedToHealthId: bool = False
    includedTestIds: list[str] = Field(default_factory=list)
    rawOcrText: Optional[str] = None
    imageQuality: Optional[dict[str, Any]] = None


class SelectionUpdateRequest(BaseModel):
    includedTestIds: list[str] = Field(..., max_length=100)


class SaveHealthIdRequest(BaseModel):
    includedTestIds: Optional[list[str]] = Field(default=None, max_length=100)
    healthPassCardId: Optional[str] = Field(default=None, max_length=191)


class DiagnosticTestPriceCreate(BaseModel):
    code: str = Field(..., min_length=2, max_length=64)
    nameEn: str = Field(..., min_length=2, max_length=255)
    nameBn: Optional[str] = Field(default=None, max_length=255)
    aliases: list[str] = Field(default_factory=list, max_length=30)
    department: Optional[str] = Field(default=None, max_length=120)
    minPriceBdt: int = Field(..., ge=0, le=500000)
    maxPriceBdt: int = Field(..., ge=0, le=500000)
    sourceName: str = Field(..., min_length=2, max_length=255)

    @model_validator(mode="after")
    def validate_bounds(self) -> "DiagnosticTestPriceCreate":
        if self.minPriceBdt > self.maxPriceBdt:
            raise ValueError("minPriceBdt must be less than or equal to maxPriceBdt.")
        return self
