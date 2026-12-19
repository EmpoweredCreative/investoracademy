import Image from "next/image";
import { APP_NAME } from "@/lib/brand";

const LOGO_WIDTH = 1200;
const LOGO_HEIGHT = 362;

/** The "e" symbol on its own, for tight spaces such as the collapsed sidebar. */
export function BrandMark({
  height = 32,
  className = "",
  alt = APP_NAME,
}: {
  height?: number;
  className?: string;
  alt?: string;
}) {
  const common = { width: height, height, priority: true } as const;
  return (
    <span className={`shrink-0 ${className}`}>
      <Image src="/brand/eloway-mark.png" alt={alt} className="brand-on-light" {...common} />
      <Image src="/brand/eloway-mark-dark.png" className="brand-on-dark" alt="" aria-hidden {...common} />
    </span>
  );
}

/** The full wordmark, with a light-lettered copy that shows in the dark theme. */
export function Wordmark({ className = "", alt = APP_NAME }: { className?: string; alt?: string }) {
  const common = { width: LOGO_WIDTH, height: LOGO_HEIGHT, priority: true } as const;
  return (
    <span className={`block ${className}`}>
      <Image src="/brand/eloway-logo.png" alt={alt} className="brand-on-light h-auto w-full" {...common} />
      <Image src="/brand/eloway-logo-dark.png" alt="" aria-hidden className="brand-on-dark h-auto w-full" {...common} />
    </span>
  );
}
