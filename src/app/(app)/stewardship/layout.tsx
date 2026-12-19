import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./stewardship.css";

// Brand fonts from the Eloway kit (SIL Open Font License; see src/app/fonts/eloway).
const dmSans = localFont({
  src: [
    { path: "../../fonts/eloway/DMSans_400Regular.ttf", weight: "400", style: "normal" },
    { path: "../../fonts/eloway/DMSans_700Bold.ttf", weight: "700", style: "normal" },
  ],
  variable: "--font-dm-sans",
  display: "swap",
});
const interTab = localFont({ src: "../../fonts/eloway/Inter_400Regular.ttf", variable: "--font-inter-tab", display: "swap" });
const playfair = localFont({ src: "../../fonts/eloway/PlayfairDisplay_400Regular_Italic.ttf", style: "italic", variable: "--font-playfair", display: "swap" });

export const metadata = { title: "Stewardship" };

export default function StewardshipLayout({ children }: { children: ReactNode }) {
  return <div className={`${dmSans.variable} ${interTab.variable} ${playfair.variable}`}>{children}</div>;
}
