import Link from "next/link";

import { EmptyState } from "@/components/query-state";
import { cn } from "@/lib/utils";

import { columnLabel, formatValue, isId, isNumeric } from "./columns";

export function ResultsTable({
  columns,
  rows,
  title,
}: {
  columns: string[];
  rows: unknown[][];
  title: string;
}) {
  if (rows.length === 0) {
    return (
      <EmptyState>
        The query ran, but no rows matched. Check the spelling of names and titles, or widen the
        years.
      </EmptyState>
    );
  }
  const numeric = columns.map((_, i) => isNumeric(rows, i));
  return (
    <div className="panel overflow-hidden">
      <h2 className="border-b px-4 py-3 text-sm font-medium">{title}</h2>
      <div className="max-h-[36rem] overflow-auto" tabIndex={0} aria-label={title} role="region">
        <table className="w-full" aria-label="Results">
          <thead className="sticky top-0 bg-card text-left text-sm text-muted-foreground shadow-[0_1px_0_var(--border)]">
            <tr>
              {columns.map((c, i) => (
                <th
                  key={i}
                  scope="col"
                  title={c}
                  className={cn("px-4 py-2.5 font-medium whitespace-nowrap", numeric[i] && "text-right")}
                >
                  {columnLabel(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-t align-top first:border-t-0 hover:bg-muted/60">
                {row.map((value, j) => (
                  <td
                    key={j}
                    className={cn(
                      "px-4 py-2.5",
                      numeric[j] && "text-right tabular-nums",
                      columns[j] === "title" && "min-w-64 font-serif",
                    )}
                  >
                    <Cell column={columns[j]} value={value} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Cell({ column, value }: { column: string; value: unknown }) {
  const text = formatValue(column, value);
  if (column === "paper_id" && typeof value === "string") {
    return (
      <Link
        href={`/papers/${value}`}
        className="font-mono text-sm text-link underline-offset-4 hover:underline"
      >
        {value}
      </Link>
    );
  }
  if (isId(column) || typeof value === "object") {
    return <span className="font-mono text-sm text-muted-foreground">{text}</span>;
  }
  return text;
}
