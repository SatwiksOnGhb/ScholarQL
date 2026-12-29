"""Bring an existing ScholarQL database up to date: migrations, database roles, author ORCIDs.

    uv run --project pipeline python db/upgrade.py          # the local Docker database
    uv run --project pipeline python db/upgrade.py --neon   # Neon (NEON_DATABASE_URL in .env)

Each migration runs in one transaction: it applies completely or not at all. Finished ones are
recorded in schema_migrations, so running this again is safe. ORCIDs come from
data/openalex_works.jsonl (the harvest); if that file isn't there, the step is skipped.

--neon also needs two passwords you choose in .env, at least 16 letters and numbers each:
    NEON_EDITOR_PASSWORD   for scholarql_editor, the Manage page's own database login
    NEON_ADMIN_PASSWORD    for "admin", the first account on the live Manage page
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
WORKS = ROOT / "data" / "openalex_works.jsonl"

sys.path.insert(0, str(ROOT / "pipeline"))
from load_openalex import orcid_value, short_id  # noqa: E402

# Databases set up by Docker, CI or load_neon.py have no schema_migrations table yet. A
# migration counts as applied if the table it creates is already there.
CREATES = {
    "20261125000100": "paper",
    "20261229000100": "removed_paper",
    "20261229000200": "edited_paper",
    "20261229000300": "paper_edit",
    "20261229000400": "audit_log",
    "20261229000500": "account",
}
# 20261229000600 creates no table; a fresh database has its constraint already
CONSTRAINTS = {"20261229000600": "paper_year_not_future"}


def local_dsn() -> str:
    e = os.environ
    return (
        f"postgresql://{e.get('POSTGRES_USER', 'scholarql')}:"
        f"{e.get('POSTGRES_PASSWORD', 'scholarql')}@localhost:{e.get('POSTGRES_PORT', '5432')}/"
        f"{e.get('POSTGRES_DB', 'scholarql')}"
    )


def migrate(conn: psycopg.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY)")
    done = {row[0] for row in conn.execute("SELECT version FROM schema_migrations")}
    for version, table in CREATES.items():
        if version not in done and conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0]:
            conn.execute("INSERT INTO schema_migrations VALUES (%s)", (version,))
            done.add(version)
    for version, name in CONSTRAINTS.items():
        found = conn.execute("SELECT 1 FROM pg_constraint WHERE conname = %s", (name,))
        if version not in done and found.fetchone():
            conn.execute("INSERT INTO schema_migrations VALUES (%s)", (version,))
            done.add(version)
    conn.commit()

    for path in sorted((ROOT / "db" / "migrations").glob("*.sql")):
        version = path.name.split("_")[0]
        if version in done:
            print(f"  {path.name}: already applied")
            continue
        up = path.read_text(encoding="utf-8").split("-- migrate:down")[0]
        with conn.transaction():
            conn.execute(up)
            conn.execute("INSERT INTO schema_migrations VALUES (%s)", (version,))
        conn.commit()
        print(f"  {path.name}: applied")


def passwords(neon: bool) -> tuple[str, str]:
    """For the scholarql_editor login and the first admin account."""
    e = os.environ
    if not neon:
        return (
            e.get("SCHOLARQL_EDITOR_PASSWORD") or "scholarql_editor",
            e.get("ADMIN_PASSWORD") or "scholarql-admin",
        )
    names = "NEON_EDITOR_PASSWORD", "NEON_ADMIN_PASSWORD"
    missing = [n for n in names if not re.fullmatch(r"[A-Za-z0-9]{16,72}", e.get(n, ""))]
    if missing:
        sys.exit(
            f"Add to .env first: {' and '.join(missing)}.\n"
            "These are new passwords you choose: 16 or more letters and numbers, no symbols."
        )
    return e[names[0]], e[names[1]]


def first_admin(conn: psycopg.Connection, password: str) -> None:
    """Somebody has to be able to sign in and add the other accounts."""
    if conn.execute("SELECT 1 FROM account LIMIT 1").fetchone():
        print("  accounts exist already")
    else:
        conn.execute("SELECT create_account('admin', 'Admin', 'admin', %s)", (password,))
        print('  created "admin" for the Manage page: sign in, then add the others there')
    conn.commit()


def set_up_roles(conn: psycopg.Connection, password: str) -> None:
    """The same as db/roles/editor.sql. The reader exists already, from when the database was
    first set up; apply_role_grants() decides what both may do."""
    role = sql.Identifier("scholarql_editor")
    with conn.transaction():
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = 'scholarql_editor'")
        if not exists.fetchone():
            conn.execute(sql.SQL("CREATE ROLE {}").format(role))
        for option in (
            sql.SQL("LOGIN PASSWORD {}").format(password),
            sql.SQL("SET statement_timeout = '30s'"),
            sql.SQL("SET idle_in_transaction_session_timeout = '30s'"),
        ):
            conn.execute(sql.SQL("ALTER ROLE {} {}").format(role, option))
        conn.execute(
            sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                sql.Identifier(conn.info.dbname), role
            )
        )
        conn.execute("CALL apply_role_grants()")
    conn.commit()
    print("  scholarql_reader: public pages, read-only")
    print("  scholarql_editor: Manage page, changes data only through functions")


def fill_orcids(conn: psycopg.Connection) -> None:
    if not WORKS.exists():
        print(f"  skipped: {WORKS.relative_to(ROOT)} not found")
        return
    orcids: dict[str, str] = {}
    with WORKS.open(encoding="utf-8") as lines:
        for line in lines:
            for authorship in json.loads(line).get("authorships") or []:
                author = authorship.get("author") or {}
                author_id, orcid = short_id(author.get("id")), orcid_value(author.get("orcid"))
                if author_id and orcid:
                    orcids[author_id] = orcid
    missing = "SELECT 1 FROM author a JOIN found f USING (author_id) WHERE a.orcid IS NULL LIMIT 1"
    with conn.transaction():
        conn.execute("CREATE TEMP TABLE found (author_id text, orcid text) ON COMMIT DROP")
        with conn.cursor().copy("COPY found FROM STDIN") as copy:
            for row in orcids.items():
                copy.write_row(row)
        if conn.execute(missing).fetchone():
            conn.execute("SELECT start_bulk_load('Author ORCIDs')")  # one audit entry, not 88,000
        updated = conn.execute(
            """UPDATE author a SET orcid = f.orcid FROM found f
               WHERE a.author_id = f.author_id AND a.orcid IS NULL"""
        ).rowcount
    conn.commit()
    print(f"  {updated:,} authors got their ORCID ({len(orcids):,} in the harvest file)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--neon", action="store_true", help="use NEON_DATABASE_URL from .env")
    parser.add_argument("--dsn", help="any other PostgreSQL connection string")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    dsn = args.dsn or (os.environ.get("NEON_DATABASE_URL") if args.neon else local_dsn())
    if not dsn:
        sys.exit("Set NEON_DATABASE_URL in .env first.")

    editor_password, admin_password = passwords(args.neon)

    where = re.sub(r"^.*@|\?.*$", "", dsn)  # host and database, never the password
    try:
        conn = psycopg.connect(dsn, connect_timeout=20)
    except psycopg.OperationalError as exc:
        reason = "" if args.neon else " Is Docker running? Try: docker compose up -d postgres"
        sys.exit(f"Can't connect to {where}: {str(exc).splitlines()[0]}.{reason}")
    with conn:
        print(f"Database: {where}\n1. Migrations", flush=True)
        migrate(conn)
        print("2. Database roles", flush=True)
        set_up_roles(conn, editor_password)
        print("3. Manage accounts", flush=True)
        first_admin(conn, admin_password)
        print("4. Author ORCIDs", flush=True)
        fill_orcids(conn)
        print("5. Statistics and materialized views", flush=True)
        conn.execute("ANALYZE")
        conn.execute("CALL refresh_analytics()")
        conn.commit()
        same, weak = conn.execute(
            """SELECT count(*) FILTER (WHERE same_orcid), count(*) FILTER (WHERE NOT same_orcid)
               FROM author_duplicate_candidate"""
        ).fetchone()
        print(f"  possible duplicate authors: {same} with the same ORCID, {weak} by name only")
    print("Done.")
    if args.neon:
        print(
            "\nIn Render, set EDITOR_DATABASE_URL to this, with your own password put in:\n  "
            + re.sub(r"//[^@]*@", "//scholarql_editor:NEON_EDITOR_PASSWORD@", dsn)
        )


if __name__ == "__main__":
    main()
