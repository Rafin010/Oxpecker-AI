/**
 * Server-side pipeline for টেস্ট যাচাই:
 *  - reuses the existing prescription OCR/vision + encrypted MedicalDocument pipeline
 *  - classifies tests deterministically (+ optional LLM enhancement) with safety sanitization
 *  - resolves prices ONLY from the DiagnosticTestPrice table
 *  - persists owner-scoped analyses and "Save to Health ID"
 */
import { randomUUID } from "crypto";
import { prisma, withDbTimeout } from "@/lib/prisma";
import {
  decryptDocumentText,
  extractTextFromPdfBuffer,
  hasValidFileSignature,
} from "@/lib/medical-document-server";
import { callMultimodalVision } from "@/lib/vision-engine";
import { parsePrescriptionTranscription } from "@/lib/prescription-ocr";
import { generateCardNumber } from "@/lib/healthpass";
import {
  classifyTests,
  extractCandidateTestLines,
  selectOcrTestLines,
} from "./classifier";
import { requestLlmClassification } from "./llm";
import { ocrPrescriptionImageForTestJachai } from "./ocr";
import { defaultIncludedIds, normalizePriceRows } from "./price";
import {
  DISCLAIMER_BN,
  EMERGENCY_BANNER_BN,
  TestJachaiValidationError,
  parseImageQuality,
  validateSelectionUpdate,
  type AnalyzeInput,
  type DiagnosticPriceRow,
  type ExtractedTest,
  type ImageQuality,
  type OcrLine,
  type TestJachaiAnalysis,
} from "./types";

export const TEST_JACHAI_OCR_PROMPT = `You are a careful prescription transcriber for Oxpecker AI "টেস্ট যাচাই" (Bangladesh).
Read the attached prescription image and transcribe ONLY what is visible. Never diagnose, never advise treatment, never change doses, never invent prices or test names.

Start your reply with exactly one marker line: either \`IMAGE_CLASSIFICATION: medical\` or \`IMAGE_CLASSIFICATION: non_medical\`.
If this is not a prescription or medical document, reply ONLY with the non_medical marker and one short bilingual sentence asking for a clear prescription photo.

For a valid prescription, return exactly one JSON block:
\`\`\`json:test_jachai_ocr
{
  "imageQuality": { "status": "clear | partially_readable | unreadable", "reasons": [] },
  "chiefComplaint": null,
  "diagnosis": null,
  "rawOcrText": "all visible lines separated by newlines",
  "tests": [
    { "text": "exact visible test/investigation line", "confidence": "clear | uncertain | illegible" }
  ],
  "medicines": []
}
\`\`\`
Rules:
- List EVERY investigation/test line exactly as written (English or Bengali), one entry each. Never drop an unreadable test line: include the visible fragment with confidence "uncertain" or "illegible".
- Copy chiefComplaint / diagnosis only if explicitly written on the prescription; otherwise null.
- rawOcrText must contain the exact visible lines in order.`;

export class TestJachaiServiceError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "TestJachaiServiceError";
    this.code = code;
    this.status = status;
  }
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export interface ParsedTestJachaiOcr {
  imageQuality: ImageQuality;
  rawOcrText: string;
  ocrItems: OcrLine[];
  chiefComplaint: string | null;
  diagnosis: string | null;
  medicines: Record<string, unknown>[];
}

function mapVisionConfidence(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.min(1, value));
  if (value === "clear") return 0.9;
  if (value === "uncertain") return 0.45;
  if (value === "illegible") return 0.25;
  return 0.85;
}

