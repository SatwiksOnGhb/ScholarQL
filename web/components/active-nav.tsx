"use client";

import { Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { isActive, MANAGE, NAV_ITEMS, NavLink } from "@/components/nav";
import { Button } from "@/components/ui/button";

export function ActiveNav() {
  return <Nav activePath={usePathname()} />;
}

/** A row of links on wide screens, one menu button that names the current page on phones. */
export function Nav({ activePath }: { activePath?: string }) {
  const [open, setOpen] = useState(false);
  const current = [...NAV_ITEMS, MANAGE].find((i) => isActive(i.href, activePath));
  const close = () => setOpen(false);

  return (
    <>
      <nav aria-label="Main" className="hidden flex-1 items-center md:flex">
        {NAV_ITEMS.map((item) => (
          <NavLink key={item.href} item={item} activePath={activePath} />
        ))}
        <span className="ml-auto">
          <NavLink item={MANAGE} activePath={activePath} quiet />
        </span>
      </nav>

      <div className="ml-auto md:hidden">
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls="mobile-nav"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? <X data-icon="inline-start" /> : <Menu data-icon="inline-start" />}
          {current?.label ?? "Menu"}
        </Button>
        {open && (
          <nav
            id="mobile-nav"
            aria-label="Main"
            className="absolute inset-x-0 top-16 z-30 border-b bg-card p-2 shadow-md"
            onKeyDown={(e) => e.key === "Escape" && close()}
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.href}
                item={item}
                activePath={activePath}
                stacked
                onNavigate={close}
              />
            ))}
            <div className="mt-2 border-t pt-2">
              <NavLink item={MANAGE} activePath={activePath} stacked quiet onNavigate={close} />
            </div>
          </nav>
        )}
      </div>
    </>
  );
}
