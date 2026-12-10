import type { ReactNode } from "react";

export const metadata = { title: "CRM 21° WAY" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="uk">
      <body style={{ fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif", margin: 0, background: "#f6f7f9", color: "#111" }}>
        {children}
      </body>
    </html>
  );
}
