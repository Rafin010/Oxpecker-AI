import { GROUP_META, GROUP_ORDER, confidenceLabel, formatDateBn, formatTakaRange, toBnDigits } from "@/lib/test-jachai/format";
import { computePriceSummary } from "@/lib/test-jachai/price";
import {
  MUST_EXCLUDE_WARNING_BN,
  PRICE_FOOTNOTE_BN,
  type TestJachaiAnalysis,
} from "@/lib/test-jachai/types";
import { summarizeCounts } from "@/lib/test-jachai/share";

export function TestJachaiPrintSheet({
  analysis,
  includedIds,
}: {
  analysis: TestJachaiAnalysis;
  includedIds: string[];
}) {
  const included = new Set(includedIds);
  const counts = summarizeCounts(analysis.tests);
  const summary = computePriceSummary(analysis.tests, includedIds);
  const mustExcluded = analysis.tests.some((t) => t.priority === "must" && !included.has(t.id));

  return (
    <div className="tj-print-sheet" aria-hidden="true">
      <div style={{ maxWidth: "760px", margin: "0 auto", color: "#0f172a", fontSize: "12px", lineHeight: 1.55 }}>
        <div style={{ borderBottom: "2px solid #0f172a", paddingBottom: "10px", marginBottom: "14px" }}>
          <h1 style={{ fontSize: "22px", fontWeight: 700, margin: 0 }}>টেস্ট যাচাই</h1>
          <p style={{ margin: "2px 0 0", fontSize: "12px", color: "#334155" }}>
            টেস্ট বুঝুন, অপ্রয়োজনীয় খরচ এড়ান
          </p>
          <p style={{ margin: "8px 0 0", fontSize: "11px", color: "#475569" }}>
            তারিখ: {formatDateBn(analysis.createdAt)} · মোট টেস্ট: {toBnDigits(analysis.tests.length)}টি ·
            করতেই হবে {toBnDigits(counts.must)}টি · দরকার আছে {toBnDigits(counts.needed)}টি · না করলেও চলবে{" "}
            {toBnDigits(counts.optional)}টি · যাচাই দরকার {toBnDigits(counts.review)}টি
          </p>
        </div>

        {analysis.emergencyFlag && analysis.emergencyMessageBn && (
          <div style={{ border: "1.5px solid #b91c1c", padding: "8px 10px", marginBottom: "12px", color: "#991b1b" }}>
            <strong>জরুরি সতর্কতা:</strong> {analysis.emergencyMessageBn}
          </div>
        )}

        {mustExcluded && (
          <div style={{ border: "1px solid #b45309", padding: "8px 10px", marginBottom: "12px", color: "#92400e" }}>
            ⚠ {MUST_EXCLUDE_WARNING_BN}
          </div>
        )}

        {GROUP_ORDER.map((key) => {
          const groupTests = analysis.tests.filter((t) => t.priority === key && included.has(t.id));
          if (!groupTests.length) return null;
          const meta = GROUP_META[key];
          return (
            <div key={key} style={{ marginBottom: "14px", breakInside: "avoid" }}>
              <h2
                style={{
                  fontSize: "14px",
                  fontWeight: 700,
                  margin: "0 0 6px",
                  paddingLeft: "8px",
                  borderLeft: `4px solid ${meta.borderColor}`,
                  color: meta.textColor,
                }}
              >
                {meta.titleBn} ({toBnDigits(groupTests.length)}টি)
              </h2>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ textAlign: "left", color: "#475569", fontSize: "10.5px" }}>
                    <th style={{ padding: "4px 6px", borderBottom: "1px solid #cbd5e1" }}>টেস্ট</th>
                    <th style={{ padding: "4px 6px", borderBottom: "1px solid #cbd5e1" }}>কেন দরকার হতে পারে</th>
                    <th style={{ padding: "4px 6px", borderBottom: "1px solid #cbd5e1" }}>আভাস</th>
                    <th style={{ padding: "4px 6px", borderBottom: "1px solid #cbd5e1", textAlign: "right" }}>
                      আনুমানিক দাম
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {groupTests.map((test) => (
                    <tr key={test.id} style={{ verticalAlign: "top", breakInside: "avoid" }}>
                      <td style={{ padding: "5px 6px", borderBottom: "1px solid #e2e8f0" }}>
                        <strong>{test.nameEn}</strong>
                        <br />
                        <span style={{ color: "#334155" }}>{test.nameBn}</span>
                      </td>
                      <td style={{ padding: "5px 6px", borderBottom: "1px solid #e2e8f0" }}>{test.reasonBn}</td>
                      <td style={{ padding: "5px 6px", borderBottom: "1px solid #e2e8f0", whiteSpace: "nowrap" }}>
                        {confidenceLabel(test.confidence)}
                      </td>
                      <td style={{ padding: "5px 6px", borderBottom: "1px solid #e2e8f0", textAlign: "right", whiteSpace: "nowrap" }}>
                        {test.costRangeBdt ? formatTakaRange(test.costRangeBdt) : "দাম জানা নেই"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}

        {included.size === 0 && (
          <p style={{ padding: "10px 0", color: "#475569" }}>
            এই তালিকায় কোনো টেস্ট নির্বাচন করা হয়নি।
          </p>
        )}

        <div style={{ borderTop: "2px solid #0f172a", marginTop: "10px", paddingTop: "8px" }}>
          {summary.hasKnownPrices ? (
            <>
              <p style={{ margin: "2px 0" }}>
                সব টেস্ট করলে: প্রায় <strong>{formatTakaRange([summary.all.min, summary.all.max])}</strong>
              </p>
              <p style={{ margin: "2px 0" }}>
                এখনকার তালিকায়: প্রায় <strong>{formatTakaRange([summary.selected.min, summary.selected.max])}</strong>
              </p>
              <p style={{ margin: "2px 0" }}>
                আপনার সাশ্রয়: প্রায় <strong>{formatTakaRange([summary.savings.min, summary.savings.max])}</strong>
              </p>
              {summary.unknownTestCount > 0 && (
                <p style={{ margin: "2px 0", fontSize: "10.5px", color: "#475569" }}>
                  দাম জানা নেই এমন {toBnDigits(summary.unknownTestCount)}টি টেস্ট মোট হিসাবে যোগ করা হয়নি।
                </p>
              )}
              <p style={{ margin: "2px 0", fontSize: "10.5px", color: "#475569" }}>{PRICE_FOOTNOTE_BN}</p>
            </>
          ) : (
            <p style={{ margin: "2px 0" }}>
              দাম জানা নেই — ডেটাবেসে এই টেস্টগুলোর যাচাইকৃত দাম নেই, তাই টাকার হিসাব দেখানো হয়নি।
            </p>
          )}
        </div>

        <div style={{ marginTop: "10px", border: "1px solid #475569", padding: "8px 10px" }}>
          <strong>দ্রষ্টব্য:</strong> {analysis.disclaimerBn}
        </div>
        <p style={{ marginTop: "8px", fontSize: "10px", color: "#64748b" }}>
          Oxpecker AI · টেস্ট যাচাই · এই প্রিন্টে কোনো ডাক্তারের নাম বা রোগ নির্ণয় করা হয়নি।
        </p>
      </div>
    </div>
  );
}
