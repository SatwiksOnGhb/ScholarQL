"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

const KEYWORDS =
  "select|from|where|join|left|right|inner|outer|full|on|using|group|by|order|having|limit|offset|as|and|or|not|in|is|null|like|ilike|between|exists|union|all|except|intersect|with|recursive|distinct|case|when|then|else|end|asc|desc|nulls|last|first|any|over|partition|true|false";
// Order matters: a keyword inside a string is part of the string
const TOKEN = new RegExp(
  `('(?:[^']|'')*')|(--[^\\n]*)|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(${KEYWORDS})\\b`,
  "gi",
);

function highlight(sql: string) {
  const parts = [];
  let end = 0;
  for (const m of sql.matchAll(TOKEN)) {
    if (m.index > end) parts.push(sql.slice(end, m.index));
    const [text, string, comment, number] = m;
    const color = string
      ? "var(--code-string)"
      : comment
        ? "var(--muted-foreground)"
        : number
          ? "var(--code-number)"
          : "var(--code-keyword)";
    parts.push(
      <span key={m.index} style={{ color }}>
        {text}
      </span>,
    );
    end = m.index + text.length;
  }
  parts.push(sql.slice(end));
  return parts;
}

export function SqlBlock({ sql, label = "Generated SQL" }: { sql: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="panel overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b py-1.5 pr-1.5 pl-4">
        <span className="text-sm font-medium">{label}</span>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Copy SQL"
          onClick={() =>
            navigator.clipboard.writeText(sql).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre
        aria-label={label}
        tabIndex={0}
        className="max-h-72 overflow-auto p-4 font-mono text-sm leading-relaxed"
      >
        {highlight(sql)}
      </pre>
    </div>
  );
}
