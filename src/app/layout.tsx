import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "./globals.css";

export const metadata = { title: "CRM 21° WAY" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="uk">
      <body>{children}</body>
    </html>
  );
}
