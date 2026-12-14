"use client";

import type { HavenClient } from "@haven/core";
import { Button, ErrorNote, formatBytes, formatDate, saveBlob } from "@haven/ui";
import { Download, FileText } from "lucide-react";
import { useState } from "react";

type PreparedLink = Awaited<ReturnType<HavenClient["prepareLink"]>>;

export function LinkDownload({ link }: { link: PreparedLink }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { file } = link;
  return (
    <section className="surface space-y-6 rounded-3xl p-6 sm:p-9">
      <div className="flex items-start gap-4">
        <div className="grid size-12 shrink-0 place-items-center rounded-2xl bg-action-soft text-action">
          <FileText size={24} aria-hidden />
        </div>
        <div className="min-w-0 space-y-1">
          <h1 className="break-words text-2xl font-bold tracking-tight sm:text-3xl">{file.name}</h1>
          <p className="text-sm text-muted">
            {file.size !== null && <>{formatBytes(file.size)} · </>}
            Available until {formatDate(link.expiresAt)}
          </p>
        </div>
      </div>
      <ErrorNote error={error} />
      <Button
        variant="primary"
        pending={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          try {
            saveBlob(await link.download(), file.name ?? "file");
          } catch (problem) {
            setError(problem);
          } finally {
            setPending(false);
          }
        }}
      >
        <Download size={17} aria-hidden /> {pending ? "Downloading…" : "Download"}
      </Button>
    </section>
  );
}
