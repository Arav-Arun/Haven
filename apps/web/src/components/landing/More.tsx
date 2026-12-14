"use client";

// The home page sections after the story: the networks underneath, what stays private, and questions.
// Every sentence describes what the code does today.

import { ArrowUpRight, Check, Eye, EyeOff, Plus } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { useInView } from "./hooks";
import { FrontClouds } from "./Sky";
import { haven } from "@haven/core";
import { config } from "@/lib/config";

/** What each open network does in Haven: two plain facts each, no more. */
const NETWORKS = [
  {
    name: "ENS",
    logo: "/ens.webp",
    lead: "Folder permissions on Sepolia.",
    points: ["Each folder has an ENSv2 registry", "Roles control who can view, edit or manage it"],
  },
  {
    name: "Arkiv",
    logo: "/arkive.png",
    lead: "Encrypted file records.",
    points: ["Clients check the writer’s role at upload time", "Signed key logs record key changes"],
  },
  {
    name: "Swarm",
    logo: "/swarm.png",
    lead: "Storage for encrypted files.",
    points: ["Padded uploads use six standard sizes", "Haven’s gateway forwards encrypted data"],
  },
  {
    name: "Anon-RPC",
    logo: "/eth.png",
    lead: "Optional private routing.",
    points: ["Separate routes for rooms and share addresses", "Receipts show direct requests"],
  },
];

/** The deployed contracts, from contracts/deployments/sepolia.json, each opened on Etherscan. */
const CONTRACTS = [
  { label: "haven.eth", note: "Where every name is claimed", address: haven.appRegistry, code: false },
  { label: "rooms.haven.eth", note: "Where data rooms are made", address: haven.roomsRegistry, code: false },
  { label: "DriveRegistry", note: "Permission rules for new folders", address: haven.driveRegistryV2Impl ?? haven.driveRegistryImpl, code: true },
].filter((c): c is { label: string; note: string; address: `0x${string}`; code: boolean } => !!c.address);

