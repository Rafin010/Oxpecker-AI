/**
 * Deterministic test extraction + 4-level priority classification + safety sanitization.
 * Pure module (no DB, no network) so it is unit-testable and reused by the LLM wrapper.
 */
import {
  DISCLAIMER_BN,
  EMERGENCY_BANNER_BN,
  LOW_CONFIDENCE_REASON_BN,
  REVIEW_DISCUSSION_BN,
  UNSURE_BN,
  isTestPriority,
  type DiagnosticPriceRow,
  type ExtractedTest,
  type OcrLine,
  type TestPriority,
} from "./types";
import { lookupDbPrice, normalizeTestToken } from "./price";

export const LOW_CONFIDENCE_THRESHOLD = 0.55;

export interface CanonicalTestSpec {
  canonicalEn: string;
  nameBn: string;
  aliases: readonly string[];
  defaultPriority: TestPriority;
  defaultReasonBn: string;
  relevantComplaints: readonly string[];
}

/** Curated common Bangladeshi prescription tests. Unknown tests never get guessed — they go to review. */
export const KNOWN_TEST_PROFILES: readonly CanonicalTestSpec[] = [
  {
    canonicalEn: "Complete Blood Count (CBC)",
    nameBn: "রক্তের সম্পূর্ণ গণনা পরীক্ষা",
    aliases: ["cbc", "complete blood count", "cbc with esr", "tc dc hb esr", "hb%"],
    defaultPriority: "must",
    defaultReasonBn: "সংক্রমণ, রক্তাল্পতা বা জ্বরের কারণ বোঝার জন্য মৌলিক পরীক্ষা",
    relevantComplaints: ["fever", "infection", "weakness", "dengue", "anemia", "জ্বর", "দুর্বলতা"],
  },
  {
    canonicalEn: "Dengue NS1 Antigen",
    nameBn: "ডেঙ্গু এনএস১ অ্যান্টিজেন পরীক্ষা",
    aliases: ["dengue ns1", "ns1", "ns1 antigen", "dengue"],
    defaultPriority: "must",
    defaultReasonBn: "জ্বরের শুরুতেই ডেঙ্গু সংক্রমণ নিশ্চিত করার জন্য জরুরি",
    relevantComplaints: ["fever", "dengue", "body ache", "জ্বর", "গায়ে ব্যথা"],
  },
  {
    canonicalEn: "Troponin-I",
    nameBn: "হৃদপিণ্ডের ট্রপোনিন-আই পরীক্ষা",
    aliases: ["troponin", "troponin i", "troponin-i", "hs-troponin"],
    defaultPriority: "must",
    defaultReasonBn: "বুকে ব্যথায় হৃদযন্ত্রের জরুরি ঝুঁকি যাচাইয়ের জন্য আবশ্যক",
    relevantComplaints: ["chest pain", "breathless", "বুকে ব্যথা", "শ্বাসকষ্ট"],
  },
  {
    canonicalEn: "ECG (Electrocardiogram)",
    nameBn: "ইসিজি (হৃদস্পন্দন পরীক্ষা)",
    aliases: ["ecg", "ekg", "electrocardiogram", "12 lead ecg"],
    defaultPriority: "must",
    defaultReasonBn: "হৃদপিণ্ডের ছন্দ ও জরুরি সমস্যা দ্রুত শনাক্ত করার জন্য",
    relevantComplaints: ["chest pain", "palpitation", "hypertension", "বুকে ব্যথা", "বুক ধড়ফড়"],
  },
  {
    canonicalEn: "HbA1c",
    nameBn: "৩ মাসের গড় রক্তের শর্করা",
    aliases: ["hba1c", "glycated hemoglobin", "a1c"],
    defaultPriority: "needed",
    defaultReasonBn: "গত তিন মাসের ডায়াবেটিস নিয়ন্ত্রণের মাত্রা দেখার জন্য",
    relevantComplaints: ["diabetes", "sugar", "polyuria", "ডায়াবেটিস"],
  },
  {
    canonicalEn: "Fasting Blood Sugar (FBS)",
    nameBn: "খালি পেটে রক্তের শর্করা",
    aliases: ["fbs", "rbs", "fasting blood sugar", "random blood sugar", "blood glucose"],
    defaultPriority: "must",
    defaultReasonBn: "তাৎক্ষণিক রক্তে শর্করার পরিমাণ নির্ণয়ের জন্য",
    relevantComplaints: ["diabetes", "sugar", "ডায়াবেটিস"],
  },
  {
    canonicalEn: "Serum Creatinine",
    nameBn: "সিরাম ক্রিয়েটিনিন (কিডনি ফাংশন)",
    aliases: ["s. creatinine", "serum creatinine", "creatinine", "rft", "renal function"],
    defaultPriority: "needed",
    defaultReasonBn: "ওষুধ ও শরীরের স্বাভাবিক কার্যকারিতার জন্য কিডনির অবস্থা দেখতে",
    relevantComplaints: ["kidney", "edema", "hypertension", "diabetes", "কিডনি", "প্রেসার"],
  },
  {
    canonicalEn: "SGPT / ALT (Liver Function)",
    nameBn: "এসজিপিটি (লিভার ফাংশন পরীক্ষা)",
    aliases: ["sgpt", "alt", "ast", "sgot", "lft", "liver function"],
    defaultPriority: "needed",
    defaultReasonBn: "লিভারের প্রদাহ বা এনজাইমের মাত্রা যাচাইয়ের জন্য",
    relevantComplaints: ["jaundice", "abdominal", "liver", "fever", "জন্ডিস", "পেটে ব্যথা"],
  },
  {
    canonicalEn: "Urine Routine Examination (Urine R/E)",
    nameBn: "প্রস্রাবের সাধারণ পরীক্ষা",
    aliases: ["urine r/e", "urine re", "urine rme", "urine r m e", "urine r/m/e", "urine routine"],
    defaultPriority: "needed",
    defaultReasonBn: "প্রস্রাবের সংক্রমণ বা কিডনির প্রাথমিক সমস্যা বুঝতে",
    relevantComplaints: ["fever", "burning micturition", "uti", "জ্বর", "প্রস্রাবে জ্বালাপোড়া"],
  },
  {
    canonicalEn: "Chest X-Ray (CXR P/A)",
    nameBn: "বুকের এক্স-রে",
    aliases: ["cxr", "chest x-ray", "x-ray chest", "cxr p/a"],
    defaultPriority: "needed",
    defaultReasonBn: "ফুসফুসের সংক্রমণ, কাশি বা শ্বাসকষ্টের কারণ নির্ণয়ের জন্য",
    relevantComplaints: ["cough", "fever", "chest", "breath", "কাশি", "শ্বাসকষ্ট"],
  },
  {
    canonicalEn: "Lipid Profile",
    nameBn: "রক্তের চর্বি (কোলেস্টেরল) পরীক্ষা",
    aliases: ["lipid profile", "cholesterol", "triglyceride", "fasting lipid"],
    defaultPriority: "optional",
    defaultReasonBn: "দীর্ঘমেয়াদী হৃদরোগ ও চর্বির ঝুঁকি মূল্যায়নের সহায়ক পরীক্ষা",
    relevantComplaints: ["cholesterol", "hypertension", "diabetes", "obesity", "প্রেসার"],
  },
  {
    canonicalEn: "TSH / Thyroid Profile",
    nameBn: "থাইরয়েড হরমোন পরীক্ষা",
    aliases: ["tsh", "ft4", "ft3", "thyroid"],
    defaultPriority: "optional",
    defaultReasonBn: "থাইরয়েড হরমোনের ভারসাম্য পরীক্ষা করার সহায়ক টেস্ট",
    relevantComplaints: ["thyroid", "weight", "fatigue", "neck", "থাইরয়েড"],
  },
  {
    canonicalEn: "Vitamin D (25-OH)",
    nameBn: "ভিটামিন ডি মাত্রা পরীক্ষা",
    aliases: ["vitamin d", "25-oh vitamin d", "vit d"],
    defaultPriority: "optional",
    defaultReasonBn: "হাড় ও ভিটামিনের ঘাটতি আছে কি না তা পরে দেখে নেওয়া যায়",
    relevantComplaints: ["bone", "joint", "fatigue", "হাঁটু", "কোমর"],
  },
  {
    canonicalEn: "Vitamin B12",
    nameBn: "ভিটামিন বি-১২ পরীক্ষা",
    aliases: ["vitamin b12", "vit b12", "b12"],
    defaultPriority: "optional",
    defaultReasonBn: "স্নায়ু ও দুর্বলতার কারণ বুঝতে সহায়ক ভিটামিন পরীক্ষা",
    relevantComplaints: ["neuropathy", "tingling", "fatigue", "দুর্বলতা"],
  },
  {
    canonicalEn: "USG Whole Abdomen",
    nameBn: "পুরো পেটের আল্ট্রাসনোগ্রাম",
    aliases: ["usg", "ultrasound", "usg whole abdomen", "ultrasonography"],
    defaultPriority: "needed",
    defaultReasonBn: "লিভার, পিত্তথলি, কিডনি ও পেটের অঙ্গসমূহ সরাসরি দেখার জন্য",
    relevantComplaints: ["abdominal", "pain", "gallbladder", "kidney", "পেটে ব্যথা"],
  },
];

