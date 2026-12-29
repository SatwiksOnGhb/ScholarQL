"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { useState } from "react";

import { AuthorIdentity } from "@/components/author-identity";
import { EmptyState, QueryResult } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { api, type Schemas } from "@/lib/api";
import { authHeader, unwrapAdmin } from "@/lib/use-admin";
import { cn } from "@/lib/utils";

import { refreshAll, SavedNotice, when } from "./shared";

type Pair = Schemas["DuplicatePair"];
type Change = Schemas["MergeChange"];
const PAGE = 10;

/** Author records that may be one person, and merges that can be undone. */
export function DuplicateAuthors() {
  const queryClient = useQueryClient();
  const [sameOrcid, setSameOrcid] = useState(true);
  const [offset, setOffset] = useState(0);
  // The latest merge or undo, so the message always matches what just happened
  const [last, setLast] = useState<{ text: string; change: Change } | null>(null);
  const pairs = useQuery({
    queryKey: ["manage", "duplicates", sameOrcid, offset],
    queryFn: () =>
      unwrapAdmin(
        api.GET("/manage/duplicates", {
          params: { query: { same_orcid: sameOrcid, limit: PAGE, offset } },
          headers: authHeader(),
        }),
      ),
    placeholderData: keepPreviousData,
  });
  const merge = useMutation({
    mutationFn: ({ keep, remove }: { keep: string; remove: string }) =>
      unwrapAdmin(
        api.POST("/manage/merges", {
          headers: authHeader(),
          body: {
            keep_id: keep,
            remove_id: remove,
            reason: sameOrcid ? "Same ORCID" : "Checked by hand",
          },
        }),
      ),
    onMutate: () => setLast(null),
    onSuccess: (change) => {
      setLast({ text: "Merged. You can undo it below.", change });
      return refreshAll(queryClient);
    },
  });
  const show = (orcid: boolean) => {
    setSameOrcid(orcid);
    setOffset(0);
    setLast(null);
    merge.reset();
  };

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Evidence">
          <Button
            variant={sameOrcid ? "secondary" : "ghost"}
            aria-pressed={sameOrcid}
            onClick={() => show(true)}
          >
            Strong evidence: same ORCID
          </Button>
          <Button
            variant={sameOrcid ? "ghost" : "secondary"}
            aria-pressed={!sameOrcid}
            onClick={() => show(false)}
          >
            Weak evidence: same name
          </Button>
        </div>
        <p className="max-w-3xl text-muted-foreground">
          {sameOrcid
            ? "An ORCID belongs to one person, so two records with the same one are almost always a duplicate. Check that the names agree, because the source data has a few wrong ORCIDs."
            : "These share a name and a co-author or institution. Most of them are still different people, so merge only if you have checked, for example on their own web pages."}
        </p>
        {last && <SavedNotice change={last.change}>{last.text}</SavedNotice>}
        {merge.isError && (
          <p role="alert" className="text-destructive">
            {merge.error.message}
          </p>
        )}
        <QueryResult query={pairs}>
          {(data) =>
            data.pairs.length === 0 ? (
              <EmptyState>No pairs to check.</EmptyState>
            ) : (
              <>
                <ul className="space-y-3" aria-label="Possible duplicates">
                  {data.pairs.map((p) => (
                    <PairCard
                      key={`${p.a.author_id}-${p.b.author_id}`}
                      pair={p}
                      busy={merge.isPending}
                      onMerge={(keep, remove) => merge.mutate({ keep, remove })}
                    />
                  ))}
                </ul>
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>
                    {offset + 1}–{offset + data.pairs.length} of {data.total}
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
      <Merges
        onUndone={(change) => {
          merge.reset();
          setLast({ text: "Merge undone. Both authors are back.", change });
        }}
      />
    </div>
  );
}

function PairCard({
  pair,
  busy,
  onMerge,
}: {
  pair: Pair;
  busy: boolean;
  onMerge: (keep: string, remove: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [swapped, setSwapped] = useState(false);
  // Keep the record with more papers, unless the admin swaps them. The kept one is shown first.
  const keepB = pair.b.paper_count > pair.a.paper_count !== swapped;
  const [keep, remove] = keepB ? [pair.b, pair.a] : [pair.a, pair.b];
  const evidence = [
    pair.same_orcid && "same ORCID",
    pair.shared_coauthors > 0 && `${pair.shared_coauthors} shared co-authors`,
    pair.shared_institutions > 0 && `${pair.shared_institutions} shared institutions`,
  ].filter(Boolean);

  return (
    <li className="panel space-y-4 p-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Side state={confirming ? "stays" : undefined} author={keep} />
        <Side state={confirming ? "disappears" : undefined} author={remove} />
      </div>
      {confirming && (
        <p>
          The papers of <span className="font-mono text-sm">{remove.author_id}</span> move to{" "}
          <span className="font-mono text-sm">{keep.author_id}</span>, and{" "}
          <span className="font-mono text-sm">{remove.author_id}</span> disappears. You can undo
          this.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-muted-foreground">Evidence: {evidence.join(", ")}</span>
        {confirming ? (
          <span className="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={() => onMerge(keep.author_id, remove.author_id)}>
              Yes, merge
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              title="Keep the other record instead"
              onClick={() => setSwapped((s) => !s)}
            >
              <ArrowLeftRight data-icon="inline-start" />
              Swap
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setConfirming(false);
                setSwapped(false);
              }}
            >
              Cancel
            </Button>
          </span>
        ) : (
          <Button variant="outline" onClick={() => setConfirming(true)}>
            Merge
          </Button>
        )}
      </div>
    </li>
  );
}

/** One of the two records, and once a merge is being confirmed, what will happen to it. */
function Side({ author, state }: { author: Pair["a"]; state?: "stays" | "disappears" }) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border p-4",
        state === "stays" && "border-success",
        state === "disappears" && "border-dashed border-destructive",
      )}
    >
      {state && (
        <p
          className={cn(
            "mb-1 font-semibold",
            state === "stays" ? "text-success" : "text-destructive",
          )}
        >
          {state === "stays" ? "This record stays" : "This record disappears"}
        </p>
      )}
      <AuthorIdentity author={author} />
    </div>
  );
}

