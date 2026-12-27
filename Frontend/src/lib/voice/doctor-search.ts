/**
 * Voice doctor search — the ONLY source of doctor data for the voice flow.
 *
 * REAL DATA ONLY. The previous version merged `mockDoctors` into every result,
 * and that directory is not a directory: `mockData.ts` generates BMDC numbers
 * (`(index * 383 + 14321) % 85000`), room numbers, coordinates, ratings and a
 * shared phone number arithmetically. Offering those as bookable doctors is
 * unsafe, and it is why the assistant "felt like a demo". They are gone.
 *
 * A database failure is NOT the same as "no match", and must never be disguised
 * as one: it throws DoctorDirectoryUnavailableError so the caller can say so.
 *
 * Ranking is deterministic code (Master Prompt), never the model's choice:
 *   specialty filter → preference filters (female doctor, budget ceiling)
 *   → distance (when the caller shared a location) → lowest fee
 *   → earliest available slot.
 */
import { prisma, withDbTimeout } from "@/lib/prisma";

/** The directory could not be read — distinct from "no doctor matched". */
export class DoctorDirectoryUnavailableError extends Error {
  constructor(public readonly reason?: unknown) {
    super("doctor_directory_unavailable");
    this.name = "DoctorDirectoryUnavailableError";
  }
}

export interface VoiceDoctor {
  id: string;
  name: string;
  degree: string;
  speciality: string;
  hospital: string;
  location: string;
  consultationFee: number;
  gender: string | null;
  rating: number;
  /** Years in practice, when the directory states it (0 = not stated). */
  experience: number;
  distanceKm: number | null;
  slots: VoiceSlot[];
}

export interface VoiceSlot {
  label: string;
  dateTimeISO: string | null;
  /** True when the slot came from the clinic's published availableSlots data. */
  published: boolean;
}

export interface DoctorSearchParams {
  speciality?: string | null;
  symptomText?: string | null;
  locationText?: string | null;
  maxFee?: number | null;
  femaleOnly?: boolean;
  userLat?: number | null;
  userLng?: number | null;
  limit?: number;
}

