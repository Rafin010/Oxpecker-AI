import { redirect } from "next/navigation";

export default function DoctorProfileIndexRedirect() {
  redirect("/doctor/settings/profile");
}