/** Wording that must never reach the patient (declaring tests unnecessary / advising to skip / diagnosing / dose changes). */
export const FORBIDDEN_PHRASES_RE =
  /(অপ্রয়োজনীয়|অপ্রয়োজনীয়|দরকার\s*নেই|প্রয়োজন\s*নেই|করবেন\s*না|করার\s*দরকার\s*নেই|বাদ\s*দিন|বাদ\s*দেবেন|unnecessary|not\s*needed|do\s*not\s*do|skip\s*this\s*test|you\s*have\s+[a-z\s]+disease|change\s*dose|stop\s*taking)/i;

export const EMERGENCY_TEXT_RE =
  /(troponin|d-?dimer|abg|arterial\s*blood\s*gas|ct\s*(?:head|brain)\s*(?:stat|urgent)|\bstat\b|chest\s*pain|acute\s*(?:mi|coronary|abdomen|stroke)|sepsis|unconscious|বুকে\s*ব্যথা|শ্বাসকষ্ট|অজ্ঞান|জরুরি|খিঁচুনি|স্ট্রোক|হার্ট\s*অ্যাটাক)/i;

const MEDICINE_LINE_RE =
  /^(\s*(?:tab|cap|syr|susp|inj|drop|drops|ointment|cream|gel|inhaler|spray|suppository|oral|rx)\b|\s*\d+\s*\+\s*\d+\s*\+\s*\d+)/i;

