import type { ReactNode } from "react";
import { WalletProvider } from "../wallet-provider";
import { Providers } from "../providers";

export default function Layout({ children }: { children: ReactNode }) {
  return <Providers><WalletProvider>{children}</WalletProvider></Providers>;
}
