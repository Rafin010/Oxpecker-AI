import { redirect } from "next/navigation";

export default function DoctorDashboardProfileRedirect() {
  redirect("/doctor/settings/profile");
}
