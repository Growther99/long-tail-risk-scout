import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Long-Tail Risk Scout",
  description:
    "Autonomous scout of new Solana pools with a verdict ledger. Data by CoinGecko API.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
