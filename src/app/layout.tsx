import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-jb",
  display: "swap",
});

export const metadata: Metadata = {
  title: "OmniFree Gateway — Unified AI API Router",
  description:
    "OpenAI- and Anthropic-compatible gateway aggregating free-tier LLM keys into one endpoint with multi-key pooling, sub-100ms failover and semantic caching.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable}`}>
      <body className="min-h-screen bg-page text-ink antialiased">{children}</body>
    </html>
  );
}
