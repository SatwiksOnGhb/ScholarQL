"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { MessageCircleQuestion, ThumbsDown, ThumbsUp } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { ErrorState, LoadingState } from "@/components/query-state";
import { askUrl, ExampleQuestions, MAX_QUESTION, QuestionComposer } from "@/components/question-composer";
import { type Route, RouteBadge } from "@/components/route-badge";
import { SqlBlock } from "@/components/sql-block";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, api, type Schemas, unwrap } from "@/lib/api";

import { ms } from "../admin/format";
import { EvidencePath } from "./evidence-path";
import { ResultsTable } from "./results-table";
import { ResultSummary } from "./result-summary";

type Answer = Schemas["AskResponse"];

/** The question lives in the URL (?q=), so an answer can be linked to and Home can open one. */
export function AskWorkbench() {
  const router = useRouter();
  const q = useSearchParams().get("q")?.trim().slice(0, MAX_QUESTION) ?? "";
  const ask = useQuery({
    queryKey: ["ask", q],
    queryFn: () => unwrap(api.POST("/ask", { body: { question: q } })),
    enabled: q.length >= 3,
    // Each question uses LLM quota and is logged, so never ask again behind the person's back
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const asked = q.length >= 3;

  return (
    <div className="space-y-6">
      <QuestionComposer
        key={q}
        initial={q}
        busy={ask.isFetching}
        onAsk={(question) => {
          if (question === q) ask.refetch();
          else router.push(askUrl(question), { scroll: false });
        }}
      />

      {asked ? (
        <details className="group">
          <summary className="w-fit cursor-pointer rounded text-link underline-offset-4 hover:underline">
            Example questions
          </summary>
          <div className="mt-3">
            <ExampleQuestions />
          </div>
        </details>
      ) : (
        <section className="space-y-3" aria-labelledby="examples-heading">
          <h2 id="examples-heading" className="text-lg font-semibold">
            Try one of these
          </h2>
          <ExampleQuestions />
        </section>
      )}

      <div aria-live="polite">
        {ask.isFetching ? (
          <LoadingState>
            <AnswerSkeleton />
          </LoadingState>
        ) : ask.isError ? (
          <AskError error={ask.error} onRetry={() => ask.refetch()} />
        ) : (
          ask.data && <AnswerView key={ask.data.query_id ?? q} question={q} answer={ask.data} />
        )}
      </div>
    </div>
  );
}

function AnswerSkeleton() {
  return (
    <div className="space-y-6" aria-hidden="true">
      <div className="space-y-3">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-9 w-3/4" />
      </div>
      <Skeleton className="h-20 w-full rounded-xl" />
      <Skeleton className="h-44 w-full rounded-xl" />
    </div>
  );
}

function AskError({ error, onRetry }: { error: Error; onRetry: () => void }) {
  // 422 = the engine understood the request but can't answer it; its message says what to try
  if (error instanceof ApiError && error.code === "unanswerable") {
    return (
      <div role="alert" className="panel flex gap-3 p-5">
        <MessageCircleQuestion className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        <div className="space-y-2">
          <p className="font-medium">ScholarQL can&apos;t answer that one yet</p>
          <p>{error.message}</p>
          <p className="text-muted-foreground">
            Try naming a venue, author, year or topic, put exact paper titles in quotation marks, or
            start from one of the example questions.
          </p>
        </div>
      </div>
    );
  }
  return <ErrorState error={error} onRetry={onRetry} />;
}

function AnswerView({ question, answer }: { question: string; answer: Answer }) {
  const route = answer.route as Route;
  const rows = answer.rows.length;
  return (
    <section className="space-y-8" aria-label="Answer">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground">
          <RouteBadge route={route} />
          <span>
            {rows} {rows === 1 ? "row" : "rows"} in {ms(answer.latency_ms)}
            {answer.attempts > 1 && `, after ${answer.attempts} attempts`}
          </span>
        </div>
        <ResultSummary answer={answer} />
        <p className="max-w-3xl text-muted-foreground">{answer.explanation}</p>
      </div>

      <EvidencePath question={question} answer={answer} />

      {answer.sql && (
        <div className="space-y-2">
          <SqlBlock
            sql={answer.sql}
            label={route === "hybrid" ? "SQL that chose which papers to compare" : "Generated SQL"}
          />
          {route === "hybrid" && (
            <p className="text-sm text-muted-foreground">
              Both methods were used: this SQL applied the exact filters, then the matching papers
              were ranked by meaning.
            </p>
          )}
        </div>
      )}

      <ResultsTable
        columns={answer.columns}
        rows={answer.rows}
        title={route === "sql" ? "Results" : "Papers, closest in meaning first"}
      />
      {answer.query_id && <Feedback queryId={answer.query_id} />}
    </section>
  );
}

/** POST /feedback for one logged answer; voting again replaces the earlier vote. */
function Feedback({ queryId }: { queryId: string }) {
  const [vote, setVote] = useState<boolean | null>(null);
  const send = useMutation({
    mutationFn: (correct: boolean) =>
      unwrap(api.POST("/feedback", { body: { query_id: queryId, correct } })),
    onSuccess: (_, correct) => setVote(correct),
  });
  return (
    <div className="flex flex-wrap items-center gap-3 border-t pt-5">
      <span>Was this answer right?</span>
      <Button
        variant="outline"
        aria-pressed={vote === true}
        className="aria-pressed:border-foreground"
        onClick={() => send.mutate(true)}
        disabled={send.isPending}
      >
        <ThumbsUp data-icon="inline-start" />
        Yes
      </Button>
      <Button
        variant="outline"
        aria-pressed={vote === false}
        className="aria-pressed:border-foreground"
        onClick={() => send.mutate(false)}
        disabled={send.isPending}
      >
        <ThumbsDown data-icon="inline-start" />
        No
      </Button>
      {vote !== null && !send.isPending && (
        <span role="status" className="text-muted-foreground">
          Thanks, saved as {vote ? "correct" : "incorrect"}.
        </span>
      )}
      {send.isError && <span className="text-destructive">{send.error.message}</span>}
    </div>
  );
}
