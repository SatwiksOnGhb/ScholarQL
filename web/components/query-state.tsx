"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import { CircleAlert, RotateCw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";

const WAKING_AFTER_MS = 5_000;

/** The free server sleeps when nobody uses it, so say so when an answer takes unusually long. */
export function WakingNotice() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), WAKING_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return (
    <p role="status" className="rounded-lg bg-muted px-4 py-3">
      <span className="font-medium">Waking the server.</span>{" "}
      <span className="text-muted-foreground">
        It sleeps when nobody is using it, so the first request can take up to a minute.
      </span>
    </p>
  );
}

/** Grey shapes like the result that is coming. Pass your own to match a special layout. */
export function LoadingState({ rows = 3, children }: { rows?: number; children?: ReactNode }) {
  return (
    <div className="space-y-4" aria-busy="true">
      <span className="sr-only">Loading</span>
      <WakingNotice />
      {children ??
        Array.from({ length: rows }, (_, i) => (
          <div key={i} className="panel space-y-3 p-5" aria-hidden="true">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-4 w-full" />
          </div>
        ))}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const offline = error instanceof ApiError && error.code === "network_error";
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start gap-3 rounded-xl border border-destructive/40 bg-card p-5"
    >
      <CircleAlert className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <p className="font-medium">
          {offline ? "Can't reach the ScholarQL server" : "That didn't work"}
        </p>
        <p className="text-muted-foreground">
          {offline
            ? "It may be starting up, or your connection may be down. Wait a moment and try again."
            : error instanceof Error
              ? error.message
              : "Something went wrong."}
        </p>
      </div>
      {onRetry && (
        <Button variant="outline" onClick={onRetry}>
          <RotateCw data-icon="inline-start" />
          Retry
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-input p-8 text-center text-muted-foreground">
      {children}
    </div>
  );
}

/** Renders loading / error states for a query, and `children(data)` once it succeeds. */
export function QueryResult<T>({
  query,
  loading,
  children,
}: {
  query: UseQueryResult<T>;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return loading ?? <LoadingState />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  return children(query.data);
}
