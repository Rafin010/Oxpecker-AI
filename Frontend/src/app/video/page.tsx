import type { Metadata } from "next";
import IntroVideoKiosk from "@/components/video/IntroVideoKiosk";

export const metadata: Metadata = {
  title: "Oxpecker AI",
  description: "Oxpecker AI intro video",
  robots: { index: false, follow: false },
};

export default function VideoPage() {
  return <IntroVideoKiosk />;
}
