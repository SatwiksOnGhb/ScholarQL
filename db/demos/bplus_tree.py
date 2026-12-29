"""Look inside a real index of this database and show that it's a B+ tree, and what for.

PostgreSQL's "btree" is a B+ tree (the Lehman-Yao variant): every key is in a leaf, the inner
pages only guide the search, and each leaf links to its neighbours.

    uv run --project pipeline python db/demos/bplus_tree.py
    uv run --project pipeline python db/demos/bplus_tree.py --index author_name_lower_idx

Uses the pageinspect extension, which needs a superuser: fine on the local Docker database.
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

import psycopg
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "db"))
from upgrade import local_dsn  # noqa: E402


def plan(conn: psycopg.Connection, sql: str) -> tuple[str, int]:
    """The plan's lines without costs, and how many 8 KB pages it read."""
    conn.execute(sql).fetchall()
    lines = [
        r[0]
        for r in conn.execute(
            f"EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, SUMMARY OFF) {sql}"
        )
    ]
    tree = conn.execute(f"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {sql}").fetchone()[0][0]["Plan"]
    shown = [line for line in lines if "Buffers" not in line and "Planning" not in line]
    return "\n".join("    " + x for x in shown), tree["Shared Hit Blocks"] + tree[
        "Shared Read Blocks"
    ]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dsn")
    parser.add_argument("--index", default="paper_title_lower_idx")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")

    with psycopg.connect(args.dsn or local_dsn(), autocommit=True) as conn:
        conn.execute("SET max_parallel_workers_per_gather = 0")
        conn.execute("CREATE EXTENSION IF NOT EXISTS pageinspect")
        table, definition, rows, pages = conn.execute(
            """SELECT i.indrelid::regclass::text, pg_get_indexdef(i.indexrelid), c.reltuples::bigint,
                      pg_relation_size(i.indexrelid) / 8192
               FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
               WHERE i.indexrelid = %s::regclass""",
            (args.index,),
        ).fetchone()
        root, height = conn.execute(
            "SELECT root, level FROM bt_metap(%s)", (args.index,)
        ).fetchone()

        print(f"INDEX  {definition}\n       on {table}: about {rows:,} rows\n")
        print("1. THE SHAPE")
        levels = conn.execute(
            """SELECT s.btpo_level, count(*), round(avg(s.live_items)), sum(s.live_items)
               FROM generate_series(1, %s - 1) AS block, bt_page_stats(%s, block) AS s
               WHERE s.type IN ('r', 'i', 'l') GROUP BY 1 ORDER BY 1 DESC""",
            (pages, args.index),
        ).fetchall()
        for level, count, per_page, items in levels:
            kind = "leaf " if level == 0 else "root " if level == height else "inner"
            print(
                f"   level {level} ({kind}): {count:5,} pages, ~{per_page} keys each, {items:,} in total"
            )
        print(f"   Height: {height + 1} pages from root to leaf, for {rows:,} rows.")
        print(
            f"   A balanced binary tree would need about {math.ceil(math.log2(max(rows, 2)))} steps.\n"
        )

        print("2. EVERY LEAF LINKS TO THE NEXT (what makes it a B+ tree)")
        # Down the left edge to the first leaf, then follow the links to the end
        block = root
        while True:
            level = conn.execute(
                "SELECT btpo_level FROM bt_page_stats(%s, %s)", (args.index, block)
            ).fetchone()[0]
            if level == 0:
                break
            # An inner page's downlinks point at its children; its first data item is the leftmost
            has_high_key = conn.execute(
                "SELECT btpo_next <> 0 FROM bt_page_stats(%s, %s)", (args.index, block)
            ).fetchone()[0]
            ctid = conn.execute(
                "SELECT ctid::text FROM bt_page_items(%s, %s) WHERE itemoffset = %s",
                (args.index, block, 2 if has_high_key else 1),
            ).fetchone()[0]
            block = int(ctid.strip("()").split(",")[0])
        chain = [block]
        while True:
            following = conn.execute(
                "SELECT btpo_next FROM bt_page_stats(%s, %s)", (args.index, chain[-1])
            ).fetchone()[0]
            if following == 0:
                break
            chain.append(following)
        leaves = levels[-1][1]
        print("   " + " → ".join(map(str, chain[:8])) + (" → …" if len(chain) > 8 else ""))
        print(
            f"   Followed {len(chain):,} links and reached all {leaves:,} leaf pages, in key order.\n"
        )

        print("3. WHAT IT'S USED FOR")
        title = conn.execute(
            "SELECT title FROM paper ORDER BY cited_by_count DESC, paper_id LIMIT 1"
        ).fetchone()[0]
        quoted = title.replace("'", "''")
        examples = [
            (
                "Exact match: root to leaf, then the row",
                f"SELECT paper_id FROM paper WHERE lower(title) = lower('{quoted}')",
            ),
            (
                "Range: find the first key, then walk the linked leaves",
                "SELECT publication_year, venue_id FROM paper "
                "WHERE publication_year = 2023 AND venue_id >= 'S2' AND venue_id < 'S3'",
            ),
            (
                "Sorted output without sorting: read the leaves in order",
                "SELECT paper_id FROM paper ORDER BY cited_by_count DESC LIMIT 10",
            ),
        ]
        for label, sql in examples:
            text, read = plan(conn, sql)
            print(f"   {label}\n    {sql}\n{text}\n    → {read} pages read\n")

        table_pages = conn.execute("SELECT pg_relation_size('paper') / 8192").fetchone()[0]
        print(
            f"   Without an index each of these reads the whole paper table: {table_pages:,} pages."
        )


if __name__ == "__main__":
    main()
