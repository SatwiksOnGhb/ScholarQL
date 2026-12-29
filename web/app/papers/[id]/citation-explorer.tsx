"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { NativeSelect } from "@/components/native-select";
import { EmptyState, QueryResult } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type Schemas, unwrap } from "@/lib/api";

import { CitationGraph } from "./citation-graph";

type Graph = Schemas["CitationGraph"];

export function CitationExplorer({ id }: { id: string }) {
  const [depth, setDepth] = useState(1);
  const [view, setView] = useState<"graph" | "list">("graph");
  const graph = useQuery({
    queryKey: ["citations", id, depth],
    queryFn: () =>
      unwrap(
        api.GET("/papers/{paper_id}/citations", {
          params: { path: { paper_id: id }, query: { depth } },
        }),
      ),
  });

  return (
    <section className="space-y-5" aria-labelledby="citations-heading">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="citations-heading" className="text-2xl font-semibold">
            Citation explorer
          </h2>
          <p className="text-muted-foreground">Among the papers in this collection</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            Steps away
            <NativeSelect value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
              {[1, 2, 3].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </NativeSelect>
          </label>
          <div className="flex gap-1" role="group" aria-label="View">
            {(["graph", "list"] as const).map((v) => (
              <Button
                key={v}
                variant={view === v ? "secondary" : "ghost"}
                aria-pressed={view === v}
                onClick={() => setView(v)}
              >
                {v === "graph" ? "Graph" : "List"}
              </Button>
            ))}
          </div>
        </div>
      </div>
      <QueryResult query={graph} loading={<Skeleton className="h-80 w-full rounded-xl" />}>
        {(g) =>
          g.nodes.length <= 1 ? (
            <EmptyState>
              No other paper in this collection cites it or is cited by it.
            </EmptyState>
          ) : (
            <>
              {view === "graph" ? <CitationGraph graph={g} /> : <CitationLists graph={g} />}
              {g.truncated && (
                <p className="text-sm text-muted-foreground">
                  Only the first {g.nodes.length} papers were loaded. Choose fewer steps for a
                  complete picture.
                </p>
              )}
            </>
          )
        }
      </QueryResult>
    </section>
  );
}

/** Direct references and citations of the paper, then papers further out grouped by distance. */
function CitationLists({ graph }: { graph: Graph }) {
  const byId = new Map(graph.nodes.map((n) => [n.paper_id, n]));
  const refs = graph.edges.filter((e) => e.citing_id === graph.root_id).map((e) => e.cited_id);
  const citedBy = graph.edges.filter((e) => e.cited_id === graph.root_id).map((e) => e.citing_id);
  const further = graph.nodes.filter((n) => n.depth >= 2);
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <PaperList title={`References (${refs.length})`} ids={refs} byId={byId} />
      <PaperList title={`Cited by (${citedBy.length})`} ids={citedBy} byId={byId} />
      {further.length > 0 && (
        <div className="md:col-span-2">
          <PaperList
            title={`Further away (${further.length})`}
            ids={further.map((n) => n.paper_id)}
            byId={byId}
            showDepth
          />
        </div>
      )}
    </div>
  );
}

function PaperList({
  title,
  ids,
  byId,
  showDepth = false,
}: {
  title: string;
  ids: string[];
  byId: Map<string, Graph["nodes"][number]>;
  showDepth?: boolean;
}) {
  return (
    <div className="panel">
      <h3 className="border-b px-4 py-3 font-medium">{title}</h3>
      {ids.length === 0 ? (
        <p className="p-4 text-muted-foreground">None in this collection.</p>
      ) : (
        <ul className="max-h-96 divide-y overflow-y-auto">
          {ids.map((pid) => {
            const n = byId.get(pid);
            return (
              <li key={pid} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <Link href={`/papers/${pid}`} className="font-serif hover:underline">
                  {n?.title ?? pid}
                </Link>
                <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                  {showDepth && n ? `${n.depth} steps · ` : ""}
                  {n?.year}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
