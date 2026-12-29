"""Database security: roles, accounts, row-level security, the audit log and views.

These log in as each role directly, so they test what PostgreSQL itself refuses, not the API.
"""

from contextlib import contextmanager

import psycopg
import pytest
from psycopg.errors import InsufficientPrivilege, ReadOnlySqlTransaction

from tests import conftest
from tests.conftest import TEST_DATABASE_URL, TEST_EDITOR_URL, TEST_READER_URL
from tests.test_manage import (  # noqa: F401
    PASSWORD,
    QLORA,
    client,
    editor,
    make_account,
    no_mongo,
    query,
    sign_in,
    signed_in,
)

pytestmark = pytest.mark.skipif(
    not TEST_DATABASE_URL or len({TEST_DATABASE_URL, TEST_READER_URL, TEST_EDITOR_URL}) < 3,
    reason="set TEST_DATABASE_URL, TEST_READER_URL and TEST_EDITOR_URL to three different roles",
)
TABLES = """institution venue author topic paper authorship author_affiliation paper_topic
citation hidden_paper removed_paper edited_paper paper_edit author_merge author_merge_paper
audit_log account login_session""".split()


def run(url, sql, *params):
    with psycopg.connect(url) as conn:
        cur = conn.execute(sql, params)
        return cur.fetchall() if cur.description else None


@contextmanager
def as_account(headers):
    """The Manage page's database login, with one person's session."""
    with psycopg.connect(TEST_EDITOR_URL) as conn:
        token = headers["Authorization"].removeprefix("Bearer ")
        conn.execute("SELECT set_config('scholarql.session', %s, true)", (token,))
        yield conn
        conn.rollback()


def seen(headers, sql, *params):
    with as_account(headers) as conn:
        return conn.execute(sql, params).fetchone()[0]


def count(url, sql, *params):
    return run(url, sql, *params)[0][0]


@pytest.fixture
def hidden(client, signed_in, no_mongo):  # noqa: F811
    r = client.post(f"/manage/papers/{QLORA}/hide", headers=signed_in)
    assert r.status_code == 200, r.text
    yield QLORA
    client.post(f"/manage/hidden/{QLORA}/show", headers=signed_in)


def test_every_table_is_covered():
    found = query(
        "SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace"
    )
    assert {r[0] for r in found} - {"schema_migrations"} == set(TABLES)


@pytest.mark.parametrize("table", TABLES)
def test_no_role_can_write_to_a_table(table):
    for url in (TEST_READER_URL, TEST_EDITOR_URL):
        for sql in (
            f"DELETE FROM {table}",
            f"INSERT INTO {table} DEFAULT VALUES",
            f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY",
        ):
            with (
                pytest.raises(InsufficientPrivilege),
                psycopg.connect(url, options="-c default_transaction_read_only=off") as conn,
            ):
                conn.execute(sql)


def test_reader_is_read_only_and_calls_no_editor_function():
    with pytest.raises(ReadOnlySqlTransaction):
        run(TEST_READER_URL, "DELETE FROM paper")
    owner_only = "SELECT start_bulk_load('x')"
    for url, calls in {
        TEST_READER_URL: [
            "SELECT remove_paper('x')",
            "SELECT edit_paper('x', '{}')",
            "SELECT set_paper_hidden('x', false)",
            "SELECT merge_authors('a', 'b')",
            owner_only,
            "SELECT * FROM audit_log",
            "SELECT * FROM recent_activity",
            "SELECT * FROM paper_edit",
            "SELECT * FROM hidden_paper",
            "SELECT * FROM account_overview",
            "SELECT * FROM log_in('admin', 'x')",
        ],
        TEST_EDITOR_URL: [
            owner_only,
            "SELECT apply_paper_edit('x', '{}')",
            "SELECT apply_logged_paper_edit('x', '{}', null)",
            "SELECT apply_remove_paper('x')",
            "SELECT hash_password('0123456789')",
            "SELECT password_hash FROM account",
            "SELECT * FROM login_session",
            "CALL compute_pagerank(1, 0.5)",
            "CALL apply_role_grants()",
            "SELECT * FROM audit_log",
        ],
    }.items():
        for sql in calls:
            with pytest.raises(InsufficientPrivilege):
                run(url, sql)


