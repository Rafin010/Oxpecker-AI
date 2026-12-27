"""FastAPI router for টেস্ট যাচাই (Prescription Test Priority System).

Endpoints (all require authentication, owner-scoped):
  POST   /api/v1/test-jachai/analyze
  GET    /api/v1/test-jachai/analyses
  GET    /api/v1/test-jachai/analyses/{analysis_id}
  PATCH  /api/v1/test-jachai/analyses/{analysis_id}/selection
  POST   /api/v1/test-jachai/analyses/{analysis_id}/save
  GET    /api/v1/test-jachai/prices
  POST   /api/v1/test-jachai/prices            (admin only)

All responses use the project's single envelope (app.core.response).
Request logs never include raw images, OCR text, or patient identifiers beyond user id.
"""
from __future__ import annotations

import os
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.exceptions import AppException, AuthenticationError, AuthorizationError, NotFoundError
from app.core.logging import get_logger
from app.core.response import success_response
from app.core.security import decode_token
from app.models.test_priority import DiagnosticTestPrice, PrescriptionTestAnalysisRecord
from app.models.user import User
from app.schemas.test_priority import (
    DiagnosticTestPriceCreate,
    SaveHealthIdRequest,
    SelectionUpdateRequest,
    TestAnalyzeRequest,
)
from app.services.test_priority_service import (
    DISCLAIMER_BN,
    classify_prescription_tests,
    ocr_prescription_image,
    rate_limiter,
    validate_base64_image_bytes,
)

logger = get_logger(__name__)
router = APIRouter(prefix="/test-jachai", tags=["টেস্ট যাচাই — Prescription Test Priority"])
security = HTTPBearer(auto_error=False)


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User:
    token = credentials.credentials if credentials else request.cookies.get("access_token")
    if not token:
        raise AuthenticationError("Not authenticated. Please log in.")
    try:
        payload = decode_token(token)
    except Exception as exc:  # noqa: BLE001 - any decode failure is an auth failure
        raise AuthenticationError("Invalid or expired authentication token") from exc
    subject = str(payload.get("sub") or "")
    if not subject:
        raise AuthenticationError("Invalid authentication token")

    user: Optional[User] = None
    try:
        user = db.query(User).filter(User.id == uuid.UUID(subject)).first()
    except ValueError:
        user = db.query(User).filter(User.email == subject).first()
    if not user:
        raise AuthenticationError("User not found")
    if not user.is_active:
        raise AuthenticationError("Your account has been deactivated")
    return user


def _log(action: str, *, request: Request, user: User, status: str, started: float, **extra) -> None:
    # Deliberately excludes raw images, OCR text, and clinical content.
    logger.info(
        "test_jachai.%s request_id=%s user_id=%s status=%s duration_ms=%d %s",
        action,
        getattr(request.state, "request_id", None) or uuid.uuid4().hex[:12],
        user.id,
        status,
        int((time.monotonic() - started) * 1000),
        " ".join(f"{k}={v}" for k, v in extra.items()),
    )


def _iso(value: Optional[datetime]) -> str:
    if value is None:
        return datetime.now(timezone.utc).isoformat()
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc).isoformat()
    return value.isoformat()


def _serialize(record: PrescriptionTestAnalysisRecord) -> dict:
    return {
        "id": record.id,
        "prescriptionId": record.medical_document_id or record.id,
        "patientId": record.owner_id,
        "tests": record.tests_json or [],
        "medicines": record.medicines_json or [],
        "disclaimerBn": record.disclaimer_bn or DISCLAIMER_BN,
        "createdAt": _iso(record.created_at),
        "chiefComplaint": record.chief_complaint,
        "diagnosis": record.diagnosis,
        "patientAge": record.patient_age,
        "patientSex": record.patient_sex,
        "emergencyFlag": bool(record.emergency_flag),
        "emergencyMessageBn": record.emergency_message_bn,
        "savedToHealthId": bool(record.saved_to_health_id),
        "healthPassCardId": record.health_pass_card_id,
        "includedTestIds": record.included_test_ids or [],
        "rawOcrText": record.raw_ocr_text,
        "imageQuality": record.image_quality,
        "provider": record.provider,
    }


def _get_owned_record(db: Session, analysis_id: str, user: User) -> PrescriptionTestAnalysisRecord:
    record = db.get(PrescriptionTestAnalysisRecord, analysis_id)
    if record is None:
        raise NotFoundError("Test analysis not found.")
    if record.owner_id != str(user.id):
        raise AuthorizationError("You can only access your own prescriptions.")
    return record


