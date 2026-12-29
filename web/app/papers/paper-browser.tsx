"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { NativeSelect } from "@/components/native-select";
import { EmptyState, QueryResult } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, unwrap } from "@/lib/api";
import { useDebouncedValue } from "@/lib/use-debounced-value";

const YEARS = [2018, 2019, 2020, 2021, 2022, 2023, 2024];
const SORTS = { citations: "Most cited", pagerank: "PageRank", year: "Newest" } as const;
const PAGE = 20;

/** Paper library from PostgreSQL: title search, year filter, sort by citations or PageRank. */
export function PaperBrowser() {
  const [q, setQ] = useState("");
  const [year, setYear] = useState<number | undefined>();
  const [sort, setSort] = useState<keyof typeof SORTS>("citations");
  const [offset, setOffset] = useState(0);
  const title = useDebouncedValue(q.trim(), 300);

  const papers = useQuery({
    queryKey: ["papers", title, year, sort, offset],
    queryFn: () =>
      unwrap(
        api.GET("/papers", {
          params: {
            query: {
              q: title || undefined,
              year_from: year,
              year_to: year,
              sort,
              limit: PAGE,
              offset,
            },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <section className="space-y-4" aria-labelledby="library-heading">
      <h2 id="library-heading" className="sr-only">
        Paper library
      </h2>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          className="min-w-52 flex-1"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOffset(0);
          }}
          aria-label="Filter by title"
          placeholder="Words in the title"
        />
        <NativeSelect
          aria-label="Year"
          value={year ?? ""}
          onChange={(e) => {
            setYear(e.target.value ? Number(e.target.value) : undefined);
            setOffset(0);
          }}
        >
          <option value="">Any year</option>
          {YEARS.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Sort"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value as keyof typeof SORTS);
            setOffset(0);
          }}
        >
          {Object.entries(SORTS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </div>

      <QueryResult query={papers}>
        {(data) =>
          data.items.length === 0 ? (
            <EmptyState>
              No papers match. Try fewer words from the title{year ? ", or any year" : ""}.
            </EmptyState>
          ) : (
            <>
              <ol className="panel divide-y" aria-label="Papers">
                {data.items.map((p) => (
                  <li key={p.paper_id} className="flex items-start justify-between gap-6 px-5 py-4">
                    <div className="min-w-0 space-y-1">
                      <Link
                        href={`/papers/${p.paper_id}`}
                        className="paper-title block text-lg underline-offset-4 hover:underline"
                      >
                        {p.title}
                      </Link>
                      <p className="text-sm text-muted-foreground">
                        {[p.year, p.venue_name, p.authors.slice(0, 3).join(", ")]
                          .filter(Boolean)
                          .join(" · ")}
                        {p.authors.length > 3 && " et al."}
                      </p>
                    </div>
                    <p className="shrink-0 text-right" title="Citations from papers in this collection">
                      <span className="block text-xl font-semibold tabular-nums">
                        {p.citation_count.toLocaleString("en-US")}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {p.citation_count === 1 ? "citation" : "citations"}
                      </span>
                    </p>
                  </li>
                ))}
              </ol>
              <div className="flex flex-wrap items-center justify-between gap-3 text-muted-foreground">
                <span className="tabular-nums">
                  {(offset + 1).toLocaleString("en-US")}–
                  {(offset + data.items.length).toLocaleString("en-US")} of{" "}
                  {data.total.toLocaleString("en-US")}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    disabled={offset + PAGE >= data.total}
                    onClick={() => setOffset(offset + PAGE)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            </>
          )
        }
      </QueryResult>
    </section>
  );
}
