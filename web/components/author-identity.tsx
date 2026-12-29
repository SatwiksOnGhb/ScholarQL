import type { Schemas } from "@/lib/api";

/** What tells one author from another with the same name: institution, papers, ORCID, ID. */
export function AuthorIdentity({ author }: { author: Schemas["AuthorMatch"] }) {
  return (
    <span className="block min-w-0">
      <span className="font-medium">{author.name}</span>
      {author.institution_name && (
        <span className="text-muted-foreground"> · {author.institution_name}</span>
      )}
      <span className="block text-sm text-muted-foreground">
        {author.paper_count} {author.paper_count === 1 ? "paper" : "papers"} ·{" "}
        {author.orcid ? `ORCID ${author.orcid}` : "no ORCID"} · {author.author_id}
      </span>
      {author.latest_paper && (
        <span className="block truncate text-sm text-muted-foreground">
          Latest: {author.latest_paper}
        </span>
      )}
    </span>
  );
}