function Merges({ onUndone }: { onUndone: (change: Change) => void }) {
  const queryClient = useQueryClient();
  const merges = useQuery({
    queryKey: ["manage", "merges"],
    queryFn: () => unwrapAdmin(api.GET("/manage/merges", { headers: authHeader() })),
  });
  const undo = useMutation({
    mutationFn: (id: number) =>
      unwrapAdmin(
        api.POST("/manage/merges/{merge_id}/undo", {
          params: { path: { merge_id: id } },
          headers: authHeader(),
        }),
      ),
    onSuccess: (change) => {
      onUndone(change);
      return refreshAll(queryClient);
    },
  });
  return (
    <section className="space-y-3" aria-labelledby="merges-heading">
      <h3 id="merges-heading" className="text-xl font-semibold">
        Merged authors
      </h3>
      {undo.isError && (
        <p role="alert" className="text-destructive">
          {undo.error.message}
        </p>
      )}
      <QueryResult query={merges}>
        {(data) =>
          data.merges.length === 0 ? (
            <EmptyState>No authors have been merged.</EmptyState>
          ) : (
            <ul className="panel divide-y" aria-label="Merged authors">
              {data.merges.map((m) => (
                <li key={m.merge_id} className="flex items-center justify-between gap-4 px-5 py-4">
                  <span>
                    <span className="font-medium">{m.removed_name}</span> ({m.removed_id}) went into{" "}
                    <span className="font-medium">{m.kept_name}</span> ({m.kept_id})
                    <span className="block text-sm text-muted-foreground">
                      {m.papers_moved} {m.papers_moved === 1 ? "paper" : "papers"} moved ·{" "}
                      {when(m.merged_at)}
                    </span>
                  </span>
                  <Button
                    variant="outline"
                    disabled={undo.isPending}
                    onClick={() => undo.mutate(m.merge_id)}
                  >
                    Undo
                  </Button>
                </li>
              ))}
            </ul>
          )
        }
      </QueryResult>
    </section>
  );
}
