"""Show the database's security by attacking it, logged in as each of the app's roles.

    uv run --project pipeline python db/demos/security.py

Every attack should be refused by PostgreSQL itself, not by the website. It adds one paper and
two accounts and removes them at the end; the audit entries stay, because nothing can delete them. It only runs on the local Docker database.
"""

from __future__ import annotations

import argparse
import os
import secrets
import sys
from pathlib import Path

import psycopg
from dotenv import load_dotenv
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[2]
passed = failed = 0
EDITOR, ADMIN = "demo-editor", "demo-admin"
PASSWORD = secrets.token_hex(12)  # a new one every run


def title(text: str) -> None:
    print(f"\n{'=' * 78}\n{text}\n{'=' * 78}")


def check(ok: bool, text: str) -> None:
    global passed, failed
    passed, failed = passed + ok, failed + (not ok)
    print(f"   [{'PASS' if ok else 'FAIL'}] {text}")


def one(conn: psycopg.Connection, sql: str, *params: object) -> object:
    return conn.execute(sql, params or None).fetchone()[0]


def refused(conn: psycopg.Connection, sql: str) -> None:
    """Run it. Only a refusal by PostgreSQL's own access control counts as a pass."""
    print(f"   {conn.info.user}> {sql}")
    try:
        with conn.transaction(force_rollback=True):
            conn.execute(sql)
        check(False, "it was accepted")
    except (
        psycopg.errors.InsufficientPrivilege,
        psycopg.errors.ReadOnlySqlTransaction,
    ) as exc:
        check(True, f"refused: {exc.diag.message_primary}")


def sign_in(conn: psycopg.Connection, username: str) -> None:
    """What the website does for each request: pass on the session token of the person."""
    token = one(conn, "SELECT token FROM log_in(%s, %s)", username, PASSWORD)
    conn.execute("SELECT set_config('scholarql.session', %s, false)", (token,))


def authentication(owner: psycopg.Connection, editor: psycopg.Connection, url: str) -> None:
    title("1 - AUTHENTICATION: every part of the app, and every person, has a login")
    wrong = psycopg.conninfo.make_conninfo(url, password="wrong-password")
    try:
        psycopg.connect(wrong, connect_timeout=5).close()
        print("   [SKIP] this server trusts local connections, so passwords aren't checked here")
    except psycopg.OperationalError:
        check(True, "scholarql_reader with a wrong password can't log in")
    stored = one(owner, "SELECT password_hash FROM account WHERE username = %s", EDITOR)
    print(f"\n   Stored for the demo editor: {stored}")
    check(PASSWORD not in stored, "only a salted bcrypt hash is stored, not the password")
    refused(editor, "SELECT username, password_hash FROM account")
    wrong_login = editor.execute("SELECT * FROM log_in(%s, 'a wrong guess')", (EDITOR,))
    check(wrong_login.fetchone() is None, "a wrong password gives no session")
    denied(editor, "nobody signed in", "SELECT edit_paper('x', '{\"year\": 2000}')")


def denied(conn: psycopg.Connection, who: str, sql: str) -> None:
    """Refused by the account rules (SQ006: not allowed, SQ007: not signed in)."""
    print(f"   {who}> {sql}")
    try:
        with conn.transaction(force_rollback=True):
            conn.execute(sql)
        check(False, "it was accepted")
    except psycopg.Error as exc:
        ok = exc.sqlstate in ("SQ006", "SQ007")
        check(ok, f"refused: {exc.diag.message_primary}")


def authorization(reader: psycopg.Connection, editor: psycopg.Connection, paper: str) -> None:
    title("2 - AUTHORIZATION: GRANT and REVOKE decide what each login may do")
    print("   The reader (public pages) can only read:\n")
    refused(reader, "DELETE FROM paper")
    print("\n   Suppose an attacker switches the read-only setting off first:")
    reader.execute("SET default_transaction_read_only = off")
    refused(reader, "DELETE FROM paper")
    refused(reader, "SELECT * FROM paper_edit")
    refused(reader, f"SELECT remove_paper('{paper}')")
    reader.execute("RESET default_transaction_read_only")
    print("\n   The editor (Manage page) can't touch the tables either:\n")
    refused(editor, "UPDATE paper SET title = 'Hacked'")
    refused(editor, "DROP TABLE paper")
    print("\n   It changes data only through functions, and they check who is signed in:")
    sign_in(editor, EDITOR)
    denied(editor, "demo editor", f"SELECT remove_paper('{paper}')")
    denied(editor, "demo editor", "SELECT update_account(1, 'admin')")
    editor.execute("SELECT edit_paper(%s, %s)", (paper, Jsonb({"year": 2023})))
    year = one(editor, "SELECT publication_year FROM paper WHERE paper_id = %s", paper)
    check(year == 2023, "but edit_paper() works for an editor account")