const KNOWN_BD_AREAS: Array<{ keys: string[]; lat: number; lng: number; label: string }> = [
  { keys: ["dhanmondi", "ধানমন্ডি", "kalabagan", "কলাবাগান", "green road", "গ্রিন রোড", "panthapath", "পান্থপথ", "science lab", "সায়েন্স ল্যাব", "জিজ্ঞাতলা", "jigatola"], lat: 23.7465, lng: 90.376, label: "Dhanmondi, Dhaka" },
  { keys: ["mirpur", "মিরপুর", "pallabi", "পল্লবী", "kazipara", "কাজীপাড়া", "shewrapara", "শেওড়াপাড়া"], lat: 23.8069, lng: 90.3687, label: "Mirpur, Dhaka" },
  { keys: ["uttara", "উত্তরা", "airport", "বিমানবন্দর", "abdullahpur", "আবদুল্লাহপুর"], lat: 23.8759, lng: 90.3795, label: "Uttara, Dhaka" },
  { keys: ["gulshan", "গুলশান", "banani", "বনানী", "baridhara", "বারিধারা"], lat: 23.7925, lng: 90.4078, label: "Gulshan-Banani, Dhaka" },
  { keys: ["mohammadpur", "মোহাম্মদপুর", "adabor", "আদাবর", "lalmatia", "লালমাটিয়া"], lat: 23.7658, lng: 90.3587, label: "Mohammadpur, Dhaka" },
  { keys: ["farmgate", "ফার্মগেট", "karwan bazar", "কারওয়ান বাজার", "tejg", "তেজগাঁও"], lat: 23.7576, lng: 90.391, label: "Farmgate, Dhaka" },
  { keys: ["shahbag", "শাহবাগ", "banglamotor", "বাংলামোটর", "elephant road", "এলিফ্যান্ট রোড"], lat: 23.7389, lng: 90.3948, label: "Shahbagh, Dhaka" },
  { keys: ["mohakhali", "মহাখালী"], lat: 23.7778, lng: 90.4057, label: "Mohakhali, Dhaka" },
  { keys: ["bashundhara", "বসুন্ধরা", "kuril", "কুড়িল"], lat: 23.8191, lng: 90.4526, label: "Bashundhara, Dhaka" },
  { keys: ["badda", "বাড্ডা", "rampura", "রামপুরা", "banasree", "বনশ্রী"], lat: 23.7745, lng: 90.4257, label: "Badda-Rampura, Dhaka" },
  { keys: ["moghbazar", "মগবাজার", "malibagh", "মালিবাগ", "shantinagar", "শান্তিনগর", "kakrail", "কাকরাইল"], lat: 23.7493, lng: 90.4106, label: "Malibagh-Moghbazar, Dhaka" },
  { keys: ["motijheel", "মতিঝিল", "paltan", "পল্টন", "kakrail", "khilgaon", "খিলগাঁও"], lat: 23.733, lng: 90.4172, label: "Motijheel-Paltan, Dhaka" },
  { keys: ["jatrabari", "যাত্রাবাড়ী", "যাত্রাবাড়ি", "wari", "ওয়ারী", "old dhaka", "পুরান ঢাকা"], lat: 23.7104, lng: 90.4328, label: "Old Dhaka-Jatrabari" },
  { keys: ["savar", "সাভার"], lat: 23.8583, lng: 90.2667, label: "Savar" },
  { keys: ["gazipur", "গাজীপুর", "tongi", "টঙ্গী"], lat: 23.9999, lng: 90.4203, label: "Gazipur" },
  { keys: ["narayanganj", "নারায়ণগঞ্জ"], lat: 23.6238, lng: 90.5, label: "Narayanganj" },
  { keys: ["chattogram", "chittagong", "চট্টগ্রাম"], lat: 22.3569, lng: 91.7832, label: "Chattogram" },
  { keys: ["sylhet", "সিলেট"], lat: 24.8949, lng: 91.8687, label: "Sylhet" },
  { keys: ["rajshahi", "রাজশাহী"], lat: 24.3745, lng: 88.6042, label: "Rajshahi" },
  { keys: ["khulna", "খুলনা"], lat: 22.8456, lng: 89.5403, label: "Khulna" },
];

export function resolveKnownBangladeshAreaCoords(areaText?: string | null): { lat: number; lng: number; label: string } | null {
  if (!areaText) return null;
  const q = areaText.toLowerCase().trim();
  if (!q) return null;
  for (const area of KNOWN_BD_AREAS) {
    if (area.keys.some((k) => q.includes(k))) {
      return { lat: area.lat, lng: area.lng, label: area.label };
    }
  }
  return null;
}

export function nearestKnownBangladeshAreaLabel(lat: number, lng: number): string {
  let bestLabel = "Dhaka";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const area of KNOWN_BD_AREAS) {
    const d = haversineKm(lat, lng, area.lat, area.lng);
    if (d < bestDist) {
      bestDist = d;
      bestLabel = area.label;
    }
  }
  return bestDist <= 30 ? bestLabel : "আপনার বর্তমান লোকেশন";
}

