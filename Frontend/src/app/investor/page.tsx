import type { Metadata } from "next";
import PitchDeckExperience from "@/components/pitch/PitchDeckExperience";

export const metadata: Metadata = {
  title: { absolute: "Oxpecker AI — Investor Pitch Deck" },
  description: "Oxpecker AI investor pitch deck",
  robots: { index: false, follow: false },
};

export default function InvestorPage() {
  return <PitchDeckExperience autoAdvanceMs={10000} />;
}
