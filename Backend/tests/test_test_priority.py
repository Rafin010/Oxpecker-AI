"""Tests for টেস্ট যাচাই (Prescription Test Priority System) — backend."""
from __future__ import annotations

import base64
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.test_priority import get_current_user
from app.core.database import get_db
from app.models.base import Base
import app.models  # noqa: F401  (register all ORM mappers/relationships)
from app.models.test_priority import DiagnosticTestPrice, PrescriptionTestAnalysisRecord
from app.models.user import User
from app.schemas.test_priority import (
    DiagnosticTestPriceCreate,
    ExtractedTestItemSchema,
    TestAnalyzeRequest,
    TestPriorityResultSchema,
)
from app.services.test_priority_service import (
    DISCLAIMER_BN,
    LOW_CONFIDENCE_THRESHOLD,
    REVIEW_DISCUSSION_BN,
    UNSURE_NAME_BN,
    build_classification_prompt,
    classify_prescription_tests,
    extract_candidate_test_lines,
    lookup_db_test_price_range,
    rate_limiter,
    sanitize_reason_and_priority,
    validate_base64_image_bytes,
)
from main import app

# ---------------------------------------------------------------------------
# Test database
# ---------------------------------------------------------------------------
engine = create_engine(
    "sqlite://",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


@pytest.fixture()
def db():
    Base.metadata.create_all(bind=engine)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)


@pytest.fixture()
def user(db):
    u = User(
        id=uuid.uuid4(),
        email=f"patient-{uuid.uuid4().hex[:8]}@test.local",
        full_name="Test Patient",
        hashed_password="x",
        role="patient",
        is_active=True,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


@pytest.fixture()
def admin(db):
    u = User(
        id=uuid.uuid4(),
        email=f"admin-{uuid.uuid4().hex[:8]}@test.local",
        full_name="Test Admin",
        hashed_password="x",
        role="admin",
        is_active=True,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return u


@pytest.fixture()
def client(db, user):
    def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_current_user] = lambda: user
    rate_limiter.reset()
    c = TestClient(app)
    yield c
    app.dependency_overrides.clear()
    rate_limiter.reset()


SAMPLE_TEXT = """Dr. Example Rahman
Patient: Rahim, Age: 34, Sex: Male
Chief Complaint: Fever and body ache for 3 days
Investigations:
- CBC
- Dengue NS1 Antigen
- HbA1c
- Lipid Profile
- USG Whole Abdomen
Advice:
- Tab. Napa 500 mg 1+1+1 after meal
- Plenty of fluids
Follow up after 3 days
"""


# ---------------------------------------------------------------------------
# Schema validation
# ---------------------------------------------------------------------------
def test_schema_accepts_valid_analyze_request():
    req = TestAnalyzeRequest(rawText="CBC\nHbA1c", patientAge=34, patientSex="Male", consent=True)
    assert req.patientAge == 34


def test_schema_rejects_empty_payload_and_bad_priority():
    with pytest.raises(ValueError):
        TestAnalyzeRequest()
    with pytest.raises(ValueError):
        TestAnalyzeRequest(rawText="CBC", consent=False)
    with pytest.raises(ValueError):
        ExtractedTestItemSchema(
            id="t1",
            nameEn="CBC",
            nameBn="সিবিসি",
            reasonBn="কারণ",
            priority="unnecessary",  # type: ignore[arg-type]
            confidence=0.9,
            sourceText="CBC",
        )


def test_schema_rejects_inverted_cost_range():
    with pytest.raises(ValueError):
        ExtractedTestItemSchema(
            id="t1",
            nameEn="CBC",
            nameBn="সিবিসি",
            reasonBn="কারণ",
            priority="must",
            confidence=0.9,
            sourceText="CBC",
            costRangeBdt=[600, 400],
        )


def test_price_schema_rejects_inverted_bounds():
    with pytest.raises(ValueError):
        DiagnosticTestPriceCreate(
            code="TST-X",
            nameEn="Test X",
            minPriceBdt=500,
            maxPriceBdt=200,
            sourceName="Real Lab",
        )


def test_validate_base64_rejects_invalid_payload():
    with pytest.raises(ValueError):
        validate_base64_image_bytes("not-base64!!!")
    png = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 64).decode()
    data, mime = validate_base64_image_bytes(png)
    assert mime == "image/png" and data.startswith(b"\x89PNG")


# ---------------------------------------------------------------------------
# Classification mapping
# ---------------------------------------------------------------------------
def test_extract_candidate_test_lines_reads_tests_section():
    lines = extract_candidate_test_lines(SAMPLE_TEXT)
    texts = [line["text"] for line in lines]
    assert any("CBC" in t for t in texts)
    assert any("Dengue NS1" in t for t in texts)
    assert not any("Napa" in t for t in texts)


