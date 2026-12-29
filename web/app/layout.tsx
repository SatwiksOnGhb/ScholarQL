import type { Metadata } from "next";
import { Geist, JetBrains_Mono, Source_Serif_4 } from "next/font/google";

import { Providers } from "@/components/providers";
import { SiteHeader } from "@/components/site-header";
import { THEME_SCRIPT } from "@/components/theme-script";

import "./globals.css";

const sans = Geist({ variable: "--font-sans", subsets: ["latin"] });
const code = JetBrains_Mono({ variable: "--font-code", subsets: ["latin"] });
const paper = Source_Serif_4({ variable: "--font-paper", subsets: ["latin", "latin-ext"] });

export const metadata: Metadata = {
  title: { default: "ScholarQL", template: "%s · ScholarQL" },
  description:
    "Ask questions about 49,000 AI and machine-learning papers in plain English, and see how each answer was produced.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The theme script adds a class before React starts, so the two may differ here
    <html
      lang="en"
      suppressHydrationWarning
      className={`${sans.variable} ${code.variable} ${paper.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2"
        >
          Skip to the content
        </a>
        <Providers>
          <SiteHeader />
          <main id="main" className="mx-auto w-full max-w-[77rem] flex-1 px-4 py-8 sm:px-6">
            {children}
          </main>
        </Providers>
      </body>
    </html>
  );
}
