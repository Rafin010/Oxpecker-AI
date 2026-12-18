"""Classification, safety enforcement, real DB price lookup, and sliding-window rate limiting
for Prescription Test Priority System ("টেস্ট যাচাই").
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import re
import threading
import time
import urllib.request
from collections import deque
from dataclasses import dataclass
from typing import Any, Optional, Sequence
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.logging import get_logger
from app.models.test_priority import DiagnosticTestPrice

logger = get_logger(__name__)

DISCLAIMER_BN = (
    "এই তালিকা শুধু বোঝার জন্য। কোন টেস্ট করবেন বা বাদ দেবেন, সেই সিদ্ধান্ত সবসময় আপনার ডাক্তারের।"
)
REVIEW_DISCUSSION_BN = "এই টেস্টটি নিয়ে ডাক্তারের সাথে একবার কথা বলে নিন"
LOW_CONFIDENCE_REASON_BN = (
    "হাতের লেখা বা স্ক্যান অস্পষ্ট হওয়ায় নিশ্চিত নই — এই টেস্টটি নিয়ে ডাক্তারের সাথে একবার কথা বলে নিন"
)
UNSURE_NAME_BN = "নিশ্চিত নই"
EMERGENCY_BANNER_BN = (
    "জরুরি সতর্কতা: প্রেসক্রিপশনের তথ্য অনুযায়ী দ্রুত জরুরি চিকিৎসা বা ডাক্তারের পরামর্শ নেওয়া প্রয়োজন হতে পারে। "
    "দেরি না করে নিকটস্থ হাসপাতালের জরুরি বিভাগে যান অথবা ৯৯৯-এ কল করুন।"
)

MAX_IMAGE_BYTES = 15 * 1024 * 1024
LOW_CONFIDENCE_THRESHOLD = 0.55

FORBIDDEN_PHRASES_RE = re.compile(
    r"(অপ্রয়োজনীয়|অপ্রয়োজনীয়|দরকার\s*নেই|প্রয়োজন\s*নেই|প্রয়োজন\s*নেই|করবেন\s*না|করার\s*দরকার\s*নেই|"
    r"বাদ\s*দিন|unnecessary|not\s*needed|do\s*not\s*do|skip\s*this\s*test|you\s*have\s+[a-z\s]+disease|"
    r"change\s*dose|stop\s*taking)",
    re.IGNORECASE,
)

EMERGENCY_TEXT_RE = re.compile(
    r"(troponin|d-?dimer|abg|arterial\s*blood\s*gas|ct\s*(?:head|brain)\s*(?:stat|urgent)|"
    r"\bstat\b|chest\s*pain|acute\s*(?:mi|coronary|abdomen|stroke)|sepsis|unconscious|"
    r"বুকে\s*ব্যথা|শ্বাসকষ্ট|অজ্ঞান|জরুরি|খিঁচুনি|স্ট্রোক|হার্ট\s*অ্যাটাক)",
    re.IGNORECASE,
)

MEDICINE_LINE_RE = re.compile(
    r"^(\s*(?:tab|cap|syr|susp|inj|drop|drops|ointment|cream|gel|inhaler|spray|suppository|oral|rx)\b|\s*\d+\s*\+\s*\d+\s*\+\s*\d+)",
    re.IGNORECASE,
)

LOW_QUALITY_LINE_RE = re.compile(r"(\?\?\?|\[unclear\]|\[illegible\]|\[blurry\]|অস্পষ্ট|পড়া যায় না|illegible)", re.IGNORECASE)


@dataclass(frozen=True)
class CanonicalTestSpec:
    canonical_en: str
    name_bn: str
    aliases: tuple[str, ...]
    default_priority: str  # must | needed | optional | review
    default_reason_bn: str
    relevant_complaints: tuple[str, ...] = ()


KNOWN_TEST_PROFILES: tuple[CanonicalTestSpec, ...] = (
    CanonicalTestSpec(
        canonical_en="Complete Blood Count (CBC)",
        name_bn="রক্তের সম্পূর্ণ গণনা পরীক্ষা",
        aliases=("cbc", "complete blood count", "cbc with esr", "tc dc hb esr", "hb%"),
        default_priority="must",
        default_reason_bn="সংক্রমণ, রক্তাল্পতা বা জ্বরের কারণ বোঝার জন্য মৌলিক পরীক্ষা",
        relevant_complaints=("fever", "infection", "weakness", "dengue", "anemia", "জ্বর", "দুর্বলতা"),
    ),
    CanonicalTestSpec(
        canonical_en="Dengue NS1 Antigen",
        name_bn="ডেঙ্গু এনএস১ অ্যান্টিজেন পরীক্ষা",
        aliases=("dengue ns1", "ns1", "ns1 antigen", "dengue"),
        default_priority="must",
        default_reason_bn="জ্বরের শুরুতেই ডেঙ্গু সংক্রমণ নিশ্চিত করার জন্য জরুরি",
        relevant_complaints=("fever", "dengue", "body ache", "জ্বর", "গায়ে ব্যথা"),
    ),
    CanonicalTestSpec(
        canonical_en="Troponin-I",
        name_bn="হৃদপিণ্ডের ট্রপোনিন-আই পরীক্ষা",
        aliases=("troponin", "troponin i", "troponin-i", "hs-troponin"),
        default_priority="must",
        default_reason_bn="বুকে ব্যথায় হৃদযন্ত্রের জরুরি ঝুঁকি যাচাইয়ের জন্য আবশ্যক",
        relevant_complaints=("chest pain", "breathless", "বুকে ব্যথা", "শ্বাসকষ্ট"),
    ),
    CanonicalTestSpec(
        canonical_en="ECG (Electrocardiogram)",
        name_bn="ইসিজি (হৃদস্পন্দন পরীক্ষা)",
        aliases=("ecg", "ekg", "electrocardiogram", "12 lead ecg"),
        default_priority="must",
        default_reason_bn="হৃদপিণ্ডের ছন্দ ও জরুরি সমস্যা দ্রুত শনাক্ত করার জন্য",
        relevant_complaints=("chest pain", "palpitation", "hypertension", "বুকে ব্যথা", "বুক ধড়ফড়"),
    ),
    CanonicalTestSpec(
        canonical_en="HbA1c",
        name_bn="৩ মাসের গড় রক্তের শর্করা",
        aliases=("hba1c", "glycated hemoglobin", "a1c"),
        default_priority="needed",
        default_reason_bn="গত তিন মাসের ডায়াবেটিস নিয়ন্ত্রণের মাত্রা দেখার জন্য",
        relevant_complaints=("diabetes", "sugar", "polyuria", "ডায়াবেটিস"),
    ),
    CanonicalTestSpec(
        canonical_en="Fasting Blood Sugar (FBS)",
        name_bn="খালি পেটে রক্তের শর্করা",
        aliases=("fbs", "rbs", "fasting blood sugar", "random blood sugar", "blood glucose"),
        default_priority="must",
        default_reason_bn="তাৎক্ষণিক রক্তে শর্করার পরিমাণ নির্ণয়ের জন্য",
        relevant_complaints=("diabetes", "sugar", "ডায়াবেটিস"),
    ),
    CanonicalTestSpec(
        canonical_en="Serum Creatinine",
        name_bn="সিরাম ক্রিয়েটিনিন (কিডনি ফাংশন)",
        aliases=("s. creatinine", "serum creatinine", "creatinine", "rft", "renal function"),
        default_priority="needed",
        default_reason_bn="ওষুধ ও শরীরের স্বাভাবিক কার্যকারিতার জন্য কিডনির অবস্থা দেখতে",
        relevant_complaints=("kidney", "edema", "hypertension", "diabetes", "কিডনি", "প্রেসার"),
    ),
    CanonicalTestSpec(
        canonical_en="SGPT / ALT (Liver Function)",
        name_bn="এসজিপিটি (লিভার ফাংশন পরীক্ষা)",
        aliases=("sgpt", "alt", "ast", "sgot", "lft", "liver function"),
        default_priority="needed",
        default_reason_bn="লিভারের প্রদাহ বা এনজাইমের মাত্রা যাচাইয়ের জন্য",
        relevant_complaints=("jaundice", "abdominal", "liver", "fever", "জন্ডিস", "পেটে ব্যথা"),
    ),
    CanonicalTestSpec(
        canonical_en="Urine Routine Examination (Urine R/E)",
        name_bn="প্রস্রাবের সাধারণ পরীক্ষা",
        aliases=("urine r/e", "urine re", "urine rme", "urine routine"),
        default_priority="needed",
        default_reason_bn="প্রস্রাবের সংক্রমণ বা কিডনির প্রাথমিক সমস্যা বুঝতে",
        relevant_complaints=("fever", "burning micturition", "uti", "জ্বর", "প্রস্রাবে জ্বালাপোড়া"),
    ),
    CanonicalTestSpec(
        canonical_en="Chest X-Ray (CXR P/A)",
        name_bn="বুকের এক্স-রে",
        aliases=("cxr", "chest x-ray", "x-ray chest", "cxr p/a"),
        default_priority="needed",
        default_reason_bn="ফুসফুসের সংক্রমণ, কাশি বা শ্বাসকষ্টের কারণ নির্ণয়ের জন্য",
        relevant_complaints=("cough", "fever", "chest", "breath", "কাশি", "শ্বাসকষ্ট"),
    ),
    CanonicalTestSpec(
        canonical_en="Lipid Profile",
        name_bn="রক্তের চর্বি (কোলেস্টেরল) পরীক্ষা",
        aliases=("lipid profile", "cholesterol", "triglyceride", "fasting lipid"),
        default_priority="optional",
        default_reason_bn="দীর্ঘমেয়াদী হৃদরোগ ও চর্বির ঝুঁকি মূল্যায়নের সহায়ক পরীক্ষা",
        relevant_complaints=("cholesterol", "hypertension", "diabetes", "obesity", "প্রেসার"),
    ),
    CanonicalTestSpec(
        canonical_en="TSH / Thyroid Profile",
        name_bn="থাইরয়েড হরমোন পরীক্ষা",
        aliases=("tsh", "ft4", "ft3", "thyroid"),
        default_priority="optional",
        default_reason_bn="থাইরয়েড হরমোনের ভারসাম্য পরীক্ষা করার সহায়ক টেস্ট",
        relevant_complaints=("thyroid", "weight", "fatigue", "neck", "থাইরয়েড"),
    ),
    CanonicalTestSpec(
        canonical_en="Vitamin D (25-OH)",
        name_bn="ভিটামিন ডি মাত্রা পরীক্ষা",
        aliases=("vitamin d", "25-oh vitamin d", "vit d"),
        default_priority="optional",
        default_reason_bn="হাড় ও ভিটামিনের ঘাটতি আছে কি না তা পরে দেখে নেওয়া যায়",
        relevant_complaints=("bone", "joint", "fatigue", "হাঁটু", "কোমর"),
    ),
    CanonicalTestSpec(
        canonical_en="Vitamin B12",
        name_bn="ভিটামিন বি-১২ পরীক্ষা",
        aliases=("vitamin b12", "vit b12", "b12"),
        default_priority="optional",
        default_reason_bn="স্নায়ু ও দুর্বলতার কারণ বুঝতে সহায়ক ভিটামিন পরীক্ষা",
        relevant_complaints=("neuropathy", "tingling", "fatigue", "দুর্বলতা"),
    ),
    CanonicalTestSpec(
        canonical_en="USG Whole Abdomen",
        name_bn="পুরো পেটের আল্ট্রাসনোগ্রাম",
        aliases=("usg", "ultrasound", "usg whole abdomen", "ultrasonography"),
        default_priority="needed",
        default_reason_bn="লিভার, পিত্তথলি, কিডনি ও পেটের অঙ্গসমূহ সরাসরি দেখার জন্য",
        relevant_complaints=("abdominal", "pain", "gallbladder", "kidney", "পেটে ব্যথা"),
    ),
)


class SlidingWindowRateLimiter:
    """Thread-safe sliding window rate limiter backed by in-memory deque."""

    def __init__(self, max_requests: int = 20, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}

    def check(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            bucket = self._buckets.setdefault(key, deque())
            while bucket and bucket[0] < cutoff:
                bucket.popleft()
            if len(bucket) >= self.max_requests:
                retry_after = max(1, int(self.window_seconds - (now - bucket[0])))
                return False, retry_after
            bucket.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


rate_limiter = SlidingWindowRateLimiter(max_requests=25, window_seconds=60)


def normalize_test_token(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def validate_base64_image_bytes(image_b64: str) -> tuple[bytes, str]:
    raw = image_b64.strip()
    declared_mime = "image/png"
    m = re.match(r"^data:([^;]+);base64,([\s\S]+)$", raw, re.IGNORECASE)
    if m:
        declared_mime = m.group(1).strip().lower()
        raw = m.group(2).strip()
    try:
        decoded = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("Invalid base64 image payload.") from exc
    if not decoded or len(decoded) > MAX_IMAGE_BYTES:
        raise ValueError("Uploaded file must be between 1 byte and 15 MB.")
    if decoded.startswith(b"\xff\xd8\xff"):
        return decoded, "image/jpeg"
    if decoded.startswith(b"\x89PNG\r\n\x1a\n"):
        return decoded, "image/png"
    if decoded[:4] == b"RIFF" and decoded[8:12] == b"WEBP":
        return decoded, "image/webp"
    if decoded.startswith(b"%PDF-"):
        return decoded, "application/pdf"
    if declared_mime in ("image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"):
        raise ValueError("File signature does not match supported image or PDF headers.")
    raise ValueError("Unsupported file format.")


def build_classification_prompt(
    *,
    patient_age: Optional[int],
    patient_sex: Optional[str],
    chief_complaint: Optional[str],
    diagnosis: Optional[str],
    ocr_lines: Sequence[str],
) -> str:
    patient_ctx = []
    if patient_age is not None:
        patient_ctx.append(f"Age: {patient_age}")
    if patient_sex:
        patient_ctx.append(f"Sex: {patient_sex}")
    if chief_complaint:
        patient_ctx.append(f"Chief complaint: {chief_complaint}")
    if diagnosis:
        patient_ctx.append(f"Written diagnosis/impression: {diagnosis}")

    joined_ctx = " | ".join(patient_ctx) if patient_ctx else "No extra patient demographic or complaint recorded."
    lines_block = "\n".join(f"- {ln}" for ln in ocr_lines) if ocr_lines else "(No text lines)"

    return f"""You are a clinical prescription test-triage assistant in Bangladesh for Oxpecker AI ("টেস্ট যাচাই").
