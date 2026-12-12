import { redirect } from "next/navigation";

/** Legacy URL: voice calls now open from /chat without navigating. */
export default function LegacyVoiceCallRoute() {
  redirect("/chat");
}