const LOW_QUALITY_LINE_RE =
  /(\?\?\?|\[unclear\]|\[illegible\]|\[blurry\]|অস্পষ্ট|পড়া যায় না|illegible)/i;

const TEST_KEYWORD_RE =
  /(x-?ray|usg|ultrasound|mri|ct\s*scan|ecg|echo|culture|biopsy|panel|profile|test|antigen|serum|urine|stool|blood|esr|crp|tsh|hba1c)/i;

const HEADER_LINE_RE =
  /^(chief\s*complaint|c\/c|dx|diagnosis|patient|age|sex|dr\.|date|advice|follow\s*up|next\s*visit|signature|patient\s*name)\b/i;

const TESTS_SECTION_START_RE = /^(investigations?|tests?|test\s*list|প্রেসক্রিপশন টেস্ট|পরীক্ষা)\s*[:\-]?/i;
const TESTS_SECTION_END_RE =
  /^(advice|follow\s*up|next\s*visit|signature|patient\s*name|date|chief\s*complaint|c\/c|dx|diagnosis)\b/i;

export function sanitizeReasonAndPriority(
  priority: string,
  reasonBn: string,
  confidence: number
): { priority: TestPriority; reasonBn: string } {
  const cleanPriority: TestPriority = isTestPriority(priority) ? priority : "review";
  const cleanReason = (reasonBn || "").trim();

  if (confidence < LOW_CONFIDENCE_THRESHOLD || LOW_QUALITY_LINE_RE.test(cleanReason)) {
    return { priority: "review", reasonBn: LOW_CONFIDENCE_REASON_BN };
  }

  if (!cleanReason || FORBIDDEN_PHRASES_RE.test(cleanReason)) {
    if (cleanPriority === "review") {
      return { priority: "review", reasonBn: `এই টেস্টটির কারণ ${UNSURE_BN} — ${REVIEW_DISCUSSION_BN}।` };
    }
    return { priority: "review", reasonBn: `চিকিৎসকের পরামর্শ অনুযায়ী যাচাইয়ের জন্য — ${REVIEW_DISCUSSION_BN}।` };
  }

  let reason = cleanReason;
  if (cleanPriority === "review" && !reason.includes(REVIEW_DISCUSSION_BN)) {
    reason = `${reason.replace(/[।.]+$/, "")} — ${REVIEW_DISCUSSION_BN}।`;
  }
  return { priority: cleanPriority, reasonBn: reason.slice(0, 500) };
}

