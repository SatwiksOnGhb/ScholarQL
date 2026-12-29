import { Database, Layers, Sparkle } from "lucide-react";

import { cn } from "@/lib/utils";

export const ROUTES = ["sql", "semantic", "hybrid"] as const;
export type Route = (typeof ROUTES)[number];

export const ROUTE_LABEL: Record<Route, string> = {
  sql: "SQL",
  semantic: "Semantic",
  hybrid: "Hybrid",
};
/** What each route does, for people who don't know the words. */
export const ROUTE_MEANING: Record<Route, string> = {
  sql: "Exact facts, counts and rankings from the database",
  semantic: "Papers whose abstracts are closest in meaning",
  hybrid: "Exact filters first, then closest in meaning",
};
const STYLE: Record<Route, string> = {
  sql: "bg-route-sql-soft text-route-sql",
  semantic: "bg-route-semantic-soft text-route-semantic",
  hybrid: "bg-route-hybrid-soft text-route-hybrid",
};
const ICON = { sql: Database, semantic: Sparkle, hybrid: Layers };

/** The route's name, icon and colour together: never the colour alone. */
export function RouteBadge({ route, className }: { route: Route; className?: string }) {
  const Icon = ICON[route];
  return (
    <span
      title={ROUTE_MEANING[route]}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm font-medium",
        STYLE[route],
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {ROUTE_LABEL[route]}
    </span>
  );
}
