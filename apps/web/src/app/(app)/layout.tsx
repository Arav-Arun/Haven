import { Providers } from "../providers";
import type { ReactNode } from "react";
import { Shell } from "@/components/Shell";

/** The drive uses the sidebar shell without the public site footer. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return <Providers><Shell>{children}</Shell></Providers>;
}