export function sanitizeNameBn(nameBn: string, confidence: number): string {
  const clean = (nameBn || "").trim();
  if (confidence < LOW_CONFIDENCE_THRESHOLD || !clean || FORBIDDEN_PHRASES_RE.test(clean)) {
    return UNSURE_BN;
  }
  return clean.slice(0, 255);
}

function matchProfile(lineText: string): CanonicalTestSpec | null {
  const norm = ` ${normalizeTestToken(lineText)} `;
  let best: CanonicalTestSpec | null = null;
  let bestLen = 0;
  for (const spec of KNOWN_TEST_PROFILES) {
    for (const alias of spec.aliases) {
      const normAlias = normalizeTestToken(alias);
      if (normAlias && norm.includes(` ${normAlias} `) && normAlias.length > bestLen) {
        best = spec;
        bestLen = normAlias.length;
      }
    }
  }
  return best;
}

function looksLikeTestLine(line: string): boolean {
  if (matchProfile(line)) return true;
  if (TEST_KEYWORD_RE.test(line)) return true;
  return false;
}

/**
 * Extract candidate test lines from raw prescription text.
 * Medicine lines, patient headers and advice text are skipped; low-quality markers are kept.
 */
export function extractCandidateTestLines(rawText: string): OcrLine[] {
  const lines: OcrLine[] = [];
  let inTestsSection = false;

  for (const rawLine of (rawText || "").split(/\r?\n/)) {
    let line = rawLine.replace(/^[\s•\-*]+/, "").trim();
    if (!line) continue;

    const sectionMatch = line.match(TESTS_SECTION_START_RE);
    if (sectionMatch) {
      inTestsSection = true;
      const trailing = line.replace(TESTS_SECTION_START_RE, "").replace(/^[:\-\s]+/, "").trim();
      if (!trailing) continue;
      line = trailing;
    } else if (TESTS_SECTION_END_RE.test(line)) {
      inTestsSection = false;
      continue;
    }

    if (MEDICINE_LINE_RE.test(line)) continue;
    if (HEADER_LINE_RE.test(line)) continue;

    const isUnclear = LOW_QUALITY_LINE_RE.test(line);
    const looksLikeTest = inTestsSection || looksLikeTestLine(line);
    if (!looksLikeTest) continue;
    // In the tests section, skip obvious narrative/advice sentences.
    if (inTestsSection && line.split(/\s+/).length > 12 && !looksLikeTestLine(line)) continue;

    lines.push({ text: line.slice(0, 500), confidence: isUnclear ? 0.35 : 0.88 });
  }
  return lines;
}

