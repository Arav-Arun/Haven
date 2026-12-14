"use client";

import type { HavenClient } from "@haven/core";
import { ErrorNote, Skeleton, Wordmark } from "@haven/ui";
import Link from "next/link";
import { useEffect, useState } from "react";
import { makeClient, unavailableReason } from "@/lib/client";
import { LinkDownload } from "@/components/LinkDownload";

type PreparedLink = Awaited<ReturnType<HavenClient["prepareLink"]>>;

export default function OpenLink() {
  const [link, setLink] = useState<PreparedLink | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const client = makeClient("guest");
    if (!client) {
      setError(new Error(unavailableReason() ?? "File links are unavailable."));
      return;
    }
    let live = true;
    client.prepareLink(window.location.href).then(
      (ready) => live && setLink(ready),
      (problem) => live && setError(problem),
    );
    return () => { live = false; };
  }, []);

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-12 px-5 pb-16 pt-7 sm:pt-12">
      <Link href="/"><Wordmark /></Link>
      <ErrorNote error={error} />
      {!link && !error && <div aria-label="Checking access"><Skeleton rows={3} /></div>}
      {link && <LinkDownload link={link} />}
    </main>
  );
}
