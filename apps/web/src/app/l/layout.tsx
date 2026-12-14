import type { ReactNode } from "react";
import { SiteFooter } from "@/components/SiteFooter";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="page-surface">{children}</div>
      <SiteFooter />
    </>
  );
}