const SPECIALITY_RULES: Array<{ terms: string[]; candidates: string[] }> = [
  {
    terms: ["cardio", "cardiolog", "heart", "chest pain", "palpitation", "pressure", "bp", "hypertension", "হার্ট", "হৃদ", "বুক ব্যথা", "বুকে ব্যথা", "বুক ধড়ফড়", "বুক ধড়ফড়", "প্রেসার", "রক্তচাপ"],
    candidates: ["Cardiology", "Medicine", "General Medicine"],
  },
  {
    terms: ["derm", "dermatolog", "skin", "rash", "itch", "acne", "eczema", "hair", "allergy", "চর্ম", "ত্বক", "চুলকানি", "অ্যালার্জি", "র‍্যাশ", "ফুসকুড়ি", "চুল পড়া"],
    candidates: ["Dermatology", "Medicine"],
  },
  {
    terms: ["ent", "otolaryng", "ear", "nose", "throat", "tonsil", "sinus", "hearing", "নাক", "কান", "গলা", "টনসিল", "সাইনাস"],
    candidates: ["ENT", "General Medicine"],
  },
  {
    terms: ["endocrin", "diabetes", "diabetic", "thyroid", "hormone", "sugar", "ডায়াবেটিস", "ডায়াবেটিস", "থাইরয়েড", "হরমোন", "সুগার"],
    candidates: ["Endocrinology", "Medicine"],
  },
  {
    terms: ["gynae", "gyne", "obstet", "pregnan", "period", "pcos", "pcod", "gynecolog", "গাইনি", "মেয়েদের", "মেয়েদের", "মহিলা রোগ", "মাসিক", "গর্ভ"],
    candidates: ["Gynaecology", "General Medicine"],
  },
  {
    terms: ["hepat", "gastro", "gastroenter", "liver", "stomach", "abdom", "acidity", "gastric", "ulcer", "jaundice", "diarr", "গ্যাস্ট্রো", "লিভার", "জন্ডিস", "পেট", "অ্যাসিডিটি", "গ্যাস্ট্রিক", "বমি", "ডায়রিয়া", "ডায়রিয়া", "বদহজম"],
    candidates: ["Hepatology", "Medicine", "General Medicine"],
  },
  {
    terms: ["nephr", "kidney", "renal", "creatinine", "dialysis", "কিডনি"],
    candidates: ["Nephrology", "Urology", "Medicine"],
  },
  {
    terms: ["urol", "urin", "prostate", "stone", "bladder", "প্রস্রাব", "মূত্র"],
    candidates: ["Urology", "Surgery"],
  },
  {
    terms: ["neuro", "headache", "migraine", "stroke", "seizure", "nerve", "numbness", "paralysis", "dizz", "মাথা ব্যথা", "মাথাব্যথা", "মাইগ্রেন", "স্নায়ু", "স্নায়ু", "মাথা ঘোরা", "স্ট্রোক"],
    candidates: ["Neurology", "Medicine", "General Medicine"],
  },
  {
    terms: ["ophth", "eye", "vision", "cataract", "চোখ", "দৃষ্টি"],
    candidates: ["Ophthalmology"],
  },
  {
    terms: ["pediatr", "paediatr", "child", "baby", "infant", "newborn", "শিশু", "বাচ্চা"],
    candidates: ["Pediatric", "General Medicine"],
  },
  {
    terms: ["psych", "mental", "anxiety", "depress", "sleep", "insomnia", "panic", "মানসিক", "ঘুম", "দুশ্চিন্তা", "হতাশা"],
    candidates: ["Psychiatry"],
  },
  {
    terms: ["oncol", "cancer", "tumor", "chemo", "টিউমার", "ক্যান্সার"],
    candidates: ["Oncology", "Surgery"],
  },
  {
    terms: ["ortho", "orthoped", "orthopaed", "bone", "fracture", "joint", "knee", "back pain", "spine", "shoulder", "ankle", "arthritis", "হাড়", "হাড়", "কোমর", "হাঁটু", "ঘাড়", "ঘাড়", "মেরুদণ্ড", "জয়েন্ট", "জয়েন্ট", "বাত", "ভেঙে", "মচকে", "পঙ্গু", "পায়ে ব্যথা", "পায়ে ব্যথা", "হাতে ব্যথা"],
    candidates: ["Orthopaedics", "Surgery", "Medicine", "General Medicine"],
  },
  {
    terms: ["laparoscop", "hernia", "gallbladder", "appendix", "piles", "ল্যাপারোস্কোপ", "অপারেশন", "পাইলস", "হার্নিয়া"],
    candidates: ["Laparoscopic", "Surgery"],
  },
  {
    terms: ["surg", "wound", "cut", "abscess", "সার্জারি", "অস্ত্রোপচার", "কাটা", "ফোঁড়া"],
    candidates: ["Surgery", "General Medicine"],
  },
  {
    terms: ["pulmon", "respirat", "asthma", "breath", "lung", "fever", "cold", "cough", "flu", "weak", "infection", "medicine", "general", "internal medicine", "শ্বাসকষ্ট", "হাঁপানি", "জ্বর", "সর্দি", "কাশি", "ঠান্ডা", "দুর্বল", "মেডিসিন", "সাধারণ"],
    candidates: ["Medicine", "General Medicine"],
  },
];

