"use client";

import type { DownloadOptions } from "@haven/types";
import { Button, ErrorNote } from "@haven/ui";

/** The direct retry is an explicit choice for one file, including its encrypted parts. */
export function FileTransferError({ error, retry, label }: {
  error: unknown;
  retry: (options?: DownloadOptions) => void;
  label?: string;
}) {
  if (!error) return null;
  const code = (error as { code?: string }).code;
  const privateFailed = code === "PRIVATE_DOWNLOAD_FAILED";
  return (
    <div className="space-y-2.5">
      {label && <p className="text-sm font-medium">{label}</p>}
      <ErrorNote error={error} />
      {code !== "EXPIRED" && code !== "NOT_AUTHORIZED" && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => retry()}>Retry</Button>
          {privateFailed && <Button onClick={() => retry({ route: "direct" })}>Try direct connection</Button>}
        </div>
      )}
      {privateFailed && (
        <p className="text-sm text-muted">
          A direct connection reveals your IP address and this encrypted file’s reference to the storage gateway.
          Haven decrypts the file on your device.
        </p>
      )}
    </div>
  );
}
