import Link from "next/link";
import { Suspense } from "react";

import { ActiveNav, Nav } from "@/components/active-nav";
import { ThemeToggle } from "@/components/theme-toggle";

export function SiteHeader() {
  return (
    <header className="relative border-b bg-card">
      <div className="mx-auto flex h-16 w-full max-w-[77rem] items-center gap-3 px-4 sm:px-6">
        <Link href="/" className="mr-3 shrink-0 text-lg font-semibold tracking-tight">
          ScholarQL
        </Link>
        {/* usePathname() can't resolve on dynamic routes like /papers/[id] during
            prerendering, so the active-link nav needs a Suspense fallback */}
        <Suspense fallback={<Nav />}>
          <ActiveNav />
        </Suspense>
        <ThemeToggle />
      </div>
    </header>
  );
}
