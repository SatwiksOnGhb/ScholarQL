"use client";

import { useQuery } from "@tanstack/react-query";
import {
  Eye,
  EyeOff,
  FilePlus,
  HardDriveDownload,
  LogIn,
  type LucideIcon,
  Merge,
  Pencil,
  ShieldAlert,
  Split,
  Trash2,
  UserCog,
} from "lucide-react";

import { EmptyState, QueryResult } from "@/components/query-state";
import { api, type Schemas } from "@/lib/api";
import { authHeader, unwrapAdmin, useSession } from "@/lib/use-admin";
import { cn } from "@/lib/utils";

type Activity = Schemas["Activity"];

// A restored paper is a new row to the database, so "added" has to cover both
const KINDS: Record<Activity["kind"], { icon: LucideIcon; verb: string }> = {
  added: { icon: FilePlus, verb: "added to the collection" },
  changed: { icon: Pencil, verb: "changed" },
  removed: { icon: Trash2, verb: "removed" },
  hidden: { icon: EyeOff, verb: "hid from the public" },
  shown: { icon: Eye, verb: "made public again" },
  merged: { icon: Merge, verb: "merged a duplicate author" },
  unmerged: { icon: Split, verb: "undid the merge of" },
  account: { icon: UserCog, verb: "changed the account" },
  signed_in: { icon: LogIn, verb: "signed in" },
  sign_in_failed: { icon: ShieldAlert, verb: "Failed sign-in" },
  bulk_load: { icon: HardDriveDownload, verb: "loaded data in bulk" },
};

const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

function byDay(activity: Activity[]) {
  const days: { day: string; entries: Activity[] }[] = [];
  for (const a of activity) {
    const day = dayOf(a.changed_at);
    if (days.at(-1)?.day !== day) days.push({ day, entries: [] });
    days.at(-1)!.entries.push(a);
  }
  return days;
}

/** The database's audit log: one line per transaction, newest first. */
export function ActivityLog() {
  const admin = useSession()?.role === "admin";
  const log = useQuery({
    queryKey: ["manage", "activity"],
    queryFn: () => unwrapAdmin(api.GET("/manage/activity", { headers: authHeader() })),
  });
  return (
    <section className="space-y-6">
      <p className="max-w-3xl text-muted-foreground">
        {admin ? "The latest 30 things anyone did" : "The latest 30 things you did"}, written down
        by the database itself. This list can only be read: nobody can change or delete an entry
        from this website.
      </p>
      <QueryResult query={log}>
        {(data) =>
          data.activity.length === 0 ? (
            <EmptyState>Nothing has been changed yet.</EmptyState>
          ) : (
            byDay(data.activity).map(({ day, entries }) => (
              <section key={day} className="space-y-2">
                <h3 className="font-semibold">{day}</h3>
                <ul className="panel divide-y" aria-label={`Activity, ${day}`}>
                  {entries.map((a) => (
                    <ActivityItem key={`${a.changed_at}-${a.transaction_id}`} entry={a} />
                  ))}
                </ul>
              </section>
            ))
          )
        }
      </QueryResult>
    </section>
  );
}

function ActivityItem({ entry: a }: { entry: Activity }) {
  const { icon: Icon, verb } = KINDS[a.kind];
  const failed = a.kind === "sign_in_failed";
  const person = a.account_name ?? a.db_role;
  return (
    <li className={cn("flex items-start gap-3 px-4 py-3", failed && "bg-destructive-soft")}>
      <Icon
        className={cn("mt-1 size-4 shrink-0", failed ? "text-destructive" : "text-muted-foreground")}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {failed ? (
            <>
              <span className="font-semibold text-destructive">{verb}</span> with the username{" "}
              <span className="font-semibold">{a.subject}</span>
            </>
          ) : (
            <>
              <span className="font-semibold" title={`Database login: ${a.db_role}`}>
                {person}
              </span>{" "}
              {verb}
              {a.kind !== "signed_in" && (
                <>
                  {a.kind === "merged" || a.kind === "bulk_load" || a.kind === "added" ? ": " : " "}
                  <span className="font-medium">{a.subject}</span>
                </>
              )}
            </>
          )}
        </p>
        {a.kind === "changed" && a.changes.length > 0 && (
          <p className="text-sm text-muted-foreground">In: {a.changes.join(", ")}</p>
        )}
      </div>
      <time
        dateTime={a.changed_at}
        className="mt-0.5 shrink-0 text-sm text-muted-foreground tabular-nums"
      >
        {new Date(a.changed_at).toLocaleTimeString("en-GB", { timeStyle: "short" })}
      </time>
    </li>
  );
}
