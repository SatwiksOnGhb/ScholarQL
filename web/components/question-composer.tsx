"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { type Route, RouteBadge } from "@/components/route-badge";
import { Button } from "@/components/ui/button";

export const MAX_QUESTION = 500;
const MIN_QUESTION = 3;

/** From B's demo list: one per kind of question the engine handles. */
export const EXAMPLES: { route: Route; q: string }[] = [
  { route: "sql", q: "Top 5 venues by average citations since 2021" },
  { route: "semantic", q: "Explain how diffusion models generate images" },
  {
    route: "hybrid",
    q: "Find papers about adapting language models on a small GPU published since 2023",
  },
  { route: "sql", q: "Find arXiv paper 2106.09685" },
  { route: "sql", q: 'Show the citation chain from "GPT-4 Technical Report" up to depth 2' },
  {
    route: "sql",
    q: 'Papers that cite "LoRA: Low-Rank Adaptation of Large Language Models" but not "GPT-4 Technical Report"',
  },
];

export const askUrl = (q: string) => `/ask?q=${encodeURIComponent(q)}`;

export function QuestionComposer({
  initial = "",
  busy = false,
  onAsk,
}: {
  initial?: string;
  busy?: boolean;
  onAsk: (question: string) => void;
}) {
  const id = useId();
  const [question, setQuestion] = useState(initial);
  const ready = question.trim().length >= MIN_QUESTION && !busy;
  const submit = () => ready && onAsk(question.trim());

  return (
    <form
      className="rounded-xl border border-input bg-card transition-shadow focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={id} className="sr-only">
        Question
      </label>
      <textarea
        id={id}
        rows={2}
        value={question}
        maxLength={MAX_QUESTION}
        placeholder="Ask about papers, authors, venues or citations"
        className="block field-sizing-content min-h-20 w-full resize-none bg-transparent px-5 pt-4 text-lg outline-none placeholder:text-muted-foreground"
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          // Enter asks, as in a one-line box; Shift+Enter starts a new line
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex items-center justify-between gap-3 px-3 pt-1 pb-3">
        <span className="pl-2 text-sm text-muted-foreground tabular-nums">
          {question.length} / {MAX_QUESTION}
        </span>
        <Button type="submit" disabled={!ready}>
          {busy ? "Asking…" : "Ask"}
          <ArrowRight data-icon="inline-end" />
        </Button>
      </div>
    </form>
  );
}

export function ExampleQuestions({ count = EXAMPLES.length }: { count?: number }) {
  return (
    <ul className="panel divide-y overflow-hidden" aria-label="Example questions">
      {EXAMPLES.slice(0, count).map((e) => (
        <li key={e.q}>
          <Link
            href={askUrl(e.q)}
            prefetch={false}
            className="flex flex-col items-start gap-2 px-4 py-3 transition-colors hover:bg-muted sm:flex-row sm:items-center sm:gap-4"
          >
            <span className="shrink-0 sm:w-28">
              <RouteBadge route={e.route} />
            </span>
            {e.q}
          </Link>
        </li>
      ))}
    </ul>
  );
}
