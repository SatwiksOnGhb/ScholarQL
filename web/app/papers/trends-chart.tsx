"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { QueryResult } from "@/components/query-state";
import { Skeleton } from "@/components/ui/skeleton";
import { api, type Schemas, unwrap } from "@/lib/api";

const TOPICS = 6;
const color = (i: number) => `var(--topic-${(i % TOPICS) + 1})`;

function toRows(t: Schemas["TrendsResponse"]) {
  const years = t.topics[0]?.counts.map((c) => c.year) ?? [];
  return years.map((year, i) => ({
    year,
    ...Object.fromEntries(t.topics.map((topic) => [topic.topic_id, topic.counts[i].count])),
  }));
}

/** Papers per year for the biggest topics (A's topic_year_trends materialized view). */
export function TrendsChart() {
  const trends = useQuery({
    queryKey: ["trends", TOPICS],
    queryFn: () => unwrap(api.GET("/trends", { params: { query: { limit: TOPICS } } })),
    staleTime: 10 * 60_000,
  });
  return (
    <section className="panel p-5 lg:sticky lg:top-6" aria-labelledby="trends-heading">
      <h2 id="trends-heading" className="text-lg font-semibold">
        Topic trends
      </h2>
      <p className="mb-4 text-sm text-muted-foreground">Papers published each year</p>
      <QueryResult query={trends} loading={<Skeleton className="h-96 w-full" />}>
        {(t) =>
          t.topics.length === 0 ? (
            <p className="text-muted-foreground">No topics in the database yet.</p>
          ) : (
            <Trends data={t} />
          )
        }
      </QueryResult>
    </section>
  );
}

function Trends({ data }: { data: Schemas["TrendsResponse"] }) {
  const [active, setActive] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <div className="h-60" role="img" aria-label="Line chart. The same numbers are listed below.">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={toRows(data)} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey="year"
              tickLine={false}
              axisLine={{ stroke: "var(--border)" }}
              tick={{ fill: "var(--muted-foreground)", fontSize: 13 }}
            />
            <YAxis
              allowDecimals={false}
              tickLine={false}
              axisLine={false}
              tick={{ fill: "var(--muted-foreground)", fontSize: 13 }}
            />
            <Tooltip
              formatter={(value) => Number(value).toLocaleString("en-US")}
              itemSorter={(item) => -Number(item.value)}
              contentStyle={{
                background: "var(--popover)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                fontSize: 13,
              }}
            />
            {data.topics.map((topic, i) => (
              <Line
                key={topic.topic_id}
                type="monotone"
                name={topic.name}
                dataKey={topic.topic_id}
                stroke={color(i)}
                strokeWidth={active === topic.topic_id ? 3.5 : 2}
                strokeOpacity={active && active !== topic.topic_id ? 0.2 : 1}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {/* The key doubles as the labels: point at or tab to a topic to pick out its line */}
      <ul className="divide-y border-t" onMouseLeave={() => setActive(null)}>
        {data.topics.map((topic, i) => {
          const first = topic.counts[0];
          const last = topic.counts[topic.counts.length - 1];
          return (
            <li key={topic.topic_id}>
              <button
                type="button"
                aria-pressed={active === topic.topic_id}
                onMouseEnter={() => setActive(topic.topic_id)}
                onFocus={() => setActive(topic.topic_id)}
                onBlur={() => setActive(null)}
                className="flex w-full items-center gap-3 px-1 py-2 text-left text-sm hover:bg-muted"
              >
                <span
                  aria-hidden="true"
                  className="h-1 w-4 shrink-0 rounded-full"
                  style={{ background: color(i) }}
                />
                <span className="min-w-0 flex-1 truncate">{topic.name}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {first?.count.toLocaleString("en-US")} → {last?.count.toLocaleString("en-US")}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
