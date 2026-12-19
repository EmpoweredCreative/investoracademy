import Image from "next/image";
import { APP_NAME } from "@/lib/brand";

const LOGO_WIDTH = 2172;
const LOGO_HEIGHT = 724;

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

/**
 * The full wordmark: the approved image (3:1, cream background, built-in margins).
 * It is never recolored. In the dark theme its own cream background becomes a
 * rounded panel so the black lettering stays visible.
 */
export function Wordmark({ className = "", alt = APP_NAME }: { className?: string; alt?: string }) {
  return (
    <span className={`block ${className}`}>
      <Image
        src="/brand/eloway.png"
        alt={alt}
        width={LOGO_WIDTH}
        height={LOGO_HEIGHT}
        priority
        // Shown at 180–240px wide; without this the browser fetches the 3840px rendition.
        sizes="240px"
        className="h-auto w-full rounded-lg"
      />
    </span>
  );
}
