const dev = process.env.NODE_ENV !== "production";

/** Що дозволено сторінкам CRM: свої скрипти і стилі, картинки з мереж (аватарки), жодних чужих рамок і форм */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const common = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // Адреси карток клієнтів не передаємо стороннім сайтам
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["postgres", "bcryptjs", "sharp"],
  // Колишня адреса (запис 148): сторінки - на основну; вебхуки, коннектор Claude і гайди /g/… працюють на обох
  async redirects() {
    return [{ source: "/:path((?!api/|g/|_next/).*)", has: [{ type: "host", value: "test-crm.21way.com.ua" }], destination: "https://crm.21way.com.ua/:path", permanent: false }];
  },
  async headers() {
    return [
      { source: "/:path*", headers: common },
      // API і гайди віддають файли зі своєю, суворішою політикою (src/lib/files.ts)
      { source: "/((?!api/|g/).*)", headers: [{ key: "Content-Security-Policy", value: csp }] },
    ];
  },
};
export default nextConfig;
