"use client";

import { useEffect, type ReactNode } from "react";
import { DriveProvider } from "@/lib/drive";
import { registerServiceWorker } from "@/lib/pwa";

export function Providers({ children }: { children: ReactNode }) {
  useEffect(registerServiceWorker, []);
  return <DriveProvider>{children}</DriveProvider>;
}
