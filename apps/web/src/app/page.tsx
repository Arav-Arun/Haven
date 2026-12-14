import { ArrowUpRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { LandingNav } from "@/components/landing/LandingNav";
import { paddedSize } from "@haven/core";
import { Networks } from "@/components/landing/Networks";
import { Faq, Privacy, Sharing } from "@/components/landing/More";
import { SiteFooter } from "@/components/SiteFooter";
import "./landing.css";

// Compute the public sizes at build time so the demo needs no protocol code in the browser.
const MiB = 1024 * 1024;
const examples = [
  { name: "term-sheet.pdf", size: 2.4 },
  { name: "cap-table.xlsx", size: 3.1 },
  { name: "office-photo.jpg", size: 1.2 },
].map((file) => ({ ...file, padded: paddedSize(Math.round(file.size * MiB)) / MiB }));

function WinnerBadge() {
  return (
    <a
      className="hero-award"
      href="https://ethglobal.com/showcase/haven-n0kr8"
      target="_blank"
      rel="noopener noreferrer"
      title="View Haven’s Arkiv + Swarm bonus (from scratch) award on ETHGlobal"
    >
      <Image src="/ethglobal-mumbai-2026.png" width={23} height={23} loading="eager" alt="" />
      <span>ETHGlobal Mumbai <span className="max-[380px]:hidden">2026 </span>· Arkiv + Swarm winner</span>
      <ArrowUpRight size={14} aria-hidden />
    </a>
  );
}

function StartSharing() {
  return (
    <Link href="/onboarding" prefetch={false} className="start-sharing">
      Start sharing <ArrowUpRight size={19} aria-hidden />
    </Link>
  );
}

export default function Page() {
  return (
    <div id="home" className="landing">
      <LandingNav />
      <main>
        <section className="hero">
          <div className="hero-art">
            <Image src="/haven-folder.webp" alt="" fill preload />
          </div>
          <WinnerBadge />
          <h1>Share a folder.<br />Set an <em>end date.</em></h1>
          <p>Haven encrypts files on your device. Invite someone by ENS name and choose what they can do.</p>
          <StartSharing />
        </section>
        <Privacy files={examples} />
        <Sharing />
        <Networks />
        <Faq />
        <section className="landing-close">
          <h2 className="display">Ready to share your first folder?</h2>
          <StartSharing />
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
