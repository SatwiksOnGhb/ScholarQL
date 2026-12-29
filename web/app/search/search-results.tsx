import Link from "next/link";

import { EmptyState } from "@/components/query-state";
import { Similarity } from "@/components/similarity";
import type { Schemas } from "@/lib/api";

type Hit = Schemas["SearchHit"];

export function SearchResults({ hits, filtered }: { hits: Hit[]; filtered: boolean }) {
  if (hits.length === 0) {
    return (
      <EmptyState>
        No papers matched.{" "}
        {filtered ? "Try removing the year or venue filter." : "Try describing it another way."}
      </EmptyState>
    );
  }
  return (
    <ol className="panel divide-y" aria-label="Search results">
      {hits.map((hit) => (
        <li key={hit.paper_id}>
          <ResultItem hit={hit} />
        </li>
      ))}
    </ol>
  );
}

function ResultItem({ hit }: { hit: Hit }) {
  const meta = [hit.year, hit.venue_name].filter(Boolean).join(" · ");
  return (
    <article className="space-y-2 p-5">
      <h2 className="paper-title text-xl">
        <Link href={`/papers/${hit.paper_id}`} className="underline-offset-4 hover:underline">
          {hit.title}
        </Link>
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <p className="min-w-0 text-muted-foreground">{meta}</p>
        <Similarity score={hit.score} />
      </div>
      {(hit.tldr || hit.abstract) && (
        <p className="line-clamp-3 max-w-[75ch]">
          {hit.tldr && <span className="font-medium">In short: </span>}
          {hit.tldr ?? hit.abstract}
        </p>
      )}
    </article>
  );
}
