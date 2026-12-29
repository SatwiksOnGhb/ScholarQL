import { ShieldCheck, ShieldQuestion } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { EmptyState } from "@/components/query-state";
import { Similarity } from "@/components/similarity";
import { Button } from "@/components/ui/button";
import type { Schemas } from "@/lib/api";

type Response = Schemas["ReviewerResponse"];
const NAMES_SHOWN = 12;

export function ReviewerResults({ data, checked }: { data: Response; checked: boolean }) {
  return (
    <div className="space-y-6">
      <ConflictCheck data={data} checked={checked} />
      {data.reviewers.length === 0 ? (
        <EmptyState>No suitable reviewers found.</EmptyState>
      ) : (
        <>
          <ol className="panel divide-y">
            {data.reviewers.map((r, i) => (
              <li key={r.author_id}>
                <ReviewerItem reviewer={r} rank={i + 1} />
              </li>
            ))}
          </ol>
          <p className="text-sm text-muted-foreground">
            A match means similar research, not a guarantee that someone is suitable or available.
          </p>
        </>
      )}
    </div>
  );
}

/** Who was left out and why. Comes first, because the suggestions are only as good as this. */
function ConflictCheck({ data, checked }: { data: Response; checked: boolean }) {
  const [all, setAll] = useState(false);
  if (!checked) {
    return (
      <section className="flex gap-3 rounded-xl border border-warning-border bg-warning-soft p-5">
        <ShieldQuestion className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden="true" />
        <div>
          <h2 className="font-semibold">Conflicts of interest not checked</h2>
          <p>
            Add the submitting authors to leave out their co-authors and everyone at their
            institutions.
          </p>
        </div>
      </section>
    );
  }
  const authors = data.excluded_authors.filter((a) => a.reason === "submitting_author");
  const coauthors = data.excluded_authors.filter((a) => a.reason === "coauthor");
  const institutions = data.excluded_institutions.map((i) => i.name ?? i.institution_id);
  const shown = all ? coauthors : coauthors.slice(0, NAMES_SHOWN);
  const names = (list: typeof coauthors) => list.map((a) => a.name ?? a.author_id).join(", ");
  return (
    <section className="panel overflow-hidden">
      <div className="flex items-center gap-3 border-b bg-route-hybrid-soft px-5 py-4">
        <ShieldCheck className="size-6 shrink-0 text-success" aria-hidden="true" />
        <div>
          <h2 className="text-lg font-semibold">Conflict-of-interest check done</h2>
          <p>
            {data.excluded_authors.length} {data.excluded_authors.length === 1 ? "person" : "people"}{" "}
            and {institutions.length} {institutions.length === 1 ? "institution" : "institutions"}{" "}
            left out
          </p>
        </div>
      </div>
      <dl className="divide-y">
        <Excluded reason="Submitting authors" value={names(authors) || "None"} />
        <Excluded
          reason={`Past co-authors (${coauthors.length})`}
          value={names(shown) || "None in this collection"}
        >
          {coauthors.length > NAMES_SHOWN && (
            <Button variant="outline" size="sm" className="mt-2" onClick={() => setAll((s) => !s)}>
              {all ? "Show fewer" : `Show all ${coauthors.length}`}
            </Button>
          )}
        </Excluded>
        <Excluded
          reason="Everyone at"
          value={institutions.join(", ") || "No institution known for these authors"}
        />
      </dl>
    </section>
  );
}

function Excluded({
  reason,
  value,
  children,
}: {
  reason: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="gap-4 px-5 py-3 sm:grid sm:grid-cols-[11rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{reason}</dt>
      <dd>
        {value}
        {children && <div>{children}</div>}
      </dd>
    </div>
  );
}

function ReviewerItem({ reviewer, rank }: { reviewer: Schemas["Reviewer"]; rank: number }) {
  return (
    <article className="flex gap-4 p-5">
      <span className="w-6 shrink-0 text-right text-lg text-muted-foreground tabular-nums">
        {rank}
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold">{reviewer.name}</h3>
            <p className="text-muted-foreground">
              {reviewer.institution_name && `${reviewer.institution_name} · `}
              {reviewer.paper_count} {reviewer.paper_count === 1 ? "paper" : "papers"} here
            </p>
          </div>
          <Similarity score={reviewer.score} label="Match" />
        </div>
        {reviewer.matching_papers.length > 0 && (
          <div>
            <p className="mb-1 text-sm text-muted-foreground">Closest work</p>
            <ul className="space-y-1">
              {reviewer.matching_papers.map((p) => (
                <li key={p.paper_id} className="flex items-baseline justify-between gap-4">
                  <Link href={`/papers/${p.paper_id}`} className="font-serif hover:underline">
                    {p.title}
                  </Link>
                  <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                    {p.year} · {p.score.toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </article>
  );
}
