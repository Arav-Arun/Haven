"use client";

import type { ComponentType, ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "./format";

export interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  /** Keep this destination in the narrow navigation bar. */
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

/** The mark and the name, as in the landing page navigation. The mark scales with the text size. */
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
  const current = nav.find((item) => item.active);
  const primary = nav.filter((item) => item.primary);
  const secondary = nav.filter((item) => !item.primary);
  const destination = (item: NavItem) => (
    <Link key={item.href} href={item.href} aria-current={item.active ? "page" : undefined}
      className={cx(
        "flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors lg:text-[15px]",
        item.active ? "bg-action-soft text-action" : "text-muted hover:bg-ink/5 hover:text-ink",
      )}>
      {item.icon}{item.label}
    </Link>
  );
  return (
    <div className="workspace min-h-dvh lg:grid lg:grid-cols-[238px_minmax(0,1fr)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:bg-card focus:px-3 focus:py-2">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-card p-5 lg:flex">
        <Link href="/" className="mx-3 mt-2 mb-10 w-fit"><Wordmark /></Link>
        <nav aria-label="Workspace" className="grid gap-1">{nav.map(destination)}</nav>
        <div className="mt-auto grid gap-3">
          {status}
          {account && (
            <div className="grid justify-items-start gap-3 border-t border-line pt-4 text-sm">
              <div className="grid w-full px-2 text-ink">{account}</div>
              {signOut}
            </div>
          )}
        </div>
      </aside>
      <div className="min-w-0">
        <header className="relative z-30 border-b border-line bg-card">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-8 lg:min-h-[82px] lg:px-12">
            <Link href="/" className="lg:hidden"><Wordmark /></Link>
            <nav aria-label="Main" className="order-last flex w-full gap-1 sm:order-none sm:w-auto lg:hidden">
              {primary.map(destination)}
            </nav>
            <span className="hidden items-center gap-2 text-sm text-muted lg:flex">
              {current?.icon}
              {current?.label ?? "Haven"}
            </span>
            <div className="ml-auto flex items-center gap-1">
              {actions}
              <details className="relative lg:hidden" onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
              }}>
                <summary className="flex min-h-10 list-none items-center gap-1.5 rounded-lg px-2 text-sm font-medium hover:bg-paper [&::-webkit-details-marker]:hidden">
                  Account <ChevronDown size={15} aria-hidden />
                </summary>
                <div className="absolute right-0 top-full mt-2 grid w-56 gap-1 rounded-xl border border-line bg-card p-2 shadow-lg" onClick={(event) => {
                  if ((event.target as HTMLElement).closest("a")) event.currentTarget.closest("details")!.open = false;
                }}>
                  {account && <div className="truncate px-3 py-2 text-sm text-muted">{account}</div>}
                  {secondary.map(destination)}
                  {signOut && <div className="border-t border-line p-1">{signOut}</div>}
                </div>
              </details>
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl px-4 pt-7 pb-16 sm:px-8 lg:px-12 lg:pt-12">
          {children}
        </main>
      </div>
    </div>
  );
}
