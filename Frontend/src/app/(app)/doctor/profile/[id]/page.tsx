import { redirect } from "next/navigation";

export default async function DoctorProfileByIdRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/doctors/${encodeURIComponent(id)}`);
}
