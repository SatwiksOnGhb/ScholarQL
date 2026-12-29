"use client";

import { ArrowDown, ArrowUp, ChevronDown, X } from "lucide-react";
import { useState } from "react";

import { AuthorIdentity } from "@/components/author-identity";
import { Button } from "@/components/ui/button";
import { ApiError, type Schemas } from "@/lib/api";
import { cn } from "@/lib/utils";
import { checkOrcid } from "@/lib/validate";

import { CheckedInput, findAuthors, findOptions, type Option, OptionPicker, SuggestBox } from "./shared";

type Match = Schemas["AuthorMatch"];

/** One place in the byline: an author who is already in the database, or a new person. */
export type Entry = {
  key: number;
  existing?: Match;
  name: string;
  orcid: string;
  institutions: Option[];
  confirmNew: boolean;
};

let nextKey = 1;
const entry = (fields: Partial<Entry> & { name: string }): Entry => ({
  key: nextKey++,
  orcid: "",
  institutions: [],
  confirmNew: false,
  ...fields,
});

/** An author already on the paper being edited. */
export const existingEntry = (a: Schemas["EditableAuthor"]): Entry =>
  entry({ name: a.author.name, existing: a.author, institutions: a.institutions });

/** The API's answer when a new author has the same name (or ORCID) as existing ones. */
export function nameClash(error: unknown): { name: string; candidates: Match[] } | null {
  return error instanceof ApiError && error.code === "author_exists"
    ? (error.details as { name: string; candidates: Match[] })
    : null;
}

/** The authors of a paper in order, with the question "which one is this?" when a name is taken. */
export function Byline({
  authors,
  onChange,
  error,
  onAnswered,
  multiInstitution = false,
}: {
  authors: Entry[];
  onChange: (authors: Entry[]) => void;
  /** The last save's error; a name clash is asked about here */
  error: unknown;
  /** The clash was dealt with, so the error can be cleared */
  onAnswered: () => void;
  multiInstitution?: boolean;
}) {
  const update = (key: number, change: Partial<Entry>) =>
    onChange(authors.map((a) => (a.key === key ? { ...a, ...change } : a)));
  const swap = (i: number, j: number) => {
    const next = [...authors];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  const clash = nameClash(error);
  const clashKey = authors.find(
    (a) => !a.existing && !a.confirmNew && a.name.trim() === clash?.name.trim(),
  )?.key;
  const answer = (change: Partial<Entry>) => {
    if (clashKey !== undefined) update(clashKey, change);
    onAnswered();
  };

  return (
    <div className="space-y-3">
      <SuggestBox
        label="Authors"
        hint="(in byline order)"
        placeholder="Type a name or an ORCID to add one"
        name="authors"
        find={findAuthors}
        idOf={(a) => a.author_id}
        exclude={authors.flatMap((a) => a.existing?.author_id ?? [])}
        render={(a) => <AuthorIdentity author={a} />}
        onPick={(a) => onChange([...authors, entry({ name: a.name, existing: a })])}
        extra={(text, close) => (
          <button
            type="button"
            className="block w-full border-t px-3 py-2.5 text-left font-medium hover:bg-muted"
            onClick={() => {
              onChange([...authors, entry({ name: text })]);
              close();
            }}
          >
            Add “{text}” as a new author
          </button>
        )}
      />
      {authors.length > 0 && (
        <ol className="divide-y rounded-lg border" aria-label="Byline">
          {authors.map((a, i) => (
            <BylineRow
              key={a.key}
              author={a}
              place={i + 1}
              multiInstitution={multiInstitution}
              onUpdate={(change) => update(a.key, change)}
              onUp={i > 0 ? () => swap(i, i - 1) : undefined}
              onDown={i < authors.length - 1 ? () => swap(i, i + 1) : undefined}
              onRemove={() => {
                onChange(authors.filter((x) => x.key !== a.key));
                onAnswered();
              }}
            />
          ))}
        </ol>
      )}

      {clash && (
        <section
          role="alert"
          className="space-y-3 rounded-xl border border-warning-border bg-warning-soft p-4"
          aria-labelledby="clash-heading"
        >
          <h2 id="clash-heading" className="text-lg font-semibold">
            Which {clash.name} is this?
          </h2>
          <p>
            {clash.candidates.length === 1
              ? "An author with this name or ORCID is already in the database."
              : `${clash.candidates.length} authors with this name are already in the database.`}
          </p>
          <ul className="max-h-96 divide-y overflow-y-auto rounded-lg border bg-card">
            {clash.candidates.map((c) => (
              <li key={c.author_id} className="flex items-center justify-between gap-3 p-3">
                <AuthorIdentity author={c} />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => answer({ existing: c, name: c.name })}
                >
                  This one
                </Button>
              </li>
            ))}
          </ul>
          <Button type="button" variant="outline" onClick={() => answer({ confirmNew: true })}>
            None of these, it&apos;s a new person
          </Button>
        </section>
      )}
    </div>
  );
}

/** One author, folded to a line. Opening it shows where they worked and, if new, their ORCID. */
function BylineRow({
  author: a,
  place,
  multiInstitution,
  onUpdate,
  onUp,
  onDown,
  onRemove,
}: {
  author: Entry;
  place: number;
  multiInstitution: boolean;
  onUpdate: (change: Partial<Entry>) => void;
  onUp?: () => void;
  onDown?: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = [
    !a.existing && checkOrcid(a.orcid) && "Check the ORCID",
    !a.existing && (a.confirmNew ? "New author, a different person" : "New author"),
    a.institutions.map((x) => x.name).join(", ") || "No institution on this paper",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 basis-52 items-start gap-2 rounded text-left"
        >
          <ChevronDown
            className={cn("mt-1 size-4 shrink-0 transition-transform", !open && "-rotate-90")}
            aria-hidden="true"
          />
          <span className="text-muted-foreground tabular-nums">{place}.</span>
          <span className="min-w-0">
            <span className="font-medium">{a.name}</span>
            <span className="block truncate text-sm text-muted-foreground">{summary}</span>
          </span>
        </button>
        <span className="flex shrink-0 gap-1">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={!onUp}
            aria-label={`Move ${a.name} up`}
            onClick={onUp}
          >
            <ArrowUp />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={!onDown}
            aria-label={`Move ${a.name} down`}
            onClick={onDown}
          >
            <ArrowDown />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${a.name} from the byline`}
            onClick={onRemove}
          >
            <X />
          </Button>
        </span>
      </div>
      {open && (
        <div className="mt-3 space-y-4 border-t pt-4 sm:ml-6">
          {a.existing ? (
            <AuthorIdentity author={a.existing} />
          ) : (
            <CheckedInput
              label="ORCID"
              hint="(optional, settles who this is)"
              check={checkOrcid}
              value={a.orcid}
              placeholder="0000-0002-1825-0097"
              onChange={(orcid) => onUpdate({ orcid })}
            />
          )}
          <OptionPicker
            single={!multiInstitution}
            label={multiInstitution ? "Institutions" : "Institution"}
            hint="on this paper (optional)"
            name="institution"
            find={findOptions("institution")}
            value={a.institutions}
            onChange={(institutions) => onUpdate({ institutions })}
          />
        </div>
      )}
    </li>
  );
}
