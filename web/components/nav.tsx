import Link from "next/link";

import { cn } from "@/lib/utils";

export type NavItem = { href: string; label: string; description: string };

export const NAV_ITEMS: NavItem[] = [
  {
    href: "/ask",
    label: "Ask",
    description: "Ask a question in plain English and see how the answer was produced.",
  },
  {
    href: "/search",
    label: "Search",
    description: "Find papers by meaning, then narrow them by year and venue.",
  },
  {
    href: "/papers",
    label: "Papers",
    description: "Follow topics from 2018 to 2024, and browse the most influential papers.",
  },
  {
    href: "/reviewers",
    label: "Reviewers",
    description: "Find reviewers for an abstract, with conflicts of interest left out.",
  },
  {
    href: "/admin",
    label: "Analytics",
    description: "How often the question engine is right, and how fast it answers.",
  },
];

/** For the project team only, so it sits apart from the public pages. */
export const MANAGE: NavItem = {
  href: "/manage",
  label: "Manage",
  description: "For the project team: add, edit and organise papers.",
};

export function isActive(href: string, activePath?: string) {
  return activePath === href || Boolean(activePath?.startsWith(`${href}/`));
}

export function NavLink({
  item,
  activePath,
  quiet = false,
  stacked = false,
  onNavigate,
}: {
  item: NavItem;
  activePath?: string;
  quiet?: boolean;
  stacked?: boolean;
  onNavigate?: () => void;
}) {
  const active = isActive(item.href, activePath);
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "whitespace-nowrap transition-colors hover:text-foreground",
        stacked
          ? "block rounded-lg px-3 py-2.5 hover:bg-muted"
          : "flex h-16 items-center border-b-2 border-transparent px-3 pt-0.5",
        quiet ? "text-sm text-muted-foreground" : "text-muted-foreground",
        active && "font-medium text-foreground",
        active && (stacked ? "bg-muted" : "border-foreground"),
      )}
    >
      {item.label}
    </Link>
  );
}
