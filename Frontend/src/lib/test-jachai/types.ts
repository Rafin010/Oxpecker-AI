/**
 * টেস্ট যাচাই (Test Jachai) — shared types and strict runtime validation.
 * Used on both the API boundary (server) and the UI boundary (client).
 */

export type TestPriority = "must" | "needed" | "optional" | "review";

export const TEST_PRIORITIES: readonly TestPriority[] = ["must", "needed", "optional", "review"];

export const FEATURE_NAME_BN = "টেস্ট যাচাই";
export const FEATURE_TAGLINE_BN = "টেস্ট বুঝুন, অপ্রয়োজনীয় খরচ এড়ান";

export const DISCLAIMER_BN =
  "এই তালিকা শুধু বোঝার জন্য। কোন টেস্ট করবেন বা বাদ দেবেন, সেই সিদ্ধান্ত সবসময় আপনার ডাক্তারের।";
export const REVIEW_DISCUSSION_BN = "এই টেস্টটি নিয়ে ডাক্তারের সাথে একবার কথা বলে নিন";
export const LOW_CONFIDENCE_REASON_BN =
  "হাতের লেখা বা স্ক্যান অস্পষ্ট হওয়ায় নিশ্চিত নই — এই টেস্টটি নিয়ে ডাক্তারের সাথে একবার কথা বলে নিন";
export const UNSURE_BN = "নিশ্চিত নই";
export const EMERGENCY_BANNER_BN =
  "জরুরি সতর্কতা: প্রেসক্রিপশনের তথ্য অনুযায়ী দ্রুত জরুরি চিকিৎসা বা ডাক্তারের পরামর্শ নেওয়া প্রয়োজন হতে পারে। দেরি না করে নিকটস্থ হাসপাতালের জরুরি বিভাগে যান অথবা ৯৯৯-এ কল করুন।";
export const MUST_EXCLUDE_WARNING_BN =
  "এটি জরুরি টেস্ট। বাদ দেওয়ার আগে ডাক্তারের সাথে কথা বলুন।";
export const PRICE_FOOTNOTE_BN = "দাম আনুমানিক, জায়গা অনুযায়ী বদলাতে পারে।";
export const UNKNOWN_PRICE_BN = "দাম জানা নেই";
export const UNKNOWN_PRICE_NOTE_BN =
  "যেসব টেস্টের দাম ডেটাবেসে নেই, সেগুলো মোট হিসাবে যোগ করা হয়নি।";

export interface ExtractedTest {
  id: string;
  nameEn: string;
  nameBn: string;
  reasonBn: string;
  priority: TestPriority;
  /** 0..1 — OCR + classification confidence (never a medical accuracy figure). */
  confidence: number;
  /** Exact OCR line this test came from. */
  sourceText: string;
  /** Only real DB price ranges; null when unknown (never invented). */
  costRangeBdt: [number, number] | null;
  costSource: string | null;
}

export interface ImageQuality {
  status: "clear" | "partially_readable" | "unreadable";
  reasons: string[];
}

export interface TestJachaiAnalysis {
  id: string;
  prescriptionId: string;
  patientId: string;
  tests: ExtractedTest[];
  medicines: Record<string, unknown>[];
  disclaimerBn: string;
  createdAt: string;
  chiefComplaint: string | null;
  diagnosis: string | null;
  patientAge: number | null;
  patientSex: string | null;
  emergencyFlag: boolean;
  emergencyMessageBn: string | null;
  savedToHealthId: boolean;
  healthPassCardId: string | null;
  includedTestIds: string[];
  rawOcrText: string | null;
  imageQuality: ImageQuality | null;
  provider: string | null;
  /** False when the database was unreachable and the result is only in memory. */
  persisted?: boolean;
}

export interface DiagnosticPriceRow {
  code: string;
  nameEn: string;
  nameBn: string | null;
  aliases: string[];
  department: string | null;
  minPriceBdt: number;
  maxPriceBdt: number;
  sourceName: string;
}

export interface OcrLine {
  text: string;
  confidence: number;
}

export interface AnalyzeInput {
  documentId?: string;
  rawText?: string;
  ocrItems?: OcrLine[];
  imageBase64?: string;
  mimeType?: string;
  fileName?: string;
  patientAge?: number;
  patientSex?: string;
  chiefComplaint?: string;
  diagnosis?: string;
  medicines?: Record<string, unknown>[];
}

