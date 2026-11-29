"use client";
import type { ReactNode } from "react";
import { WalletProvider } from "@/lib/wallet";
import { ToastProvider } from "./Toast";

export function Providers({ children, chainMode }: { children: ReactNode; chainMode: "local" | "mainnet" }) {
  return (
    <ToastProvider>
      <WalletProvider chainMode={chainMode}>{children}</WalletProvider>
    </ToastProvider>
  );
}