/** Tolerant parser for the vision model output (JSON block or plain OCR text fallback). */
export function parseTestJachaiOcr(raw: string): ParsedTestJachaiOcr {
  const text = (raw || "").trim();
  const emptyQuality: ImageQuality = { status: "partially_readable", reasons: [] };
  // Models often prepend the classification marker line before the JSON payload.
  const withoutMarker = text.replace(/^IMAGE_CLASSIFICATION:\s*(?:medical|non[_-]?medical)\s*/i, "").trim();
  const fencedBlock = withoutMarker.match(/```(?:json:test_jachai_ocr|json)?\s*([\s\S]*?)```/i)?.[1];
  const bareJson = withoutMarker.startsWith("{")
    ? withoutMarker.slice(0, withoutMarker.lastIndexOf("}") + 1)
    : null;
  const block = fencedBlock ?? bareJson;

  if (block) {
    try {
      const parsed = JSON.parse(block.trim());
      if (parsed && typeof parsed === "object") {
        const rawOcrText =
          typeof parsed.rawOcrText === "string" ? parsed.rawOcrText.trim().slice(0, 15000) : "";
        const ocrItems: OcrLine[] = [];
        if (Array.isArray(parsed.tests)) {
          for (const item of parsed.tests.slice(0, 80)) {
            if (!item || typeof item !== "object") continue;
            const lineText = String((item as any).text ?? (item as any).sourceText ?? "").trim();
            if (!lineText) continue;
            ocrItems.push({
              text: lineText.slice(0, 500),
              confidence: mapVisionConfidence((item as any).confidence),
            });
          }
        }
        return {
          imageQuality: parseImageQuality(parsed.imageQuality) || emptyQuality,
          rawOcrText,
          ocrItems: ocrItems.length ? ocrItems : extractCandidateTestLines(rawOcrText),
          chiefComplaint:
            typeof parsed.chiefComplaint === "string" && parsed.chiefComplaint.trim()
              ? parsed.chiefComplaint.trim().slice(0, 500)
              : null,
          diagnosis:
            typeof parsed.diagnosis === "string" && parsed.diagnosis.trim()
              ? parsed.diagnosis.trim().slice(0, 500)
              : null,
          medicines: Array.isArray(parsed.medicines)
            ? parsed.medicines.filter((m: unknown) => m && typeof m === "object").slice(0, 60)
            : [],
        };
      }
    } catch {
      // fall through to raw text handling
    }
  }

  // Plain OCR text fallback (e.g. Azure Read OCR path): strip wrapper sentence.
  const cleaned = text
    .replace(/^IMAGE_CLASSIFICATION:\s*(medical|non_medical)\s*/i, "")
    .replace(/^Visible text extracted by OCR:\s*/i, "")
    .replace(/\n\nOCR may be incomplete[\s\S]*$/i, "")
    .trim()
    .slice(0, 15000);
  return {
    imageQuality: { status: cleaned ? "partially_readable" : "unreadable", reasons: cleaned ? ["OCR text extracted; verify unclear lines against the original."] : [] },
    rawOcrText: cleaned,
    ocrItems: extractCandidateTestLines(cleaned),
    chiefComplaint: null,
    diagnosis: null,
    medicines: [],
  };
}

export function decodeBase64Upload(imageBase64: string): Buffer {
  const raw = imageBase64.trim();
  const withoutPrefix = raw.replace(/^data:[^;]+;base64,/i, "");
  if (!/^[A-Za-z0-9+/=\s]+$/.test(withoutPrefix)) {
    throw new TestJachaiServiceError("INVALID_FILE", "ফাইলটি পড়া যায়নি। আবার চেষ্টা করুন।", 422);
  }
  const buffer = Buffer.from(withoutPrefix, "base64");
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new TestJachaiServiceError("INVALID_FILE", "ফাইলটি ১ বাইট থেকে ১৫ MB-এর মধ্যে হতে হবে।", 413);
  }
  return buffer;
}

export function detectUploadMime(buffer: Buffer, declaredMime?: string): string {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buffer.length >= 5 && buffer.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  const declared = (declaredMime || "").toLowerCase();
  const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"];
  if (allowed.includes(declared)) {
    throw new TestJachaiServiceError(
      "INVALID_FILE",
      "ফাইলটি ঠিকমতো পড়া যাচ্ছে না — ফাইলটি নষ্ট হতে পারে। অন্য একটি স্পষ্ট ছবি বা PDF আপলোড করুন।",
      415
    );
  }
  throw new TestJachaiServiceError(
    "INVALID_FILE",
    "এই ফাইল ফরম্যাট সমর্থিত নয়। শুধু JPG, PNG, WEBP বা PDF ফাইল আপলোড করুন।",
    415
  );
}

