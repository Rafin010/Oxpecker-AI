import { NextRequest, NextResponse } from "next/server";
import { isVoiceAssistantEnabled } from "@/lib/voice/flags";
import { getVoiceSession } from "@/lib/voice/session-store";
import { requireSessionUser } from "@/lib/server-auth";
import {
  DoctorDirectoryUnavailableError,
  getDoctorById,
  nearestKnownBangladeshAreaLabel,
  resolveKnownBangladeshAreaCoords,
  searchDoctorsForVoice,
  type VoiceDoctor,
  type VoiceSlot,
} from "@/lib/voice/doctor-search";
import { createVoiceBooking, getVoiceSlip } from "@/lib/voice/booking";

export const dynamic = "force-dynamic";

function parseUpcomingSlotISO(label?: string | null, addDays = 0): string | null {
  if (!label) return null;
  const m = label.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  const meridiem = m[3].toUpperCase();
  if (meridiem === "PM" && hour < 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  const candidate = new Date();
  candidate.setSeconds(0, 0);
  candidate.setHours(hour, minute, 0, 0);
  // Book today if at least 45 minutes in the future; otherwise tomorrow.
  if (candidate.getTime() < Date.now() + 45 * 60_000) {
    candidate.setDate(candidate.getDate() + 1);
  }
  if (addDays > 0) {
    candidate.setDate(candidate.getDate() + addDays);
  }
  return candidate.toISOString();
}

async function resolveAreaLabelFromCoords(lat: number, lng: number): Promise<string> {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&addressdetails=1`,
      {
        headers: {
          "User-Agent": "Oxpecker-Health-Platform/2.0 (health@oxpecker.ai)",
          "Accept-Language": "bn,en;q=0.8",
        },
        signal: AbortSignal.timeout(2200),
      }
    );
    if (res.ok) {
      const data = await res.json();
      const addr = data?.address || {};
      const local =
        addr.quarter ||
        addr.suburb ||
        addr.neighbourhood ||
        addr.road ||
        addr.county ||
        addr.city_district ||
        "";
      const city = (addr.state_district || addr.city || addr.town || addr.district || "")
        .replace(/\s*(জেলা|District)\s*/i, "")
        .trim();
      const parts = [local, city].filter(Boolean);
      if (parts.length > 0) return parts.join(", ").slice(0, 80);
    }
  } catch {
    /* fallback below */
  }
  return nearestKnownBangladeshAreaLabel(lat, lng);
}

function serializeDoctor(d: VoiceDoctor, rank: number) {
  return {
    rank,
    isBestRecommended: rank === 1,
    id: d.id,
    name: d.name,
    degree: d.degree,
    speciality: d.speciality,
    hospital: d.hospital,
    location: d.location,
    consultationFeeBdt: d.consultationFee,
    rating: d.rating,
    experienceYears: d.experience,
    distanceKm: d.distanceKm != null ? Number(d.distanceKm.toFixed(1)) : null,
    availableSlots: d.slots.map((s) => s.label),
  };
}

/**
 * POST /api/ai/voice/live-tool — server execution bridge for Gemini Live tools
 * and live client location updates.
 *
 * Protected by requireSessionUser + active VoiceSession ownership.
 */
export async function POST(req: NextRequest) {
  if (!isVoiceAssistantEnabled()) {
    return NextResponse.json({ ok: false, error: "Voice service disabled" }, { status: 404 });
  }

  const auth = await requireSessionUser(req);
  if (auth.error) return auth.error;

  const body = await req.json().catch(() => ({}));
  const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
  const action = typeof body?.action === "string" ? body.action.trim() : "";
  const args = (body?.args && typeof body.args === "object" ? body.args : {}) as Record<string, unknown>;

  const session = sessionId ? getVoiceSession(sessionId) : null;
  if (!session || session.ended || session.userId !== auth.user.id) {
    return NextResponse.json(
      { ok: false, status: "SESSION_UNAVAILABLE", error: "ভয়েস সেশনটি আর সক্রিয় নেই।" },
      { status: 410, headers: { "Cache-Control": "no-store" } }
    );
  }

  // 1. Update caller's live GPS or area location on the active voice session
  if (action === "update_location") {
    const lat = typeof args.lat === "number" && Number.isFinite(args.lat) ? args.lat : null;
    const lng = typeof args.lng === "number" && Number.isFinite(args.lng) ? args.lng : null;
    const locationText =
      typeof args.locationText === "string" && args.locationText.trim()
        ? args.locationText.trim().slice(0, 80)
        : null;

    if (lat != null && lng != null) {
      session.userLat = lat;
      session.userLng = lng;
      if (!locationText) {
        session.locationText = await resolveAreaLabelFromCoords(lat, lng);
      }
    }
    if (locationText) {
      session.locationText = locationText;
      if (session.userLat == null || session.userLng == null) {
        const known = resolveKnownBangladeshAreaCoords(locationText);
        if (known) {
          session.userLat = known.lat;
          session.userLng = known.lng;
        }
      }
    }

    return NextResponse.json(
      {
        ok: true,
        status: "LOCATION_UPDATED",
        locationShared: session.userLat != null && session.userLng != null,
        userLat: session.userLat,
        userLng: session.userLng,
        locationText: session.locationText,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  // 2. Search real PostgreSQL doctors nearby, prioritized by proximity + lower fee + rating
  if (action === "find_nearby_doctors") {
    const symptom = typeof args.symptom === "string" ? args.symptom.trim() : "";
    const speciality = typeof args.speciality === "string" ? args.speciality.trim() : "";
    const areaTextArg = typeof args.areaText === "string" ? args.areaText.trim() : "";
    const maxFee = typeof args.maxFee === "number" && Number.isFinite(args.maxFee) && args.maxFee > 0
      ? Math.round(args.maxFee)
      : null;
    const femaleOnly = args.femaleOnly === true;

    if (symptom) {
      session.symptomSummary = symptom.slice(0, 300);
      if (!speciality) {
        session.speciality = null;
      }
    }
    if (speciality) {
      session.speciality = speciality.slice(0, 80);
    }
    if (areaTextArg) {
      session.locationText = areaTextArg.slice(0, 80);
    }
    if (maxFee != null) {
      session.budget = maxFee;
    }
    if (femaleOnly) {
      session.femaleOnly = true;
    }

    const effectiveAreaText = areaTextArg || session.locationText;
    const hasGps = session.userLat != null && session.userLng != null;
    const resolvedArea = !hasGps && effectiveAreaText ? resolveKnownBangladeshAreaCoords(effectiveAreaText) : null;
    const hasLocation = hasGps || Boolean(resolvedArea || effectiveAreaText);

    if (!hasLocation) {
      session.stage = "location";
      return NextResponse.json(
        {
          ok: true,
          status: "LOCATION_REQUIRED",
          locationShared: false,
          requestClientLocation: true,
          message:
            "Caller has NOT shared their location yet. Do NOT suggest any hospital or generic specialist yet. Politely ask the caller in Bengali to share their location by tapping the 'লোকেশন শেয়ার করুন' button on screen, or ask them to say their neighborhood/area name (e.g., ধানমন্ডি, মিরপুর, উত্তরা) so you can search nearby affordable doctors from the database.",
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    try {
      const allMatches = await searchDoctorsForVoice({
        speciality: speciality || session.speciality,
        symptomText: symptom || session.symptomSummary,
        locationText: hasGps ? null : effectiveAreaText,
        maxFee: maxFee ?? session.budget,
        femaleOnly: femaleOnly || session.femaleOnly,
        userLat: session.userLat ?? resolvedArea?.lat ?? null,
        userLng: session.userLng ?? resolvedArea?.lng ?? null,
        limit: 6,
      });

      if (allMatches.length === 0) {
        return NextResponse.json(
          {
            ok: true,
            status: "NO_MATCH",
            locationShared: true,
            message:
              "No matching doctors found for those exact filters. Ask if they want to widen the fee budget or search a nearby general medicine/surgery doctor.",
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      session.options = allMatches.slice(0, 3);
      session.moreOptions = allMatches.slice(3, 6);
      session.selectedDoctor = session.options[0];
      session.stage = "options";

      const serialized = session.options.map((doc, idx) => serializeDoctor(doc, idx + 1));
      return NextResponse.json(
        {
          ok: true,
          status: "DOCTORS_FOUND",
          locationShared: true,
          locationMode: hasGps ? "gps" : "area_name",
          areaLabel: resolvedArea?.label || effectiveAreaText || "Current GPS location",
          doctors: serialized,
          bestDoctor: serialized[0],
          instruction:
            "Recommend `bestDoctor` (rank 1 — chosen for nearest distance, lowest fee, and strong rating) by EXACT name, degree/speciality, hospital, distanceKm, consultationFeeBdt, and one available time slot. Tell the caller they can take this doctor and ask clearly in Bengali if you should book the appointment now.",
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    } catch (error) {
      if (error instanceof DoctorDirectoryUnavailableError) {
        return NextResponse.json(
          {
            ok: false,
            status: "DIRECTORY_UNAVAILABLE",
            message:
              "Doctor database is temporarily unavailable. Apologize briefly in Bengali and ask them to try again in a moment.",
          },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        );
      }
      throw error;
    }
  }

  // 3. Create a REAL Appointment in PostgreSQL after explicit caller confirmation
  if (action === "book_doctor_appointment") {
    if (session.appointmentId && session.bookingReference) {
      const existing = await getVoiceSlip(session.appointmentId);
      if (existing) {
        return NextResponse.json(
          {
            ok: true,
            status: "ALREADY_BOOKED",
            slip: existing,
            message: `Already booked with ${existing.doctorName} (Reference: ${existing.reference}). Confirm details briefly.`,
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }
    }

    if (args.confirmed !== true) {
      return NextResponse.json(
        {
          ok: false,
          status: "CONFIRMATION_REQUIRED",
          message:
            "Caller has NOT clearly confirmed booking yet. State the doctor's name and fee again and ask clearly in Bengali: 'বুক করে দেব কি?' Do NOT claim booked.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (session.bookingInProgress) {
      return NextResponse.json(
        {
          ok: false,
          status: "BOOKING_IN_PROGRESS",
          message: "Booking is currently being saved. Ask the caller to hold on for one second.",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    const requestedDoctorId = typeof args.doctorId === "string" ? args.doctorId.trim() : "";
    const requestedDoctorName = typeof args.doctorName === "string" ? args.doctorName.trim().toLowerCase() : "";
    const pool = [...session.options, ...session.moreOptions];
    let targetDoctor: VoiceDoctor | null =
      (requestedDoctorId ? pool.find((d) => d.id === requestedDoctorId) : undefined) ||
      (requestedDoctorName
        ? pool.find((d) => d.name.toLowerCase().includes(requestedDoctorName))
        : undefined) ||
      session.selectedDoctor ||
      session.options[0] ||
      null;

    if (!targetDoctor && requestedDoctorId) {
      targetDoctor = await getDoctorById(requestedDoctorId).catch(() => null);
    }

    if (!targetDoctor) {
      return NextResponse.json(
        {
          ok: false,
          status: "DOCTOR_NOT_SELECTED",
          message:
            "No doctor selected from database yet. Call find_nearby_doctors first, recommend a specific doctor, and confirm before booking.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const liveDoctor = await getDoctorById(targetDoctor.id).catch(() => null);
    if (!liveDoctor) {
      return NextResponse.json(
        {
          ok: false,
          status: "DOCTOR_UNAVAILABLE",
          message: "Selected doctor is currently unavailable. Call find_nearby_doctors to offer another doctor.",
        },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const preferredSlot = typeof args.preferredSlot === "string" ? args.preferredSlot.trim().toLowerCase() : "";
    const matchedSlot: VoiceSlot | null =
      (preferredSlot
        ? liveDoctor.slots.find((s) => s.label.toLowerCase().includes(preferredSlot))
        : undefined) ||
      liveDoctor.slots[0] ||
      null;

    // Give createVoiceBooking a concrete upcoming ISO datetime if the published label is time-only (e.g. "05:00 PM")
    const effectiveSlot: VoiceSlot | null = matchedSlot
      ? {
          ...matchedSlot,
          dateTimeISO: matchedSlot.dateTimeISO || parseUpcomingSlotISO(matchedSlot.label),
        }
      : null;

    if (typeof args.symptomSummary === "string" && args.symptomSummary.trim()) {
      session.symptomSummary = args.symptomSummary.trim().slice(0, 300);
    }

    session.bookingInProgress = true;
    session.selectedDoctor = liveDoctor;
    session.selectedSlot = effectiveSlot;
    session.slotPublished = Boolean(effectiveSlot?.published && effectiveSlot?.dateTimeISO);

    try {
      let slip = null;
      // Try preferred/earliest slot, remaining slots today/tomorrow, and +1 day fallback if booked full.
      const day0Slots: Array<VoiceSlot | null> = [
        effectiveSlot,
        ...liveDoctor.slots
          .filter((s) => !effectiveSlot || s.label !== effectiveSlot.label)
          .map((s) => ({ ...s, dateTimeISO: s.dateTimeISO || parseUpcomingSlotISO(s.label, 0) })),
      ];
      const day1Slots: Array<VoiceSlot | null> = liveDoctor.slots.map((s) => ({
        ...s,
        label: `${s.label} (আগামীকাল/পরদিন)`,
        dateTimeISO: parseUpcomingSlotISO(s.label, 1),
      }));
      const slotsToTry = [...day0Slots, ...day1Slots];

      let lastErr: unknown = null;
      for (const candidateSlot of slotsToTry) {
        try {
          slip = await createVoiceBooking({
            user: auth.user,
            doctor: liveDoctor,
            slot: candidateSlot,
            phone: session.phone,
            patientName: session.patientName,
            symptomSummary: session.symptomSummary,
          });
          session.selectedSlot = candidateSlot;
          break;
        } catch (err) {
          lastErr = err;
          if ((err as Error)?.message === "slot_taken" || (err as Error)?.message === "booking_conflict") {
            continue;
          }
          throw err;
        }
      }

      if (!slip) throw lastErr || new Error("slot_taken");

      session.appointmentId = slip.appointmentId;
      session.bookingReference = slip.reference;
      session.bookingInProgress = false;
      session.stage = "done";

      return NextResponse.json(
        {
          ok: true,
          status: "BOOKED",
          slip,
          message: `Appointment confirmed in database with ${slip.doctorName} (${slip.hospital}, Fee ${slip.fee} BDT, Slot ${slip.slotLabel}, Reference ${slip.reference}). Confirm this warmly in Bengali to the caller.`,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    } catch (error) {
      session.bookingInProgress = false;
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`[Oxpecker Voice] code=LIVE_TOOL_BOOKING_FAILED session=${session.id} reason=${reason}`);
      return NextResponse.json(
        {
          ok: false,
          status: "BOOKING_FAILED",
          error: reason,
          message: "Could not complete the database booking right now. Apologize honestly and offer to retry or pick another time/doctor.",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  return NextResponse.json({ ok: false, error: "Unsupported action" }, { status: 400 });
}
