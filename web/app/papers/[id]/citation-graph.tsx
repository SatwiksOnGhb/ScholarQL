"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import type { Schemas } from "@/lib/api";
import { cn } from "@/lib/utils";

type Graph = Schemas["CitationGraph"];
type Node = Graph["nodes"][number];

const CARD_W = 236;
const CARD_H = 60;
const GAP_X = 84;
const GAP_Y = 12;
const PER_COLUMN = 8;
const TOP = 44;

/**
 * Which side of the paper each other paper is on: negative columns cite it, directly or through
 * others; positive ones are what it builds on. A paper that is on both sides goes where it was
 * reached first.
 */
function toColumns(graph: Graph): Map<number, Node[]> {
  const byId = new Map(graph.nodes.map((n) => [n.paper_id, n]));
  const side = new Map<string, number>([[graph.root_id, 0]]);
  for (let depth = 1; depth <= graph.depth; depth++) {
    for (const { citing_id: citing, cited_id: cited } of graph.edges) {
      const from = side.get(citing);
      const to = side.get(cited);
      if (from !== undefined && from >= 0 && from === depth - 1 && to === undefined)
        side.set(cited, depth);
      else if (to !== undefined && to <= 0 && to === 1 - depth && from === undefined)
        side.set(citing, -depth);
    }
  }
  const columns = new Map<number, Node[]>();
  for (const [id, column] of side) {
    const node = byId.get(id);
    if (node) columns.set(column, [...(columns.get(column) ?? []), node]);
  }
  for (const nodes of columns.values()) nodes.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  return columns;
}

/** Left to right: papers that cite this one, this paper, papers it cites. Every box is a link. */
export function CitationGraph({ graph }: { graph: Graph }) {
  const [active, setActive] = useState<string | null>(null);
  const columns = toColumns(graph);
  const order = [...columns.keys()].sort((a, b) => a - b);
  const tallest = Math.max(...[...columns.values()].map((c) => Math.min(c.length, PER_COLUMN)));
  const bodyHeight = tallest * (CARD_H + GAP_Y) - GAP_Y;
  const width = order.length * CARD_W + (order.length - 1) * GAP_X;

  const at = new Map<string, { x: number; y: number }>();
  order.forEach((column, i) => {
    const shown = columns.get(column)!.slice(0, PER_COLUMN);
    const height = shown.length * (CARD_H + GAP_Y) - GAP_Y;
    shown.forEach((n, row) =>
      at.set(n.paper_id, {
        x: i * (CARD_W + GAP_X),
        y: TOP + (bodyHeight - height) / 2 + row * (CARD_H + GAP_Y),
      }),
    );
  });
  const edges = graph.edges.filter((e) => {
    const from = at.get(e.citing_id);
    const to = at.get(e.cited_id);
    return from && to && to.x - from.x === CARD_W + GAP_X; // neighbours only: the rest is tangle
  });
  const near = new Set(
    edges.flatMap((e) =>
      e.citing_id === active || e.cited_id === active ? [e.citing_id, e.cited_id] : [],
    ),
  );
  // On a narrow screen, start at this paper rather than at the far left
  const scroller = useRef<HTMLDivElement>(null);
  const rootX = (at.get(graph.root_id)?.x ?? 0) + CARD_W / 2;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = rootX - el.clientWidth / 2;
  }, [rootX]);
  const heading = (column: number) => {
    const n = columns.get(column)!.length;
    const more = n > PER_COLUMN ? `, ${PER_COLUMN} newest shown` : "";
    if (column === 0) return "This paper";
    if (Math.abs(column) === 1) return `${column < 0 ? "Cited by" : "References"} (${n}${more})`;
    return `${Math.abs(column)} steps ${column < 0 ? "after" : "before"} (${n}${more})`;
  };

  return (
    <div
      ref={scroller}
      className="panel overflow-x-auto p-5"
      role="group"
      aria-label="Citation graph, scrolls sideways"
      tabIndex={0}
    >
      <div
        className="relative mx-auto"
        style={{ width, height: TOP + bodyHeight }}
        onMouseLeave={() => setActive(null)}
      >
        <svg
          width={width}
          height={TOP + bodyHeight}
          className="absolute inset-0"
          fill="none"
          aria-hidden="true"
        >
          {edges.map((e) => {
            const a = at.get(e.citing_id)!;
            const b = at.get(e.cited_id)!;
            const x1 = a.x + CARD_W;
            const y1 = a.y + CARD_H / 2;
            const y2 = b.y + CARD_H / 2;
            const on = e.citing_id === active || e.cited_id === active;
            return (
              <path
                key={`${e.citing_id}-${e.cited_id}`}
                d={`M${x1},${y1} C${x1 + GAP_X / 2},${y1} ${b.x - GAP_X / 2},${y2} ${b.x},${y2}`}
                stroke={on ? "var(--ring)" : "var(--input)"}
                strokeWidth={on ? 2 : 1.25}
                opacity={active && !on ? 0.35 : 1}
              />
            );
          })}
        </svg>
        {order.map((column, i) => (
          <div key={column}>
            <p
              className="absolute top-0 text-sm font-medium"
              style={{ left: i * (CARD_W + GAP_X), width: CARD_W }}
            >
              {heading(column)}
            </p>
            <ul>
              {columns
                .get(column)!
                .slice(0, PER_COLUMN)
                .map((n) => {
                  const p = at.get(n.paper_id)!;
                  const root = column === 0;
                  return (
                    <li
                      key={n.paper_id}
                      className="absolute"
                      style={{ left: p.x, top: p.y, width: CARD_W, height: CARD_H }}
                    >
                      <Link
                        href={`/papers/${n.paper_id}`}
                        title={n.title}
                        aria-current={root ? "page" : undefined}
                        onMouseEnter={() => setActive(n.paper_id)}
                        onFocus={() => setActive(n.paper_id)}
                        onBlur={() => setActive(null)}
                        className={cn(
                          "flex h-full items-center justify-between gap-2 rounded-lg border border-input bg-card px-3 text-sm transition-colors hover:border-ring",
                          root && "border-primary bg-primary text-primary-foreground",
                          active && !root && !near.has(n.paper_id) && active !== n.paper_id && "opacity-50",
                        )}
                      >
                        <span className="line-clamp-2 font-serif leading-snug">{n.title}</span>
                        <span className={cn("shrink-0 tabular-nums", !root && "text-muted-foreground")}>
                          {n.year}
                        </span>
                      </Link>
                    </li>
                  );
                })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
