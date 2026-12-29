"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useState } from "react";

import { EmptyState, QueryResult } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { api, type Schemas } from "@/lib/api";
import { authHeader, unwrapAdmin, useSession } from "@/lib/use-admin";

import { refreshAll, when } from "./shared";

type Change = Schemas["PaperChange"];
type Done = { onDone: (verb: string, change: Change) => void };
const VIEWS = { edits: "Edits", hidden: "Hidden", removed: "Removed" };

/** Everything that can be taken back, in one place. Editors have only their own edits. */
export function PaperHistory({ onDone }: Done) {
  const admin = useSession()?.role === "admin";
  const [view, setView] = useState<keyof typeof VIEWS>("edits");
  return (
    <section className="space-y-4" aria-labelledby="history-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="history-heading" className="text-xl font-semibold">
          {admin ? "History" : "Your edits"}
        </h3>
        {admin && (
          <div className="flex gap-1" role="group" aria-label="Show in history">
            {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((v) => (
              <Button
                key={v}
                variant={view === v ? "secondary" : "ghost"}
                aria-pressed={view === v}
                onClick={() => setView(v)}
              >
                {VIEWS[v]}
              </Button>
            ))}
          </div>
        )}
      </div>
      {!admin || view === "edits" ? (
        <Edits onDone={onDone} />
      ) : view === "hidden" ? (
        <Hidden onDone={onDone} />
      ) : (
        <Removed onDone={onDone} />
      )}
    </section>
  );
}

function useUndo<Id>(call: (id: Id) => Promise<Change>, done: (change: Change) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: async (change) => {
      done(change);
      await refreshAll(queryClient);
    },
  });
}

function Edits({ onDone }: Done) {
  const edits = useQuery({
    queryKey: ["manage", "edits"],
    queryFn: () => unwrapAdmin(api.GET("/manage/edits", { headers: authHeader() })),
  });
  const undo = useUndo(
    (id: number) =>
      unwrapAdmin(
        api.POST("/manage/edits/{edit_id}/undo", {
          params: { path: { edit_id: id } },
          headers: authHeader(),
        }),
      ),
    (change) => onDone("Undid the last edit of", change),
  );
  return (
    <>
      <Problem error={undo.error} />
      <QueryResult query={edits}>
        {(data) => (
          <Rows label="Edited papers" empty="Nothing has been edited.">
            {data.edits.map((e) => (
              <Row
                key={e.edit_id}
                title={
                  <Link href={`/papers/${e.paper_id}`} className="hover:underline">
                    {e.title}
                  </Link>
                }
                meta={[e.made_by, when(e.edited_at)].filter(Boolean).join(" · ")}
                action={
                  e.can_undo ? (
                    <Button
                      variant="outline"
                      disabled={undo.isPending}
                      onClick={() => undo.mutate(e.edit_id)}
                    >
                      Undo
                    </Button>
                  ) : (
                    <span className="text-sm text-muted-foreground">Edited again later</span>
                  )
                }
              >
                <ul>
                  {e.changes.map((change) => (
                    <li key={change} className="break-words">
                      <OldToNew text={change} />
                    </li>
                  ))}
                </ul>
              </Row>
            ))}
          </Rows>
        )}
      </QueryResult>
    </>
  );
}

/** The API writes "Year: 2023 → 2022": set the old value apart from the new one. */
function OldToNew({ text }: { text: string }) {
  const [, field, before, after] = /^([^:]+): ([\s\S]*) → ([\s\S]*)$/.exec(text) ?? [];
  if (!field) return <>{text} changed</>;
  return (
    <>
      <span className="text-muted-foreground">{field}: </span>
      <span className="text-muted-foreground line-through">{before}</span> →{" "}
      <span className="font-medium">{after}</span>
    </>
  );
}

function Hidden({ onDone }: Done) {
  const hidden = useQuery({
    queryKey: ["manage", "hidden"],
    queryFn: () => unwrapAdmin(api.GET("/manage/hidden", { headers: authHeader() })),
  });
  const show = useUndo(
    (id: string) =>
      unwrapAdmin(
        api.POST("/manage/hidden/{paper_id}/show", {
          params: { path: { paper_id: id } },
          headers: authHeader(),
        }),
      ),
    (change) => onDone("Now public again:", change),
  );
  return (
    <>
      <Problem error={show.error} />
      <QueryResult query={hidden}>
        {(data) => (
          <Rows label="Hidden papers" empty="Nothing is hidden.">
            {data.papers.map((p) => (
              <Row
                key={p.paper_id}
                title={p.title}
                meta={`Hidden ${when(p.hidden_at)}`}
                action={
                  <Button
                    variant="outline"
                    disabled={show.isPending}
                    onClick={() => show.mutate(p.paper_id)}
                  >
                    Show
                  </Button>
                }
              />
            ))}
          </Rows>
        )}
      </QueryResult>
    </>
  );
}

function Removed({ onDone }: Done) {
  const removed = useQuery({
    queryKey: ["manage", "removed"],
    queryFn: () => unwrapAdmin(api.GET("/manage/removed", { headers: authHeader() })),
  });
  const restore = useUndo(
    (id: string) =>
      unwrapAdmin(
        api.POST("/manage/removed/{paper_id}/restore", {
          params: { path: { paper_id: id } },
          headers: authHeader(),
        }),
      ),
    (change) => onDone("Restored", change),
  );
  return (
    <>
      <Problem error={restore.error} />
      <QueryResult query={removed}>
        {(data) => (
          <Rows label="Removed papers" empty="Nothing has been removed.">
            {data.papers.map((p) => (
              <Row
                key={p.paper_id}
                title={p.title}
                meta={`Removed ${when(p.removed_at)}`}
                action={
                  <Button
                    variant="outline"
                    disabled={restore.isPending}
                    onClick={() => restore.mutate(p.paper_id)}
                  >
                    Restore
                  </Button>
                }
              />
            ))}
          </Rows>
        )}
      </QueryResult>
    </>
  );
}

function Problem({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-destructive">
      {error.message}
    </p>
  );
}

function Rows({ label, empty, children }: { label: string; empty: string; children: ReactNode[] }) {
  if (children.length === 0) return <EmptyState>{empty}</EmptyState>;
  return (
    <ul className="panel divide-y" aria-label={label}>
      {children}
    </ul>
  );
}

function Row({
  title,
  meta,
  action,
  children,
}: {
  title: ReactNode;
  meta: string;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0">
        <p className="paper-title">{title}</p>
        {children}
        <p className="text-sm text-muted-foreground">{meta}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </li>
  );
}
