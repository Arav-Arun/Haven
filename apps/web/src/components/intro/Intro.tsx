"use client";

// The loading cover: the monochrome mark and the word fade in, hold for a beat, and the cover lifts. Plain CSS, so it
// costs nothing to load and can't stutter. It plays once per page load; a click or Escape skips it, and reduced
// motion gets a still logo for a moment.

import { useCallback, useEffect, useState } from "react";
import { HavenLogo } from "@/components/landing/Logo";
import "./intro.css";

/** How long the cover stays before it lifts, and how long lifting takes (intro.css matches the second). */
const HOLD_MS = 900;
const LIFT_MS = 400;

export function Intro() {
  const [phase, setPhase] = useState<"show" | "leave" | "gone">("show");
  const leave = useCallback(() => setPhase((p) => (p === "show" ? "leave" : p)), []);

  useEffect(() => {
    const t = setTimeout(leave, HOLD_MS);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && leave();
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [leave]);

  useEffect(() => {
    if (phase !== "leave") return;
    const t = setTimeout(() => setPhase("gone"), LIFT_MS);
    return () => clearTimeout(t);
  }, [phase]);

  if (phase === "gone") return null;
  return (
    // Decoration only: screen readers go straight to the page.
    <div aria-hidden className={`haven-intro${phase === "leave" ? " haven-intro-leave" : ""}`} onClick={leave}>
      <div className="haven-intro-logo">
        <HavenLogo size={56} />
      </div>
    </div>
  );
}
