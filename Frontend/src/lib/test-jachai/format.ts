import type { TestPriority } from "./types";

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

export function toBnDigits(value: string | number): string {
  return String(value).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)]);
}

export function formatTaka(amount: number): string {
  return `৳${toBnDigits(Math.max(0, Math.round(amount)).toLocaleString("en-US"))}`;
}

export function formatTakaRange(range: [number, number]): string {
  if (range[0] === range[1]) return formatTaka(range[0]);
  return `${formatTaka(range[0])}–${toBnDigits(Math.round(range[1]).toLocaleString("en-US"))}`;
}

export type ConfidenceLabel = "নিশ্চিত" | "মোটামুটি" | "অনিশ্চিত";

export function confidenceLabel(confidence: number): ConfidenceLabel {
  if (confidence >= 0.8) return "নিশ্চিত";
  if (confidence >= 0.55) return "মোটামুটি";
  return "অনিশ্চিত";
}

export const GROUP_ORDER: readonly TestPriority[] = ["must", "needed", "optional", "review"];

export interface GroupMeta {
  key: TestPriority;
  titleBn: string;
  hintBn: string;
  /** Flat section left-border colour (hex so print + inline styles match). */
  borderColor: string;
  /** Accessible text/badge colour on white. */
  textColor: string;
  /** Very light flat background for the heading strip. */
  tint: string;
}

export const GROUP_META: Record<TestPriority, GroupMeta> = {
  must: {
    key: "must",
    titleBn: "করতেই হবে",
    hintBn: "রোগ নির্ণয়ের জন্য জরুরি বা অপরিহার্য",
    borderColor: "#b91c1c",
    textColor: "#991b1b",
    tint: "#fef2f2",
  },
  needed: {
    key: "needed",
    titleBn: "দরকার আছে",
    hintBn: "গুরুত্বপূর্ণ, করা উচিত",
    borderColor: "#b45309",
    textColor: "#92400e",
    tint: "#fffbeb",
  },
  optional: {
    key: "optional",
    titleBn: "না করলেও চলবে",
    hintBn: "নিরাপদে পরে বা বাদ দেওয়া যায়",
    borderColor: "#475569",
    textColor: "#334155",
    tint: "#f8fafc",
  },
  review: {
    key: "review",
    titleBn: "যাচাই দরকার",
    hintBn: "ডাক্তারের সাথে একবার কথা বলে নিন",
    borderColor: "#6d28d9",
    textColor: "#5b21b6",
    tint: "#f5f3ff",
  },
};

export function countByPriority(priorities: TestPriority[]): Record<TestPriority, number> {
  const counts: Record<TestPriority, number> = { must: 0, needed: 0, optional: 0, review: 0 };
  for (const p of priorities) counts[p] += 1;
  return counts;
}

export function formatDateBn(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleDateString("bn-BD", { day: "numeric", month: "long", year: "numeric" });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
