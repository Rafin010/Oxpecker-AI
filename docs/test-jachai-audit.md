# টেস্ট যাচাই (Test Jachai) — Phase 0 Audit

Date: 2026-12-18 · Branch: `feature/test-jachai`

## What exists (audited)

1. **Prescription scan flow (Next.js App Router)** — chat upload → `POST /api/ai/analyze-prescription` → `analyzeAndStoreMedicalImage()` in `Frontend/src/lib/medical-document-server.ts`. It validates size/MIME/magic bytes (15 MB, JPG/PNG/WEBP/PDF), runs `callMultimodalVision()` (`Frontend/src/lib/vision-engine.ts`), parses the JSON block with `parsePrescriptionTranscription()` (`Frontend/src/lib/prescription-ocr.ts`), builds medicine intelligence (`prescription-intelligence.ts`), encrypts the image + analysis (AES-256-GCM) and stores a `MedicalDocument` row via Prisma.
2. **Existing result UI** — `PrescriptionCard` inside chat (`MessageBubble` renders tagged ` ```json:<type> ` blocks), editable transcription/review in `Frontend/src/components/prescription/*`, and saved documents in `/reports` + `/api/medical-documents`.
3. **Auth + ownership** — `getSessionUser()` / `requireSessionUser()` (`Frontend/src/lib/server-auth.ts`), owner-scoped Prisma queries (`ownerId`), rate limiting helper (`Frontend/src/lib/rate-limit.ts`).
4. **Digital Health ID** — `HealthPassCard` (Prisma) + `/api/healthpass/card` (auto-provisions a card per patient), displayed on `/health-card`.
5. **Chat shell** — sidebar `Frontend/src/components/chat/Sidebar.tsx`, desktop mega-menu `PatientMegaMenuNavbar`, chat message rendering in `MessageBubble.tsx`.
6. **FastAPI service** — `Backend/` (SQLAlchemy sync `SessionLocal`/`Base` in `app/core/database.py`, JWT auth in `app/api/deps.py` and `app/auth/dependencies.py`, single error envelope in `app/core/exceptions.py` / `response.py`, routers registered in `Backend/main.py`).
7. **Partial uncommitted groundwork** found in the working tree: Prisma models `DiagnosticTestPrice` / `PrescriptionTestAnalysis` + additive migration `20261218143000_test_priority_system`, SQLAlchemy models/schemas/service (`Backend/app/models/test_priority.py`, `schemas/test_priority.py`, `services/test_priority_service.py`). Nothing was wired to routes or UI yet; these are reused and completed.
8. **Fonts/style** — Hind Siliguri Bengali font + Inter (`globals.css`), sky-blue primary `#0284c7`, flat white/slate app shell.
9. **Tests/tooling** — frontend tests run via `npx tsx src/lib/__tests__/*.test.ts` (wired in `package.json` `test` script); backend tests via pytest in `Backend/tests/`. Playwright (chromium) available locally for proof screenshots.
10. **No real diagnostic-centre price list exists in the repo** → `DiagnosticTestPrice` starts empty in production; unknown tests show “দাম জানা নেই” and are excluded from totals. An import script accepts the owner-provided CSV.

## What will be reused

- Prescription OCR/vision pipeline (`callMultimodalVision`, `parseBase64MediaInput`, `extractTextFromPdfBuffer`, `parsePrescriptionTranscription`) — no second scanner is built.
- Session auth + owner-scoped Prisma access, rate limiter, AES document encryption, `MedicalDocument` linkage.
- Existing HealthPass card provisioning for “Save to Health ID”.
- Chat structured-block renderer + `PrescriptionCard` flow (only adds a compact summary card).
- Existing flat UI language, Hind Siliguri font, sky-blue accent, Lucide icons.

## What is new

- **Core engine (TS)**: `Frontend/src/lib/test-jachai/*` — strict runtime schema validation, deterministic test-line extraction + 4-level priority classification (must / needed / optional / review), AI classification prompt (age/sex, complaint, diagnosis, strict safety rules) with deterministic fallback, safety sanitizer (no “unnecessary”, no skipping advice, no diagnosis/dose changes, low-confidence → review), DB-only price lookup, emergency red-flag detection, savings calculator.
- **Next.js API**: `/api/test-jachai/analyze`, `/analyses`, `/analyses/[id]`, `/analyses/[id]/save`, `/prices` — auth, owner scope, rate limit, single error envelope, request logging without image/raw text.
- **FastAPI API**: same contract under `/api/v1/test-jachai/*` wired into `Backend/main.py` with pytest coverage.
- **UI**: `/test-jachai` page (“টেস্ট যাচাই — টেস্ট বুঝুন, অপ্রয়োজনীয় খরচ এড়ান”) with upload/scan, grouped priority sections, expandable test cards, confidence text, disclaimer, Save to Health ID, Print/PDF, Share, states, history, and live price calculator with sticky totals bar + must-test exclusion warning.
- **Three entry points**: sidebar tab “টেস্ট যাচাই” (ClipboardCheck) + mobile drawer + mega-menu/AwwwardsNav links, chat compact summary card with “পুরো তালিকা দেখুন” (`MessageBubble` block type `test_jachai_summary`), Health ID saved-results tab on `/health-card` reopening `/test-jachai?id=<id>`.
- **Price data tooling**: CSV importer `Frontend/scripts/import-test-prices.ts` + template (no invented prices seeded).
- **Tests + proof**: unit/API tests both sides, E2E run + screenshots + API JSON in `docs/test-jachai-proof/`.

## Pipeline adjustments made while wiring the feature (minimal, reused paths)

1. **`Frontend/src/lib/vision-engine.ts`** — the shared vision helper had a 7s total deadline (5.5s for Azure OpenAI) and 1800 completion tokens. The configured reasoning deployment (`gpt-5-mini`) needs ~9–15s and reasoning tokens count against the completion budget, so every image scan fell back to the offline “vision unavailable” stub. Budget raised to 30s deadline / 25s Azure timeout / 3500 tokens; provider order and fallbacks unchanged. Verified: the existing chat upload endpoint now returns a real transcription (200) instead of 422.
2. **`Frontend/src/lib/test-jachai/ocr.ts`** (new, feature-local) — dedicated OCR call using the same Azure OpenAI / OpenAI configuration with a 45s timeout and 4000-token budget; falls back to `callMultimodalVision()` if it returns null. Needed because the shared helper is also used by other features whose latency profile may differ.
3. **`Frontend/src/lib/test-jachai/server.ts`** — OCR parser now accepts the model’s `IMAGE_CLASSIFICATION: medical` marker line followed by bare JSON (previously only fenced JSON), and user-facing file errors are in Bengali.
4. **Backend ORM mapper repair** — `User`/`Doctor`/`Medicine`/`TestPriority` models were split across two SQLAlchemy `Base` classes and several `User` relationships were missing, which broke every ORM query. Unified on `app.models.base.Base`, added the missing relationships/imports.
5. **`Frontend/src/lib/test-jachai/classifier.ts`** — added `urine r m e` / `urine r/m/e` aliases so the common “Urine R/M/E” notation is classified and priced instead of falling into review as unknown.