Patient context: {joined_ctx}

STRICT SAFETY RULES:
1. Classify each prescribed investigation into one of ONLY 4 priorities: "must", "needed", "optional", "review".
2. Write `nameBn` and `reasonBn` (1 simple Bengali sentence explaining why the doctor may have ordered it).
3. Flag duplicate tests OR tests clearly unrelated to the recorded chief complaint as priority "review" (NEVER call any test "unnecessary" / "অপ্রয়োজনীয়" and NEVER advise skipping a doctor's test).
4. For ANY item in priority "review", ALWAYS include the exact phrase: "{REVIEW_DISCUSSION_BN}".
5. NEVER diagnose a condition, NEVER suggest treatment or medicines, NEVER change medicine dosages, NEVER invent prices.
6. If handwriting/OCR is uncertain or ambiguous, mark confidence < 0.55, set priority "review", say "নিশ্চিত নই" in reasonBn, and preserve exact OCR line in sourceText.

Extracted prescription lines:
{lines_block}

Return strict JSON array under key "tests" with fields:
nameEn, nameBn, reasonBn, priority, confidence (0.0-1.0), sourceText."""


def sanitize_reason_and_priority(
    priority: str,
    reason_bn: str,
    confidence: float,
) -> tuple[str, str]:
    clean_priority = priority if priority in ("must", "needed", "optional", "review") else "review"
    clean_reason = (reason_bn or "").strip()

    if confidence < LOW_CONFIDENCE_THRESHOLD or LOW_QUALITY_LINE_RE.search(clean_reason):
        return "review", LOW_CONFIDENCE_REASON_BN

    if not clean_reason or FORBIDDEN_PHRASES_RE.search(clean_reason):
        if clean_priority == "review":
            return "review", f"এই টেস্টটির কারণ {UNSURE_NAME_BN} — {REVIEW_DISCUSSION_BN}।"
        return "review", f"চিকিৎসকের পরামর্শ অনুযায়ী যাচাইয়ের জন্য — {REVIEW_DISCUSSION_BN}।"

    if clean_priority == "review" and REVIEW_DISCUSSION_BN not in clean_reason:
        clean_reason = f"{clean_reason.rstrip('।.')} — {REVIEW_DISCUSSION_BN}।"

    return clean_priority, clean_reason


def sanitize_name_bn(name_bn: str, confidence: float) -> str:
    """Never allow unsafe wording in the Bengali test label; fall back to an honest label."""
    clean = (name_bn or "").strip()
    if confidence < LOW_CONFIDENCE_THRESHOLD or not clean or FORBIDDEN_PHRASES_RE.search(clean):
        return UNSURE_NAME_BN
    return clean[:255]


def ocr_prescription_image(image_b64: str, mime_type: str) -> Optional[str]:
    """Best-effort OCR through Azure OpenAI vision when configured. Returns raw visible text only."""
    azure_key = (os.getenv("AZURE_OPENAI_API_KEY") or "").strip()
    azure_endpoint = (os.getenv("AZURE_OPENAI_ENDPOINT") or "").strip().rstrip("/")
    deployment = os.getenv("AZURE_OPENAI_DEPLOYMENT") or "gpt-4o-mini"
    api_version = os.getenv("AZURE_OPENAI_API_VERSION") or "2024-08-01-preview"
    if not (azure_key and azure_endpoint):
        return None
    data_url = image_b64 if image_b64.startswith("data:") else f"data:{mime_type};base64,{image_b64}"
    prompt = (
        "Transcribe every visible line of this doctor's prescription exactly as written, one line per line, "
        "preserving the tests/investigations section, headings, numbers and Bengali text. "
        "Do not diagnose, do not add explanations, do not invent unreadable text — mark unclear parts as [unclear]."
    )
    try:
        url = f"{azure_endpoint}/openai/deployments/{deployment}/chat/completions?api-version={api_version}"
        payload = json.dumps({
            "messages": [
                {"role": "system", "content": "You are a careful prescription OCR transcriber. Output plain text only."},
                {"role": "user", "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ]},
            ],
            "max_completion_tokens": 1500,
        }).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json", "api-key": azure_key},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
            return str(content).strip() or None
    except Exception as exc:
        logger.warning("OCR transcription fallback triggered: %s", type(exc).__name__)
        return None


def lookup_db_test_price_range(
    db: Optional[Session],
    name_en: str,
    source_text: str,
) -> tuple[Optional[list[int]], Optional[str]]:
    """Query ONLY real rows from diagnostic_test_prices table. Never invent prices."""
    if db is None:
        return None, None
    rows = db.execute(
        select(DiagnosticTestPrice).where(
            DiagnosticTestPrice.is_active == True,
            DiagnosticTestPrice.is_verified == True,
        )
    ).scalars().all()
    if not rows:
        return None, None

    target_en = normalize_test_token(name_en)
    target_src = normalize_test_token(source_text)

    best_row: Optional[DiagnosticTestPrice] = None
    best_score = 0

    for row in rows:
        candidates = [row.name_en, row.code]
        if isinstance(row.aliases, list):
            candidates.extend(str(a) for a in row.aliases)
        for cand in candidates:
            norm_cand = normalize_test_token(cand)
            if not norm_cand:
                continue
            if norm_cand == target_en or norm_cand == target_src:
                best_row = row
                best_score = 100
                break
            if len(norm_cand) >= 3 and (norm_cand in target_en or norm_cand in target_src or target_en in norm_cand):
                if 70 > best_score:
                    best_row = row
                    best_score = 70
        if best_score == 100:
            break

    if best_row is None:
        return None, None
    low = min(int(best_row.min_price_bdt), int(best_row.max_price_bdt))
    high = max(int(best_row.min_price_bdt), int(best_row.max_price_bdt))
    if low < 0 or high <= 0:
        return None, None
    return [low, high], best_row.source_name


def extract_candidate_test_lines(raw_text: str) -> list[dict[str, Any]]:
    lines = []
    in_tests_section = False
    for raw in (raw_text or "").splitlines():
        line = raw.strip("•-* \t\r")
        if not line:
            continue
        if re.match(r"^(investigations?|tests?|test\s*list|প্রেসক্রিপশন টেস্ট|পরীক্ষা)\s*[:\-]?", line, re.IGNORECASE):
            in_tests_section = True
            trailing = re.sub(r"^(investigations?|tests?|test\s*list|প্রেসক্রিপশন টেস্ট|পরীক্ষা)\s*[:\-]?\s*", "", line, flags=re.IGNORECASE).strip()
            if not trailing:
                continue
            line = trailing
        elif re.match(r"^(advice|follow\s*up|next\s*visit|signature|patient\s*name|date|chief\s*complaint|c/c|dx|diagnosis)\b", line, re.IGNORECASE):
            in_tests_section = False
            continue

        if MEDICINE_LINE_RE.match(line):
            continue
        if re.match(r"^(chief\s*complaint|c/c|dx|diagnosis|patient|age|sex|dr\.|date)\s*[:\-]", line, re.IGNORECASE):
            continue

        looks_like_test = in_tests_section or any(
            alias in normalize_test_token(line)
            for spec in KNOWN_TEST_PROFILES
            for alias in spec.aliases
        ) or bool(re.search(r"(x-?ray|usg|ultrasound|mri|ct\s*scan|ecg|echo|culture|biopsy|panel|profile|test|antigen|serum|urine|stool|blood|esr|crp|tsh|hba1c)", line, re.IGNORECASE))

        if looks_like_test:
            # Split comma/plus lists when clearly itemized unless parenthetical
            conf = 0.35 if LOW_QUALITY_LINE_RE.search(line) else 0.88
            lines.append({"text": line, "confidence": conf})

    return lines


def _match_profile(line_text: str) -> Optional[CanonicalTestSpec]:
    norm = normalize_test_token(line_text)
    best: Optional[CanonicalTestSpec] = None
    best_len = 0
    for spec in KNOWN_TEST_PROFILES:
        for alias in spec.aliases:
            if alias in norm and len(alias) > best_len:
                best = spec
                best_len = len(alias)
    return best


def _call_llm_classifier(prompt: str) -> Optional[list[dict[str, Any]]]:
    """Optional structured LLM enhancement using Azure OpenAI / Gemini / OpenAI env keys when present."""
    azure_key = os.getenv("AZURE_OPENAI_API_KEY") or ""
    azure_endpoint = (os.getenv("AZURE_OPENAI_ENDPOINT") or "").strip().rstrip("/")
    deployment = os.getenv("AZURE_OPENAI_DEPLOYMENT") or "gpt-4o-mini"
    api_version = os.getenv("AZURE_OPENAI_API_VERSION") or "2024-08-01-preview"

    if azure_key and azure_endpoint:
        try:
            url = f"{azure_endpoint}/openai/deployments/{deployment}/chat/completions?api-version={api_version}"
            payload = json.dumps({
                "messages": [
                    {"role": "system", "content": "Return valid JSON object with key 'tests'."},
                    {"role": "user", "content": prompt},
                ],
                "response_format": {"type": "json_object"},
                "max_completion_tokens": 1200,
            }).encode("utf-8")
            req = urllib.request.Request(
                url,
                data=payload,
                headers={"Content-Type": "application/json", "api-key": azure_key},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
                parsed = json.loads(content)
                if isinstance(parsed.get("tests"), list):
                    return parsed["tests"]
        except Exception as exc:
            logger.warning("LLM test classification fallback triggered: %s", type(exc).__name__)
    return None


def classify_prescription_tests(
    *,
    db: Optional[Session],
    ocr_items: Optional[list[dict[str, Any]]] = None,
    raw_text: Optional[str] = None,
    patient_age: Optional[int] = None,
    patient_sex: Optional[str] = None,
    chief_complaint: Optional[str] = None,
    diagnosis: Optional[str] = None,
    use_llm: bool = False,
) -> tuple[list[dict[str, Any]], bool, Optional[str]]:
    """Classify and enrich prescribed tests with strict safety rules & DB-only prices."""
    items = ocr_items if ocr_items is not None else extract_candidate_test_lines(raw_text or "")

    llm_by_source: dict[str, dict[str, Any]] = {}
    if use_llm and items:
        prompt = build_classification_prompt(
            patient_age=patient_age,
            patient_sex=patient_sex,
            chief_complaint=chief_complaint,
            diagnosis=diagnosis,
            ocr_lines=[str(it["text"]) for it in items],
        )
        llm_results = _call_llm_classifier(prompt) or []
        for row in llm_results:
            if isinstance(row, dict) and row.get("sourceText"):
                llm_by_source[str(row["sourceText"]).strip().lower()] = row

    complaint_text = f"{chief_complaint or ''} {diagnosis or ''}".strip().lower()
    seen_canonical: set[str] = set()
    classified: list[dict[str, Any]] = []

    for idx, entry in enumerate(items):
        source_text = str(entry.get("text") or "").strip()
        if not source_text:
            continue
        confidence = float(entry.get("confidence", 0.85))
        confidence = max(0.0, min(1.0, round(confidence, 2)))

        llm_item = llm_by_source.get(source_text.lower())
        profile = _match_profile(source_text)

        is_low_conf = confidence < LOW_CONFIDENCE_THRESHOLD or bool(LOW_QUALITY_LINE_RE.search(source_text))

        if is_low_conf:
            name_en = str(llm_item.get("nameEn") if llm_item else source_text).strip() or source_text
            name_bn = UNSURE_NAME_BN
            raw_priority = "review"
            raw_reason = LOW_CONFIDENCE_REASON_BN
        elif profile is not None:
            name_en = profile.canonical_en
            name_bn = str(llm_item.get("nameBn") if llm_item and llm_item.get("nameBn") else profile.name_bn)
            raw_priority = str(llm_item.get("priority") if llm_item else profile.default_priority)
            raw_reason = str(llm_item.get("reasonBn") if llm_item and llm_item.get("reasonBn") else profile.default_reason_bn)

            # Check duplicate test
            canonical_key = normalize_test_token(name_en)
            if canonical_key in seen_canonical:
                raw_priority = "review"
                raw_reason = f"প্রেসক্রিপশনে একই ধরনের টেস্ট একাধিকবার থাকতে পারে — {REVIEW_DISCUSSION_BN}।"
            seen_canonical.add(canonical_key)

            # Flag potentially unrelated optional test if complaint is explicitly known and mismatches
            if (
                complaint_text
                and raw_priority == "optional"
                and profile.relevant_complaints
                and not any(kw in complaint_text for kw in profile.relevant_complaints)
            ):
                raw_priority = "review"
                raw_reason = f"আপনার মূল সমস্যার সাথে সরাসরি সম্পর্ক নিশ্চিত নই — {REVIEW_DISCUSSION_BN}।"
        else:
            name_en = str(llm_item.get("nameEn") if llm_item and llm_item.get("nameEn") else source_text).strip()
            name_bn = str(llm_item.get("nameBn") if llm_item and llm_item.get("nameBn") else UNSURE_NAME_BN)
            canonical_key = normalize_test_token(name_en)
            if canonical_key and canonical_key in seen_canonical:
                raw_priority = "review"
                raw_reason = f"একই পরীক্ষা একাধিকবার লেখা থাকতে পারে — {REVIEW_DISCUSSION_BN}।"
            else:
                raw_priority = str(llm_item.get("priority") if llm_item else "review")
                raw_reason = str(
                    llm_item.get("reasonBn")
                    if llm_item and llm_item.get("reasonBn")
                    else f"এই পরীক্ষাটির প্রয়োজনীয়তা সম্পর্কে {UNSURE_NAME_BN} — {REVIEW_DISCUSSION_BN}।"
                )
            if canonical_key:
                seen_canonical.add(canonical_key)

        safe_priority, safe_reason = sanitize_reason_and_priority(raw_priority, raw_reason, confidence)
        cost_range, cost_source = lookup_db_test_price_range(db, name_en, source_text)

        classified.append({
            "id": f"test-{idx + 1}",
            "nameEn": name_en[:255],
            "nameBn": sanitize_name_bn(name_bn, confidence),
            "reasonBn": safe_reason[:500],
            "priority": safe_priority,
            "confidence": confidence,
            "sourceText": source_text[:500],
            "costRangeBdt": cost_range,
            "costSource": cost_source,
        })

    combined_text = " ".join([
        raw_text or "",
        chief_complaint or "",
        diagnosis or "",
        *[t["sourceText"] for t in classified],
    ])
    emergency_flag = bool(EMERGENCY_TEXT_RE.search(combined_text))
    emergency_msg = EMERGENCY_BANNER_BN if emergency_flag else None

    return classified, emergency_flag, emergency_msg