export function serializeAnalysisRow(row: any): TestJachaiAnalysis {
  const tests: ExtractedTest[] = Array.isArray(row.testsJson) ? row.testsJson : [];
  const included: string[] = Array.isArray(row.includedTestIds)
    ? row.includedTestIds.filter((id: unknown): id is string => typeof id === "string")
    : defaultIncludedIds(tests);
  return {
    id: row.id,
    prescriptionId: row.medicalDocumentId || row.id,
    patientId: row.ownerId,
    tests,
    medicines: Array.isArray(row.medicinesJson) ? row.medicinesJson : [],
    disclaimerBn: row.disclaimerBn || DISCLAIMER_BN,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt || new Date().toISOString()),
    chiefComplaint: row.chiefComplaint ?? null,
    diagnosis: row.diagnosis ?? null,
    patientAge: row.patientAge ?? null,
    patientSex: row.patientSex ?? null,
    emergencyFlag: Boolean(row.emergencyFlag),
    emergencyMessageBn: row.emergencyMessageBn ?? null,
    savedToHealthId: Boolean(row.savedToHealthId),
    healthPassCardId: row.healthPassCardId ?? null,
    includedTestIds: included,
    rawOcrText: row.rawOcrText ?? null,
    imageQuality: parseImageQuality(row.imageQuality),
    provider: row.provider ?? null,
    persisted: true,
  };
}

export async function loadVerifiedPriceRows(query?: string): Promise<DiagnosticPriceRow[]> {
  try {
    const rows = await withDbTimeout(
      prisma.diagnosticTestPrice.findMany({
        where: { isActive: true, isVerified: true },
        orderBy: { nameEn: "asc" },
        take: 2000,
      }),
      3000
    );
    const normalized = normalizePriceRows(rows);
    const needle = (query || "").trim().toLowerCase();
    if (!needle) return normalized;
    return normalized.filter(
      (row) =>
        row.nameEn.toLowerCase().includes(needle) ||
        row.code.toLowerCase().includes(needle) ||
        (row.nameBn || "").toLowerCase().includes(needle) ||
        row.aliases.some((a) => a.toLowerCase().includes(needle))
    );
  } catch {
    return [];
  }
}

interface ResolvedSources {
  rawText: string;
  ocrItems?: OcrLine[];
  medicines: Record<string, unknown>[];
  medicalDocumentId: string | null;
  imageQuality: ImageQuality | null;
  chiefComplaint: string | null;
  diagnosis: string | null;
  provider: string;
}

