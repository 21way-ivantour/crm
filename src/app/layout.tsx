import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "./globals.css";

/** CRM лише для компʼютера: на вузькому екрані показуємо ту саму сторінку, без окремої верстки */
export const viewport = { width: 1280 };
export const metadata = { title: "CRM 21° WAY", icons: { icon: "/logo.svg" } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="uk">
      <body>{children}</body>
    </html>
  );
}
