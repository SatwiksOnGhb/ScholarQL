"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { ReactNode } from "react";

import { askUrl } from "@/components/question-composer";
import { RouteBadge } from "@/components/route-badge";
import { SqlBlock } from "@/components/sql-block";
import { Skeleton } from "@/components/ui/skeleton";
import { api, unwrap } from "@/lib/api";

const QUESTION = "Which 3 papers are cited most?";
// Exactly what GET /papers?sort=citations&limit=3 below returns, so the rows are always real
const SQL = `SELECT title, cited_by_count
FROM paper
ORDER BY cited_by_count DESC, pagerank_score DESC
LIMIT 3`;

/** Question, route, SQL and answer for one real question. The answer is read from the database. */
export function WorkedExample() {
  const papers = useQuery({
    queryKey: ["papers", "worked-example"],
    queryFn: () =>
      unwrap(api.GET("/papers", { params: { query: { sort: "citations", limit: 3 } } })),
    staleTime: 10 * 60_000,
  });
  return (
    <section aria-labelledby="example-heading" className="space-y-6">
      <div className="space-y-1">
        <h2 id="example-heading" className="text-xl font-semibold">
          Every answer shows its work
        </h2>
        <p className="text-muted-foreground">One question, from asking to answer.</p>
      </div>
      <ol className="grid grid-cols-1 gap-6 lg:grid-cols-[14rem_minmax(0,1fr)_minmax(0,1fr)]">
        <Step title="The question, and the route it takes">
          <p className="font-serif text-xl leading-snug font-semibold">{QUESTION}</p>
          <RouteBadge route="sql" />
        </Step>
        <Step title="The evidence">
          <SqlBlock sql={SQL} label="SQL" />
        </Step>
        <Step title="The answer">
          {papers.isError ? (
            <p className="text-muted-foreground">The answer appears here when the server is up.</p>
          ) : (
            <ol className="panel divide-y">
              {papers.data
                ? papers.data.items.map((p) => (
                    <li key={p.paper_id} className="flex justify-between gap-4 px-4 py-3">
                      <Link href={`/papers/${p.paper_id}`} className="paper-title hover:underline">
                        {p.title}
                      </Link>
                      <span className="shrink-0 tabular-nums">
                        {p.citation_count.toLocaleString("en-US")}
                      </span>
                    </li>
                  ))
                : [0, 1, 2].map((i) => (
                    <li key={i} className="px-4 py-3">
                      <Skeleton className="h-6 w-full" />
                    </li>
                  ))}
            </ol>
          )}
          <Link
            href={askUrl("Top 5 venues by average citations since 2021")}
            prefetch={false}
            className="inline-block text-link underline-offset-4 hover:underline"
          >
            Try a question like this
          </Link>
        </Step>
      </ol>
    </section>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="min-w-0 space-y-3">
      <h3 className="text-sm text-muted-foreground">{title}</h3>
      {children}
    </li>
  );
}
