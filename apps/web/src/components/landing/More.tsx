"use client";

import { Clock3, FileImage, FileSpreadsheet, FileText, FolderLock, LockKeyhole, Plus, UserRound } from "lucide-react";
import { useState } from "react";

const FILE_ICONS = [FileText, FileSpreadsheet, FileImage];

export function Privacy({ files }: { files: { name: string; size: number; padded: number }[] }) {
  const [isPublic, setPublic] = useState(false);
  return (
    <section id="privacy" className="landing-section privacy">
      <div>
        <span className="section-label">Privacy</span>
        <h2 className="display">One folder.<br /><span>Two views.</span></h2>
        <p>Switch views to see what someone outside this room can learn about the share.</p>
        <p>Haven encrypts file names, contents and the member list. A fresh address receives each permission. Timing, roles and expiry dates stay public.</p>
      </div>
      <figure className="folder-example">
        <figcaption>
          <span className="inline-flex items-center gap-2 font-medium"><FolderLock size={19} aria-hidden />Example room</span>
          <div role="group" aria-label="Preview as">
            <button type="button" aria-pressed={!isPublic} onClick={() => setPublic(false)}>Your view</button>
            <button type="button" aria-pressed={isPublic} onClick={() => setPublic(true)}>Public view</button>
          </div>
        </figcaption>
        <div aria-live="polite" aria-atomic="true">
          <div className="flex items-center justify-between gap-2 py-5">
            <h3 className="text-xl font-semibold tracking-tight">{isPublic ? "Encrypted room" : "Series A"}</h3>
            <span className="text-sm text-muted">{files.length} files</span>
          </div>
          <ul>
            {files.map(({ name, size, padded }, index) => {
              const Icon = isPublic ? LockKeyhole : FILE_ICONS[index] ?? FileText;
              return (
                <li key={name}>
                  <Icon size={18} aria-hidden />
                  {isPublic ? "Encrypted file" : name}
                  <span>{Number((isPublic ? padded : size).toFixed(1))} MiB</span>
                </li>
              );
            })}
            <li>
              <UserRound size={18} aria-hidden />{isPublic ? "Fresh address" : "vc.eth"}
              <span>Viewer · 7 days</span>
            </li>
          </ul>
        </div>
      </figure>
    </section>
  );
}

export function Sharing() {
  const [role, setRole] = useState("Viewer");
  const [duration, setDuration] = useState("1 week");
  return (
    <section id="sharing" className="landing-section privacy sharing">
      <div>
        <span className="section-label">Sharing</span>
        <h2 className="display">Choose a role.<br /><span>Set a time limit.</span></h2>
        <p>Give a reviewer a week to read your files or let a teammate upload edits for a day.</p>
        <p>When access expires, they can’t open later uploads. They can keep files and keys they already have.</p>
      </div>
      <figure className="folder-example">
        <figcaption>
          <span className="inline-flex items-center gap-2 font-medium"><FolderLock size={19} aria-hidden />Share Series A</span>
          <span className="text-sm text-muted">Example invitation</span>
        </figcaption>
        <div className="flex flex-wrap items-center justify-between gap-3 py-5">
          <span className="inline-flex items-center gap-2 font-medium"><UserRound size={18} aria-hidden />vc.eth</span>
          <div role="group" aria-label="Example role">
            {["Viewer", "Editor"].map((value) => (
              <button key={value} type="button" aria-pressed={role === value} onClick={() => setRole(value)}>{value}</button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-5">
          <span className="inline-flex items-center gap-2 text-sm"><Clock3 size={18} aria-hidden />Access for</span>
          <div role="group" aria-label="Example access duration">
            {["1 hour", "1 day", "1 week"].map((value) => (
              <button key={value} type="button" aria-pressed={duration === value} onClick={() => setDuration(value)}>{value}</button>
            ))}
          </div>
        </div>
        <div aria-live="polite" className="mb-2 rounded-lg bg-action-soft px-4 py-3 text-[15px] text-action">
          vc.eth can {role === "Viewer" ? "view files" : "view and add files"} for {duration}.
        </div>
      </figure>
    </section>
  );
}

const FAQ = [
  ["What do I need to start?", "Use a wallet on Sepolia. For a new wallet, Haven asks you to sign the same message twice to check that it can recreate your keys. Keep that signature private."],
  ["What does my recipient need?", "An ENS name with a Haven public key. They can claim a free Haven name or link a name they already own in Settings."],
  ["How large can a file be?", "Upload up to 256 MiB per file in Haven. Sharing from another app is limited to 25 MiB."],
  ["Can I take back a file?", "Removing someone changes the keys for future uploads. Anyone who already has an earlier key or a downloaded copy can keep using it."],
  ["Which requests go direct?", "Local services and transfers the private network cannot carry may use a direct connection. The endpoint can see your IP address. Check the receipt for each action."],
] as const;

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section id="faq" className="landing-section questions">
      <div>
        <span className="section-label">FAQ</span>
        <h2 className="display">Common questions</h2>
      </div>
      <div>
        {FAQ.map(([q, a], i) => (
          <div key={q} className="border-b border-line last:border-0">
            <button
              type="button"
              aria-expanded={open === i}
              aria-controls={`answer-${i}`}
              onClick={() => setOpen(open === i ? null : i)}
              className="flex w-full items-center justify-between gap-4 py-5 text-left text-lg font-medium tracking-tight"
            >
              {q}
              <Plus size={19} aria-hidden className={`shrink-0 transition-transform ${open === i ? "rotate-45" : ""}`} />
            </button>
            <p id={`answer-${i}`} hidden={open !== i} className="pr-6 pb-6 leading-relaxed text-muted">{a}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