def test_classification_maps_all_four_priorities():
    tests, emergency, _ = classify_prescription_tests(
        db=None,
        raw_text=SAMPLE_TEXT,
        patient_age=34,
        patient_sex="Male",
        chief_complaint="Fever and body ache",
    )
    by_name = {t["nameEn"]: t for t in tests}
    assert by_name["Complete Blood Count (CBC)"]["priority"] == "must"
    assert by_name["Dengue NS1 Antigen"]["priority"] == "must"
    assert by_name["HbA1c"]["priority"] == "needed"
    # Lipid Profile is optional by default but unrelated to "fever" → flagged for doctor review
    assert by_name["Lipid Profile"]["priority"] == "review"
    assert REVIEW_DISCUSSION_BN in by_name["Lipid Profile"]["reasonBn"]
    assert by_name["USG Whole Abdomen"]["priority"] == "needed"
    assert not emergency

    for item in tests:
        assert item["nameBn"] and item["reasonBn"]
        assert item["priority"] in ("must", "needed", "optional", "review")
        assert 0.0 <= item["confidence"] <= 1.0
        assert item["costRangeBdt"] is None  # no DB prices → never invented

    # Without a recorded complaint, the optional default is preserved.
    tests_no_ctx, _, _ = classify_prescription_tests(db=None, raw_text="Investigations:\n- Lipid Profile")
    assert tests_no_ctx[0]["priority"] == "optional"


def test_unknown_test_goes_to_review_with_doctor_discussion():
    tests, _, _ = classify_prescription_tests(
        db=None,
        ocr_items=[{"text": "Special Hormone Assay Panel", "confidence": 0.9}],
    )
    assert len(tests) == 1
    item = tests[0]
    assert item["priority"] == "review"
    assert UNSURE_NAME_BN in item["reasonBn"]
    assert REVIEW_DISCUSSION_BN in item["reasonBn"]


def test_low_confidence_line_goes_to_review_and_is_never_dropped():
    tests, _, _ = classify_prescription_tests(
        db=None,
        ocr_items=[
            {"text": "[unclear] ???", "confidence": 0.25},
            {"text": "S. Creatinine", "confidence": LOW_CONFIDENCE_THRESHOLD - 0.05},
        ],
    )
    assert len(tests) == 2
    for item in tests:
        assert item["priority"] == "review"
        assert item["nameBn"] == UNSURE_NAME_BN
        assert item["sourceText"]
        assert item["confidence"] < LOW_CONFIDENCE_THRESHOLD
        assert "নিশ্চিত নই" in item["reasonBn"]


def test_duplicate_test_flagged_as_review_not_unnecessary():
    tests, _, _ = classify_prescription_tests(
        db=None,
        ocr_items=[
            {"text": "CBC", "confidence": 0.95},
            {"text": "Complete Blood Count", "confidence": 0.95},
        ],
    )
    assert tests[0]["priority"] == "must"
    assert tests[1]["priority"] == "review"
    assert REVIEW_DISCUSSION_BN in tests[1]["reasonBn"]
    assert "অপ্রয়োজনীয়" not in tests[1]["reasonBn"]


def test_forbidden_wording_is_sanitized_and_never_advises_skipping():
    priority, reason = sanitize_reason_and_priority("must", "এই টেস্ট অপ্রয়োজনীয়, বাদ দিন", 0.95)
    assert priority == "review"
    assert "অপ্রয়োজনীয়" not in reason
    assert "বাদ দিন" not in reason
    assert REVIEW_DISCUSSION_BN in reason

    priority2, reason2 = sanitize_reason_and_priority("must", "রক্ত পরীক্ষা", 0.95)
    assert priority2 == "must" and reason2 == "রক্ত পরীক্ষা"

    priority3, reason3 = sanitize_reason_and_priority("review", "দরকার নেই", 0.95)
    assert priority3 == "review"
    assert REVIEW_DISCUSSION_BN in reason3
    assert "দরকার নেই" not in reason3


def test_review_reason_always_contains_discussion_phrase():
    _, reason = sanitize_reason_and_priority("review", "কিছু একটা কারণ", 0.9)
    assert REVIEW_DISCUSSION_BN in reason


def test_emergency_text_sets_banner():
    tests, emergency, message = classify_prescription_tests(
        db=None,
        raw_text="Investigations:\n- Troponin-I\n- ECG\nChest pain since morning",
    )
    assert emergency is True
    assert message and "৯৯৯" in message
    assert any(t["nameEn"] == "Troponin-I" for t in tests)


