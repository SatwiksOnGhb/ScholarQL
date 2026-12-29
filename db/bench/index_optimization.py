"""Before/after timings for the index changes in 20261229000100_paper_management.sql.

"Before" is measured inside a transaction that drops the new indexes (and puts the two
duplicate ones back), then rolls back, so the database ends exactly as it started. The table
is locked while that runs, so use a local database, not the live one.

    uv run --project pipeline python db/bench/index_optimization.py
    uv run --project pipeline python db/bench/index_optimization.py --dsn postgresql://... --out results.json
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import time
from pathlib import Path

import psycopg
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[2] / ".env")

NEW = [
    "paper_topic_topic_idx",
    "author_affiliation_institution_idx",
    "topic_parent_idx",
    "paper_title_lower_idx",
    "author_name_lower_idx",
    "institution_name_lower_idx",
    "venue_name_lower_idx",
    "topic_name_lower_idx",
    "author_name_key_idx",
    "author_orcid_idx",
]
DUPLICATES = {
    "citation_citing_idx": "citation(citing_id, cited_id)",
    "authorship_paper_order_idx": "authorship(paper_id, author_order)",
}

# (label, SQL). The first five are the statements the Ask page generates for these questions.
QUERIES = [
    (
        "Find paper by its title",
        """SELECT paper_id, title, publication_year, arxiv_id FROM paper
           WHERE lower(title) = lower(%(title)s) ORDER BY paper_id""",
    ),
    (
        "Papers by an author's name",
        """SELECT p.paper_id, p.title, p.publication_year FROM paper p
           WHERE EXISTS (SELECT 1 FROM authorship au JOIN author a USING (author_id)
                         WHERE au.paper_id = p.paper_id AND lower(a.name) = lower(%(author)s))
           ORDER BY p.paper_id""",
    ),
    (
        "Co-authors of an author's name",
        """SELECT DISTINCT a.author_id, a.name FROM author a
           JOIN authorship co ON co.author_id = a.author_id
           JOIN authorship seed ON seed.paper_id = co.paper_id AND seed.author_id <> co.author_id
           JOIN author source ON source.author_id = seed.author_id
           WHERE lower(source.name) = lower(%(author)s) ORDER BY a.author_id""",
    ),
    (
        "Papers tagged with a topic",
        """SELECT p.paper_id, p.title, p.publication_year FROM paper p
           WHERE EXISTS (SELECT 1 FROM paper_topic pt JOIN topic t USING (topic_id)
                         WHERE pt.paper_id = p.paper_id AND lower(t.name) = lower(%(topic)s))
           ORDER BY p.paper_id""",
    ),
    (
        "Authors at an institution",
        """SELECT DISTINCT a.author_id, a.name FROM author a
           JOIN author_affiliation aa USING (author_id) JOIN institution i USING (institution_id)
           JOIN paper p USING (paper_id) WHERE lower(i.name) = lower(%(institution)s)
           ORDER BY a.author_id""",
    ),
    (
        "Authors sharing a name (accents ignored)",
        "SELECT author_id FROM author WHERE author_name_key(name) = author_name_key(%(author)s)",
    ),
    ("Author by ORCID", "SELECT author_id FROM author WHERE orcid = %(orcid)s"),
]


def example_values(conn: psycopg.Connection) -> dict[str, str]:
    """Typical values from whatever data is loaded: a mid-sized topic and institution, and the
    most shared author name (the worst case)."""
    one = lambda sql: conn.execute(sql).fetchone()[0]  # noqa: E731
    return {
        "title": one("SELECT title FROM paper ORDER BY cited_by_count DESC, paper_id LIMIT 1"),
        "author": one("SELECT name FROM author GROUP BY name ORDER BY count(*) DESC, name LIMIT 1"),
        "topic": one(
            "SELECT t.name FROM topic t JOIN paper_topic USING (topic_id) GROUP BY t.topic_id "
            "ORDER BY abs(count(*) - 500), t.topic_id LIMIT 1"
        ),
        "institution": one(
            "SELECT i.name FROM institution i JOIN author_affiliation USING (institution_id) "
            "GROUP BY i.institution_id ORDER BY abs(count(*) - 300), i.institution_id LIMIT 1"
        ),
        "orcid": conn.execute("SELECT max(orcid) FROM author").fetchone()[0]
        or "0000-0002-1825-0097",
    }


def measure(conn: psycopg.Connection, sql: str, values: dict[str, str], runs: int) -> dict:
    conn.execute(sql, values).fetchall()  # warm the cache
    times = []
    for _ in range(runs):
        start = time.perf_counter()
        rows = conn.execute(sql, values).fetchall()
        times.append((time.perf_counter() - start) * 1000)
    plan = conn.execute("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql, values).fetchone()[0][0]
    return {
        "median_ms": round(statistics.median(times), 3),
        "pages_read": plan["Plan"]["Shared Hit Blocks"] + plan["Plan"]["Shared Read Blocks"],
        "rows": len(rows),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dsn", default=os.environ.get("DATABASE_URL") or default_dsn())
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--out", type=Path, help="also save the results as JSON")
    args = parser.parse_args()

    with psycopg.connect(args.dsn) as conn:
        # Planner settings that keep repeated runs comparable
        conn.execute("SET jit = off")
        conn.execute("SET max_parallel_workers_per_gather = 0")
        values = example_values(conn)
        after = {label: measure(conn, sql, values, args.runs) for label, sql in QUERIES}
        conn.commit()

        for name in NEW:
            conn.execute(f"DROP INDEX {name}")
        for name, definition in DUPLICATES.items():
            conn.execute(f"CREATE INDEX {name} ON {definition}")
        saved = {
            name: conn.execute("SELECT pg_relation_size(%s::regclass)", (name,)).fetchone()[0]
            for name in DUPLICATES
        }
        before = {label: measure(conn, sql, values, args.runs) for label, sql in QUERIES}
        conn.rollback()  # everything since the commit above is undone

    print("Example values:", json.dumps(values, ensure_ascii=False))
    print(f"\n{'Query':42}{'before ms':>10}{'after ms':>10}{'speed-up':>10}{'pages':>16}")
    for label, _ in QUERIES:
        b, a = before[label], after[label]
        assert b["rows"] == a["rows"], label  # an index must never change the answer
        print(
            f"{label:42}{b['median_ms']:10.2f}{a['median_ms']:10.2f}"
            f"{b['median_ms'] / a['median_ms']:9.1f}x{b['pages_read']:8} → {a['pages_read']}"
        )
    print("\nDuplicate indexes removed:")
    for name, size in saved.items():
        print(f"  {name}: {size / 1024 / 1024:.1f} MB")
    if args.out:
        result = {"values": values, "before": before, "after": after, "removed_bytes": saved}
        args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")


def default_dsn() -> str:
    e = os.environ
    return (
        f"postgresql://{e.get('POSTGRES_USER', 'scholarql')}:"
        f"{e.get('POSTGRES_PASSWORD', 'scholarql')}@localhost:{e.get('POSTGRES_PORT', '5432')}/"
        f"{e.get('POSTGRES_DB', 'scholarql')}"
    )


if __name__ == "__main__":
    main()
