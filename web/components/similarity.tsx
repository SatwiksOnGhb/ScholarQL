/** Scores run from 0.5 (unrelated) to 1 (same meaning), so the bar covers that range. */
export function Similarity({ score, label = "Similarity" }: { score: number; label?: string }) {
  const fill = Math.min(Math.max((score - 0.5) * 2, 0), 1);
  return (
    <span
      className="inline-flex shrink-0 items-center gap-2 text-sm"
      title="How close in meaning: 0.50 is unrelated, 1.00 is the same"
    >
      <span className="text-muted-foreground">{label}</span>
      <span aria-hidden="true" className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full bg-route-semantic"
          style={{ width: `${fill * 100}%` }}
        />
      </span>
      <span className="font-medium tabular-nums">{score.toFixed(2)}</span>
    </span>
  );
}
