"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";

import { NativeSelect } from "@/components/native-select";
import { ErrorState, LoadingState } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, type Schemas, unwrap } from "@/lib/api";

import { AuthorPicker } from "./author-picker";
import { ReviewerResults } from "./reviewer-results";

const MIN_CHARS = 20;
const MAX_CHARS = 5000;
const EXAMPLE_ABSTRACT =
  "We study self-supervised contrastive learning of visual representations. Augmented views " +
  "of the same image are pulled together in embedding space while other images are pushed " +
  "apart, and a projection head with large batches improves linear evaluation on ImageNet.";

export function ReviewerFinder() {
  const abstractId = useId();
  const [abstract, setAbstract] = useState("");
  const [authors, setAuthors] = useState<Schemas["AuthorOption"][]>([]);
  const [k, setK] = useState(10);

  const find = useMutation({
    mutationFn: (body: Schemas["ReviewerRequest"]) =>
      unwrap(api.POST("/reviewers", { body })),
  });
  const tooShort = abstract.trim().length < MIN_CHARS;

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <form
        className="panel space-y-6 p-5 lg:sticky lg:top-6"
        onSubmit={(e) => {
          e.preventDefault();
          find.mutate({ abstract, author_ids: authors.map((a) => a.author_id), k });
        }}
      >
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={abstractId} className="font-medium">
              Abstract
            </label>
            <button
              type="button"
              className="text-link underline-offset-4 hover:underline"
              onClick={() => setAbstract(EXAMPLE_ABSTRACT)}
            >
              Use an example
            </button>
          </div>
          <Textarea
            id={abstractId}
            value={abstract}
            onChange={(e) => setAbstract(e.target.value)}
            rows={9}
            maxLength={MAX_CHARS}
            aria-describedby={`${abstractId}-count`}
            placeholder="Paste the submission's abstract"
            className="max-h-96"
          />
          <p id={`${abstractId}-count`} className="text-sm text-muted-foreground tabular-nums">
            {abstract.length.toLocaleString("en-US")} / {MAX_CHARS.toLocaleString("en-US")}
            {abstract.length > 0 && tooShort && ` (at least ${MIN_CHARS})`}
          </p>
        </div>

        <AuthorPicker selected={authors} onChange={setAuthors} />

        <div className="flex flex-wrap items-center justify-between gap-4">
          <label className="flex items-center gap-2">
            Suggest
            <NativeSelect value={k} onChange={(e) => setK(Number(e.target.value))}>
              {[5, 10, 20].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </NativeSelect>
            reviewers
          </label>
          <Button type="submit" disabled={tooShort || find.isPending}>
            {find.isPending ? "Finding…" : "Find reviewers"}
          </Button>
        </div>
      </form>

      <section aria-live="polite" aria-label="Suggested reviewers">
        {find.isPending ? (
          <LoadingState rows={4} />
        ) : find.isError ? (
          <ErrorState
            error={find.error}
            onRetry={find.variables && (() => find.mutate(find.variables))}
          />
        ) : find.data ? (
          <ReviewerResults data={find.data} checked={(find.variables?.author_ids?.length ?? 0) > 0} />
        ) : (
          <HowItWorks />
        )}
      </section>
    </div>
  );
}

const STEPS = [
  ["Paste an abstract", "It is compared with the published work of every author in the collection."],
  [
    "Name the submitting authors, if you know them",
    "They, their past co-authors and everyone at their institutions are then left out.",
  ],
  ["Get suggestions with reasons", "Each reviewer comes with the papers that make them a match."],
];

function HowItWorks() {
  return (
    <div className="space-y-6 lg:pt-5">
      <h2 className="text-xl font-semibold">How it works</h2>
      <ol className="space-y-6">
        {STEPS.map(([title, text], i) => (
          <li key={title} className="flex gap-4">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-input font-medium">
              {i + 1}
            </span>
            <div className="pt-1">
              <p className="font-medium">{title}</p>
              <p className="max-w-prose text-muted-foreground">{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