def test_prompt_includes_patient_context_and_safety_rules():
    prompt = build_classification_prompt(
        patient_age=52,
        patient_sex="Female",
        chief_complaint="Chest discomfort",
        diagnosis="Suspected angina",
        ocr_lines=["ECG", "Lipid Profile"],
    )
    assert "Age: 52" in prompt
    assert "Sex: Female" in prompt
    assert "Chief complaint: Chest discomfort" in prompt
    assert "Written diagnosis/impression: Suspected angina" in prompt
    assert "must" in prompt and "needed" in prompt and "optional" in prompt and "review" in prompt
    assert "NEVER call any test" in prompt
    assert REVIEW_DISCUSSION_BN in prompt
    assert "নিশ্চিত নই" in prompt


# ---------------------------------------------------------------------------
# DB-only price lookup
# ---------------------------------------------------------------------------
def test_price_lookup_uses_only_verified_db_rows(db):
    db.add(DiagnosticTestPrice(
        code="TST-CBC",
        name_en="Complete Blood Count (CBC)",
        name_bn="সিবিসি",
        aliases=["cbc", "complete blood count"],
        min_price_bdt=400,
        max_price_bdt=650,
        source_name="Verified Local Lab Price List 2026",
    ))
    db.add(DiagnosticTestPrice(
        code="TST-OLD",
        name_en="Old Test",
        aliases=["old test"],
        min_price_bdt=100,
        max_price_bdt=200,
        source_name="Unverified",
        is_verified=False,
    ))
    db.commit()

    cost, source = lookup_db_test_price_range(db, "Complete Blood Count (CBC)", "CBC")
    assert cost == [400, 650]
    assert source == "Verified Local Lab Price List 2026"

    missing_cost, missing_source = lookup_db_test_price_range(db, "Special Assay", "Special Assay")
    assert missing_cost is None and missing_source is None

    unverified_cost, _ = lookup_db_test_price_range(db, "Old Test", "Old Test")
    assert unverified_cost is None


def test_classification_attaches_db_price_only_when_real(db):
    db.add(DiagnosticTestPrice(
        code="TST-CBC",
        name_en="Complete Blood Count (CBC)",
        aliases=["cbc"],
        min_price_bdt=400,
        max_price_bdt=600,
        source_name="Verified Lab List",
    ))
    db.commit()
    tests, _, _ = classify_prescription_tests(db=db, raw_text="Investigations:\n- CBC\n- HbA1c")
    by_name = {t["nameEn"]: t for t in tests}
    assert by_name["Complete Blood Count (CBC)"]["costRangeBdt"] == [400, 600]
    assert by_name["HbA1c"]["costRangeBdt"] is None


# ---------------------------------------------------------------------------
# API tests: auth, owner-scope, validation, save, prices, rate limit
# ---------------------------------------------------------------------------
def test_analyze_requires_authentication(db):
    app.dependency_overrides[get_db] = lambda: (yield db)
    app.dependency_overrides.pop(get_current_user, None)
    client = TestClient(app)
    try:
        res = client.post("/api/v1/test-jachai/analyze", json={"rawText": "CBC"})
        assert res.status_code == 401
        body = res.json()
        assert body["success"] is False and body["data"] is None
    finally:
        app.dependency_overrides.clear()


def test_analyze_rejects_invalid_input(client):
    res = client.post("/api/v1/test-jachai/analyze", json={})
    assert res.status_code == 422
    assert res.json()["success"] is False

    res2 = client.post("/api/v1/test-jachai/analyze", json={"rawText": "CBC", "mimeType": "application/x-msdownload"})
    assert res2.status_code == 422

    res3 = client.post("/api/v1/test-jachai/analyze", json={"imageBase64": "data:image/png;base64,AAAA"})
    assert res3.status_code == 422


