import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "AgentHub — Corporação de agentes de IA", template: "%s · AgentHub" },
  description: "Orquestrador de agentes de IA organizado como uma corporação.",
  icons: {
    icon: [
      { url: "/brand/agenthub-icon-64.png", sizes: "64x64", type: "image/png" },
      { url: "/brand/agenthub-icon.png", sizes: "256x256", type: "image/png" },
    ],
  },
};

export const viewport: Viewport = { themeColor: "#050a18", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen font-sans">{children}</body>
    </html>
  );
}
