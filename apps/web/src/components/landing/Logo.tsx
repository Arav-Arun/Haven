// Haven's mark: a shield holding a database over linked blocks, your files kept safe onchain. It is always drawn as
// monochrome line art in the current text colour: public/haven-mark.webp (white on transparent) used as a mask.

import type { CSSProperties } from "react";

const MASK = "url(/haven-mark.webp) center / contain no-repeat";

/** The shield alone, as line art in the text colour. */
export function HavenLine({ size = 36, className = "", style }: { size?: number; className?: string; style?: CSSProperties }) {
  return (
    <span
      aria-hidden
      className={`inline-block shrink-0 bg-current ${className}`}
      style={{ width: size, height: size, WebkitMask: MASK, mask: MASK, ...style }}
    />
  );
}

/** The mark and the word. */
export function HavenLogo({ tone = "dark", size = 34 }: { tone?: "dark" | "light"; size?: number }) {
  return (
    <span className={`inline-flex items-center ${tone === "light" ? "text-white" : "text-[#0d1b33]"}`} style={{ gap: Math.round(size * 0.24) }}>
      <HavenLine size={Math.round(size * 0.85)} />
      {/* The word is sized from the mark, so the two read as one height at any size. */}
      <span className="font-bold leading-none tracking-[-0.03em]" style={{ fontSize: Math.round(size * 0.66) }}>
        Haven
      </span>
    </span>
  );
}