/** Normalize OCR items supplied by the vision/OCR layer; never silently drops unclear lines. */
export function selectOcrTestLines(ocrItems: OcrLine[]): OcrLine[] {
  const out: OcrLine[] = [];
  for (const item of ocrItems) {
    const text = (item.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const confidence = Math.max(0, Math.min(1, Number.isFinite(item.confidence) ? item.confidence : 0.85));
    const unclear = LOW_QUALITY_LINE_RE.test(text) || confidence < LOW_CONFIDENCE_THRESHOLD;
    if (MEDICINE_LINE_RE.test(text) && !looksLikeTestLine(text)) continue;
    if (HEADER_LINE_RE.test(text) && !looksLikeTestLine(text)) continue;
    if (!unclear && !looksLikeTestLine(text)) continue;
    out.push({ text: text.slice(0, 500), confidence });
  }
  return out;
}

export interface LlmTestHint {
  nameEn?: string;
  nameBn?: string;
  reasonBn?: string;
  priority?: string;
  confidence?: number;
  sourceText?: string;
}

export interface ClassifyParams {
  rawText?: string;
  ocrItems?: OcrLine[];
  patientAge?: number | null;
  patientSex?: string | null;
  chiefComplaint?: string | null;
  diagnosis?: string | null;
  prices?: DiagnosticPriceRow[];
  llmItems?: LlmTestHint[];
  includeDisclaimer?: boolean;
}

export interface ClassifyResult {
  tests: ExtractedTest[];
  emergencyFlag: boolean;
  emergencyMessageBn: string | null;
  disclaimerBn: string;
}

export function buildClassificationPrompt(params: {
  patientAge?: number | null;
  patientSex?: string | null;
  chiefComplaint?: string | null;
  diagnosis?: string | null;
  ocrLines: string[];
}): string {
  const ctx: string[] = [];
  if (params.patientAge !== undefined && params.patientAge !== null) ctx.push(`Age: ${params.patientAge}`);
  if (params.patientSex) ctx.push(`Sex: ${params.patientSex}`);
  if (params.chiefComplaint) ctx.push(`Chief complaint: ${params.chiefComplaint}`);
  if (params.diagnosis) ctx.push(`Written diagnosis/impression: ${params.diagnosis}`);
  const patientCtx = ctx.length ? ctx.join(" | ") : "No extra patient demographic or complaint recorded.";
  const linesBlock = params.ocrLines.length ? params.ocrLines.map((l) => `- ${l}`).join("\n") : "(No text lines)";

  return `You are a clinical prescription test-triage assistant in Bangladesh for Oxpecker AI ("টেস্ট যাচাই").
Patient context: ${patientCtx}

STRICT SAFETY RULES:
1. Classify each prescribed investigation into one of ONLY 4 priorities: "must", "needed", "optional", "review".
2. Write \`nameBn\` and \`reasonBn\` (1 simple Bengali sentence explaining why the doctor may have ordered it).
3. Flag duplicate tests OR tests clearly unrelated to the recorded chief complaint as priority "review" (NEVER call any test "unnecessary" / "অপ্রয়োজনীয়" and NEVER advise skipping a doctor's test).
4. For ANY item in priority "review", ALWAYS include the exact phrase: "${REVIEW_DISCUSSION_BN}".
5. NEVER diagnose a condition, NEVER suggest treatment or medicines, NEVER change medicine dosages, NEVER invent prices or accuracy percentages.
6. If handwriting/OCR is uncertain or ambiguous, mark confidence < ${LOW_CONFIDENCE_THRESHOLD}, set priority "review", say "${UNSURE_BN}" in reasonBn, and preserve the exact OCR line in sourceText.

Extracted prescription lines:
${linesBlock}

Return strict JSON object with key "tests" — an array of:
{ "nameEn": string, "nameBn": string, "reasonBn": string, "priority": "must"|"needed"|"optional"|"review", "confidence": number (0-1), "sourceText": exact OCR line }`;
}

/** Parse and validate LLM JSON output. Invalid rows are discarded (deterministic fallback still applies). */
export function parseLlmClassification(rawText: string): LlmTestHint[] {
  if (!rawText) return [];
  const fenced =
    rawText.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ??
    (rawText.trim().startsWith("{") || rawText.trim().startsWith("[") ? rawText.trim() : null);
  if (!fenced) return [];
  try {
    const parsed = JSON.parse(fenced);
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tests) ? parsed.tests : [];
    const hints: LlmTestHint[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const sourceText = typeof row.sourceText === "string" ? row.sourceText.trim() : "";
      if (!sourceText) continue;
      const confidence = Number(row.confidence);
      hints.push({
        nameEn: typeof row.nameEn === "string" ? row.nameEn.trim() : undefined,
        nameBn: typeof row.nameBn === "string" ? row.nameBn.trim() : undefined,
        reasonBn: typeof row.reasonBn === "string" ? row.reasonBn.trim() : undefined,
        priority: typeof row.priority === "string" ? row.priority : undefined,
        confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : undefined,
        sourceText,
      });
    }
    return hints.slice(0, 60);
  } catch {
    return [];
  }
}

