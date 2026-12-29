"use client";

import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useState } from "react";

import { QueryResult } from "@/components/query-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, type Schemas, unwrap } from "@/lib/api";

import { CitationExplorer } from "./citation-explorer";

type Paper = Schemas["Paper"];
const AUTHORS_SHOWN = 6;

export function PaperView({ id }: { id: string }) {
  const paper = useQuery({
    queryKey: ["paper", id],
    queryFn: () => unwrap(api.GET("/papers/{paper_id}", { params: { path: { paper_id: id } } })),
  });
  return (
    <QueryResult query={paper}>
      {(p) => (
        <div className="space-y-12">
          <PaperDetails paper={p} />
          <CitationExplorer id={p.paper_id} />
        </div>
      )}
    </QueryResult>
  );
}

function PaperDetails({ paper }: { paper: Paper }) {
  const links = [
    paper.arxiv_id && { label: "arXiv", href: `https://arxiv.org/abs/${paper.arxiv_id}` },
    paper.doi && { label: "DOI", href: `https://doi.org/${paper.doi}` },
    paper.paper_id.startsWith("W") && {
      label: "OpenAlex",
      href: `https://openalex.org/${paper.paper_id}`,
    },
  ].filter(Boolean) as { label: string; href: string }[];

  return (
    <article className="space-y-8">
      <header className="max-w-4xl space-y-3">
        <h1 className="font-serif text-3xl leading-tight font-semibold text-balance sm:text-4xl">
          {paper.title}
        </h1>
        <p className="text-lg text-muted-foreground">
          {[paper.year, paper.venue?.name].filter(Boolean).join(" · ")}
        </p>
      </header>

      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          {paper.tldr && (
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">In short</h2>
              <p className="max-w-[70ch] text-lg leading-relaxed">{paper.tldr}</p>
            </div>
          )}
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">Abstract</h2>
            {paper.abstract ? (
              <p className="max-w-[70ch] leading-relaxed">{paper.abstract}</p>
            ) : (
              <p className="text-muted-foreground">
                This collection has no abstract for this paper.
              </p>
            )}
          </div>
          {paper.topics.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Topics">
              {paper.topics.map((t) => (
                <li key={t.topic_id}>
                  <Badge variant="secondary" className="h-7 text-sm">
                    {t.name}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>

        <aside className="panel divide-y">
          <dl className="grid grid-cols-2 gap-4 p-5">
            <div title="Citations from papers in this collection">
              <dd className="text-3xl font-semibold tabular-nums">
                {paper.citation_count.toLocaleString("en-US")}
              </dd>
              <dt className="text-sm text-muted-foreground">Citations here</dt>
            </div>
            {paper.pagerank != null && (
              <div title="Influence, counting who the citing papers are. Higher is more influential">
                <dd className="text-3xl font-semibold tabular-nums">{paper.pagerank.toFixed(5)}</dd>
                <dt className="text-sm text-muted-foreground">PageRank</dt>
              </div>
            )}
          </dl>
          {links.length > 0 && (
            <ul className="flex flex-wrap gap-x-5 gap-y-2 p-5" aria-label="Find this paper on">
              {links.map((l) => (
                <li key={l.label}>
                  <a
                    href={l.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-link underline-offset-4 hover:underline"
                  >
                    {l.label}
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          )}
          <Authors authors={paper.authors} />
        </aside>
      </div>
    </article>
  );
}

function Authors({ authors }: { authors: Paper["authors"] }) {
  const [all, setAll] = useState(false);
  const shown = all ? authors : authors.slice(0, AUTHORS_SHOWN);
  return (
    <section className="space-y-3 p-5" aria-labelledby="authors-heading">
      <h2 id="authors-heading" className="font-semibold">
        {authors.length === 1 ? "Author" : `${authors.length} authors`}
      </h2>
      {authors.length === 0 && (
        <p className="text-muted-foreground">The source data names no authors.</p>
      )}
      <ol className="space-y-3">
        {shown.map((a) => (
          <li key={a.author_id}>
            <p className="font-medium">{a.name}</p>
            {a.institution && (
              <p className="text-sm text-muted-foreground">{a.institution.name}</p>
            )}
            {(a.orcid || a.namesakes > 0) && (
              <p className="flex flex-wrap gap-x-3 text-sm">
                {a.orcid && (
                  <a
                    href={`https://orcid.org/${a.orcid}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`ORCID of ${a.name}`}
                    className="text-link underline-offset-4 hover:underline"
                  >
                    ORCID
                  </a>
                )}
                {a.namesakes > 0 && (
                  <span
                    className="text-muted-foreground"
                    title={`Author ID ${a.author_id}. Institution and ORCID tell them apart.`}
                  >
                    1 of {a.namesakes + 1} authors with this name
                  </span>
                )}
              </p>
            )}
          </li>
        ))}
      </ol>
      {authors.length > AUTHORS_SHOWN && (
        <Button variant="outline" size="sm" aria-expanded={all} onClick={() => setAll((s) => !s)}>
          {all ? "Show fewer" : `Show all ${authors.length}`}
        </Button>
      )}
    </section>
  );
}