def test_analyze_saves_and_returns_structured_result(client, db, user):
    res = client.post(
        "/api/v1/test-jachai/analyze",
        json={
            "rawText": SAMPLE_TEXT,
            "patientAge": 34,
            "patientSex": "Male",
            "chiefComplaint": "Fever and body ache",
            "medicines": [{"brandName": "Napa", "dose": "1+1+1"}],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["success"] is True
    data = body["data"]

    parsed = TestPriorityResultSchema.model_validate(data)
    assert parsed.patientId == str(user.id)
    assert parsed.disclaimerBn == DISCLAIMER_BN
    assert len(parsed.tests) == 5
    assert parsed.medicines == [{"brandName": "Napa", "dose": "1+1+1"}]
    assert set(parsed.includedTestIds) == {
        t.id for t in parsed.tests if t.priority in ("must", "needed")
    }
    assert parsed.savedToHealthId is False

    record = db.get(PrescriptionTestAnalysisRecord, data["id"])
    assert record is not None and record.owner_id == str(user.id)


def test_owner_scope_blocks_other_patients(client, db, user):
    created = client.post("/api/v1/test-jachai/analyze", json={"rawText": SAMPLE_TEXT}).json()["data"]
    analysis_id = created["id"]

    other = User(
        id=uuid.uuid4(),
        email="other@test.local",
        full_name="Other Patient",
        hashed_password="x",
        role="patient",
        is_active=True,
    )
    db.add(other)
    db.commit()

    app.dependency_overrides[get_current_user] = lambda: other
    res = client.get(f"/api/v1/test-jachai/analyses/{analysis_id}")
    assert res.status_code == 403
    assert res.json()["success"] is False

    listed = client.get("/api/v1/test-jachai/analyses").json()["data"]["analyses"]
    assert listed == []

    app.dependency_overrides[get_current_user] = lambda: user
    listed_own = client.get("/api/v1/test-jachai/analyses").json()["data"]["analyses"]
    assert [a["id"] for a in listed_own] == [analysis_id]


def test_selection_and_save_to_health_id(client, db, user):
    created = client.post("/api/v1/test-jachai/analyze", json={"rawText": SAMPLE_TEXT}).json()["data"]
    analysis_id = created["id"]
    must_id = next(t["id"] for t in created["tests"] if t["priority"] == "must")
    optional_id = next(t["id"] for t in created["tests"] if t["priority"] == "optional")

    bad = client.patch(
        f"/api/v1/test-jachai/analyses/{analysis_id}/selection",
        json={"includedTestIds": ["does-not-exist"]},
    )
    assert bad.status_code == 422

    sel = client.patch(
        f"/api/v1/test-jachai/analyses/{analysis_id}/selection",
        json={"includedTestIds": [must_id, optional_id]},
    )
    assert sel.status_code == 200
    assert set(sel.json()["data"]["includedTestIds"]) == {must_id, optional_id}

    saved = client.post(
        f"/api/v1/test-jachai/analyses/{analysis_id}/save",
        json={"includedTestIds": [must_id], "healthPassCardId": "card-123"},
    )
    assert saved.status_code == 200
    data = saved.json()["data"]
    assert data["savedToHealthId"] is True
    assert data["healthPassCardId"] == "card-123"
    assert data["includedTestIds"] == [must_id]

    saved_list = client.get("/api/v1/test-jachai/analyses?saved_only=true").json()["data"]["analyses"]
    assert [a["id"] for a in saved_list] == [analysis_id]

    reopened = client.get(f"/api/v1/test-jachai/analyses/{analysis_id}").json()["data"]
    assert reopened["tests"] == created["tests"]


def test_prices_endpoint_and_admin_only_create(client, db, admin):
    create = client.post(
        "/api/v1/test-jachai/prices",
        json={
            "code": "TST-CBC",
            "nameEn": "Complete Blood Count (CBC)",
            "aliases": ["cbc"],
            "minPriceBdt": 400,
            "maxPriceBdt": 600,
            "sourceName": "Verified Lab List",
        },
    )
    assert create.status_code == 403

    app.dependency_overrides[get_current_user] = lambda: admin
    created = client.post(
        "/api/v1/test-jachai/prices",
        json={
            "code": "TST-CBC",
            "nameEn": "Complete Blood Count (CBC)",
            "nameBn": "সিবিসি",
            "aliases": ["cbc"],
            "department": "Hematology",
            "minPriceBdt": 400,
            "maxPriceBdt": 600,
            "sourceName": "Verified Lab List",
        },
    )
    assert created.status_code == 201

    listed = client.get("/api/v1/test-jachai/prices?q=cbc")
    assert listed.status_code == 200
    prices = listed.json()["data"]["prices"]
    assert len(prices) == 1
    assert prices[0]["minPriceBdt"] == 400 and prices[0]["maxPriceBdt"] == 600


def test_analyze_is_rate_limited(client):
    original = rate_limiter.max_requests
    rate_limiter.max_requests = 2
    try:
        rate_limiter.reset()
        first = client.post("/api/v1/test-jachai/analyze", json={"rawText": "CBC"})
        second = client.post("/api/v1/test-jachai/analyze", json={"rawText": "CBC"})
        third = client.post("/api/v1/test-jachai/analyze", json={"rawText": "CBC"})
        assert first.status_code == 200 and second.status_code == 200
        assert third.status_code == 429
        assert third.json()["success"] is False
    finally:
        rate_limiter.max_requests = original
        rate_limiter.reset()
