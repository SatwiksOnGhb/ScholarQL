"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { QueryResult } from "@/components/query-state";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api, type Schemas } from "@/lib/api";
import { authHeader, unwrapAdmin } from "@/lib/use-admin";
import { checkOrcid, checkTitle, checkYear, FIRST_YEAR, lastYear } from "@/lib/validate";

import { Byline, type Entry, existingEntry, nameClash } from "./byline";
import {
  CheckedInput,
  Field,
  FieldGroup,
  findOptions,
  findPapers,
  type Option,
  OptionPicker,
  refreshAll,
  SaveBar,
} from "./shared";

type Done = { onDone: (change: Schemas["PaperChange"]) => void };

export function EditPaper({ id, onDone, onCancel }: Done & { id: string; onCancel: () => void }) {
  // Not cached: the form must start from what is stored now
  const paper = useQuery({
    queryKey: ["manage", "edit", id],
    queryFn: () =>
      unwrapAdmin(
        api.GET("/manage/papers/{paper_id}", {
          params: { path: { paper_id: id } },
          headers: authHeader(),
        }),
      ),
    staleTime: Infinity,
    gcTime: 0,
  });
  return (
    <QueryResult query={paper}>
      {(p) => <EditForm paper={p} onDone={onDone} onCancel={onCancel} />}
    </QueryResult>
  );
}

const ids = (list: { id: string }[]) => list.map((x) => x.id);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const toBody = (entries: Entry[]): Schemas["BylineAuthor"][] =>
  entries.map((a) => ({
    author_id: a.existing?.author_id ?? null,
    name: a.existing ? null : a.name,
    orcid: a.existing ? null : a.orcid.trim() || null,
    institution_ids: ids(a.institutions),
    confirm_new: a.confirmNew,
  }));

