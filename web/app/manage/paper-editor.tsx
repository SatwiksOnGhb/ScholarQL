"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { EmptyState, QueryResult } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, type Schemas, unwrap } from "@/lib/api";
import { useSession } from "@/lib/use-admin";
import { useDebouncedValue } from "@/lib/use-debounced-value";

import { EditPaper } from "./edit-paper";
import { HidePaper, RemovePaper } from "./paper-actions";
import { PaperHistory } from "./paper-history";
import { Field, SavedNotice } from "./shared";

type Paper = Schemas["PaperListItem"];

export function PaperEditor() {
  const admin = useSession()?.role === "admin";
  const [text, setText] = useState("");
  const [open, setOpen] = useState<{ paper: Paper; mode: "edit" | "hide" | "remove" } | null>(null);
  const [last, setLast] = useState<{ verb: string; change: Schemas["PaperChange"] } | null>(null);
  const q = useDebouncedValue(text.trim(), 300);
  const papers = useQuery({
    queryKey: ["papers", "manage", q],
    queryFn: () =>
      unwrap(
        api.GET("/papers", {
          params: { query: { q: q || undefined, sort: q ? "citations" : "year", limit: 10 } },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const done = (verb: string, change: Schemas["PaperChange"]) => {
    setOpen(null);
    setLast({ verb, change });
  };
  const start = (paper: Paper, mode: "edit" | "hide" | "remove") => {
    setLast(null);
    setOpen({ paper, mode });
  };

  if (open?.mode === "edit") {
    return (
      <div className="space-y-5">
        <Button variant="ghost" className="-ml-3" onClick={() => setOpen(null)}>
          <ArrowLeft data-icon="inline-start" />
          Back to the papers
        </Button>
        <h3 className="paper-title max-w-3xl text-2xl">{open.paper.title}</h3>
        <EditPaper
          id={open.paper.paper_id}
          onDone={(change) => done("Saved", change)}
          onCancel={() => setOpen(null)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        {last && (
          <SavedNotice change={last.change}>
            {last.verb} “{last.change.title}”.
            {last.change.authors_removed > 0 &&
              ` ${last.change.authors_removed} ${last.change.authors_removed === 1 ? "author" : "authors"} with no other paper went with it.`}
          </SavedNotice>
        )}
        <Field label="Find a paper">
          {(id) => (
            <Input
              id={id}
              className="max-w-xl"
              value={text}
              placeholder="Words in the title"
              onChange={(e) => setText(e.target.value)}
            />
          )}
        </Field>
        <QueryResult query={papers}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState>No papers match.</EmptyState>
            ) : (
              <ul className="panel divide-y" aria-label="Papers to manage">
                {data.items.map((p) => (
                  <li
                    key={p.paper_id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                  >
                    <div className="min-w-0 flex-1 basis-64">
                      <Link href={`/papers/${p.paper_id}`} className="paper-title hover:underline">
                        {p.title}
                      </Link>
                      <p className="truncate text-sm text-muted-foreground">
                        {[p.year, p.venue_name, p.authors.slice(0, 3).join(", ")]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => start(p, "edit")}>
                        Edit
                      </Button>
                      {admin && (
                        <>
                          <Button size="sm" variant="outline" onClick={() => start(p, "hide")}>
                            Hide
                          </Button>
                          <Button size="sm" variant="destructive" onClick={() => start(p, "remove")}>
                            Remove
                          </Button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )
          }
        </QueryResult>
        {admin && (
          <p className="text-sm text-muted-foreground">
            Hide takes a paper off the public pages and keeps everything. Remove deletes it from the
            database. Both can be taken back below.
          </p>
        )}
      </section>

      <PaperHistory onDone={done} />

      {open?.mode === "hide" && (
        <HidePaper
          paper={open.paper}
          onDone={(change) => done("Hid", change)}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.mode === "remove" && (
        <RemovePaper
          paper={open.paper}
          onDone={(change) => done("Removed", change)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
