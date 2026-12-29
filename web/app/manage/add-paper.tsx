"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import { authHeader, unwrapAdmin } from "@/lib/use-admin";
import {
  bareDoi,
  checkArxivId,
  checkDoi,
  checkOrcid,
  checkTitle,
  checkYear,
  FIRST_YEAR,
  lastYear,
} from "@/lib/validate";

import { Byline, type Entry, nameClash } from "./byline";
import {
  CheckedInput,
  Field,
  FieldGroup,
  findOptions,
  findPapers,
  type Option,
  OptionPicker,
  refreshAll,
  SavedNotice,
  SaveBar,
} from "./shared";

const EMPTY = {
  title: "",
  year: String(new Date().getFullYear()),
  abstract: "",
  arxivId: "",
  doi: "",
  authors: [] as Entry[],
  venue: [] as Option[],
  topics: [] as Option[],
  cites: [] as Option[],
};

export function AddPaper() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(EMPTY);
  const set = (change: Partial<typeof EMPTY>) => setForm((f) => ({ ...f, ...change }));

  const add = useMutation({
    mutationFn: ({ form: f, confirm }: { form: typeof EMPTY; confirm: boolean }) =>
      unwrapAdmin(
        api.POST("/manage/papers", {
          headers: authHeader(),
          body: {
            title: f.title,
            confirm_duplicate: confirm,
            year: Number(f.year),
            abstract: f.abstract.trim() || null,
            arxiv_id: f.arxivId.trim() || null,
            doi: bareDoi(f.doi) || null,
            venue_id: f.venue[0]?.id ?? null,
            topic_ids: f.topics.map((t) => t.id),
            cites: f.cites.map((c) => c.id),
            authors: f.authors.map((a) => ({
              author_id: a.existing?.author_id ?? null,
              name: a.existing ? null : a.name,
              orcid: a.existing ? null : a.orcid.trim() || null,
              institution_id: a.institutions[0]?.id ?? null,
              confirm_new: a.confirmNew,
            })),
          },
        }),
      ),
    onSuccess: () => {
      setForm(EMPTY);
      return refreshAll(queryClient);
    },
  });

  const clash = nameClash(add.error);
  const twin = paperTwin(add.error);
  const missing = checkTitle(form.title) || !form.authors.length;
  const wrong =
    checkYear(form.year) ??
    checkArxivId(form.arxivId) ??
    checkDoi(form.doi) ??
    form.authors.map((a) => (a.existing ? null : checkOrcid(a.orcid))).find(Boolean);
  const ready = !missing && !wrong;

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ form, confirm: false });
      }}
    >
      {add.data && (
        <SavedNotice change={add.data}>
          Added{" "}
          <Link
            href={`/papers/${add.data.paper_id}`}
            className="font-medium underline underline-offset-4"
          >
            {add.data.title}
          </Link>
          .
        </SavedNotice>
      )}

      <div className="panel p-5">
        <FieldGroup title="Paper details" description="A title and year are required.">
          <CheckedInput
            label="Title"
            check={checkTitle}
            value={form.title}
            maxLength={500}
            onChange={(title) => set({ title })}
          />
          <div className="grid gap-5 sm:grid-cols-3">
            <CheckedInput
              label="Year"
              check={checkYear}
              type="number"
              min={FIRST_YEAR}
              max={lastYear()}
              value={form.year}
              onChange={(year) => set({ year })}
            />
            <CheckedInput
              label="arXiv ID"
              hint="(optional)"
              check={checkArxivId}
              value={form.arxivId}
              placeholder="2305.14314"
              onChange={(arxivId) => set({ arxivId })}
            />
            <CheckedInput
              label="DOI"
              hint="(optional)"
              check={checkDoi}
              value={form.doi}
              placeholder="10.1000/xyz123"
              onChange={(doi) => set({ doi })}
            />
          </div>
          <OptionPicker
            single
            label="Venue"
            hint="(optional)"
            placeholder="e.g. Neural"
            name="venue"
            find={findOptions("venue")}
            value={form.venue}
            onChange={(venue) => set({ venue })}
          />
        </FieldGroup>
        <FieldGroup title="Authors" description="At least one, in the order printed on the paper.">
          <Byline
            authors={form.authors}
            onChange={(authors) => set({ authors })}
            error={add.error}
            onAnswered={add.reset}
          />
        </FieldGroup>
        <FieldGroup title="Topics and citations" description="These power trends and the citation graph.">
          <OptionPicker
            label="Topics"
            hint="(optional)"
            placeholder="e.g. cs.LG or reinforcement"
            name="topic"
            find={findOptions("topic")}
            value={form.topics}
            onChange={(topics) => set({ topics })}
          />
          <OptionPicker
            label="Papers it cites"
            hint="(optional)"
            placeholder="Words in the title"
            name="cites"
            find={findPapers}
            value={form.cites}
            onChange={(cites) => set({ cites })}
          />
        </FieldGroup>
        <FieldGroup title="Abstract" description="Without one, the paper can't be found by meaning.">
          <Field label="Text of the abstract" hint="(optional)">
            {(id) => (
              <Textarea
                id={id}
                rows={7}
                maxLength={5000}
                value={form.abstract}
                onChange={(e) => set({ abstract: e.target.value })}
              />
            )}
          </Field>
        </FieldGroup>
        {twin && (
          <section
            role="alert"
            aria-labelledby="twin-heading"
            className="mb-6 space-y-3 rounded-xl border border-warning-border bg-warning-soft p-4"
          >
            <h2 id="twin-heading" className="text-lg font-semibold">
              Is this paper already here?
            </h2>
            <p>
              {twin.hidden ? (
                <>
                  “{twin.title}” ({form.year}) is in the collection but hidden from the public. Ask
                  an admin to show it again.
                </>
              ) : (
                <>
                  The collection has{" "}
                  <Link
                    href={`/papers/${twin.paper_id}`}
                    target="_blank"
                    className="font-medium underline underline-offset-4"
                  >
                    {twin.title}
                  </Link>{" "}
                  with the same year. Add yours only if it is a different paper.
                </>
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={add.isPending}
                onClick={() => add.mutate({ form, confirm: true })}
              >
                It&apos;s different, add it
              </Button>
              <Button type="button" variant="ghost" onClick={add.reset}>
                Don&apos;t add it
              </Button>
            </div>
          </section>
        )}
        <SaveBar>
          <Button type="submit" disabled={!ready || add.isPending || Boolean(clash || twin)}>
            {add.isPending ? "Adding…" : "Add paper"}
          </Button>
          {add.isError && !clash && !twin ? (
            <p role="alert" className="text-destructive">
              {add.error.message}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {clash
                ? `Choose which ${clash.name} this is first.`
                : twin
                  ? "Answer the question above first."
                  : missing
                    ? "Needs a title, a year and an author."
                    : wrong}
            </p>
          )}
        </SaveBar>
      </div>
    </form>
  );
}

/** The paper that already has this title and year, if that is why the API said no. */
function paperTwin(error: unknown) {
  return error instanceof ApiError && error.code === "paper_exists"
    ? (error.details as { paper_id: string; title: string; hidden: boolean })
    : null;
}
