"use client";

import { LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { describeError } from "./errors";
import { cx } from "./format";

type Variant = "primary" | "secondary" | "quiet" | "danger";

const VARIANT: Record<Variant, string> = {
  primary: "btn-action",
  secondary: "btn-secondary",
  quiet: "text-ink hover:bg-ink/5",
  danger: "btn-danger",
};

const BUTTON_BASE =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-[10px] px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-55";

/** A Button's look, for links that should match the buttons beside them. */
export function buttonClass(variant: Variant = "secondary", className?: string): string {
  return cx(BUTTON_BASE, VARIANT[variant], className);
}

export function Button({
  variant = "secondary",
  pending = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; pending?: boolean }) {
  return (
    <button
      {...rest}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      className={buttonClass(variant, className)}
    >
      {pending && <LoaderCircle size={16} className="animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

/** A modal built on the native <dialog>: focus trapping, Escape and the backdrop come from the browser. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-labelledby={titleId}
      className={cx(
        "m-auto w-[calc(100%-2rem)] rounded-2xl border border-line bg-card p-0 text-ink shadow-[0_20px_65px_-20px_rgb(16_43_40/0.28)]",
        wide ? "max-w-3xl" : "max-w-lg",
      )}
    >
      {open && (
        <div className="relative flex flex-col gap-4 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 id={titleId} className="min-w-0 break-words text-2xl font-medium tracking-[-0.035em]">
              {title}
            </h2>
            <button onClick={onClose} className="rounded-full p-1.5 text-muted hover:bg-ink/5 hover:text-ink" aria-label="Close">
              <X size={18} aria-hidden />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** An error shown next to the action that failed, in the interface's words. */
export function ErrorNote({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null;
  const e = describeError(error);
  return (
    <div role="alert" className={cx("flex gap-2 rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger", className)}>
      <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
      <p>
        <span className="font-medium">{e.title}.</span> {e.detail}
      </p>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="surface flex flex-col items-center gap-3 rounded-2xl px-6 py-14 text-center">
      <span aria-hidden className="mb-1 grid size-12 place-items-center rounded-xl bg-action-soft text-action">{icon}</span>
      <h3 className="text-xl font-medium tracking-tight">{title}</h3>
      {children && <div className="flex max-w-sm flex-col items-center gap-4 text-sm text-muted">{children}</div>}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-12 animate-pulse rounded-xl bg-white/70" />
      ))}
    </div>
  );
}

export const inputClass =
  "w-full min-w-0 rounded-[10px] border border-line bg-white px-3.5 py-2.5 text-sm text-ink placeholder:text-muted/70 focus:border-action focus:outline-none focus:ring-4 focus:ring-action/10";