def views(reader: psycopg.Connection, editor: psycopg.Connection) -> None:
    title("3 - VIEWS: show a role only what it needs")
    refused(editor, "SELECT old_values FROM audit_log")
    count = "SELECT count(*) FROM recent_activity"
    own = one(editor, count)
    sign_in(editor, ADMIN)
    everyone = one(editor, count)
    print(f"   {count}\n      demo editor: {own}   demo admin: {everyone}")
    check(0 < own < everyone, "the view shows an editor their own changes, an admin everyone's")
    columns = [c.name for c in reader.execute("SELECT * FROM public_paper LIMIT 1").description]
    check("created_at" not in columns, f"public_paper has no internal columns: {columns}")


def row_level(reader: psycopg.Connection, editor: psycopg.Connection, paper: str) -> None:
    title("4 - ROW-LEVEL SECURITY: a policy adds a condition to every query")
    editor.execute("SELECT set_paper_hidden(%s, true)", (paper,))
    print(f"   The admin hides {paper}. Now both run the same queries:\n")
    for sql in (
        f"SELECT count(*) FROM paper WHERE paper_id = '{paper}'",
        f"SELECT count(*) FROM authorship WHERE paper_id = '{paper}'",
    ):
        a, b = one(reader, sql), one(editor, sql)
        sign_in(editor, EDITOR)
        c = one(editor, sql)
        sign_in(editor, ADMIN)
        print(f"   {sql}\n      public: {a}   demo editor: {c}   demo admin: {b}")
        check(a == c == 0 and b == 1, "only the admin sees it")
    everything = "SELECT count(*) FROM paper WHERE paper_id = 'x' OR 1=1"
    a, b = one(reader, everything), one(editor, everything)
    print(f"   {everything}\n      public: {a}   demo admin: {b}")
    check(a == b - 1, "an OR 1=1 injection doesn't get round the policy")
    plan = "\n".join(r[0] for r in reader.execute("EXPLAIN SELECT * FROM paper"))
    check("hidden" in plan or "ALL" in plan, "EXPLAIN shows the added filter:")
    print("      " + next(line.strip() for line in plan.splitlines() if "Filter" in line))
    editor.execute("SELECT set_paper_hidden(%s, false)", (paper,))
    sql = "SELECT count(*) FROM paper WHERE paper_id = %s"
    check(one(reader, sql, paper) == 1, "shown again, the public sees it")

    edits = "SELECT count(*) FROM paper_edit"
    everyone = one(editor, edits)
    sign_in(editor, EDITOR)
    print(f"\n   {edits}\n      demo editor: {one(editor, edits)}   demo admin: {everyone}")
    others = one(editor, f"{edits} WHERE account_id IS DISTINCT FROM current_account_id()")
    check(others == 0, "a second policy shows an editor only the edits they made")


def auditing(owner: psycopg.Connection, editor: psycopg.Connection, paper: str) -> None:
    title("5 - AUDITING: triggers record who changed what, and it can't be erased")
    editor.execute("SELECT edit_paper(%s, %s)", (paper, Jsonb({"title": "Security demo EDITED"})))
    who, role, action, old, new = owner.execute(
        """SELECT account_name, db_role, action, old_values, new_values FROM audit_log
           WHERE table_name = 'paper' AND row_id = %s ORDER BY audit_id DESC LIMIT 1""",
        (paper,),
    ).fetchone()
    print(f"   Logged: {who} ({role}) {action}  {old} -> {new}")
    check(
        who == "Demo editor" and role == "scholarql_editor" and old == {"title": "Security demo"},
        "the entry has the person, the login, the old value and the new value",
    )
    refused(editor, "DELETE FROM audit_log")
    print("\n   Even the owner is stopped:")
    refused(owner, "DELETE FROM audit_log")
    refused(owner, "UPDATE audit_log SET db_role = 'someone else'")


