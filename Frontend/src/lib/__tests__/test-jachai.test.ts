/**
 * টেস্ট যাচাই — core classification, schema validation, safety and price calculator tests.
 */
import assert from "node:assert/strict";
import {
  buildClassificationPrompt,
  classifyTests,
  extractCandidateTestLines,
  parseLlmClassification,
  sanitizeNameBn,
  sanitizeReasonAndPriority,
} from "../test-jachai/classifier";
import {
  computePriceSummary,
  defaultIncludedIds,
  lookupDbPrice,
  normalizePriceRows,
} from "../test-jachai/price";
import {
  DISCLAIMER_BN,
  LOW_CONFIDENCE_REASON_BN,
  REVIEW_DISCUSSION_BN,
  UNSURE_BN,
  TestJachaiValidationError,
  validateAnalysisResult,
  validateAnalyzeInput,
  validateExtractedTest,
  validateSelectionUpdate,
  type ExtractedTest,
} from "../test-jachai/types";

const SAMPLE_TEXT = `Dr. Example Rahman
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
Follow up after 3 days`;

function runTestJachaiTests() {
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed++;
      console.log(`✅ PASS: ${name}`);
    } catch (err: any) {
      failed++;
      console.error(`❌ FAIL: ${name}\n   ${err?.message || String(err)}`);
    }
  }

  return (async () => {
    await test("extracts test lines from investigations section and skips medicines/advice", () => {
      const lines = extractCandidateTestLines(SAMPLE_TEXT);
      const texts = lines.map((l) => l.text);
      assert.ok(texts.some((t) => t.includes("CBC")));
      assert.ok(texts.some((t) => t.includes("Dengue NS1")));
      assert.ok(texts.some((t) => t.includes("USG Whole Abdomen")));
      assert.ok(!texts.some((t) => /Napa|Plenty of fluids|Follow up/i.test(t)));
    });

    await test("maps all four priorities with Bengali names and reasons", () => {
      const result = classifyTests({
        rawText: SAMPLE_TEXT,
        patientAge: 34,
        patientSex: "Male",
        chiefComplaint: "Fever and body ache",
      });
      const byName = Object.fromEntries(result.tests.map((t) => [t.nameEn, t]));
      assert.equal(byName["Complete Blood Count (CBC)"].priority, "must");
      assert.equal(byName["Dengue NS1 Antigen"].priority, "must");
      assert.equal(byName["HbA1c"].priority, "needed");
      assert.equal(byName["USG Whole Abdomen"].priority, "needed");
      // Optional by default, but unrelated to "fever" → flagged for doctor review
      assert.equal(byName["Lipid Profile"].priority, "review");
      assert.ok(byName["Lipid Profile"].reasonBn.includes(REVIEW_DISCUSSION_BN));
      assert.equal(result.emergencyFlag, false);
      assert.equal(result.disclaimerBn, DISCLAIMER_BN);
      for (const t of result.tests) {
        assert.ok(t.nameBn && t.reasonBn && t.sourceText);
        assert.equal(t.costRangeBdt, null, "no DB prices must never invent cost");
      }

      const noComplaint = classifyTests({ rawText: "Investigations:\n- Lipid Profile" });
      assert.equal(noComplaint.tests[0].priority, "optional");
    });

    await test("low-confidence OCR line goes to review with raw text, never dropped", () => {
      const result = classifyTests({
        ocrItems: [
          { text: "[unclear] ???", confidence: 0.2 },
          { text: "S. Creatinine", confidence: 0.4 },
        ],
      });
      assert.equal(result.tests.length, 2);
      for (const t of result.tests) {
        assert.equal(t.priority, "review");
        assert.equal(t.nameBn, UNSURE_BN);
        assert.equal(t.reasonBn, LOW_CONFIDENCE_REASON_BN);
        assert.ok(t.sourceText.length > 0);
        assert.ok(t.confidence < 0.55);
      }
      assert.equal(result.tests[0].sourceText, "[unclear] ???");
    });

    await test("unknown test is flagged for doctor review, never called unnecessary", () => {
      const result = classifyTests({
        ocrItems: [{ text: "Special Hormone Assay Panel", confidence: 0.92 }],
      });
      const item = result.tests[0];
      assert.equal(item.priority, "review");
      assert.ok(item.reasonBn.includes(UNSURE_BN));
      assert.ok(item.reasonBn.includes(REVIEW_DISCUSSION_BN));
      assert.ok(!/অপ্রয়োজনীয়|unnecessary|bad দিন/i.test(item.reasonBn));
    });

    await test("duplicate test is flagged as review with doctor discussion", () => {
      const result = classifyTests({
        ocrItems: [
          { text: "CBC", confidence: 0.95 },
          { text: "Complete Blood Count", confidence: 0.95 },
        ],
      });
      assert.equal(result.tests[0].priority, "must");
      assert.equal(result.tests[1].priority, "review");
      assert.ok(result.tests[1].reasonBn.includes(REVIEW_DISCUSSION_BN));
    });

    await test("forbidden wording is sanitized and never advises skipping", () => {
      const a = sanitizeReasonAndPriority("must", "এই টেস্ট অপ্রয়োজনীয়, বাদ দিন", 0.95);
      assert.equal(a.priority, "review");
      assert.ok(!a.reasonBn.includes("অপ্রয়োজনীয়"));
      assert.ok(!a.reasonBn.includes("বাদ দিন"));
      assert.ok(a.reasonBn.includes(REVIEW_DISCUSSION_BN));

      const b = sanitizeReasonAndPriority("needed", "you have dengue disease", 0.9);
      assert.equal(b.priority, "review");
      assert.ok(b.reasonBn.includes(REVIEW_DISCUSSION_BN));

      const c = sanitizeReasonAndPriority("review", "কিছু কারণ", 0.9);
      assert.ok(c.reasonBn.includes(REVIEW_DISCUSSION_BN));

      const d = sanitizeReasonAndPriority("must", "রক্ত পরীক্ষা", 0.9);
      assert.deepEqual(d, { priority: "must", reasonBn: "রক্ত পরীক্ষা" });

      assert.equal(sanitizeNameBn("অপ্রয়োজনীয় টেস্ট", 0.95), UNSURE_BN);
    });

    await test("emergency wording sets emergency flag and Bengali banner", () => {
      const result = classifyTests({
        rawText: "Investigations:\n- Troponin-I\n- ECG\nChest pain since morning",
      });
      assert.equal(result.emergencyFlag, true);
      assert.ok(result.emergencyMessageBn && result.emergencyMessageBn.includes("৯৯৯"));
    });

    await test("classification prompt includes patient context and strict safety rules", () => {
      const prompt = buildClassificationPrompt({
        patientAge: 52,
        patientSex: "Female",
        chiefComplaint: "Chest discomfort",
        diagnosis: "Suspected angina",
        ocrLines: ["ECG", "Lipid Profile"],
      });
      assert.ok(prompt.includes("Age: 52"));
      assert.ok(prompt.includes("Sex: Female"));
      assert.ok(prompt.includes("Chief complaint: Chest discomfort"));
      assert.ok(prompt.includes("Written diagnosis/impression: Suspected angina"));
      assert.ok(prompt.includes('"must"') && prompt.includes('"review"'));
      assert.ok(prompt.includes("NEVER call any test"));
      assert.ok(prompt.includes(REVIEW_DISCUSSION_BN));
      assert.ok(prompt.includes(UNSURE_BN));
    });

    await test("LLM JSON parsing validates shape and ignores junk", () => {
      const hints = parseLlmClassification(
        '```json\n{"tests":[{"nameEn":"CBC","nameBn":"সিবিসি","reasonBn":"কারণ","priority":"must","confidence":0.9,"sourceText":"CBC"},{"bad":true}]}\n```'
      );
      assert.equal(hints.length, 1);
      assert.equal(hints[0].sourceText, "CBC");
      assert.deepEqual(parseLlmClassification("not json"), []);
    });

    await test("schema validation accepts a valid item and rejects bad priority / inverted price", () => {
      const valid = validateExtractedTest({
        id: "test-1",
        nameEn: "CBC",
        nameBn: "সিবিসি",
        reasonBn: "কারণ",
        priority: "must",
        confidence: 0.9,
        sourceText: "CBC",
        costRangeBdt: [400, 600],
        costSource: "Verified Lab List",
      });
      assert.deepEqual(valid.costRangeBdt, [400, 600]);

      assert.throws(
        () => validateExtractedTest({ ...valid, priority: "unnecessary" }),
        TestJachaiValidationError
      );
      assert.throws(
        () => validateExtractedTest({ ...valid, costRangeBdt: [600, 400] }),
        TestJachaiValidationError
      );
      assert.throws(
        () => validateExtractedTest({ ...valid, costRangeBdt: [400, 600], costSource: null }),
        TestJachaiValidationError
      );
      assert.throws(
        () => validateExtractedTest({ ...valid, confidence: 1.4 }),
        TestJachaiValidationError
      );
    });

    await test("analysis result validation enforces schema and defaults included ids", () => {
      const result = classifyTests({ rawText: SAMPLE_TEXT, chiefComplaint: "Fever" });
      const raw = {
        id: "rxtest-1",
        prescriptionId: "rx-1",
        patientId: "user-1",
        tests: result.tests,
        medicines: [],
        disclaimerBn: DISCLAIMER_BN,
        createdAt: new Date().toISOString(),
        emergencyFlag: false,
        savedToHealthId: false,
      };
      const parsed = validateAnalysisResult(raw);
      assert.deepEqual(
        parsed.includedTestIds,
        result.tests.filter((t) => t.priority === "must" || t.priority === "needed").map((t) => t.id)
      );
      const explicitEmpty = validateAnalysisResult({ ...raw, includedTestIds: [] });
      assert.deepEqual(explicitEmpty.includedTestIds, []);
      assert.throws(
        () => validateAnalysisResult({ ...raw, tests: [{ ...result.tests[0], priority: "nope" }] }),
        TestJachaiValidationError
      );
      assert.throws(
        () => validateAnalysisResult({ ...raw, tests: [result.tests[0], { ...result.tests[0] }] }),
        TestJachaiValidationError
      );
    });

    await test("analyze input validation rejects empty payloads and bad formats", () => {
      assert.throws(() => validateAnalyzeInput({}), TestJachaiValidationError);
      assert.throws(() => validateAnalyzeInput({ rawText: "CBC", mimeType: "application/exe" }), TestJachaiValidationError);
      assert.throws(() => validateAnalyzeInput({ rawText: "CBC", patientAge: 200 }), TestJachaiValidationError);
      assert.throws(() => validateAnalyzeInput({ ocrItems: [{ text: "CBC", confidence: 2 }] }), TestJachaiValidationError);
      const ok = validateAnalyzeInput({ rawText: "CBC", patientAge: 34, patientSex: "Male" });
      assert.equal(ok.rawText, "CBC");
      assert.equal(ok.patientAge, 34);

      assert.throws(
        () => validateSelectionUpdate({ includedTestIds: ["unknown"] }, new Set(["test-1"])),
        TestJachaiValidationError
      );
      assert.deepEqual(validateSelectionUpdate({ includedTestIds: ["test-1", "test-1"] }, new Set(["test-1"])), ["test-1"]);
    });

    await test("price lookup uses only verified DB rows and never invents prices", () => {
      const prices = normalizePriceRows([
        {
          code: "TST-CBC",
          nameEn: "Complete Blood Count (CBC)",
          aliases: ["cbc", "complete blood count"],
          minPriceBdt: 400,
          maxPriceBdt: 650,
          sourceName: "Verified Local Lab List",
          isActive: true,
          isVerified: true,
        },
        {
          code: "TST-OLD",
          nameEn: "Old Test",
          aliases: ["old test"],
          minPriceBdt: 100,
          maxPriceBdt: 200,
          sourceName: "Unverified",
          isActive: true,
          isVerified: false,
        },
        { code: "BAD", nameEn: "Broken", minPriceBdt: 900, maxPriceBdt: 100, sourceName: "x" },
      ]);
      assert.equal(prices.length, 1);
      const hit = lookupDbPrice(prices, "Complete Blood Count (CBC)", "CBC");
      assert.deepEqual(hit.costRangeBdt, [400, 650]);
      assert.equal(hit.costSource, "Verified Local Lab List");

      const miss = lookupDbPrice(prices, "Special Assay", "Special Assay");
      assert.equal(miss.costRangeBdt, null);
      assert.equal(miss.costSource, null);

      const unverified = lookupDbPrice(prices, "Old Test", "Old Test");
      assert.equal(unverified.costRangeBdt, null);
    });

    await test("classification attaches DB price only when a real row exists", () => {
      const prices = normalizePriceRows([
        {
          code: "TST-CBC",
          nameEn: "Complete Blood Count (CBC)",
          aliases: ["cbc"],
          minPriceBdt: 400,
          maxPriceBdt: 600,
          sourceName: "Verified Lab List",
        },
      ]);
      const result = classifyTests({
        rawText: "Investigations:\n- CBC\n- HbA1c",
        prices,
      });
      const byName = Object.fromEntries(result.tests.map((t) => [t.nameEn, t]));
      assert.deepEqual(byName["Complete Blood Count (CBC)"].costRangeBdt, [400, 600]);
      assert.equal(byName["HbA1c"].costRangeBdt, null);
    });

    await test("calculator: unknown-price tests never enter totals and toggling updates savings", () => {
      const prices = normalizePriceRows([
        { code: "CBC", nameEn: "Complete Blood Count (CBC)", aliases: ["cbc"], minPriceBdt: 400, maxPriceBdt: 600, sourceName: "L" },
        { code: "HBA1C", nameEn: "HbA1c", aliases: ["hba1c"], minPriceBdt: 800, maxPriceBdt: 1000, sourceName: "L" },
        { code: "LIPID", nameEn: "Lipid Profile", aliases: ["lipid profile"], minPriceBdt: 1000, maxPriceBdt: 1400, sourceName: "L" },
      ]);
      const result = classifyTests({
        rawText: "Investigations:\n- CBC\n- HbA1c\n- Lipid Profile\n- Vitamin D",
        prices,
      });
      const tests: ExtractedTest[] = result.tests;
      const unknown = tests.find((t) => t.nameEn === "Vitamin D (25-OH)")!;
      assert.equal(unknown.costRangeBdt, null);

      const defaults = defaultIncludedIds(tests);
      assert.ok(defaults.includes(tests.find((t) => t.priority === "must")!.id));
      assert.ok(defaults.includes(tests.find((t) => t.priority === "needed")!.id));
      assert.ok(!defaults.includes(unknown.id), "optional/review are excluded by default");

      const summary = computePriceSummary(tests, defaults);
      // All priced tests: CBC 400-600 + HbA1c 800-1000 + Lipid 1000-1400 = 2200-3000
      assert.deepEqual(summary.all, { min: 2200, max: 3000 });
      // Selected priced: CBC + HbA1c = 1200-1600; unknown never included
      assert.deepEqual(summary.selected, { min: 1200, max: 1600 });
      assert.deepEqual(summary.savings, { min: 1000, max: 1400 });
      assert.equal(summary.pricedTestCount, 3);
      assert.equal(summary.unknownTestCount, 1);
      assert.equal(summary.selectedUnknownCount, 0);

      // Including the unknown-price test must NOT change totals, only unknown counts
      const withUnknown = computePriceSummary(tests, [...defaults, unknown.id]);
      assert.deepEqual(withUnknown.selected, { min: 1200, max: 1600 });
      assert.equal(withUnknown.selectedUnknownCount, 1);

      // Toggling two tests (add Lipid, remove HbA1c) changes totals & savings instantly
      const cbc = tests.find((t) => t.nameEn === "Complete Blood Count (CBC)")!;
      const hba1c = tests.find((t) => t.nameEn === "HbA1c")!;
      const lipid = tests.find((t) => t.nameEn === "Lipid Profile")!;
      const toggled = computePriceSummary(tests, [cbc.id, lipid.id]);
      assert.deepEqual(toggled.selected, { min: 1400, max: 2000 });
      assert.deepEqual(toggled.savings, { min: 800, max: 1000 });
      assert.ok(!toggled.selected.min.toString().includes("800")); // removed HbA1c no longer in total
      assert.ok(![cbc.id, hba1c.id, lipid.id].includes(unknown.id));
    });

    await test("calculator with no known prices yields zero totals and hasKnownPrices=false", () => {
      const result = classifyTests({ rawText: "Investigations:\n- CBC\n- HbA1c" });
      const summary = computePriceSummary(result.tests, defaultIncludedIds(result.tests));
      assert.deepEqual(summary.selected, { min: 0, max: 0 });
      assert.equal(summary.hasKnownPrices, false);
      assert.equal(summary.unknownTestCount, 2);
    });

    console.log(`\nটেস্ট যাচাই core tests: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
  })();
}

runTestJachaiTests();
