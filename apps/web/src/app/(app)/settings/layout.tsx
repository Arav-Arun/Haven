import type { ReactNode } from "react";
import { WalletProvider } from "../../wallet-provider";

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <WalletProvider>{children}</WalletProvider>;
}
