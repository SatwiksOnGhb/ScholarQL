/** "avg_citations" -> "Average citations". The SQL above the table keeps the real names. */
const WORDS: Record<string, string> = {
  avg: "average",
  id: "ID",
  arxiv: "arXiv",
  doi: "DOI",
  orcid: "ORCID",
  pagerank: "PageRank",
  num: "number of",
  cnt: "count",
};
const NAMES: Record<string, string> = {
  cited_by_count: "Citations",
  citation_count: "Citations",
  publication_year: "Year",
  publication_date: "Date",
  pagerank_score: "PageRank",
  venue_name: "Venue",
  author_name: "Author",
  topic_name: "Topic",
  score: "Similarity",
};

export function columnLabel(column: string): string {
  const known = NAMES[column.toLowerCase()];
  if (known) return known;
  const text = column
    .split("_")
    .map((w) => WORDS[w.toLowerCase()] ?? w)
    .join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function formatValue(column: string, value: unknown): string {
  if (value === null || value === undefined) return "–";
  // Years and IDs are shown as they are (2023, not 2,023)
  if (typeof value === "number" && /year/i.test(column)) return String(value);
  if (typeof value === "number") return value.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Which columns hold names, numbers and IDs, judged from the rows themselves. */
export const isId = (column: string) => /(^|_)id$/i.test(column);
export const isNumeric = (rows: unknown[][], index: number) =>
  rows.some((r) => typeof r[index] === "number") &&
  rows.every((r) => r[index] === null || typeof r[index] === "number");
