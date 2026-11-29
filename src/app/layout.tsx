import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import { Providers } from "@/components/Providers";
import { getEnv } from "@/lib/env";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], variable: "--font-space-grotesk" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });

export const metadata: Metadata = {
  title: "ely16z — spending seals for AI agents",
  description: "Give every AI agent its own wallet and a spending seal you set. Real USDC on Elysium Mainnet; your personal wallet stays under your control.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const { chainMode } = getEnv();
  return (
    <html lang="en" className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrains.variable}`}>
      <body>
        <div className="relative z-[1]">
          <Providers chainMode={chainMode}>{children}</Providers>
        </div>
      </body>
    </html>
  );
}
