"use client";

import { useQuery } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { useState } from "react";

import { NativeSelect } from "@/components/native-select";
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state";
import { api, type Schemas, unwrap } from "@/lib/api";

import { AccuracyChart } from "./accuracy-chart";
import { BarList } from "./bar-list";
import { compact, ms, pct } from "./format";
import { LatencyChart } from "./latency-chart";

const WINDOWS = [4, 8, 12];

export function AnalyticsDashboard() {
  const [weeks, setWeeks] = useState(8);
  const stats = useQuery({
    queryKey: ["admin-stats", weeks],
    queryFn: () => unwrap(api.GET("/admin/stats", { params: { query: { weeks } } })),
    placeholderData: (previous) => previous, // keep the old charts while a new window loads
  });

  return (
    <div className="space-y-6">
      {/* One filter row, above everything it scopes */}
      <label className="flex items-center gap-2">
        Window
        <NativeSelect value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              Last {w} weeks
            </option>
          ))}
        </NativeSelect>
        {stats.isFetching && !stats.isPending && (
          <span className="text-muted-foreground">Updating…</span>
        )}
      </label>

      {stats.isPending ? (
        <LoadingState rows={4} />
      ) : stats.isError ? (
        <ErrorState error={stats.error} onRetry={() => stats.refetch()} />
      ) : stats.data.total_queries === 0 ? (
        <EmptyState>
          No questions logged in this window yet. Ask one, and it will be counted here.
        </EmptyState>
      ) : (
        <Dashboard data={stats.data} />
      )}
    </div>
  );
}

/** Shown whenever seeded fake logs are in the window, so nobody reads them as results. */
function DemoDataBanner({ seeded, total }: { seeded: number; total: number }) {
  return (
    <p
      role="note"
      className="flex items-start gap-3 rounded-xl border border-warning-border bg-warning-soft px-4 py-3"
    >
      <FlaskConical className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden="true" />
      <span>
        <strong className="font-semibold">Demo data.</strong>{" "}
        {seeded === total
          ? "All questions in this window are made up"
          : `${compact(seeded)} of ${compact(total)} questions in this window are made up`}{" "}
        to show how the page works. These are not real results.
      </span>
    </p>
  );
}

/** The log keeps the engine's error type; this says what it meant for the person asking. */
const REASONS: Record<string, string> = {
  UnsupportedQuestion: "Question type not supported",
  QueryFailed: "The generated SQL didn't run",
  DocumentsUnavailable: "The search database was down",
  QueryError: "The generated SQL was refused as unsafe",
  OperationalError: "Couldn't reach a database",
  QueryCanceled: "Took too long",
  TimeoutError: "Took too long",
};
const NOT_WORDS = /[_:]|[a-z][A-Z]/;
function reasonLabel(reason: string): string {
  const known = REASONS[reason.split(":")[0].trim()];
  if (known) return known;
  if (!NOT_WORDS.test(reason)) return reason;
  const words = reason
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Dashboard({ data }: { data: Schemas["AdminStats"] }) {
  return (
    <div className="space-y-6">
      {data.seeded_queries > 0 && (
        <DemoDataBanner seeded={data.seeded_queries} total={data.total_queries} />
      )}
      <section
        className="panel grid gap-px overflow-hidden bg-border sm:grid-cols-[1.6fr_1fr_1fr_1fr]"
        aria-label="Key numbers"
      >
        <div className="bg-card p-5">
          <p className="text-6xl font-semibold tracking-tight tabular-nums">{pct(data.accuracy)}</p>
          <p className="mt-1 text-lg">of rated answers were right</p>
          <p className="text-sm text-muted-foreground">
            {compact(data.with_feedback)} answers rated by the people who asked
          </p>
        </div>
        <Stat label="Questions asked" value={compact(data.total_queries)} />
        <Stat
          label="Couldn't be answered"
          value={pct(data.failure_rate)}
          detail={`${compact(data.failed_queries)} ${data.failed_queries === 1 ? "question" : "questions"}`}
        />
        <Stat
          label="95% answered within"
          value={ms(data.p95_latency_ms)}
          detail="p95 latency"
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel title="Accuracy by route" description="Rated answers marked right, per week">
          <AccuracyChart rows={data.accuracy_by_route_week} />
        </Panel>
        <Panel title="Speed by route" description="Half are answered within p50, 95% within p95">
          <LatencyChart rows={data.latency_by_route} />
        </Panel>
        <Panel title="Most-asked questions" description="In this window">
          <BarList
            items={data.top_questions.map((q) => ({ label: q.question, value: q.count }))}
            ariaLabel="Most-asked questions"
          />
        </Panel>
        <Panel title="Why questions failed" description="Questions the engine couldn't answer">
          {data.failure_reasons.length ? (
            <BarList
              items={merged(data.failure_reasons)}
              ariaLabel="Why questions failed"
            />
          ) : (
            <p className="text-muted-foreground">No failures in this window.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}

/** Different error types can mean the same thing to a reader: add those together. */
function merged(reasons: Schemas["FailureReason"][]) {
  const totals = new Map<string, number>();
  for (const { reason, count } of reasons) {
    const label = reasonLabel(reason);
    totals.set(label, (totals.get(label) ?? 0) + count);
  }
  return [...totals].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex flex-col justify-end bg-card p-5">
      <p className="text-3xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1">{label}</p>
      <p className="min-h-5 text-sm text-muted-foreground">{detail}</p>
    </div>
  );
}

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="panel min-w-0 p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mb-4 text-sm text-muted-foreground">{description}</p>
      {children}
    </section>
  );
}
