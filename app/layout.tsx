import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { siteConfig } from "@/lib/site-config";
import { buildJsonLd } from "@/lib/seo/schema";
import { getPage } from "@/lib/seo/pages";
import { Analytics, AnalyticsNoScript } from "@/components/tracking/analytics";
import { AttributionCapture } from "@/components/tracking/attribution-capture";

// Self-hosted on purpose: Google Fonts sometimes returns URLs without a file
// extension, which crashes next/font/google and breaks the production build.
const cormorant = localFont({
  variable: "--font-cormorant",
  src: [
    { path: "./fonts/cormorant-latin-normal.woff2", weight: "400 600", style: "normal" },
    { path: "./fonts/cormorant-latin-italic.woff2", weight: "400 600", style: "italic" },
  ],
  display: "swap",
  adjustFontFallback: "Times New Roman",
});

const inter = localFont({
  variable: "--font-inter",
  src: "./fonts/inter-latin-normal.woff2",
  weight: "400 600",
  style: "normal",
  display: "swap",
});

const home = getPage("/");

export const metadata: Metadata = {
  metadataBase: new URL(siteConfig.meta.url),
  title: {
    default: home.title,
    template: `%s`,
  },
  description: home.description,
  verification: { google: siteConfig.tracking.googleSiteVerification },
};

export const viewport: Viewport = {
  themeColor: "#3D2F4A",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const jsonLd = buildJsonLd();
  return (
    <html lang="en" className={`${cormorant.variable} ${inter.variable}`}>
      <head>
        {jsonLd.map((node, i) => (
          <script
            key={i}
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(node) }}
          />
        ))}
      </head>
      <body>
        <AnalyticsNoScript />
        {children}
        <AttributionCapture />
        <Analytics />
      </body>
    </html>
  );
}