export class TestJachaiValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TestJachaiValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TestJachaiValidationError(`${field} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new TestJachaiValidationError(`${field} exceeds ${maxLength} characters.`);
  }
  return trimmed;
}

export function isTestPriority(value: unknown): value is TestPriority {
  return typeof value === "string" && (TEST_PRIORITIES as readonly string[]).includes(value);
}

export function parseCostRange(value: unknown): [number, number] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length !== 2) {
    throw new TestJachaiValidationError("costRangeBdt must be [min, max] integers or null.");
  }
  const low = Number(value[0]);
  const high = Number(value[1]);
  if (!Number.isFinite(low) || !Number.isFinite(high) || !Number.isInteger(low) || !Number.isInteger(high)) {
    throw new TestJachaiValidationError("costRangeBdt bounds must be integers.");
  }
  if (low < 0 || high < 0 || low > high) {
    throw new TestJachaiValidationError("costRangeBdt must satisfy 0 <= min <= max.");
  }
  return [low, high];
}

/** Strict validation of one extracted test item (used for AI output and API input). */
export function validateExtractedTest(raw: unknown, fallbackId?: string): ExtractedTest {
  if (!isRecord(raw)) throw new TestJachaiValidationError("Test item must be an object.");
  const id = raw.id !== undefined ? requireString(raw.id, "id", 64) : requireString(fallbackId, "id", 64);
  const nameEn = requireString(raw.nameEn, "nameEn", 255);
  const nameBn = requireString(raw.nameBn, "nameBn", 255);
  const reasonBn = requireString(raw.reasonBn, "reasonBn", 500);
  if (!isTestPriority(raw.priority)) {
    throw new TestJachaiValidationError("priority must be one of must | needed | optional | review.");
  }
  const confidence = Number(raw.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new TestJachaiValidationError("confidence must be a number between 0 and 1.");
  }
  const sourceText = requireString(raw.sourceText, "sourceText", 500);
  const costRangeBdt = parseCostRange(raw.costRangeBdt);
  const costSource =
    typeof raw.costSource === "string" && raw.costSource.trim() ? raw.costSource.trim().slice(0, 255) : null;
  if (costRangeBdt && !costSource) {
    throw new TestJachaiValidationError("costRangeBdt requires a costSource.");
  }
  return {
    id,
    nameEn,
    nameBn,
    reasonBn,
    priority: raw.priority,
    confidence,
    sourceText,
    costRangeBdt,
    costSource,
  };
}

export function parseImageQuality(value: unknown): ImageQuality | null {
  if (!isRecord(value)) return null;
  const status =
    value.status === "clear" || value.status === "unreadable" || value.status === "partially_readable"
      ? value.status
      : "partially_readable";
  const reasons = Array.isArray(value.reasons)
    ? value.reasons
        .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
        .map((r) => r.trim().slice(0, 300))
        .slice(0, 10)
    : [];
  return { status, reasons };
}

/** Strict validation of a complete analysis payload returned by either API. */
export function validateAnalysisResult(raw: unknown): TestJachaiAnalysis {
  if (!isRecord(raw)) throw new TestJachaiValidationError("Analysis payload must be an object.");
  const testsRaw = raw.tests;
  if (!Array.isArray(testsRaw)) throw new TestJachaiValidationError("tests must be an array.");
  if (testsRaw.length > 60) throw new TestJachaiValidationError("A prescription cannot exceed 60 tests.");

  const tests = testsRaw.map((item, index) => validateExtractedTest(item, `test-${index + 1}`));
  const ids = new Set<string>();
  for (const test of tests) {
    if (ids.has(test.id)) throw new TestJachaiValidationError(`Duplicate test id: ${test.id}`);
    ids.add(test.id);
  }

  const includedRaw = raw.includedTestIds;
  const includedTestIds = Array.isArray(includedRaw)
    ? includedRaw.filter((id): id is string => typeof id === "string" && ids.has(id))
    : tests.filter((t) => t.priority === "must" || t.priority === "needed").map((t) => t.id);

  const patientAge =
    raw.patientAge === null || raw.patientAge === undefined ? null : Math.max(0, Math.min(125, Math.trunc(Number(raw.patientAge))));

  return {
    id: requireString(raw.id, "id", 64),
    prescriptionId: requireString(raw.prescriptionId, "prescriptionId", 128),
    patientId: requireString(raw.patientId, "patientId", 191),
    tests,
    medicines: Array.isArray(raw.medicines) ? raw.medicines.filter(isRecord) : [],
    disclaimerBn: typeof raw.disclaimerBn === "string" && raw.disclaimerBn.trim() ? raw.disclaimerBn : DISCLAIMER_BN,
    createdAt:
      typeof raw.createdAt === "string" && !Number.isNaN(Date.parse(raw.createdAt))
        ? raw.createdAt
        : new Date().toISOString(),
    chiefComplaint: typeof raw.chiefComplaint === "string" ? raw.chiefComplaint : null,
    diagnosis: typeof raw.diagnosis === "string" ? raw.diagnosis : null,
    patientAge: patientAge !== null && Number.isFinite(patientAge) ? patientAge : null,
    patientSex: typeof raw.patientSex === "string" ? raw.patientSex : null,
    emergencyFlag: Boolean(raw.emergencyFlag),
    emergencyMessageBn:
      typeof raw.emergencyMessageBn === "string"
        ? raw.emergencyMessageBn
        : raw.emergencyFlag
          ? EMERGENCY_BANNER_BN
          : null,
    savedToHealthId: Boolean(raw.savedToHealthId),
    healthPassCardId: typeof raw.healthPassCardId === "string" ? raw.healthPassCardId : null,
    includedTestIds: Array.from(new Set(includedTestIds)),
    rawOcrText: typeof raw.rawOcrText === "string" ? raw.rawOcrText : null,
    imageQuality: parseImageQuality(raw.imageQuality),
    provider: typeof raw.provider === "string" ? raw.provider : null,
    persisted: raw.persisted !== false,
  };
}

/** Validate the analyze request body (JSON path). */
export function validateAnalyzeInput(raw: unknown): AnalyzeInput {
  if (!isRecord(raw)) throw new TestJachaiValidationError("Request body must be a JSON object.");

  const input: AnalyzeInput = {};

  if (raw.documentId !== undefined && raw.documentId !== null) {
    input.documentId = requireString(raw.documentId, "documentId", 128);
  }
  if (typeof raw.rawText === "string" && raw.rawText.trim()) {
    if (raw.rawText.length > 15000) throw new TestJachaiValidationError("rawText exceeds 15000 characters.");
    input.rawText = raw.rawText.trim();
  }
  if (raw.ocrItems !== undefined && raw.ocrItems !== null) {
    if (!Array.isArray(raw.ocrItems)) throw new TestJachaiValidationError("ocrItems must be an array.");
    if (raw.ocrItems.length > 80) throw new TestJachaiValidationError("ocrItems exceeds 80 lines.");
    input.ocrItems = raw.ocrItems.map((item, index) => {
      if (!isRecord(item)) throw new TestJachaiValidationError(`ocrItems[${index}] must be an object.`);
      const text = requireString(item.text, `ocrItems[${index}].text`, 500);
      const confidence = item.confidence === undefined ? 0.85 : Number(item.confidence);
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        throw new TestJachaiValidationError(`ocrItems[${index}].confidence must be between 0 and 1.`);
      }
      return { text, confidence };
    });
  }
  if (typeof raw.imageBase64 === "string" && raw.imageBase64.trim()) {
    if (raw.imageBase64.length > 22_000_000) {
      throw new TestJachaiValidationError("imageBase64 payload is too large.");
    }
    input.imageBase64 = raw.imageBase64.trim();
  }
  if (typeof raw.mimeType === "string" && raw.mimeType.trim()) {
    const mime = raw.mimeType.trim().toLowerCase();
    const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"];
    if (!allowed.includes(mime)) {
      throw new TestJachaiValidationError("Unsupported file format. Use JPEG, PNG, WEBP, or PDF.");
    }
    input.mimeType = mime;
  }
  if (typeof raw.fileName === "string") input.fileName = raw.fileName.slice(0, 255);
  if (raw.patientAge !== undefined && raw.patientAge !== null && raw.patientAge !== "") {
    const age = Number(raw.patientAge);
    if (!Number.isFinite(age) || age < 0 || age > 125) {
      throw new TestJachaiValidationError("patientAge must be between 0 and 125.");
    }
    input.patientAge = Math.trunc(age);
  }
  if (typeof raw.patientSex === "string") input.patientSex = raw.patientSex.slice(0, 32);
  if (typeof raw.chiefComplaint === "string") input.chiefComplaint = raw.chiefComplaint.slice(0, 500);
  if (typeof raw.diagnosis === "string") input.diagnosis = raw.diagnosis.slice(0, 500);
  if (raw.medicines !== undefined && raw.medicines !== null) {
    if (!Array.isArray(raw.medicines)) throw new TestJachaiValidationError("medicines must be an array.");
    if (raw.medicines.length > 60) throw new TestJachaiValidationError("medicines exceeds 60 entries.");
    input.medicines = raw.medicines.filter(isRecord);
  }

  if (!input.documentId && !input.rawText && !(input.ocrItems && input.ocrItems.length) && !input.imageBase64) {
    throw new TestJachaiValidationError(
      "Provide a prescription image/PDF, OCR lines, prescription text, or an existing documentId."
    );
  }
  return input;
}

export function validateSelectionUpdate(raw: unknown, validIds: Set<string>): string[] {
  if (!isRecord(raw) || !Array.isArray(raw.includedTestIds)) {
    throw new TestJachaiValidationError("includedTestIds must be an array of test ids.");
  }
  if (raw.includedTestIds.length > 100) {
    throw new TestJachaiValidationError("includedTestIds exceeds 100 entries.");
  }
  const ids: string[] = [];
  for (const id of raw.includedTestIds) {
    if (typeof id !== "string" || !id.trim()) {
      throw new TestJachaiValidationError("includedTestIds must contain strings.");
    }
    if (!validIds.has(id)) {
      throw new TestJachaiValidationError(`Unknown test id: ${id}`);
    }
    ids.push(id);
  }
  return Array.from(new Set(ids));
}
