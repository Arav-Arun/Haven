"use client";

import { Camera, Check, TriangleAlert, Upload } from "lucide-react";
import { useId, useRef, useState, type RefObject } from "react";
import { describeError } from "./errors";
import { cx, formatBytes } from "./format";
import { FxLabel } from "./primitives";

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  fraction: number;
  state: "queued" | "uploading" | "done" | "failed";
  /** Read from the upload's Swarm receipt step: the size anyone can see. */
  paddedBytes?: number;
  error?: unknown;
}

/** Drop files, pick them, or take a photo. Shows per-file progress and the padded size once it's known. */
export function UploadDropzone({
  onFiles,
  uploads,
  disabled,
  disabledReason,
  picker,
}: {
  onFiles: (files: File[]) => void;
  uploads: UploadItem[];
  disabled?: boolean;
  disabledReason?: string;
  picker?: RefObject<HTMLInputElement | null>;
}) {
  const [over, setOver] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const take = (list: FileList | null) => {
    if (!disabled && list?.length) onFiles(Array.from(list));
  };
  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files);
        }}
        className={cx(
          "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed px-4 py-2 text-sm transition-colors",
          over ? "border-action bg-action-soft" : "border-[#c4d5f2] bg-white/60",
          disabled && "opacity-60",
        )}
      >
        <p id={hintId} className="text-muted">
          {disabled
            ? disabledReason
            : "Drop files here. Files are encrypted on this device."}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {!picker && <button
            onClick={() => pick.current?.click()}
            disabled={disabled}
            aria-describedby={hintId}
            className="btn-action fx inline-flex items-center gap-2 rounded-full px-4.5 py-2 font-semibold disabled:opacity-55"
          >
            <FxLabel>
              <Upload size={16} aria-hidden /> Choose files
            </FxLabel>
          </button>}
          <button
            onClick={() => camera.current?.click()}
            disabled={disabled}
            className="btn-clay fx inline-flex items-center gap-2 rounded-full px-4.5 py-2 font-semibold sm:hidden"
          >
            <FxLabel>
              <Camera size={16} aria-hidden /> Take a photo
            </FxLabel>
          </button>
        </div>
        <input ref={picker ?? pick} type="file" multiple hidden onChange={(e) => (take(e.target.files), (e.target.value = ""))} />
        <input
          ref={camera}
          type="file"
          accept="image/*,video/*"
          capture="environment"
          hidden
          onChange={(e) => (take(e.target.files), (e.target.value = ""))}
        />
      </div>

      {uploads.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Uploads">
          {uploads.map((u) => (
            <li key={u.id} className="rounded-xl border border-line bg-card px-3 py-2 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-medium">{u.name}</span>
                <span className="shrink-0 text-muted">
                  {u.state === "done" && (
                    <span className="inline-flex items-center gap-1 text-private">
                      <Check size={14} aria-hidden /> Uploaded
                    </span>
                  )}
                  {u.state === "queued" && "Queued"}
                  {u.state === "uploading" && (u.fraction < 0.25 ? "Preparing…" : u.fraction < 0.7 ? "Transferring…" : "Saving to folder…")}
                  {u.state === "failed" && (
                    <span className="inline-flex items-center gap-1 text-danger">
                      <TriangleAlert size={14} aria-hidden /> Failed
                    </span>
                  )}
                </span>
              </div>
              {u.state === "uploading" && (
                <progress className="mt-2 h-1.5 w-full accent-action" value={u.fraction} max={1} aria-label={`Uploading ${u.name}`} />
              )}
              <p className="mt-1 text-xs text-muted">
                {formatBytes(u.size)}
                {u.paddedBytes !== undefined && `. Padded to ${formatBytes(u.paddedBytes)}: that's all anyone else can see`}
                {u.state === "failed" && `. ${describeError(u.error).title}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