@router.post("/analyze")
def analyze_prescription(
    body: TestAnalyzeRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    allowed, retry_after = rate_limiter.check(f"analyze:{user.id}")
    if not allowed:
        _log("analyze", request=request, user=user, status="rate_limited", started=started)
        raise AppException(
            f"অনেক বেশি অনুরোধ এসেছে। {retry_after} সেকেন্ড পরে আবার চেষ্টা করুন। / Too many requests. Retry after {retry_after}s.",
            status_code=429,
        )

    raw_text = (body.rawText or "").strip()
    ocr_items = [item.model_dump() for item in body.ocrItems] if body.ocrItems else None
    provider = "Oxpecker-Deterministic-Classifier"
    image_quality = None

    if not raw_text and not ocr_items and body.imageBase64:
        try:
            image_bytes, detected_mime = validate_base64_image_bytes(body.imageBase64)
        except ValueError as exc:
            raise AppException(str(exc), status_code=422) from exc
        if detected_mime == "application/pdf":
            raise AppException(
                "PDF text must be extracted by the client or sent as rawText. Image OCR supports JPEG/PNG/WEBP.",
                status_code=422,
            )
        transcribed = ocr_prescription_image(body.imageBase64, body.mimeType or detected_mime)
        if not transcribed:
            _log("analyze", request=request, user=user, status="ocr_unavailable", started=started, bytes=len(image_bytes))
            raise AppException(
                "OCR service is unavailable right now. Upload via the web app or paste the prescription text.",
                status_code=503,
            )
        raw_text = transcribed
        provider = "Oxpecker-Vision-OCR+Deterministic-Classifier"

    if not raw_text and not ocr_items:
        raise AppException("Provide a prescription image, OCR lines, or prescription text.", status_code=422)

    use_llm = bool(
        (body.rawText or body.ocrItems)
        and (os.getenv("AZURE_OPENAI_API_KEY") or os.getenv("OPENAI_API_KEY"))
    )
    tests, emergency_flag, emergency_message = classify_prescription_tests(
        db=db,
        ocr_items=ocr_items,
        raw_text=raw_text or None,
        patient_age=body.patientAge,
        patient_sex=body.patientSex,
        chief_complaint=body.chiefComplaint,
        diagnosis=body.diagnosis,
        use_llm=use_llm,
    )

    included_default = [t["id"] for t in tests if t["priority"] in ("must", "needed")]
    if image_quality is None:
        low_conf = any(t["confidence"] < 0.55 for t in tests)
        image_quality = {
            "status": "partially_readable" if low_conf else "clear",
            "reasons": ["কিছু লাইন অস্পষ্ট — সেগুলো যাচাই দরকার হিসেবে রাখা হয়েছে।"] if low_conf else [],
        }

    record = PrescriptionTestAnalysisRecord(
        id=f"rxtest-{uuid.uuid4().hex[:16]}",
        owner_id=str(user.id),
        medical_document_id=(body.prescriptionId or "").strip() or None,
        patient_age=body.patientAge,
        patient_sex=body.patientSex,
        chief_complaint=body.chiefComplaint,
        diagnosis=body.diagnosis,
        tests_json=tests,
        medicines_json=body.medicines,
        included_test_ids=included_default,
        image_quality=image_quality,
        raw_ocr_text=(raw_text or None),
        provider=provider,
        emergency_flag=emergency_flag,
        emergency_message_bn=emergency_message,
        disclaimer_bn=DISCLAIMER_BN,
        saved_to_health_id=False,
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    _log(
        "analyze",
        request=request,
        user=user,
        status="ok",
        started=started,
        tests=len(tests),
        emergency=emergency_flag,
        has_image=bool(body.imageBase64),
    )
    return success_response("Prescription tests classified.", data=_serialize(record))


@router.get("/analyses")
def list_analyses(
    request: Request,
    limit: int = Query(default=20, ge=1, le=50),
    saved_only: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    stmt = select(PrescriptionTestAnalysisRecord).where(
        PrescriptionTestAnalysisRecord.owner_id == str(user.id)
    )
    if saved_only:
        stmt = stmt.where(PrescriptionTestAnalysisRecord.saved_to_health_id.is_(True))
    stmt = stmt.order_by(PrescriptionTestAnalysisRecord.created_at.desc()).limit(limit)
    rows = db.execute(stmt).scalars().all()
    _log("list", request=request, user=user, status="ok", started=started, count=len(rows))
    return success_response("Saved test analyses.", data={"analyses": [_serialize(r) for r in rows]})


@router.get("/analyses/{analysis_id}")
def get_analysis(
    analysis_id: str,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    record = _get_owned_record(db, analysis_id, user)
    _log("get", request=request, user=user, status="ok", started=started)
    return success_response("Test analysis.", data=_serialize(record))


@router.patch("/analyses/{analysis_id}/selection")
def update_selection(
    analysis_id: str,
    body: SelectionUpdateRequest,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    record = _get_owned_record(db, analysis_id, user)
    valid_ids = {t.get("id") for t in (record.tests_json or []) if isinstance(t, dict)}
    unknown = [tid for tid in body.includedTestIds if tid not in valid_ids]
    if unknown:
        raise AppException("Unknown test id(s) in selection.", status_code=422, errors=[{"unknown": unknown}])
    record.included_test_ids = list(dict.fromkeys(body.includedTestIds))
    db.commit()
    db.refresh(record)
    _log("selection", request=request, user=user, status="ok", started=started, included=len(record.included_test_ids or []))
    return success_response("Selection updated.", data=_serialize(record))


@router.post("/analyses/{analysis_id}/save")
def save_to_health_id(
    analysis_id: str,
    request: Request,
    body: SaveHealthIdRequest | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    record = _get_owned_record(db, analysis_id, user)
    if body and body.includedTestIds is not None:
        valid_ids = {t.get("id") for t in (record.tests_json or []) if isinstance(t, dict)}
        unknown = [tid for tid in body.includedTestIds if tid not in valid_ids]
        if unknown:
            raise AppException("Unknown test id(s) in selection.", status_code=422, errors=[{"unknown": unknown}])
        record.included_test_ids = list(dict.fromkeys(body.includedTestIds))
    if body and body.healthPassCardId:
        record.health_pass_card_id = body.healthPassCardId
    record.saved_to_health_id = True
    db.commit()
    db.refresh(record)
    _log("save", request=request, user=user, status="ok", started=started)
    return success_response("Saved to Health ID.", data=_serialize(record))


@router.get("/prices")
def list_prices(
    request: Request,
    q: Optional[str] = Query(default=None, max_length=120),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    stmt = select(DiagnosticTestPrice).where(
        DiagnosticTestPrice.is_active.is_(True),
        DiagnosticTestPrice.is_verified.is_(True),
    )
    rows = db.execute(stmt.order_by(DiagnosticTestPrice.name_en.asc())).scalars().all()
    needle = (q or "").strip().lower()
    if needle:
        rows = [r for r in rows if needle in (r.name_en or "").lower() or needle in (r.code or "").lower()]
    data = [
        {
            "code": r.code,
            "nameEn": r.name_en,
            "nameBn": r.name_bn,
            "department": r.department,
            "minPriceBdt": r.min_price_bdt,
            "maxPriceBdt": r.max_price_bdt,
            "sourceName": r.source_name,
        }
        for r in rows
    ]
    _log("prices", request=request, user=user, status="ok", started=started, count=len(data))
    return success_response("Verified diagnostic test price ranges.", data={"prices": data})


@router.post("/prices")
def create_price(
    body: DiagnosticTestPriceCreate,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    started = time.monotonic()
    if user.role != "admin":
        _log("price_create", request=request, user=user, status="forbidden", started=started)
        raise AuthorizationError("Only administrators can add verified price rows.")

    existing = db.execute(
        select(DiagnosticTestPrice).where(DiagnosticTestPrice.code == body.code)
    ).scalar_one_or_none()
    if existing:
        existing.name_en = body.nameEn
        existing.name_bn = body.nameBn
        existing.aliases = body.aliases
        existing.department = body.department
        existing.min_price_bdt = body.minPriceBdt
        existing.max_price_bdt = body.maxPriceBdt
        existing.source_name = body.sourceName
        existing.is_active = True
        existing.is_verified = True
        row = existing
    else:
        row = DiagnosticTestPrice(
            code=body.code,
            name_en=body.nameEn,
            name_bn=body.nameBn,
            aliases=body.aliases,
            department=body.department,
            min_price_bdt=body.minPriceBdt,
            max_price_bdt=body.maxPriceBdt,
            source_name=body.sourceName,
            is_active=True,
            is_verified=True,
        )
        db.add(row)
    db.commit()
    db.refresh(row)
    _log("price_create", request=request, user=user, status="ok", started=started, code=row.code)
    return success_response(
        "Price row saved.",
        data={
            "code": row.code,
            "nameEn": row.name_en,
            "nameBn": row.name_bn,
            "department": row.department,
            "minPriceBdt": row.min_price_bdt,
            "maxPriceBdt": row.max_price_bdt,
            "sourceName": row.source_name,
        },
        status_code=201,
    )
