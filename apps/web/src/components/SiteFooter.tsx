"use client";

import { haven } from "@haven/core";
import { ArrowUp } from "lucide-react";
import Link from "next/link";
import { config } from "@/lib/config";
import { HavenLogo } from "./landing/Logo";

export function SiteFooter() {
  return (
    <footer className="bg-[#0d1b33] text-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Link href="/" aria-label="Haven home" className="flex">
            <HavenLogo tone="light" size={28} />
          </Link>
          <span className="text-sm text-white/70">By Team Deploy For Good</span>
        </div>
        <nav aria-label="Footer" className="flex w-full flex-wrap items-center justify-between gap-2 text-sm font-medium text-white/80 sm:w-auto sm:gap-5">
          <a href="https://aravarun.in/" target="_blank" rel="noopener noreferrer" className="hover:text-white">Reach out</a>
          {haven.appRegistry && (
            <a href={`${config.explorerUrl}/address/${haven.appRegistry}`} target="_blank" rel="noopener noreferrer" className="hover:text-white">
              Etherscan
            </a>
          )}
          <a href="https://github.com/Arav-Arun/Haven" target="_blank" rel="noopener noreferrer" className="hover:text-white">
            Source code
          </a>
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: "instant" })}
            className="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center gap-1.5 text-white"
          >
            <span className="max-sm:sr-only">Back to top</span>
            <ArrowUp size={16} aria-hidden />
          </button>
        </nav>
      </div>
    </footer>
  );
}