def test_functions_are_closed_by_default():
    """A new function is open to everyone until apply_role_grants() runs: catch a missing call."""
    rows = query(
        """SELECT p.proname
           FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
           WHERE p.pronamespace = 'public'::regnamespace AND a.grantee = 0
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')"""
    )
    assert rows == []


def test_definer_functions_fix_their_search_path():
    rows = query(
        """SELECT proname FROM pg_proc WHERE prosecdef AND pronamespace = 'public'::regnamespace
             AND NOT coalesce(proconfig::text LIKE '%%search_path=public, pg_temp%%', false)"""
    )
    assert rows == []


def test_row_level_security_hides_a_paper_everywhere(client, signed_in, editor, hidden):  # noqa: F811
    for table in ("paper", "public_paper", "authorship", "paper_topic"):
        sql = f"SELECT count(*) FROM {table} WHERE paper_id = %s"
        assert count(TEST_READER_URL, sql, hidden) == 0, table
        assert seen(editor, sql, hidden) == count(TEST_EDITOR_URL, sql, hidden) == 0, table
        assert seen(signed_in, sql, hidden) > 0, table
    sql = "SELECT count(*) FROM citation WHERE %s IN (citing_id, cited_id)"
    assert count(TEST_READER_URL, sql, hidden) == 0 < seen(signed_in, sql, hidden)
    # An injected condition doesn't get around the policy
    sql = f"SELECT count(*) FROM paper WHERE paper_id = '{hidden}' OR 1=1"
    assert count(TEST_READER_URL, sql) == seen(signed_in, sql) - 1

    assert client.get(f"/papers/{hidden}").status_code == 404
    assert client.get("/papers", params={"q": "QLoRA"}).json()["total"] == 0
    listed = client.get("/manage/hidden", headers=signed_in).json()["papers"]
    assert [p["paper_id"] for p in listed] == [hidden]


def test_affiliations_of_a_hidden_paper_are_hidden(client, signed_in, no_mongo):  # noqa: F811
    paper = query("SELECT paper_id FROM author_affiliation LIMIT 1")[0][0]
    sql = "SELECT count(*) FROM author_affiliation WHERE paper_id = %s"
    assert count(TEST_READER_URL, sql, paper) > 0
    client.post(f"/manage/papers/{paper}/hide", headers=signed_in)
    try:
        assert count(TEST_READER_URL, sql, paper) == 0 < seen(signed_in, sql, paper)
    finally:
        client.post(f"/manage/hidden/{paper}/show", headers=signed_in)


def test_materialized_views_leave_hidden_papers_out(client, signed_in, no_mongo):  # noqa: F811
    total = "SELECT sum(paper_count) FROM {}"
    before = [query(total.format(v))[0][0] for v in ("topic_year_trends", "author_stats")]
    client.post(f"/manage/papers/{QLORA}/hide", headers=signed_in)
    during = [query(total.format(v))[0][0] for v in ("topic_year_trends", "author_stats")]
    client.post(f"/manage/hidden/{QLORA}/show", headers=signed_in)
    after = [query(total.format(v))[0][0] for v in ("topic_year_trends", "author_stats")]
    assert before == after and all(d < b for d, b in zip(during, before, strict=True))


def test_a_hidden_paper_cannot_be_edited_or_removed(client, signed_in, hidden):  # noqa: F811
    for r in (
        client.patch(f"/manage/papers/{hidden}", json={"title": "New"}, headers=signed_in),
        client.delete(f"/manage/papers/{hidden}", headers=signed_in),
    ):
        assert r.status_code == 409 and "hidden" in r.json()["error"]["message"]