async function resolveSources(userId: string, input: AnalyzeInput): Promise<ResolvedSources> {
  const resolved: ResolvedSources = {
    rawText: input.rawText?.trim() || "",
    ocrItems: input.ocrItems && input.ocrItems.length ? input.ocrItems : undefined,
    medicines: input.medicines || [],
    medicalDocumentId: input.documentId || null,
    imageQuality: null,
    chiefComplaint: input.chiefComplaint?.trim() || null,
    diagnosis: input.diagnosis?.trim() || null,
    provider: "Oxpecker-Deterministic-Classifier",
  };

  // 1. Reuse an existing saved MedicalDocument (chat upload / reports).
  if (input.documentId) {
    const doc = await withDbTimeout(
      prisma.medicalDocument.findUnique({
        where: { id: input.documentId },
        select: { id: true, ownerId: true, analysis: true, provider: true },
      }),
      4000
    ).catch(() => null);
    if (!doc) {
      throw new TestJachaiServiceError("NOT_FOUND", "Prescription document not found.", 404);
    }
    if (doc.ownerId !== userId) {
      throw new TestJachaiServiceError("FORBIDDEN", "You do not own this prescription document.", 403);
    }
    if (!resolved.rawText && !resolved.ocrItems) {
      let decrypted = "";
      try {
        decrypted = decryptDocumentText(doc.analysis);
      } catch {
        throw new TestJachaiServiceError("UNREADABLE_DOCUMENT", "Saved prescription text could not be decrypted.", 422);
      }
      const transcription = parsePrescriptionTranscription(decrypted);
      if (transcription) {
        resolved.rawText = (transcription.rawOcrText || "").trim();
        resolved.medicines = resolved.medicines.length
          ? resolved.medicines
          : (transcription.medicines as unknown as Record<string, unknown>[]);
        resolved.imageQuality = transcription.imageQuality;
        resolved.chiefComplaint = resolved.chiefComplaint || null;
      } else {
        resolved.rawText = decrypted.trim().slice(0, 15000);
      }
      if (!resolved.rawText && !resolved.ocrItems) {
        throw new TestJachaiServiceError(
          "NO_TEXT",
          "এই প্রেসক্রিপশন থেকে কোনো লেখা পড়া যায়নি। স্পষ্ট ছবি আবার আপলোড করুন বা টেস্টের নাম লিখে দিন।",
          422
        );
      }
    }
    if (!resolved.rawText && resolved.ocrItems) {
      resolved.rawText = resolved.ocrItems.map((l) => l.text).join("\n");
    }
    return resolved;
  }

  // 2. Direct upload (image or PDF) — reuse the shared vision/OCR + PDF text extractor.
  if (input.imageBase64 && !resolved.rawText && !resolved.ocrItems) {
    const buffer = decodeBase64Upload(input.imageBase64);
    const mime = detectUploadMime(buffer, input.mimeType);
    if (!hasValidFileSignature(mime, buffer)) {
      throw new TestJachaiServiceError(
        "INVALID_FILE",
        "ফাইলটি নষ্ট বা অবৈধ। অন্য একটি স্পষ্ট ছবি বা PDF আপলোড করুন।",
        415
      );
    }
    if (mime === "application/pdf") {
      const pdfText = extractTextFromPdfBuffer(buffer).trim();
      if (!pdfText || pdfText.length < 5) {
        throw new TestJachaiServiceError(
          "UNREADABLE_PDF",
          "এই PDF-এ লেখার স্তর নেই। পৃষ্ঠাটি ছবি হিসেবে আপলোড করুন বা টেস্টের নাম লিখে দিন।",
          422
        );
      }
      resolved.rawText = pdfText.slice(0, 15000);
      resolved.provider = "Oxpecker-PDF-Parser";
      return resolved;
    }

    const dedicated = await ocrPrescriptionImageForTestJachai(buffer, mime, TEST_JACHAI_OCR_PROMPT);
    let vision: { rawText: string; isMedical: boolean; provider: string };
    if (dedicated) {
      vision = dedicated;
    } else {
      const shared = await callMultimodalVision(buffer, mime, TEST_JACHAI_OCR_PROMPT, "", {
        azureOnly: false,
      });
      vision = {
        rawText: shared.rawText,
        isMedical: shared.isMedical && shared.imageCategory !== "non_medical",
        provider: shared.provider,
      };
    }
    if (!vision.isMedical) {
      throw new TestJachaiServiceError(
        "NON_MEDICAL",
        "এই ছবিতে কোনো বৈধ প্রেসক্রিপশন সনাক্ত করা যায়নি। স্পষ্ট, আলোকিত প্রেসক্রিপশনের ছবি আপলোড করুন।",
        422
      );
    }
    const parsed = parseTestJachaiOcr(vision.rawText);
    resolved.rawText = parsed.rawOcrText;
    resolved.ocrItems = parsed.ocrItems.length ? parsed.ocrItems : undefined;
    resolved.medicines = parsed.medicines;
    resolved.imageQuality = parsed.imageQuality;
    resolved.chiefComplaint = resolved.chiefComplaint || parsed.chiefComplaint;
    resolved.diagnosis = resolved.diagnosis || parsed.diagnosis;
    resolved.provider = `Oxpecker-Vision(${vision.provider})`;
    if (!resolved.rawText && !resolved.ocrItems?.length) {
      throw new TestJachaiServiceError(
        "NO_TEXT",
        "এই প্রেসক্রিপশন থেকে কোনো লেখা পড়া যায়নি। স্পষ্ট ছবি আবার আপলোড করুন।",
        422
      );
    }
  }

  if (!resolved.rawText && resolved.ocrItems?.length) {
    resolved.rawText = resolved.ocrItems.map((l) => l.text).join("\n");
  }
  return resolved;
}