def integrity(editor: psycopg.Connection, paper: str) -> None:
    title("6 - INTEGRITY: an allowed user still can't store wrong data")
    for label, changes in {
        "A year of 3000": {"year": 3000},
        "A paper that cites itself": {"cites": [paper]},
        "A venue that doesn't exist": {"venue_id": "no-such-venue"},
    }.items():
        try:
            editor.execute("SELECT edit_paper(%s, %s)", (paper, Jsonb(changes)))
            check(False, f"{label}: accepted")
        except psycopg.IntegrityError as exc:
            check(True, f"{label}: refused by {exc.diag.constraint_name}")


def injection(reader: psycopg.Connection) -> None:
    title("7 - SQL INJECTION: user text is sent as a value, never as part of the command")
    typed = "x'; DELETE FROM paper; --"
    before = one(reader, "SELECT count(*) FROM paper")
    print(f"   Someone searches for: {typed}\n")
    found = one(reader, "SELECT count(*) FROM paper WHERE title = %s", typed)
    check(found == 0, "with a parameter it is just a title nobody has: 0 results")
    print("\n   A careless program that pastes the text into the SQL would run the DELETE:")
    refused(reader, f"SELECT count(*) FROM paper WHERE title = '{typed}'")
    check(one(reader, "SELECT count(*) FROM paper") == before, "all papers are still there")


def remove_demo_accounts(owner: psycopg.Connection) -> None:
    owner.execute("DELETE FROM account WHERE username = ANY(%s)", ([EDITOR, ADMIN],))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    for name in ("--dsn", "--reader", "--editor"):
        parser.add_argument(name, help=argparse.SUPPRESS)
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    e = os.environ
    where = f"localhost:{e.get('POSTGRES_PORT', '5432')}/{e.get('POSTGRES_DB', 'scholarql')}"

    def url(role: str, password: str) -> str:
        return f"postgresql://{role}:{password}@{where}"

    dsn = args.dsn or url(
        e.get("POSTGRES_USER", "scholarql"), e.get("POSTGRES_PASSWORD", "scholarql")
    )
    reader_url = args.reader or url(
        "scholarql_reader", e.get("SCHOLARQL_READER_PASSWORD") or "scholarql_reader"
    )
    editor_url = args.editor or url(
        "scholarql_editor", e.get("SCHOLARQL_EDITOR_PASSWORD") or "scholarql_editor"
    )
    try:
        owner = psycopg.connect(dsn, autocommit=True)
        reader = psycopg.connect(reader_url, autocommit=True)
        editor = psycopg.connect(editor_url, autocommit=True)
    except psycopg.OperationalError as exc:
        sys.exit(
            f"Can't connect: {str(exc).splitlines()[0]}\n"
            "Is Docker running? If so, run db/upgrade.py first: it creates the roles."
        )
    with owner, reader, editor:
        remove_demo_accounts(owner)
        for username, role in ((EDITOR, "editor"), (ADMIN, "admin")):
            owner.execute(
                "SELECT create_account(%s, %s, %s, %s)",
                (username, f"Demo {role}", role, PASSWORD),
            )
        byline = Jsonb([{"name": "Security Demo Author", "confirm_new": True}])
        paper = one(owner, "SELECT add_paper('Security demo', 2024, %s)", byline)
        try:
            authentication(owner, editor, reader_url)
            authorization(reader, editor, paper)
            views(reader, editor)
            row_level(reader, editor, paper)
            auditing(owner, editor, paper)
            integrity(editor, paper)
            injection(reader)
        finally:
            owner.execute("SELECT set_paper_hidden(%s, false)", (paper,))
            owner.execute("SELECT remove_paper(%s)", (paper,))
            owner.execute("DELETE FROM removed_paper WHERE paper_id = %s", (paper,))
            owner.execute("DELETE FROM paper_edit WHERE paper_id = %s", (paper,))
            owner.execute("DELETE FROM edited_paper WHERE paper_id = %s", (paper,))
            remove_demo_accounts(owner)
    title("RESULT")
    print(f"   {passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
