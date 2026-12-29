import { type Route, ROUTE_LABEL, ROUTE_MEANING } from "@/components/route-badge";
import type { Schemas } from "@/lib/api";
import { cn } from "@/lib/utils";

const LINE: Record<Route, string> = {
  sql: "bg-route-sql",
  semantic: "bg-route-semantic",
  hybrid: "bg-route-hybrid",
};
const EVIDENCE: Record<Route, string> = {
  sql: "SQL run on PostgreSQL",
  semantic: "Abstracts compared by meaning in MongoDB",
  hybrid: "SQL filters, then abstracts compared by meaning",
};

/** Question → Route → Evidence → Result, coloured by the route that was taken. */
export function EvidencePath({
  question,
  answer,
}: {
  question: string;
  answer: Schemas["AskResponse"];
}) {
  const route = answer.route as Route;
  const steps = [
    { name: "Question", text: question },
    { name: "Route", text: `${ROUTE_LABEL[route]}: ${ROUTE_MEANING[route].toLowerCase()}` },
    { name: "Evidence", text: EVIDENCE[route] },
    {
      name: "Result",
      text: `${answer.rows.length} ${answer.rows.length === 1 ? "row" : "rows"}, ${answer.columns.length} ${answer.columns.length === 1 ? "column" : "columns"}`,
    },
  ];
  return (
    <ol className="grid gap-4 sm:grid-cols-4 sm:gap-0" aria-label="How this answer was produced">
      {steps.map((step, i) => (
        <li key={step.name} className="relative flex gap-3 sm:block sm:pr-5">
          {/* The line runs to the next step: down on phones, across on wide screens */}
          {i < steps.length - 1 && (
            <span
              aria-hidden="true"
              className={cn(
                "absolute top-4 left-[5px] h-full w-0.5 sm:top-[5px] sm:left-3 sm:h-0.5 sm:w-full",
                LINE[route],
              )}
            />
          )}
          <span
            aria-hidden="true"
            className={cn("relative mt-1.5 size-3 shrink-0 rounded-full sm:mt-0 sm:block", LINE[route])}
          />
          <div className="min-w-0 sm:mt-3">
            <p className="font-medium">{step.name}</p>
            <p className="line-clamp-3 text-sm text-muted-foreground" title={step.text}>
              {step.text}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
