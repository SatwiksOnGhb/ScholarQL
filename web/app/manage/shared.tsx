"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleDashed, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { api, type Schemas, unwrap } from "@/lib/api";
import { authHeader, unwrapAdmin } from "@/lib/use-admin";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "@/lib/utils";
import type { Check } from "@/lib/validate";

export type Option = { id: string; name: string; note?: string };

/** After any change, everything shown from the databases may be out of date. */
export function refreshAll(queryClient: QueryClient) {
  return queryClient.invalidateQueries();
}

const papersNote = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "paper" : "papers"}`;

export const findOptions =
  (kind: "venue" | "institution" | "topic") =>
  async (q: string): Promise<Option[]> => {
    const data = await unwrapAdmin(
      api.GET("/manage/options", { params: { query: { kind, q } }, headers: authHeader() }),
    );
    return data.options.map((o) => ({ id: o.id, name: o.name, note: papersNote(o.paper_count) }));
  };

export async function findPapers(q: string): Promise<Option[]> {
  const data = await unwrap(api.GET("/papers", { params: { query: { q, limit: 8 } } }));
  return data.items.map((p) => ({
    id: p.paper_id,
    name: p.title,
    note: p.year ? String(p.year) : undefined,
  }));
}

export async function findAuthors(q: string): Promise<Schemas["AuthorMatch"][]> {
  return (await unwrap(api.GET("/authors", { params: { query: { q, limit: 8 } } }))).authors;
}

/** A labelled text box that suggests matches from the database as you type. */
export function SuggestBox<T>({
  label,
  hint,
  placeholder,
  name,
  find,
  render,
  onPick,
  exclude = [],
  idOf,
  extra,
}: {
  label: string;
  hint?: string;
  placeholder?: string;
  name: string;
  find: (q: string) => Promise<T[]>;
  render: (item: T) => ReactNode;
  onPick: (item: T) => void;
  exclude?: string[];
  idOf: (item: T) => string;
  /** One more row under the matches, given the typed text */
  extra?: (text: string, close: () => void) => ReactNode;
}) {
  const inputId = useId();
  const [text, setText] = useState("");
  const typed = text.trim();
  const q = useDebouncedValue(typed);
  const matches = useQuery({
    queryKey: ["manage", "suggest", name, q],
    queryFn: () => find(q),
    enabled: q.length >= 2,
  });
  const items = (matches.data ?? []).filter((m) => !exclude.includes(idOf(m)));

  return (
    <div className="space-y-2">
      <label htmlFor={inputId} className="block font-medium">
        {label} {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
      </label>
      <div className="relative">
        <Input
          id={inputId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault(); // don't submit the form while searching
            if (e.key === "Escape") setText("");
          }}
          placeholder={placeholder}
          autoComplete="off"
        />
        {typed.length >= 2 && (
          <div className="absolute z-10 mt-1 max-h-80 w-full overflow-y-auto rounded-lg border bg-popover shadow-md">
            {matches.isError ? (
              <p className="px-3 py-2 text-sm text-destructive">{matches.error.message}</p>
            ) : matches.isPending || q !== typed ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">Searching…</p>
            ) : items.length === 0 ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">No matches</p>
            ) : (
              <ul aria-label={`Matches for ${label}`}>
                {items.map((item) => (
                  <li key={idOf(item)}>
                    <button
                      type="button"
                      className="block w-full px-3 py-2.5 text-left hover:bg-muted"
                      onClick={() => {
                        onPick(item);
                        setText("");
                      }}
                    >
                      {render(item)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {extra?.(typed, () => setText(""))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Pick one or several existing records; the picked ones show as removable chips. */
export function OptionPicker({
  value,
  onChange,
  single = false,
  ...box
}: {
  label: string;
  hint?: string;
  placeholder?: string;
  name: string;
  find: (q: string) => Promise<Option[]>;
  value: Option[];
  onChange: (value: Option[]) => void;
  single?: boolean;
}) {
  return (
    <div className="space-y-2">
      <SuggestBox
        {...box}
        exclude={value.map((v) => v.id)}
        idOf={(o) => o.id}
        onPick={(o) => onChange(single ? [o] : [...value, o])}
        render={(o) => (
          <span className="flex items-baseline justify-between gap-3">
            <span>{o.name}</span>
            <span className="shrink-0 text-sm text-muted-foreground">{o.note}</span>
          </span>
        )}
      />
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={`Selected: ${box.label}`}>
          {value.map((o) => (
            <li key={o.id} className="max-w-full">
              <Badge variant="secondary" className="max-w-full h-8 gap-1 pr-1 text-sm">
                <span className="truncate">{o.name}</span>
                <button
                  type="button"
                  onClick={() => onChange(value.filter((v) => v.id !== o.id))}
                  className="rounded-sm p-0.5 hover:bg-muted-foreground/20"
                  aria-label={`Remove ${o.name}`}
                >
                  <X className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-medium">
        {label} {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
      </label>
      {children(id)}
    </div>
  );
}

/**
 * A text box that checks itself. Nothing is said while the person is still typing for the first
 * time; after they leave the box, the message stays until the value is right.
 */
export function CheckedInput({
  label,
  hint,
  check,
  value,
  onChange,
  ...input
}: {
  label: string;
  hint?: string;
  check: Check;
  value: string;
  onChange: (value: string) => void;
} & Omit<ComponentProps<typeof Input>, "id" | "value" | "onChange">) {
  const id = useId();
  const [left, setLeft] = useState(false);
  const problem = left ? check(value) : null;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-medium">
        {label} {hint && <span className="font-normal text-muted-foreground">{hint}</span>}
      </label>
      <Input
        {...input}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setLeft(true)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `${id}-problem` : undefined}
      />
      {problem && (
        <p id={`${id}-problem`} role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}

/** What a save did. PostgreSQL always has the change; search can lag if MongoDB was down. */
export function SavedNotice({
  change,
  children,
}: {
  change: { search_updated: boolean };
  children: ReactNode;
}) {
  const complete = change.search_updated;
  const Icon = complete ? CircleCheck : CircleDashed;
  return (
    <div
      role="status"
      className={cn(
        "flex gap-3 rounded-xl border p-4",
        complete ? "bg-card" : "border-warning-border bg-warning-soft",
      )}
    >
      <Icon
        className={cn("mt-0.5 size-5 shrink-0", complete ? "text-success" : "text-warning")}
        aria-hidden="true"
      />
      <div className="min-w-0">
        {!complete && <p className="font-semibold">Partly saved</p>}
        <div>{children}</div>
        <p className="text-muted-foreground">
          {complete
            ? "Search is up to date."
            : "The change itself is saved, but search didn't respond and may show the old version. Save it again later to update it."}
        </p>
      </div>
    </div>
  );
}

/** A group of related fields, with its name on the left on wide screens. */
export function FieldGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-4 border-t py-6 first:border-t-0 first:pt-1 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="min-w-0 space-y-5">{children}</div>
    </section>
  );
}

/** Keeps the save button on screen while a long form scrolls. */
export function SaveBar({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center gap-3 rounded-b-xl border-t bg-card px-5 py-4">
      {children}
    </div>
  );
}

export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