function matchesTerm(haystack: string, term: string): boolean {
  if (!haystack || !term) return false;
  if (/^[a-z0-9\s]{1,5}$/.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`).test(haystack);
  }
  return haystack.includes(term);
}

function inferCandidateSpecialities(speciality?: string | null, symptomText?: string | null): string[] {
  const specLow = (speciality || "").toLowerCase().trim();
  const symLow = (symptomText || "").toLowerCase().trim();

  // Score every rule: explicit `speciality` parameter outweighs symptom words (+3 vs +1)
  const scored: Array<{ candidates: string[]; score: number }> = [];
  for (const rule of SPECIALITY_RULES) {
    let score = 0;
    for (const term of rule.terms) {
      if (specLow && matchesTerm(specLow, term)) score += 3;
      if (symLow && matchesTerm(symLow, term)) score += 1;
    }
    if (score > 0) scored.push({ candidates: rule.candidates, score });
  }
  scored.sort((a, b) => b.score - a.score);

  const ordered: string[] = [];
  const pushUnique = (s: string) => {
    const clean = s.trim();
    if (clean && !ordered.some((m) => m.toLowerCase() === clean.toLowerCase())) {
      ordered.push(clean);
    }
  };

  if (scored.length > 0) {
    if (specLow) pushUnique(speciality!);
    for (const entry of scored) {
      for (const c of entry.candidates) pushUnique(c);
    }
    return ordered;
  }

  if (specLow) {
    pushUnique(speciality!);
  }
  // Safe primary-care fallback when no narrow department matched: never leak random Oncology/Psychiatry doctors
  pushUnique("Medicine");
  pushUnique("General Medicine");
  return ordered;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Interpret the free-form `availableSlots` Json as honestly as possible.
 * Supports: ["Sat 10:00 AM", ...], [{ label, dateTime }], [{ day, time }],
 * { slots: [...] }. Anything unrecognised yields no slots — never invented.
 */
export function extractSlots(raw: unknown): VoiceSlot[] {
  const out: VoiceSlot[] = [];
  const push = (label: string, dateTimeISO: string | null) => {
    if (label) out.push({ label, dateTimeISO, published: true });
  };
  const fromItem = (item: any) => {
    if (typeof item === "string") return push(item, null);
    if (item && typeof item === "object") {
      const iso =
        typeof item.dateTime === "string"
          ? item.dateTime
          : typeof item.datetime === "string"
            ? item.datetime
            : null;
      const label =
        typeof item.label === "string"
          ? item.label
          : iso
            ? new Date(iso).toLocaleString("bn-BD")
            : typeof item.day === "string" && typeof item.time === "string"
              ? `${item.day} ${item.time}`
              : typeof item.time === "string"
                ? item.time
                : "";
      push(label, iso && !Number.isNaN(Date.parse(iso)) ? iso : null);
    }
  };
  if (Array.isArray(raw)) raw.forEach(fromItem);
  else if (raw && typeof raw === "object" && Array.isArray((raw as any).slots)) {
    (raw as any).slots.forEach(fromItem);
  }
  return out.slice(0, 7);
}

export async function searchDoctorsForVoice(params: DoctorSearchParams): Promise<VoiceDoctor[]> {
  let rows: any[];
  try {
    rows = await withDbTimeout(
      prisma.doctor.findMany({
        where: { isActive: true },
        orderBy: { rating: "desc" },
        select: {
          id: true,
          name: true,
          degree: true,
          speciality: true,
          hospital: true,
          location: true,
          consultationFee: true,
          gender: true,
          rating: true,
          experience: true,
          lat: true,
          lng: true,
          availableSlots: true,
        },
      }),
      6000
    );
  } catch (err) {
    // Never silently return an empty list: that reads as "no doctor exists",
    // which is a different and much worse lie than "the directory is down".
    throw new DoctorDirectoryUnavailableError(err);
  }

  const areaCoords =
    params.userLat == null && params.userLng == null
      ? resolveKnownBangladeshAreaCoords(params.locationText)
      : null;
  const effLat = params.userLat ?? areaCoords?.lat ?? null;
  const effLng = params.userLng ?? areaCoords?.lng ?? null;

  let results: VoiceDoctor[] = rows.map((r: any) => ({
    id: r.id,
    name: r.name,
    degree: r.degree,
    speciality: r.speciality,
    hospital: r.hospital,
    location: r.location,
    consultationFee: r.consultationFee,
    gender: r.gender ?? null,
    rating: r.rating,
    experience: Number(r.experience) || 0,
    distanceKm:
      effLat != null && effLng != null && r.lat != null && r.lng != null
        ? haversineKm(effLat, effLng, r.lat, r.lng)
        : null,
    slots: extractSlots(r.availableSlots),
  }));

  const candidateSpecs = inferCandidateSpecialities(params.speciality, params.symptomText);
  if (candidateSpecs.length > 0) {
    let bySpeciality: VoiceDoctor[] = [];
    for (const candidate of candidateSpecs) {
      const s = candidate.toLowerCase();
      const hits = results.filter((d) => {
        const docSpec = d.speciality.toLowerCase();
        return docSpec === s || matchesTerm(docSpec, s) || matchesTerm(d.degree.toLowerCase(), s);
      });
      if (hits.length > 0) {
        bySpeciality = hits;
        break;
      }
    }
    if (bySpeciality.length > 0) results = bySpeciality;
  }

  if (params.locationText) {
    const loc = params.locationText.toLowerCase();
    const byLocation = results.filter(
      (d) => d.location.toLowerCase().includes(loc) || d.hospital.toLowerCase().includes(loc)
    );
    if (byLocation.length > 0) results = byLocation;
  }
  if (params.femaleOnly) {
    const femaleFiltered = results.filter((d) => d.gender === "female");
    if (femaleFiltered.length > 0) results = femaleFiltered;
  }
  if (params.maxFee != null) {
    const budgetFiltered = results.filter((d) => d.consultationFee <= params.maxFee!);
    if (budgetFiltered.length > 0) results = budgetFiltered;
  }

  const earliestSlot = (d: VoiceDoctor): number => {
    const times = d.slots
      .map((s) => (s.dateTimeISO ? Date.parse(s.dateTimeISO) : NaN))
      .filter((t) => Number.isFinite(t));
    return times.length > 0 ? Math.min(...times) : Number.POSITIVE_INFINITY;
  };

  // Prioritize nearby proximity + low fee + high rating (valueScore: lower is better).
  const valueScore = (d: VoiceDoctor): number => {
    const distPenalty = d.distanceKm != null ? d.distanceKm * 120 : 0;
    return distPenalty + d.consultationFee - d.rating * 80;
  };

  results.sort((a, b) => {
    const sa = valueScore(a);
    const sb = valueScore(b);
    if (Math.abs(sa - sb) > 1e-6) return sa - sb;
    if (a.consultationFee !== b.consultationFee) return a.consultationFee - b.consultationFee;
    if (a.distanceKm != null && b.distanceKm != null && a.distanceKm !== b.distanceKm) {
      return a.distanceKm - b.distanceKm;
    }
    return earliestSlot(a) - earliestSlot(b);
  });

  return results.slice(0, params.limit ?? 3);
}

/**
 * Look up one doctor by id. Returns null when the row is absent or the database
 * cannot be read — the booking route treats both as "no longer available" and
 * refuses to book, which is the only safe answer.
 */
export async function getDoctorById(id: string): Promise<VoiceDoctor | null> {
  let r: Awaited<ReturnType<typeof prisma.doctor.findUnique>>;
  try {
    r = await withDbTimeout(prisma.doctor.findUnique({ where: { id } }), 6000);
  } catch (err) {
    throw new DoctorDirectoryUnavailableError(err);
  }
  if (!r || !r.isActive) return null;
  return {
    id: r.id,
    name: r.name,
    degree: r.degree,
    speciality: r.speciality,
    hospital: r.hospital,
    location: r.location,
    consultationFee: r.consultationFee,
    gender: (r as any).gender ?? null,
    rating: r.rating,
    experience: Number(r.experience) || 0,
    distanceKm: null,
    slots: extractSlots(r.availableSlots),
  };
}
