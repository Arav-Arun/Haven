"use client";

import type { ComponentType, ReactNode } from "react";
import { CloudBank } from "./Clouds";
import { ChevronDown } from "lucide-react";
import { cx } from "./format";

export interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  /** Shown in the phone's bottom tabs as well as the menu. */
  primary?: boolean;
}

export type LinkLike = ComponentType<{ href: string; className?: string; children: ReactNode; "aria-current"?: "page" }>;

/** Haven's mark: the black shield, the same as the landing page's. */
export function HavenMark({ className }: { className?: string }) {
  // The shield, drawn from public/haven-mark.webp as a mask, so it takes the text colour (black on light, white on dark).
  return (
    <span
      aria-hidden
      className={cx("inline-block bg-current", className)}
      style={{ WebkitMask: "url(/haven-mark.webp) center / contain no-repeat", mask: "url(/haven-mark.webp) center / contain no-repeat" }}
    />
  );
}

/** The mark and the name, as in the landing page's nav. The mark scales with the text size. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-2.5 text-[21px] font-bold leading-none tracking-[-0.03em] text-ink", className)}>
      <HavenMark className="size-[1.3em] shrink-0" />
      Haven
    </span>
  );
}

export function AppShell({
  nav,
  Link,
  status,
  account,
  signOut,
  actions,
  children,
}: {
  nav: NavItem[];
  Link: LinkLike;
  status: ReactNode;
  account?: ReactNode;
  /** A sign-out control, at the bottom right of the menu's footer, after the name and the network badge. */
  signOut?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const primary = nav.filter((item) => item.primary);
  const secondary = nav.filter((item) => !item.primary);
  return (
    <div className="relative isolate min-h-dvh">
      <CloudBank className="-z-10" />
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-card focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="relative z-30 border-b border-white/70 bg-card/65 backdrop-blur-md">
        <div className="mx-auto flex min-h-16 max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 md:px-8">
          <Link href="/"><Wordmark className="text-xl" /></Link>
          <nav aria-label="Main" className="order-last flex w-full items-center gap-1 sm:order-none sm:w-auto">
            {primary.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                className={cx("inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold", item.active ? "bg-action-soft text-action" : "text-muted hover:bg-card hover:text-ink")}
              >
                {item.icon}{item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            {actions}
            <details className="relative group" onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }}>
              <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-full px-3 text-sm font-semibold hover:bg-card [&::-webkit-details-marker]:hidden">
                Account <ChevronDown size={15} aria-hidden />
              </summary>
              <div className="absolute right-0 top-full mt-2 grid min-w-52 gap-1 rounded-2xl border border-line bg-card p-2 shadow-lg" onClick={(event) => {
                if ((event.target as HTMLElement).closest("a")) event.currentTarget.closest("details")!.open = false;
              }}>
                {account && <div className="truncate px-3 py-2 text-sm text-muted">{account}</div>}
                {secondary.map((item) => (
                  <Link key={item.href} href={item.href} aria-current={item.active ? "page" : undefined} className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm hover:bg-action-soft">
                    {item.icon}{item.label}
                  </Link>
                ))}
                {signOut && <div className="border-t border-line p-1">{signOut}</div>}
              </div>
            </details>
          </div>
        </div>
      </header>
      {status && <div className="fixed bottom-5 left-5 z-20 hidden md:block">{status}</div>}
      <main id="main" className="mx-auto w-full max-w-5xl px-4 pb-16 pt-6 md:px-8 md:pt-9">
        {children}
      </main>
    </div>
  );
}
