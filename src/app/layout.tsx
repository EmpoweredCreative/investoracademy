import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";
import { APP_DESCRIPTION, APP_NAME } from "@/lib/brand";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });
// Eloway brand fonts from the brand kit (SIL Open Font License, see src/app/fonts/eloway):
// DM Sans for copy and headings, Inter for tabular money, Playfair Display Italic for the brand story.
const dmSans = localFont({
  src: [
    { path: "./fonts/eloway/DMSans_400Regular.ttf", weight: "400", style: "normal" },
    { path: "./fonts/eloway/DMSans_700Bold.ttf", weight: "700", style: "normal" },
  ],
  variable: "--font-dm-sans",
  display: "swap",
});
const interTab = localFont({ src: "./fonts/eloway/Inter_400Regular.ttf", variable: "--font-inter-tab", display: "swap" });
const playfair = localFont({ src: "./fonts/eloway/PlayfairDisplay_400Regular_Italic.ttf", style: "italic", variable: "--font-playfair", display: "swap" });

export const metadata: Metadata = {
  title: APP_NAME,
  description: APP_DESCRIPTION,
};

/** Applies the saved theme before first paint so there's no flash. */
const themeScript = `try{var t=localStorage.getItem("wt-theme");if(t==="dark")document.documentElement.dataset.theme="dark"}catch(e){}`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable} ${dmSans.variable} ${interTab.variable} ${playfair.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      {/* Extensions (e.g. ColorZilla's cz-shortcut-listen) add attributes to <body> before React loads. */}
      <body className="antialiased min-h-screen" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