export interface AnalyzeOptions {
  userId: string;
  input: AnalyzeInput;
  useLlm?: boolean;
}

export async function analyzePrescriptionForUser({ userId, input, useLlm = true }: AnalyzeOptions): Promise<TestJachaiAnalysis> {
  const sources = await resolveSources(userId, input);
  const prices = await loadVerifiedPriceRows();

  const candidateLines = sources.ocrItems
    ? selectOcrTestLines(sources.ocrItems).map((l) => l.text)
    : extractCandidateTestLines(sources.rawText).map((l) => l.text);

  let llmItems: Awaited<ReturnType<typeof requestLlmClassification>> = null;
  if (useLlm && candidateLines.length && process.env.TEST_JACHAI_DISABLE_LLM !== "1") {
    llmItems = await requestLlmClassification({
      patientAge: input.patientAge ?? null,
      patientSex: input.patientSex ?? null,
      chiefComplaint: sources.chiefComplaint,
      diagnosis: sources.diagnosis,
      ocrLines: candidateLines.slice(0, 40),
    });
  }

  const classified = classifyTests({
    rawText: sources.rawText,
    ocrItems: sources.ocrItems,
    patientAge: input.patientAge ?? null,
    patientSex: input.patientSex ?? null,
    chiefComplaint: sources.chiefComplaint,
    diagnosis: sources.diagnosis,
    prices,
    llmItems: llmItems?.items,
  });

  const lowConfidence = classified.tests.some((t) => t.confidence < 0.55);
  const imageQuality: ImageQuality =
    sources.imageQuality ??
    {
      status: lowConfidence ? "partially_readable" : "clear",
      reasons: lowConfidence ? ["কিছু লাইন অস্পষ্ট — সেগুলো যাচাই দরকার হিসেবে রাখা হয়েছে।"] : [],
    };

  const includedTestIds = defaultIncludedIds(classified.tests);
  const id = `rxtest-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const provider = llmItems
    ? `${sources.provider}+${llmItems.provider}`
    : sources.provider;
  const createdAt = new Date();

  const inMemory: TestJachaiAnalysis = {
    id,
    prescriptionId: sources.medicalDocumentId || id,
    patientId: userId,
    tests: classified.tests,
    medicines: sources.medicines,
    disclaimerBn: DISCLAIMER_BN,
    createdAt: createdAt.toISOString(),
    chiefComplaint: sources.chiefComplaint,
    diagnosis: sources.diagnosis,
    patientAge: input.patientAge ?? null,
    patientSex: input.patientSex ?? null,
    emergencyFlag: classified.emergencyFlag,
    emergencyMessageBn: classified.emergencyMessageBn || (classified.emergencyFlag ? EMERGENCY_BANNER_BN : null),
    savedToHealthId: false,
    healthPassCardId: null,
    includedTestIds,
    rawOcrText: sources.rawText || null,
    imageQuality,
    provider,
    persisted: false,
  };

  try {
    const row = await withDbTimeout(
      prisma.prescriptionTestAnalysis.create({
        data: {
          id,
          ownerId: userId,
          healthPassCardId: null,
          medicalDocumentId: sources.medicalDocumentId,
          patientAge: input.patientAge ?? null,
          patientSex: input.patientSex ?? null,
          chiefComplaint: sources.chiefComplaint,
          diagnosis: sources.diagnosis,
          testsJson: classified.tests as any,
          medicinesJson: sources.medicines as any,
          includedTestIds: includedTestIds as any,
          imageQuality: imageQuality as any,
          rawOcrText: sources.rawText || null,
          provider,
          emergencyFlag: classified.emergencyFlag,
          emergencyMessageBn: inMemory.emergencyMessageBn,
          disclaimerBn: DISCLAIMER_BN,
          savedToHealthId: false,
        },
      }),
      4500
    );
    return serializeAnalysisRow(row);
  } catch {
    // DB unavailable: still return the grouped list; Save to Health ID will require persistence.
    return inMemory;
  }
}

export async function getOwnedAnalysis(userId: string, analysisId: string): Promise<TestJachaiAnalysis> {
  let row: any = null;
  try {
    row = await withDbTimeout(
      prisma.prescriptionTestAnalysis.findUnique({ where: { id: analysisId } }),
      4000
    );
  } catch {
    throw new TestJachaiServiceError("DB_UNAVAILABLE", "সংরক্ষিত রেকর্ড এখন লোড করা যাচ্ছে না। আবার চেষ্টা করুন।", 503);
  }
  if (!row) throw new TestJachaiServiceError("NOT_FOUND", "এই বিশ্লেষণটি পাওয়া যায়নি।", 404);
  if (row.ownerId !== userId) {
    throw new TestJachaiServiceError("FORBIDDEN", "আপনি শুধু নিজের প্রেসক্রিপশন দেখতে পারবেন।", 403);
  }
  return serializeAnalysisRow(row);
}

export async function listAnalysesForUser(
  userId: string,
  options: { savedOnly?: boolean; limit?: number } = {}
): Promise<TestJachaiAnalysis[]> {
  const limit = Math.max(1, Math.min(50, options.limit ?? 20));
  try {
    const rows = await withDbTimeout(
      prisma.prescriptionTestAnalysis.findMany({
        where: { ownerId: userId, ...(options.savedOnly ? { savedToHealthId: true } : {}) },
        orderBy: { createdAt: "desc" },
        take: limit,
      }),
      4000
    );
    return rows.map(serializeAnalysisRow);
  } catch {
    return [];
  }
}

export async function updateAnalysisSelection(
  userId: string,
  analysisId: string,
  body: unknown
): Promise<TestJachaiAnalysis> {
  const existing = await getOwnedAnalysis(userId, analysisId);
  const validIds = new Set(existing.tests.map((t) => t.id));
  let included: string[];
  try {
    const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    included = validateSelectionUpdate(raw, validIds);
  } catch (err) {
    throw new TestJachaiServiceError(
      "INVALID_SELECTION",
      err instanceof TestJachaiValidationError ? err.message : "Invalid selection.",
      422
    );
  }
  try {
    const row = await withDbTimeout(
      prisma.prescriptionTestAnalysis.update({
        where: { id: analysisId },
        data: { includedTestIds: included as any },
      }),
      4000
    );
    return serializeAnalysisRow(row);
  } catch {
    throw new TestJachaiServiceError("DB_UNAVAILABLE", "সিলেকশন সংরক্ষণ করা যাচ্ছে না। আবার চেষ্টা করুন।", 503);
  }
}

async function findOrCreateHealthCard(userId: string, userName?: string): Promise<string> {
  const existing = await withDbTimeout(
    prisma.healthPassCard.findFirst({ where: { patientId: userId }, select: { id: true } }),
    3500
  ).catch(() => null);
  if (existing) return existing.id;

  const user = await withDbTimeout(
    prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, phone: true, gender: true, dateOfBirth: true, bloodGroup: true } }),
    3500
  ).catch(() => null);

  // A session user id may differ from the provisioned DB user row (e.g. Supabase auth id).
  if (user) {
    const byDbUser = await withDbTimeout(
      prisma.healthPassCard.findFirst({ where: { patientId: user.id }, select: { id: true } }),
      3500
    ).catch(() => null);
    if (byDbUser) return byDbUser.id;
  }

  const card = await withDbTimeout(
    prisma.healthPassCard.create({
      data: {
        cardNumber: generateCardNumber(),
        patientId: user?.id || userId,
        organizationId: "org-default",
        fullName: user?.name || userName || "Oxpecker Patient",
        phone: user?.phone || null,
        gender: user?.gender || null,
        dateOfBirth: user?.dateOfBirth || null,
        bloodGroup: user?.bloodGroup || null,
        isActivated: true,
      },
      select: { id: true },
    }),
    4000
  );
  return card.id;
}

export async function saveAnalysisToHealthId(
  userId: string,
  analysisId: string,
  options: { includedTestIds?: unknown; healthPassCardId?: string; userName?: string } = {}
): Promise<TestJachaiAnalysis> {
  const existing = await getOwnedAnalysis(userId, analysisId);
  let included = existing.includedTestIds;
  if (options.includedTestIds !== undefined) {
    try {
      included = validateSelectionUpdate(
        { includedTestIds: options.includedTestIds },
        new Set(existing.tests.map((t) => t.id))
      );
    } catch (err) {
      throw new TestJachaiServiceError(
        "INVALID_SELECTION",
        err instanceof TestJachaiValidationError ? err.message : "Invalid selection.",
        422
      );
    }
  }

  let cardId = options.healthPassCardId?.trim() || existing.healthPassCardId || null;
  if (!cardId) {
    try {
      cardId = await findOrCreateHealthCard(userId, options.userName);
    } catch {
      throw new TestJachaiServiceError("DB_UNAVAILABLE", "Health ID-তে সংরক্ষণ করা যাচ্ছে না। আবার চেষ্টা করুন।", 503);
    }
  }

  try {
    const row = await withDbTimeout(
      prisma.prescriptionTestAnalysis.update({
        where: { id: analysisId },
        data: {
          savedToHealthId: true,
          healthPassCardId: cardId,
          includedTestIds: included as any,
        },
      }),
      4500
    );
    return serializeAnalysisRow(row);
  } catch {
    throw new TestJachaiServiceError("DB_UNAVAILABLE", "Health ID-তে সংরক্ষণ করা যাচ্ছে না। আবার চেষ্টা করুন।", 503);
  }
}

export interface PriceRowInput {
  code: string;
  nameEn: string;
  nameBn?: string | null;
  aliases?: string[];
  department?: string | null;
  minPriceBdt: number;
  maxPriceBdt: number;
  sourceName: string;
}

export function validatePriceRowInput(raw: unknown): PriceRowInput {
  if (!raw || typeof raw !== "object") throw new TestJachaiServiceError("INVALID_PRICE", "Price row must be an object.", 422);
  const body = raw as Record<string, unknown>;
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const nameEn = typeof body.nameEn === "string" ? body.nameEn.trim() : "";
  const sourceName = typeof body.sourceName === "string" ? body.sourceName.trim() : "";
  const min = Number(body.minPriceBdt);
  const max = Number(body.maxPriceBdt);
  if (code.length < 2 || code.length > 64) throw new TestJachaiServiceError("INVALID_PRICE", "code must be 2-64 characters.", 422);
  if (nameEn.length < 2 || nameEn.length > 255) throw new TestJachaiServiceError("INVALID_PRICE", "nameEn must be 2-255 characters.", 422);
  if (sourceName.length < 2 || sourceName.length > 255) {
    throw new TestJachaiServiceError("INVALID_PRICE", "sourceName (real price list source) is required.", 422);
  }
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 0 || max > 500000 || min > max) {
    throw new TestJachaiServiceError("INVALID_PRICE", "Prices must satisfy 0 <= minPriceBdt <= maxPriceBdt.", 422);
  }
  return {
    code,
    nameEn,
    nameBn: typeof body.nameBn === "string" && body.nameBn.trim() ? body.nameBn.trim().slice(0, 255) : null,
    aliases: Array.isArray(body.aliases)
      ? body.aliases.filter((a): a is string => typeof a === "string" && a.trim().length > 0).slice(0, 30)
      : [],
    department: typeof body.department === "string" && body.department.trim() ? body.department.trim().slice(0, 120) : null,
    minPriceBdt: min,
    maxPriceBdt: max,
    sourceName,
  };
}

export async function upsertPriceRow(input: PriceRowInput) {
  const data = {
    nameEn: input.nameEn,
    nameBn: input.nameBn,
    aliases: input.aliases as any,
    department: input.department,
    minPriceBdt: input.minPriceBdt,
    maxPriceBdt: input.maxPriceBdt,
    sourceName: input.sourceName,
    isActive: true,
    isVerified: true,
  };
  const row = await withDbTimeout(
    prisma.diagnosticTestPrice.upsert({
      where: { code: input.code },
      update: data,
      create: { code: input.code, ...data },
    }),
    4000
  );
  return row;
}