function EditForm({
  paper,
  onDone,
  onCancel,
}: Done & { paper: Schemas["EditablePaper"]; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(paper.title);
  const [year, setYear] = useState(String(paper.year ?? ""));
  const [abstract, setAbstract] = useState(paper.abstract ?? "");
  const [venue, setVenue] = useState<Option[]>(paper.venue ? [paper.venue] : []);
  const [initialAuthors] = useState(() => paper.authors.map(existingEntry));
  const [authors, setAuthors] = useState(initialAuthors);
  const [topics, setTopics] = useState<Option[]>(paper.topics);
  const [cites, setCites] = useState<Option[]>(paper.cites);
  const save = useMutation({
    mutationFn: () => {
      // Send only what changed: the abstract could be missing here just because MongoDB is down
      const body: Schemas["PaperUpdate"] = { title };
      if (year !== String(paper.year ?? "")) body.year = Number(year);
      if (abstract !== (paper.abstract ?? "")) body.abstract = abstract;
      if (venue[0]?.id !== paper.venue?.id) body.venue_id = venue[0]?.id ?? null;
      if (!same(toBody(authors), toBody(initialAuthors))) body.authors = toBody(authors);
      if (!same(ids(topics), ids(paper.topics))) body.topic_ids = ids(topics);
      if (!same(ids(cites), ids(paper.cites))) body.cites = ids(cites);
      return unwrapAdmin(
        api.PATCH("/manage/papers/{paper_id}", {
          params: { path: { paper_id: paper.paper_id } },
          headers: authHeader(),
          body,
        }),
      );
    },
    onSuccess: async (change) => {
      onDone(change);
      await refreshAll(queryClient);
    },
  });

  const clash = nameClash(save.error);
  // A paper from the source data can have no year: only complain once it is changed
  const wrong =
    checkTitle(title) ??
    (year !== String(paper.year ?? "") ? checkYear(year) : null) ??
    authors.map((a) => (a.existing ? null : checkOrcid(a.orcid))).find(Boolean) ??
    null;
  const findOtherPapers = async (q: string) =>
    (await findPapers(q)).filter((p) => p.id !== paper.paper_id);

  // Old and new side by side, so a slip is seen before it is saved
  const changes: { field: string; before: string; after: string }[] = [];
  const compare = (field: string, before: string, after: string) => {
    if (before !== after) changes.push({ field, before: before || "none", after: after || "none" });
  };
  compare("Title", paper.title, title.trim());
  compare("Year", String(paper.year ?? ""), year);
  compare("Venue", paper.venue?.name ?? "", venue[0]?.name ?? "");
  if (!same(toBody(authors), toBody(initialAuthors))) {
    const before = names(initialAuthors);
    const after = names(authors);
    if (before !== after) compare("Authors", before, after);
    else changes.push({ field: "Authors", before: "", after: "details or institutions changed" });
  }
  compareLists(changes, "Topics", paper.topics, topics);
  compareLists(changes, "Citations", paper.cites, cites);
  if (abstract !== (paper.abstract ?? "")) {
    const length = (text: string) => `${text.length.toLocaleString("en-US")} characters`;
    changes.push({ field: "Abstract", before: length(paper.abstract ?? ""), after: length(abstract) });
  }

  return (
    <form
      className="panel p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <FieldGroup title="Paper details">
        <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
          <CheckedInput
            label="Title"
            check={checkTitle}
            value={title}
            maxLength={500}
            onChange={setTitle}
          />
          <CheckedInput
            label="Year"
            check={checkYear}
            type="number"
            min={FIRST_YEAR}
            max={lastYear()}
            value={year}
            onChange={setYear}
          />
        </div>
        <OptionPicker
          single
          label="Venue"
          name="venue"
          find={findOptions("venue")}
          value={venue}
          onChange={setVenue}
        />
      </FieldGroup>
      <FieldGroup title="Authors" description="Open a name to change where they worked.">
        <Byline
          multiInstitution
          authors={authors}
          onChange={setAuthors}
          error={save.error}
          onAnswered={save.reset}
        />
      </FieldGroup>
      <FieldGroup title="Topics and citations">
        <OptionPicker
          label="Topics"
          name="topic"
          placeholder="e.g. cs.LG or reinforcement"
          find={findOptions("topic")}
          value={topics}
          onChange={setTopics}
        />
        <OptionPicker
          label="Papers it cites"
          name="cites"
          placeholder="Words in the title"
          find={findOtherPapers}
          value={cites}
          onChange={setCites}
        />
      </FieldGroup>
      <FieldGroup title="Abstract">
        <Field label="Text of the abstract">
          {(id) => (
            <Textarea
              id={id}
              rows={6}
              maxLength={5000}
              value={abstract}
              onChange={(e) => setAbstract(e.target.value)}
            />
          )}
        </Field>
      </FieldGroup>
      {changes.length > 0 && (
        <section className="border-t py-6" aria-labelledby="changes-heading">
          <h2 id="changes-heading" className="mb-3 text-lg font-semibold">
            What will change
          </h2>
          <dl className="space-y-2">
            {changes.map((c) => (
              <div key={c.field} className="gap-4 sm:grid sm:grid-cols-[8rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{c.field}</dt>
                <dd className="break-words">
                  {c.before && (
                    <>
                      <span className="text-muted-foreground line-through">{c.before}</span> →{" "}
                    </>
                  )}
                  <span className="font-medium">{c.after}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <SaveBar>
        <Button
          type="submit"
          disabled={
            !changes.length ||
            Boolean(wrong) ||
            !authors.length ||
            save.isPending ||
            Boolean(clash)
          }
        >
          {save.isPending ? "Saving…" : "Save changes"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {save.isError && !clash ? (
          <p role="alert" className="text-destructive">
            {save.error.message}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {clash
              ? `Choose which ${clash.name} this is first.`
              : changes.length === 0
                ? "Nothing changed yet."
                : (wrong ??
                  `${changes.length} ${changes.length === 1 ? "change" : "changes"}, not saved yet.`)}
          </p>
        )}
      </SaveBar>
    </form>
  );
}

const names = (entries: Entry[]) => entries.map((a) => a.name).join(", ");

/** For long lists, say what was added and removed rather than repeating the whole list. */
function compareLists(
  changes: { field: string; before: string; after: string }[],
  field: string,
  before: Option[],
  after: Option[],
) {
  const added = after.filter((a) => !before.some((b) => b.id === a.id));
  const gone = before.filter((b) => !after.some((a) => a.id === b.id));
  const parts = [
    added.length && `added ${added.map((o) => o.name).join(", ")}`,
    gone.length && `removed ${gone.map((o) => o.name).join(", ")}`,
  ].filter(Boolean);
  if (parts.length) changes.push({ field, before: "", after: parts.join("; ") });
}
