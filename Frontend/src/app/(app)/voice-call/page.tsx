import { redirect } from "next/navigation";

/** Legacy URL: calls now open as an overlay from /chat without navigation. */
export default function LegacyVoiceCallRoute() {
  redirect("/chat");
}