def test_hide_keeps_the_text_and_unknown_papers_are_404(client, signed_in, no_mongo):  # noqa: F811
    for _ in range(2):  # twice: the second time must not lose the text
        client.post(f"/manage/papers/{QLORA}/hide", headers=signed_in)
    client.post(f"/manage/hidden/{QLORA}/show", headers=signed_in)
    assert no_mongo[-1][2] == {"abstract": "kept abstract"}
    assert client.post("/manage/papers/nope/hide", headers=signed_in).status_code == 404


def test_audit_log_records_who_what_and_old_values(client, signed_in, no_mongo):  # noqa: F811
    last = query("SELECT coalesce(max(audit_id), 0) FROM audit_log")[0][0]
    old = query("SELECT title FROM paper WHERE paper_id = %s", QLORA)[0][0]
    client.patch(f"/manage/papers/{QLORA}", json={"title": "Audited"}, headers=signed_in)
    edit = client.get("/manage/edits", headers=signed_in).json()["edits"][0]
    client.post(f"/manage/edits/{edit['edit_id']}/undo", headers=signed_in)
    rows = query(
        """SELECT db_role, action, table_name, row_id, old_values, new_values
           FROM audit_log WHERE audit_id > %s ORDER BY audit_id""",
        last,
    )
    assert rows == [
        ("scholarql_editor", "UPDATE", "paper", QLORA, {"title": old}, {"title": "Audited"}),
        ("scholarql_editor", "UPDATE", "paper", QLORA, {"title": "Audited"}, {"title": old}),
    ]
    latest = client.get("/manage/activity", headers=signed_in).json()["activity"][0]
    assert latest["db_role"] == "scholarql_editor" and latest["account_name"] == "Test Admin"
    assert latest["subject"] == old
    assert latest["kind"] == "changed" and latest["changes"] == ["paper details"]
    client.post(f"/manage/papers/{QLORA}/hide", headers=signed_in)
    client.post(f"/manage/hidden/{QLORA}/show", headers=signed_in)
    log = client.get("/manage/activity", headers=signed_in).json()["activity"]
    assert [a["kind"] for a in log[:2]] == ["shown", "hidden"]


def test_a_failed_change_leaves_no_audit_entry(client, signed_in, no_mongo):  # noqa: F811
    before = query("SELECT count(*) FROM audit_log")
    r = client.patch(
        f"/manage/papers/{QLORA}", json={"title": "Half", "cites": ["nope"]}, headers=signed_in
    )
    assert r.status_code == 422 and query("SELECT count(*) FROM audit_log") == before


def test_audit_log_is_append_only_even_for_the_owner():
    for sql in (
        "UPDATE audit_log SET db_role = 'nobody'",
        "DELETE FROM audit_log",
        "TRUNCATE audit_log",
    ):
        with pytest.raises(InsufficientPrivilege):
            run(TEST_DATABASE_URL, sql)


def test_only_the_owner_can_switch_the_row_audit_off(signed_in):  # noqa: F811
    with as_account(signed_in) as conn:
        conn.execute("SET scholarql.bulk_load = 'on'")
        conn.execute("SELECT set_paper_hidden(%s, true)", (QLORA,))
        entry = conn.execute("SELECT changes FROM recent_activity WHERE changed_at = now()")
        assert entry.fetchone()[0] == [{"table": "hidden_paper", "action": "INSERT"}]
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("SELECT start_bulk_load('test')")
        conn.execute("UPDATE paper SET title = 'x' WHERE paper_id = %s", (QLORA,))
        rows = conn.execute("SELECT action FROM audit_log WHERE changed_at = now()").fetchall()
        assert rows == [("BULK LOAD",)]
        conn.rollback()


def test_generated_sql_runs_as_the_reader():
    assert count(TEST_READER_URL, "SELECT current_user") == "scholarql_reader"
    assert conftest.TEST_EDITOR_URL != conftest.TEST_READER_URL
