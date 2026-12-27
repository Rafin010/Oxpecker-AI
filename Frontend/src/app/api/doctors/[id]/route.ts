import { NextRequest, NextResponse } from "next/server";
import { prisma, withDbTimeout } from "@/lib/prisma";
import { findDoctorBySlugOrId, getDoctorSlug } from "@/lib/doctor-slug";
import { mockDoctors, type DoctorProfile } from "@/lib/mockData";

export const dynamic = "force-dynamic";

function mapDbDoctorToProfile(row: any, fallback?: DoctorProfile): DoctorProfile {
  const slots = Array.isArray(row.availableSlots)
    ? row.availableSlots.map((s: any) => (typeof s === "string" ? s : s?.label || "")).filter(Boolean)
    : fallback?.timeSlots || ["05:00 PM", "06:00 PM", "07:00 PM", "08:00 PM"];

  return {
    id: row.id,
    name: row.name,
    title: fallback?.title || `Consultant - ${row.speciality}`,
    qualifications: fallback?.qualifications || [
      {
        degree: row.degree || "MBBS",
        institute: row.hospital || "Verified Medical Institution",
        year: "Verified",
        verified: true,
      },
    ],
    specialty: row.speciality || fallback?.specialty || "General Medicine",
    department: fallback?.department || `${row.speciality || "General Medicine"} Department`,
    bmdc_reg: fallback?.bmdc_reg || "BMDC Verified",
    experienceYears: Number(row.experience) || fallback?.experienceYears || 5,
    hospital: row.hospital || fallback?.hospital || "Oxpecker Network Hospital",
    location: row.location || fallback?.location || "Dhaka, Bangladesh",
    rating: typeof row.rating === "number" && row.rating > 0 ? row.rating : fallback?.rating || 4.8,
    reviews: typeof row.reviewCount === "number" ? row.reviewCount : fallback?.reviews || 25,
    fee: Number(row.consultationFee) || fallback?.fee || 800,
    followUpFee: fallback?.followUpFee || Math.round((Number(row.consultationFee) || 800) * 0.6),
    availability: fallback?.availability || "Available Today",
    image: row.photoUrl || fallback?.image || "/images/signup-doctor.png",
    about:
      fallback?.about ||
      `${row.name} is an experienced ${row.speciality || "Specialist"} (${row.degree || "MBBS"}) practicing at ${row.hospital || "Oxpecker Medical Network"}.`,
    specialtiesList: fallback?.specialtiesList || [row.speciality || "General Consultation"],
    mapLocation: {
      lat: typeof row.lat === "number" ? row.lat : fallback?.mapLocation?.lat || 23.7461,
      lng: typeof row.lng === "number" ? row.lng : fallback?.mapLocation?.lng || 90.3742,
    },
    timeSlots: slots.length > 0 ? slots : ["05:00 PM", "06:00 PM", "07:00 PM"],
    chambers: fallback?.chambers || [
      {
        name: row.hospital || "Main Consultation Chamber",
        address: row.location || "Dhaka, Bangladesh",
        days: "Saturday - Wednesday",
        time: slots.length ? `${slots[0]} - ${slots[slots.length - 1]}` : "05:00 PM - 09:00 PM",
        room: "Consultation Suite",
        phone: "+880 1711-000000",
      },
    ],
    verified: row.isActive ?? true,
  };
}

