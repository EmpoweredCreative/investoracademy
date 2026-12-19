import type { ReactNode } from "react";
import "./stewardship.css";

// Brand fonts are loaded once in the root layout (src/app/layout.tsx).
export const metadata = { title: "Stewardship" };

export default function StewardshipLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
