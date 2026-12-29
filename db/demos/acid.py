"""Show the four ACID properties on this database, using the app's own functions.

    uv run --project pipeline python db/demos/acid.py            # A, C, I and D
    uv run --project pipeline python db/demos/acid.py --crash    # also kill the server and check

It adds a few papers called "ACID demo ..." and removes them again at the end. It only runs on
the local Docker database.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import threading
import time
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg import IsolationLevel
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "db"))
from upgrade import local_dsn  # noqa: E402

TABLES = ("paper", "author", "authorship", "citation")
passed = failed = 0


def title(text: str) -> None:
    print(f"\n{'=' * 78}\n{text}\n{'=' * 78}")


def check(ok: bool, text: str) -> None:
    global passed, failed
    passed, failed = passed + ok, failed + (not ok)
    print(f"   [{'PASS' if ok else 'FAIL'}] {text}")


def counts(conn: psycopg.Connection) -> dict[str, int]:
    return {t: conn.execute(f"SELECT count(*) FROM {t}").fetchone()[0] for t in TABLES}


def add(
    conn: psycopg.Connection, name: str, authors: int = 1, cites: list[str] | None = None
) -> str:
    people = [{"name": f"Acid Demo {i}", "confirm_new": True} for i in range(1, authors + 1)]
    return conn.execute(
        "SELECT add_paper(%s, 2024, %s, p_cites => %s)",
        (f"ACID demo {name}", Jsonb(people), cites or []),
    ).fetchone()[0]


def refused(conn: psycopg.Connection, label: str, sql: str, params: tuple = ()) -> None:
    try:
        conn.execute(sql, params)
        check(False, f"{label}: was accepted")
    except psycopg.Error as exc:
        rule = exc.diag.constraint_name or exc.diag.message_primary
        check(True, f"{label}: refused by {rule}")


def atomicity(db: psycopg.Connection) -> None:
    title("A - ATOMICITY: all of a transaction happens, or none of it")
    print("   Adding a paper writes to paper, author, authorship and citation. This one cites a")
    print("   paper that doesn't exist, so the last step fails after the first three worked.\n")
    before = counts(db)
    try:
        add(db, "half-finished", authors=2, cites=["W_does_not_exist"])
    except psycopg.errors.ForeignKeyViolation as exc:
        print(f"   Error: {exc.diag.message_primary}")
    after = counts(db)
    print(f"   Rows before: {before}\n   Rows after:  {after}")
    check(before == after, "nothing was left behind: the paper and its two authors are gone too")


def consistency(db: psycopg.Connection, paper: str) -> None:
    title("C - CONSISTENCY: a transaction can't leave the data breaking its rules")
    refused(
        db,
        "A year of 3000",
        "UPDATE paper SET publication_year = 3000 WHERE paper_id = %s",
        (paper,),
    )
    refused(db, "A paper citing itself", "INSERT INTO citation VALUES (%s, %s)", (paper, paper))
    refused(db, "An empty title", "UPDATE paper SET title = ' ' WHERE paper_id = %s", (paper,))
    refused(
        db,
        "An unknown venue",
        "UPDATE paper SET venue_id = 'no-such-venue' WHERE paper_id = %s",
        (paper,),
    )
    other = add(db, "cites the first", cites=[paper])
    stored, real = db.execute(
        "SELECT cited_by_count, (SELECT count(*) FROM citation WHERE cited_id = paper_id) "
        "FROM paper WHERE paper_id = %s",
        (paper,),
    ).fetchone()
    check(
        stored == real == 1,
        f"the trigger kept the citation count right: {stored} stored, {real} real",
    )
    db.execute("SELECT remove_paper(%s)", (other,))


def isolation(db: psycopg.Connection, dsn: str, paper: str) -> None:
    title("I - ISOLATION: transactions running at the same time don't disturb each other")
    with psycopg.connect(dsn) as one, psycopg.connect(dsn) as two:
        print("   1. No dirty reads. Session 1 changes a title but hasn't committed.")
        one.execute("UPDATE paper SET title = 'ACID demo CHANGED' WHERE paper_id = %s", (paper,))
        seen = two.execute("SELECT title FROM paper WHERE paper_id = %s", (paper,)).fetchone()[0]
        print(f"      Session 2 reads: {seen!r}")
        check(seen == "ACID demo main", "session 2 still sees the committed title")
        one.rollback()
        two.rollback()

        print("\n   2. No lost updates. Both sessions cite the same paper at once, and each")
        print("      citation adds 1 to the same cited_by_count.")
        a, b = add(db, "citer A"), add(db, "citer B")
        one.execute("INSERT INTO citation VALUES (%s, %s, 'other')", (a, paper))
        waited = []

        def second() -> None:
            start = time.perf_counter()
            two.execute("INSERT INTO citation VALUES (%s, %s, 'other')", (b, paper))
            two.commit()
            waited.append(time.perf_counter() - start)

        worker = threading.Thread(target=second)
        worker.start()
        time.sleep(1)
        print(
            f"      After 1 s session 2 is {'waiting for session 1' if worker.is_alive() else 'done'}"
        )
        one.commit()
        worker.join()
        n = db.execute("SELECT cited_by_count FROM paper WHERE paper_id = %s", (paper,)).fetchone()[
            0
        ]
        print(f"      Session 1 commits; session 2 finishes after {waited[0]:.1f} s")
        check(n == 2, f"both citations were counted: cited_by_count = {n}")
        for pid in (a, b):
            db.execute("SELECT remove_paper(%s)", (pid,))

    print("\n   3. Isolation levels. A paper has two authors, and the rule is that one must stay.")
    print("      Each session checks there are two, then removes a different one.")
    for level in (IsolationLevel.REPEATABLE_READ, IsolationLevel.SERIALIZABLE):
        pid = add(db, f"two authors {level.name}", authors=2)
        with psycopg.connect(dsn) as one, psycopg.connect(dsn) as two:
            error = None
            for conn in (one, two):
                conn.isolation_level = level
                conn.execute(
                    "SELECT count(*) FROM authorship WHERE paper_id = %s", (pid,)
                ).fetchone()
            try:
                for order, conn in enumerate((one, two), start=1):
                    conn.execute(
                        "DELETE FROM authorship WHERE paper_id = %s AND author_order = %s",
                        (pid, order),
                    )
                one.commit()
                two.commit()
            except psycopg.errors.SerializationFailure as exc:
                error = exc.diag.message_primary
                two.rollback()
        left = db.execute("SELECT count(*) FROM authorship WHERE paper_id = %s", (pid,)).fetchone()[
            0
        ]
        name = level.name.replace("_", " ")
        if level is IsolationLevel.SERIALIZABLE:
            print(f"      {name}: session 2 is stopped: {error}")
            check(
                left == 1 and error is not None,
                "SERIALIZABLE protects the rule: one author is left",
            )
        else:
            print(f"      {name}: both commit, and {left} authors are left (write skew)")
            check(
                left == 0, "REPEATABLE READ allows this anomaly, which is why SERIALIZABLE exists"
            )


def durability(db: psycopg.Connection, dsn: str, crash_command: list[str] | None) -> None:
    title("D - DURABILITY: once committed, it survives a crash")
    settings = {
        s: db.execute(f"SHOW {s}").fetchone()[0]
        for s in ("fsync", "synchronous_commit", "full_page_writes")
    }
    print(f"   Settings: {settings}")
    with db.transaction():
        kept = add(db, "survives the crash")
        written = db.execute("SELECT pg_current_wal_insert_lsn()").fetchone()[0]
    flushed, on_disk = db.execute(
        "SELECT pg_current_wal_flush_lsn(), pg_current_wal_flush_lsn() >= %s::pg_lsn", (written,)
    ).fetchone()
    print(
        f"   Write-ahead log: this change ends at {written}; after the commit, {flushed} is on disk"
    )
    check(on_disk, "the commit returned only after its log records were on disk")
    if not crash_command:
        print("   Run with --crash to kill the server and check that the paper is still there.")
        return

    unfinished = psycopg.connect(dsn)
    lost = add(unfinished, "never committed")
    print(f"\n   {kept} is committed; {lost} is written but not committed. Killing PostgreSQL...")
    for command in crash_command:
        subprocess.run(command, shell=True, cwd=ROOT, check=True, capture_output=True)
    for _ in range(60):
        try:
            conn = psycopg.connect(dsn, connect_timeout=2)
            break
        except psycopg.OperationalError:
            time.sleep(1)
    else:
        sys.exit("PostgreSQL didn't come back. Try: docker compose up -d")
    with conn:
        found = {
            r[0]
            for r in conn.execute(
                "SELECT paper_id FROM paper WHERE paper_id IN (%s, %s)", (kept, lost)
            )
        }
    print("   PostgreSQL restarted and replayed its log.")
    check(kept in found, f"the committed paper {kept} survived")
    check(lost not in found, f"the uncommitted paper {lost} is gone (atomicity again)")


def clean_up(dsn: str) -> None:
    with psycopg.connect(dsn) as conn:
        ids = [
            r[0] for r in conn.execute("SELECT paper_id FROM paper WHERE title LIKE 'ACID demo%'")
        ]
        for pid in ids:
            conn.execute("SELECT remove_paper(%s)", (pid,))
        conn.execute("DELETE FROM removed_paper WHERE title LIKE 'ACID demo%'")
        conn.execute(
            "DELETE FROM author a WHERE name LIKE 'Acid Demo %' "
            "AND NOT EXISTS (SELECT 1 FROM authorship au WHERE au.author_id = a.author_id)"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--crash", action="store_true", help="kill the PostgreSQL container")
    parser.add_argument("--dsn", help=argparse.SUPPRESS)
    parser.add_argument("--crash-command", action="append", help=argparse.SUPPRESS)
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    dsn = args.dsn or local_dsn()
    crash = args.crash_command or (
        ["docker compose kill -s SIGKILL postgres", "docker compose up -d postgres"]
        if args.crash
        else None
    )

    with psycopg.connect(dsn, autocommit=True) as db:
        start = counts(db)
        try:
            paper = add(db, "main")
            atomicity(db)
            consistency(db, paper)
            isolation(db, dsn, paper)
            durability(db, dsn, crash)
        finally:
            clean_up(dsn)
    with psycopg.connect(dsn) as conn:
        end = counts(conn)
    title("RESULT")
    check(start == end, "the demo cleaned up after itself")
    print(f"\n   {passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
