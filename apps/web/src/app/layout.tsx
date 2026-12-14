import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

// Fonts are downloaded at build time and served from our own origin: no font requests leave the app.
const hanken = Hanken_Grotesk({ subsets: ["latin"], variable: "--font-hanken", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Haven", template: "%s · Haven" },
  description: "Encrypt files on your device, share by ENS name and set an expiry for access to new uploads.",
  applicationName: "Haven",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.png?v=8", sizes: "64x64", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png?v=6",
  },
  appleWebApp: { capable: true, title: "Haven", statusBarStyle: "default" },
  openGraph: {
    title: "Haven",
    description: "Share encrypted files by ENS name with time-limited access on Sepolia.",
    type: "website",
  },
};

export const viewport: Viewport = { themeColor: "#f7f9f8", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={hanken.variable}>
      {process.env.NODE_ENV === "production" && (
        <head>
          <meta name="referrer" content="no-referrer" />
        </head>
      )}
      <body id="top" className="min-h-dvh font-sans antialiased">
        {children}
      </body>
    </html>
  );
}