function OnChain() {
  if (!CONTRACTS.length) return null;
  return (
    <div className="mx-auto mt-10 max-w-3xl">
      <p className="text-center text-[14px] font-medium text-[#0d1b33]/60">Live on Sepolia. Check it yourself.</p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-3">
        {CONTRACTS.map((c) => (
          <li key={c.label}>
            <a
              href={`${config.explorerUrl}/address/${c.address}${c.code ? "#code" : ""}`}
              target="_blank"
              rel="noreferrer noopener"
              className="group flex h-full flex-col rounded-2xl bg-white p-4 text-[#0d1b33] ring-1 ring-[#0d1b33]/8 transition-colors hover:ring-[#1f4fd1]/40"
            >
              <span className="flex items-center justify-between gap-2 font-semibold">
                {c.label}
                <ArrowUpRight size={16} className="opacity-70 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
              </span>
              <span className="mt-1 text-[13px] text-[#0d1b33]/60">{c.note}</span>
              <span className="mt-3 font-mono text-[12px] text-[#0d1b33]/50">
                {c.address.slice(0, 6)}…{c.address.slice(-4)}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Networks() {
  const { ref, inView } = useInView<HTMLDivElement>(0.15);
  return (
    <section id="networks" className="mx-auto max-w-6xl scroll-mt-28 px-5 py-12 lg:py-16">
      <div className="mx-auto max-w-2xl text-center">
        <h2 className="display text-5xl text-[#0d1b33] sm:text-6xl">Built on open networks.</h2>
        <p className="mt-5 text-lg leading-relaxed text-[#0d1b33]/65">
          Haven runs on test networks. Its API relays transactions, forwards blockchain queries and connects your browser to storage.
        </p>
      </div>
      <div ref={ref} className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {NETWORKS.map((n, i) => (
          <article
            key={n.name}
            data-in={inView}
            style={{ transitionDelay: `${i * 70}ms` }}
            className="reveal flex flex-col rounded-[24px] bg-white p-6 shadow-[0_18px_44px_-28px_rgb(13_27_51_/_0.4)]"
          >
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center overflow-hidden rounded-xl bg-[#eef3fa]">
                <Image src={n.logo} width={30} height={30} alt="" className="object-contain" />
              </span>
              <h3 className="text-lg font-semibold tracking-[-0.02em] text-[#0d1b33]">{n.name}</h3>
            </div>
            <p className="mt-5 text-lg font-semibold leading-snug tracking-[-0.02em] text-[#0d1b33]">{n.lead}</p>
            <ul className="mt-4 flex flex-col gap-2.5">
              {n.points.map((p) => (
                <li key={p} className="flex gap-2.5 text-[15px] leading-snug text-[#0d1b33]/70">
                  <Check size={17} className="mt-0.5 shrink-0 text-[#1f4fd1]" />
                  {p}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
      <OnChain />
    </section>
  );
}

const SEEN = [
  "Folder registries, role changes and expiry times on Sepolia",
  "The wallet that claims a Haven name",
  "File activity, timestamps and padded upload sizes",
];
const UNSEEN = [
  "File contents, names and exact sizes",
  "The keys needed to open shared files",
  "The folder’s encrypted member list",
];

export function Privacy() {
  return (
    <section id="privacy" className="scroll-mt-24 px-2 pt-6 sm:px-4 sm:pt-10">
      <div className="sky relative mx-auto max-w-[1400px] overflow-hidden rounded-[32px] px-5 py-12 lg:py-16">
        <div className="absolute inset-x-0 bottom-0 h-1/2">
          <FrontClouds />
        </div>
        <div className="relative z-30 mx-auto max-w-6xl">
          <div className="mx-auto max-w-3xl text-center">
            <h2 className="display text-5xl text-white drop-shadow-[0_2px_18px_rgb(20_60_150_/_0.35)] sm:text-6xl">What the world sees, and what it doesn&apos;t.</h2>
            <p className="mt-5 text-lg leading-relaxed text-white/90">
              Use a folder’s Public view to inspect its records. Timing and network activity can still link actions, even when a share uses a fresh address.
            </p>
          </div>
          <div className="mt-8 grid gap-5 md:grid-cols-2">
            <div className="glass-soft rounded-[28px] p-8">
              <h3 className="flex items-center gap-3 text-xl font-semibold"><Eye size={22} /> Anyone can see</h3>
              <ul className="mt-6 flex flex-col gap-4">
                {SEEN.map((t) => (
                  <li key={t} className="flex gap-3 text-[16px] leading-relaxed text-[#0d1b33]/75">
                    <span aria-hidden className="mt-2.5 size-1.5 shrink-0 rounded-full bg-[#0d1b33]/35" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-[28px] bg-[#0d1b33] p-8 text-white shadow-[0_30px_60px_-28px_rgb(13_27_51_/_0.8)]">
              <h3 className="flex items-center gap-3 text-xl font-semibold"><EyeOff size={22} /> Protected by encryption</h3>
              <ul className="mt-6 flex flex-col gap-4">
                {UNSEEN.map((t) => (
                  <li key={t} className="flex gap-3 text-[16px] leading-relaxed text-white/90">
                    <Check size={18} className="mt-0.5 shrink-0 text-[#8fb5ff]" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

const FAQ = [
  ["What do I need to start?", "Use a wallet on Sepolia. For a new wallet, Haven asks you to sign the same message twice to check that it can recreate your keys. Keep that signature private."],
  ["What does my recipient need?", "An ENS name with a Haven public key. They can claim a free Haven name or link a name they already own in Settings."],
  ["How large can a file be?", "Each file can be up to 25 MiB before encryption and padding."],
  ["Can I take back a file?", "Removing someone changes the keys for future uploads. Anyone who already has an earlier key or a downloaded copy can keep using it."],
  ["Which requests go direct?", "Local services and transfers the private network cannot carry may use a direct connection. The endpoint can see your IP address. Check the receipt for each action."],
] as const;

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="mx-auto grid max-w-6xl scroll-mt-28 gap-6 border-t border-[#0d1b33]/10 px-5 py-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-10 lg:py-12">
      <div>
        <h2 className="display text-[clamp(1.875rem,9vw,3rem)] text-[#0d1b33] sm:text-6xl">Common questions</h2>
        <p className="mt-5 text-lg text-[#0d1b33]/65">Getting started, sharing and access.</p>
      </div>
      <div className="flex flex-col">
        {FAQ.map(([q, a], i) => (
          <div key={q} className="border-b border-[#0d1b33]/10">
            <button
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
              className="flex w-full items-center justify-between gap-6 py-4 text-left text-lg font-semibold tracking-[-0.01em] text-[#0d1b33]"
            >
              {q}
              <span className={`flex size-8 shrink-0 items-center justify-center rounded-full bg-white shadow-sm transition-transform duration-300 ${open === i ? "rotate-45" : ""}`}>
                <Plus size={16} />
              </span>
            </button>
            <div className={`grid transition-[grid-template-rows] duration-300 ${open === i ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
              <p className="overflow-hidden pr-14 text-[16px] leading-relaxed text-[#0d1b33]/70">
                <span className="block pb-4">{a}</span>
              </p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

