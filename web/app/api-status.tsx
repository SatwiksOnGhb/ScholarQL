"use client";

import { useQuery } from "@tanstack/react-query";

import { api, unwrap } from "@/lib/api";
import { cn } from "@/lib/utils";

// Render's free plan sleeps after 15 idle minutes and takes up to a minute to wake;
// a redeploy restarts it too. Only call the API down after it has failed for this long.
const DOWN_AFTER_FAILURES = 18; // x 5 s = 90 s

/** Whether the API and both databases are reachable, in words as well as colour. */
export function ApiStatus() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => unwrap(api.GET("/health")),
    refetchInterval: 30_000,
    retry: true,
    retryDelay: 5_000,
  });

  // Once the API has answered, a failed background check doesn't change what is shown
  if (health.data) {
    const { postgres, mongodb } = health.data;
    return (
      <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm" aria-label="System status">
        <Item name="API" ok />
        <Item name="PostgreSQL" ok={postgres === "ok"} />
        <Item name="MongoDB" ok={mongodb === "ok"} />
      </ul>
    );
  }
  return (
    <p className="text-sm text-muted-foreground" role="status">
      {health.failureCount >= DOWN_AFTER_FAILURES
        ? "The server isn't responding. Still trying."
        : health.failureCount > 0
          ? "Waking the server. The first request can take up to a minute."
          : "Checking the system status."}
    </p>
  );
}

function Item({ name, ok }: { name: string; ok: boolean }) {
  return (
    <li className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className={cn("size-2 rounded-full", ok ? "bg-success" : "bg-destructive")}
      />
      {name} <span className="text-muted-foreground">{ok ? "working" : "not responding"}</span>
    </li>
  );
}
