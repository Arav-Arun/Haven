"use client";

import { ArrowUpRight, Menu, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { HavenLogo } from "./Logo";

export function LandingNav() {
  const [expanded, setExpanded] = useState(false);
  return (
    <header
      className="haven-nav"
      onKeyDown={(event) => { if (event.key === "Escape") setExpanded(false); }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}
    >
      <a href="#home" aria-label="Haven home" onClick={() => setExpanded(false)}>
        <HavenLogo tone="light" size={30} />
      </a>
      <button
        type="button"
        aria-controls="tour-links"
        aria-expanded={expanded}
        aria-label={expanded ? "Close navigation" : "Open navigation"}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? <X size={20} /> : <Menu size={20} />}
      </button>
      <nav id="tour-links" aria-label="Pages" data-expanded={expanded}>
        {["Privacy", "Sharing", "Networks", "FAQ"].map((label) => (
          <a key={label} href={`#${label.toLowerCase()}`} onClick={() => setExpanded(false)}>{label}</a>
        ))}
      </nav>
      <Link href="/onboarding" prefetch={false} className="open-app">
        Open app <ArrowUpRight size={16} aria-hidden />
      </Link>
    </header>
  );
}