function mapUserDoctorToProfile(u: any): DoctorProfile {
  const meta = (u.profileMeta && typeof u.profileMeta === "object" ? u.profileMeta : {}) as Record<string, any>;
  const rawChambers = Array.isArray(meta.chambers) ? meta.chambers : [];
  const rawEdu = Array.isArray(meta.education) ? meta.education : [];
  const fee = Number(u.consultationFee) || 1000;
  const specialty = u.specialty || "General Medicine";
  const hospital = u.hospitalName || rawChambers[0]?.name || "Oxpecker Medical Network";

  return {
    id: u.doctorId || u.id,
    name: u.name,
    title: meta.title || `Specialist - ${specialty}`,
    qualifications:
      rawEdu.length > 0
        ? rawEdu.map((e: any) => ({
            degree: e.degree || "MBBS",
            institute: e.institution || e.institute || "Medical College",
            year: e.year || "",
            verified: e.status === "Verified" || u.bmdcStatus === "verified",
          }))
        : [
            {
              degree: u.qualification || "MBBS",
              institute: hospital,
              year: "Registered",
              verified: u.bmdcStatus === "verified",
            },
          ],
    specialty,
    department: `${specialty} Department`,
    bmdc_reg: u.bmdcRegNo ? `BMDC ${u.bmdcRegNo}` : "BMDC Registered",
    experienceYears: Number(u.experienceYears) || 5,
    hospital,
    location: u.address || rawChambers[0]?.address || "Dhaka, Bangladesh",
    rating: 4.9,
    reviews: 32,
    fee,
    followUpFee: Math.round(fee * 0.6),
    availability: "Available Today",
    image: u.avatarUrl || "/images/signup-doctor.png",
    about:
      u.bio ||
      `${u.name} is a registered ${specialty} specialist at ${hospital}, delivering comprehensive evidence-based consultation and digital HealthPass follow-up care.`,
    specialtiesList: [specialty, "Clinical Consultation", "Digital Prescription & Follow-up"],
    mapLocation: { lat: 23.7509, lng: 90.3935 },
    timeSlots: ["05:00 PM", "06:00 PM", "07:00 PM", "08:00 PM"],
    chambers:
      rawChambers.length > 0
        ? rawChambers.map((c: any) => ({
            name: c.name || hospital,
            address: c.address || u.address || "Dhaka, Bangladesh",
            days: Array.isArray(c.days) ? c.days.join(", ") : c.days || "Saturday - Wednesday",
            time: c.time || "05:00 PM - 09:00 PM",
            phone: u.phone || "+880 1711-000000",
          }))
        : [
            {
              name: hospital,
              address: u.address || hospital,
              days: "Saturday - Wednesday",
              time: "05:00 PM - 09:00 PM",
              phone: u.phone || "+880 1711-000000",
            },
          ],
    verified: u.bmdcStatus === "verified",
  };
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id: rawId } = await context.params;
  const decoded = decodeURIComponent(rawId || "").trim();
  if (!decoded) {
    return NextResponse.json({ error: "Doctor ID is required." }, { status: 400 });
  }

  // 1. Check static/seeded directory first to resolve canonical slugs like "professor-dr-...-dbd142"
  const staticMatch = findDoctorBySlugOrId(mockDoctors, decoded);

  try {
    const dbDoc = await withDbTimeout(
      prisma.doctor.findFirst({
        where: {
          isActive: true,
          id: staticMatch ? staticMatch.id : decoded,
        },
      }),
      3000
    ).catch(() => null);

    if (dbDoc) {
      const profile = mapDbDoctorToProfile(dbDoc, staticMatch);
      return NextResponse.json(
        { success: true, doctor: profile, canonicalSlug: getDoctorSlug(profile) },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
  } catch {}

  if (staticMatch) {
    return NextResponse.json(
      { success: true, doctor: staticMatch, canonicalSlug: getDoctorSlug(staticMatch) },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  // 2. Fallback: look up registered doctor user accounts in PostgreSQL (by id, doctorId, or canonical slug)
  try {
    const userDoctors = await withDbTimeout(
      prisma.user.findMany({
        where: { role: "doctor", status: { not: "banned" } },
        select: {
          id: true,
          name: true,
          phone: true,
          specialty: true,
          hospitalName: true,
          avatarUrl: true,
          address: true,
          bio: true,
          qualification: true,
          experienceYears: true,
          consultationFee: true,
          bmdcRegNo: true,
          bmdcStatus: true,
          doctorId: true,
          profileMeta: true,
        },
      }),
      3000
    ).catch(() => []);

    const mappedUsers = userDoctors.map(mapUserDoctorToProfile);
    const matchedUserDoc = findDoctorBySlugOrId(mappedUsers, decoded) ||
      (() => {
        const rawMatch = userDoctors.find(
          (u) => u.id.toLowerCase() === decoded.toLowerCase() || (u.doctorId || "").toLowerCase() === decoded.toLowerCase()
        );
        return rawMatch ? mapUserDoctorToProfile(rawMatch) : undefined;
      })();

    if (matchedUserDoc) {
      return NextResponse.json(
        { success: true, doctor: matchedUserDoc, canonicalSlug: getDoctorSlug(matchedUserDoc) },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
  } catch {}

  return NextResponse.json({ error: "Doctor profile not found." }, { status: 404 });
}
