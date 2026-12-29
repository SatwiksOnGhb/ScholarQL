import Link from "next/link";

import type { Schemas } from "@/lib/api";

import { columnLabel, formatValue, isId, isNumeric } from "./columns";

type Answer = Schemas["AskResponse"];

/**
 * The answer in one line, before any evidence. It only restates values from the rows: there is
 * nothing here that the engine didn't return.
 */
export function ResultSummary({ answer }: { answer: Answer }) {
  const { columns, rows } = answer;
  const big = "text-2xl leading-snug font-semibold tracking-tight text-balance sm:text-3xl";

  if (rows.length === 0) return <p className={big}>Nothing in the collection matches.</p>;

  // One number or one value: that is the whole answer
  if (rows.length === 1 && columns.length === 1) {
    return (
      <p>
        <span className="block text-5xl font-semibold tracking-tight tabular-nums">
          {formatValue(columns[0], rows[0][0])}
        </span>
        <span className="text-muted-foreground">{columnLabel(columns[0])}</span>
      </p>
    );
  }

  const paperId = columns.indexOf("paper_id");
  const title = columns.indexOf("title");
  const text = (i: number) => !isId(columns[i]) && !isNumeric(rows, i);
  const name = title >= 0 ? title : columns.findIndex((_, i) => text(i));
  const number = columns.findIndex(
    (c, i) => i !== name && !isId(c) && !/year|level|depth/i.test(c) && isNumeric(rows, i),
  );
  if (name < 0) {
    return (
      <p className={big}>
        {rows.length} {rows.length === 1 ? "result" : "results"}
      </p>
    );
  }

  const first = formatValue(columns[name], rows[0][name]);
  const linked =
    paperId >= 0 && name === title ? (
      <Link
        href={`/papers/${String(rows[0][paperId])}`}
        className="font-serif underline decoration-border underline-offset-4 hover:decoration-foreground"
      >
        {first}
      </Link>
    ) : (
      first
    );
  if (rows.length === 1) return <p className={big}>{linked}</p>;
  return (
    <p className={big}>
      {answer.route === "sql" ? "First" : "Closest"} of {rows.length}: {linked}
      {number >= 0 && answer.route === "sql" && (
        <span className="mt-1 block text-lg font-normal tracking-normal text-muted-foreground">
          {columnLabel(columns[number])}: {formatValue(columns[number], rows[0][number])}
        </span>
      )}
    </p>
  );
}