export function classifyTests(params: ClassifyParams): ClassifyResult {
  const lines: OcrLine[] = params.ocrItems
    ? selectOcrTestLines(params.ocrItems)
    : extractCandidateTestLines(params.rawText || "");

  const llmBySource = new Map<string, LlmTestHint>();
  for (const hint of params.llmItems || []) {
    if (hint.sourceText) llmBySource.set(hint.sourceText.trim().toLowerCase(), hint);
  }

  const complaintText = `${params.chiefComplaint || ""} ${params.diagnosis || ""}`.trim().toLowerCase();
  const seenCanonical = new Set<string>();
  const prices = params.prices || [];
  const tests: ExtractedTest[] = [];

  lines.forEach((entry, idx) => {
    const sourceText = entry.text.trim();
    if (!sourceText) return;
    const confidence = Math.max(0, Math.min(1, Math.round(entry.confidence * 100) / 100));
    const llmItem = llmBySource.get(sourceText.toLowerCase());
    const profile = matchProfile(sourceText);
    const isLowConf = confidence < LOW_CONFIDENCE_THRESHOLD || LOW_QUALITY_LINE_RE.test(sourceText);

    let nameEn: string;
    let nameBn: string;
    let rawPriority: string;
    let rawReason: string;

    if (isLowConf) {
      nameEn = (llmItem?.nameEn || sourceText).trim() || sourceText;
      nameBn = UNSURE_BN;
      rawPriority = "review";
      rawReason = LOW_CONFIDENCE_REASON_BN;
    } else if (profile) {
      nameEn = profile.canonicalEn;
      nameBn = llmItem?.nameBn || profile.nameBn;
      rawPriority = llmItem?.priority || profile.defaultPriority;
      rawReason = llmItem?.reasonBn || profile.defaultReasonBn;

      const canonicalKey = normalizeTestToken(nameEn);
      if (seenCanonical.has(canonicalKey)) {
        rawPriority = "review";
        rawReason = `প্রেসক্রিপশনে একই ধরনের টেস্ট একাধিকবার থাকতে পারে — ${REVIEW_DISCUSSION_BN}।`;
      }
      seenCanonical.add(canonicalKey);

      if (
        complaintText &&
        rawPriority === "optional" &&
        profile.relevantComplaints.length > 0 &&
        !profile.relevantComplaints.some((kw) => complaintText.includes(kw.toLowerCase()))
      ) {
        rawPriority = "review";
        rawReason = `আপনার মূল সমস্যার সাথে সরাসরি সম্পর্ক নিশ্চিত নই — ${REVIEW_DISCUSSION_BN}।`;
      }
    } else {
      nameEn = (llmItem?.nameEn || sourceText).trim();
      nameBn = llmItem?.nameBn || UNSURE_BN;
      const canonicalKey = normalizeTestToken(nameEn);
      if (canonicalKey && seenCanonical.has(canonicalKey)) {
        rawPriority = "review";
        rawReason = `একই পরীক্ষা একাধিকবার লেখা থাকতে পারে — ${REVIEW_DISCUSSION_BN}।`;
      } else {
        rawPriority = llmItem?.priority || "review";
        rawReason = llmItem?.reasonBn || `এই পরীক্ষাটির প্রয়োজনীয়তা সম্পর্কে ${UNSURE_BN} — ${REVIEW_DISCUSSION_BN}।`;
      }
      if (canonicalKey) seenCanonical.add(canonicalKey);
    }

    const { priority, reasonBn } = sanitizeReasonAndPriority(rawPriority, rawReason, confidence);
    const { costRangeBdt, costSource } = lookupDbPrice(prices, nameEn, sourceText);

    tests.push({
      id: `test-${idx + 1}`,
      nameEn: nameEn.slice(0, 255),
      nameBn: sanitizeNameBn(nameBn, confidence),
      reasonBn,
      priority,
      confidence,
      sourceText: sourceText.slice(0, 500),
      costRangeBdt,
      costSource,
    });
  });

  const combinedText = [
    params.rawText || "",
    params.chiefComplaint || "",
    params.diagnosis || "",
    ...tests.map((t) => t.sourceText),
  ].join(" ");
  const emergencyFlag = EMERGENCY_TEXT_RE.test(combinedText);

  return {
    tests,
    emergencyFlag,
    emergencyMessageBn: emergencyFlag ? EMERGENCY_BANNER_BN : null,
    disclaimerBn: DISCLAIMER_BN,
  };
}
