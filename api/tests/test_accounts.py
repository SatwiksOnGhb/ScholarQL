"""Accounts: who may do what on the Manage page, checked through the API and in PostgreSQL."""

import psycopg
import pytest

from tests.conftest import TEST_DATABASE_URL, TEST_EDITOR_URL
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
from tests.test_security import as_account, pytestmark  # noqa: F401

ADMIN_ONLY = [
    ("delete", f"/manage/papers/{QLORA}"),
    ("post", f"/manage/papers/{QLORA}/hide"),
    ("get", "/manage/hidden"),
    ("post", f"/manage/hidden/{QLORA}/show"),
    ("get", "/manage/removed"),
    ("post", "/manage/removed/L1/restore"),
    ("get", "/manage/duplicates"),
    ("get", "/manage/merges"),
    ("post", "/manage/merges/1/undo"),
    ("get", "/manage/accounts"),
    ("patch", "/manage/accounts/1"),
]


def edit(client, headers, **change):  # noqa: F811
    r = client.patch(f"/manage/papers/{QLORA}", json=change, headers=headers)
    assert r.status_code == 200, r.text


def my_edits(client, headers):  # noqa: F811
    return client.get("/manage/edits", headers=headers).json()["edits"]


@pytest.mark.parametrize(("method", "path"), ADMIN_ONLY)
def test_an_editor_is_refused_what_admins_do(client, editor, method, path):  # noqa: F811
    r = client.request(method, path, headers=editor, json={} if method == "patch" else None)
    assert r.status_code == 403


@pytest.mark.parametrize(
    "call",
    [
        f"remove_paper('{QLORA}')",
        "restore_paper('x')",
        f"set_paper_hidden('{QLORA}', true)",
        "merge_authors('a', 'b')",
        "undo_author_merge(1)",
        "create_account('x1', 'X', 'admin', '0123456789')",
        "update_account(1, 'admin')",
    ],
)
def test_the_database_refuses_an_editor_too(editor, call):  # noqa: F811
    """Even if the API forgot to check."""
    with as_account(editor) as conn, pytest.raises(psycopg.Error) as exc:
        conn.execute(f"SELECT {call}")
    assert exc.value.sqlstate == "SQ006"


def test_no_account_means_no_change():
    """The website's own database login can do nothing without a signed-in person."""
    for session in ("", "0" * 64):
        with psycopg.connect(TEST_EDITOR_URL) as conn, pytest.raises(psycopg.Error) as exc:
            conn.execute("SELECT set_config('scholarql.session', %s, true)", (session,))
            conn.execute("SELECT edit_paper(%s, %s)", (QLORA, '{"year": 2000}'))
        assert exc.value.sqlstate == "SQ007"


def test_an_editor_sees_and_undoes_only_their_own_edits(client, signed_in, editor, no_mongo):  # noqa: F811
    other = sign_in(client, "other-editor")
    edit(client, editor, year=2022)
    mine = my_edits(client, editor)[0]
    assert mine["changes"] == ["Year: 2023 → 2022"] and mine["made_by"] is None
    assert my_edits(client, other) == []
    undo = f"/manage/edits/{mine['edit_id']}/undo"
    assert client.post(undo, headers=other).status_code == 404

    # Somebody else's later edit is invisible, but blocks the undo with a reason
    edit(client, other, year=2021)
    assert my_edits(client, editor)[0]["can_undo"] is False
    r = client.post(undo, headers=editor)
    assert r.status_code == 409 and "edited again later" in r.json()["error"]["message"]

    # An admin sees both, with names, and can undo either
    both = my_edits(client, signed_in)
    assert [e["made_by"] for e in both[:2]] == ["Other Editor", "Test Editor"]
    r = client.post(f"/manage/edits/{both[0]['edit_id']}/undo", headers=signed_in)
    assert r.status_code == 200
    assert client.post(undo, headers=editor).status_code == 200
    assert query("SELECT publication_year FROM paper WHERE paper_id = %s", QLORA) == [(2023,)]


def test_activity_names_the_person_and_editors_see_their_own(client, signed_in, editor, no_mongo):  # noqa: F811
    edit(client, editor, year=2022)
    client.post(f"/manage/edits/{my_edits(client, editor)[0]['edit_id']}/undo", headers=editor)
    everything = client.get("/manage/activity", headers=signed_in).json()["activity"]
    assert everything[0]["account_name"] == "Test Editor"
    own = client.get("/manage/activity", headers=editor).json()["activity"]
    assert own and {a["account_name"] for a in own} == {"Test Editor"}
    assert {a["account_name"] for a in everything} > {"Test Editor"}


def test_an_editor_keeps_citations_to_hidden_papers(client, signed_in, editor, no_mongo):  # noqa: F811
    links = "SELECT cited_id FROM citation WHERE citing_id = %s ORDER BY 1"
    before = [r[0] for r in query(links, QLORA)]
    client.post(f"/manage/papers/{before[0]}/hide", headers=signed_in)
    try:
        shown = client.get(f"/manage/papers/{QLORA}", headers=editor).json()["cites"]
        assert before[0] not in [c["id"] for c in shown]
        edit(client, editor, cites=[c["id"] for c in shown][1:])
        after = [r[0] for r in query(links, QLORA)]
        assert before[0] in after and len(after) == len(before) - 1
        client.post(f"/manage/edits/{my_edits(client, editor)[0]['edit_id']}/undo", headers=editor)
        assert [r[0] for r in query(links, QLORA)] == before
    finally:
        client.post(f"/manage/hidden/{before[0]}/show", headers=signed_in)


def test_one_persons_session_does_not_leak_to_the_next_request(client, signed_in):  # noqa: F811
    """The pool reuses connections, so the session has to end with the transaction."""
    for _ in range(12):
        assert client.get("/manage/me", headers=signed_in).status_code == 200
        assert client.get("/manage/me").status_code == 401


def test_managing_accounts(client, signed_in):  # noqa: F811
    query("SELECT 1")
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("DELETE FROM account WHERE username = 'new.person'")
    body = {"username": "New.Person", "display_name": "New Person", "password": "first password"}
    r = client.post("/manage/accounts", json=body, headers=signed_in)
    assert r.status_code == 201 and "password" not in r.text
    row = next(a for a in r.json()["accounts"] if a["username"] == "new.person")
    assert row["role"] == "editor" and row["is_active"] and row["last_sign_in"] is None
    assert client.post("/manage/accounts", json=body, headers=signed_in).status_code == 409
    for bad in ({"username": "has space"}, {"password": "short"}, {"role": "owner"}):
        r = client.post("/manage/accounts", json={**body, **bad}, headers=signed_in)
        assert r.status_code == 422, bad

    person = sign_in(client, "NEW.person", "first password")
    path = f"/manage/accounts/{row['account_id']}"
    # Each of these signs the person out
    client.patch(path, json={"role": "admin"}, headers=signed_in)
    assert client.get("/manage/me", headers=person).status_code == 401
    person = sign_in(client, "new.person", "first password")
    assert client.get("/manage/me", headers=person).json()["role"] == "admin"
    client.patch(path, json={"password": "second password"}, headers=signed_in)
    assert client.get("/manage/me", headers=person).status_code == 401
    person = sign_in(client, "new.person", "second password")
    client.patch(path, json={"is_active": False}, headers=signed_in)
    assert client.get("/manage/me", headers=person).status_code == 401
    r = client.post("/manage/login", json={"username": "new.person", "password": "second password"})
    assert r.status_code == 401
    assert client.patch("/manage/accounts/999999", json={}, headers=signed_in).status_code == 404


def test_the_last_admin_cannot_be_lost():
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        admins = [r[0] for r in conn.execute("SELECT account_id FROM account WHERE role = 'admin'")]
        with pytest.raises(psycopg.Error) as exc:
            for account_id in admins:
                conn.execute("SELECT update_account(%s, p_active => false)", (account_id,))
        assert exc.value.sqlstate == "SQ003"
        conn.rollback()


def test_changing_my_password(client):  # noqa: F811
    make_account("changer", "editor")
    here, elsewhere = sign_in(client, "changer"), sign_in(client, "changer")
    path = "/manage/me/password"
    wrong = {"old_password": "wrong", "new_password": "a new password"}
    assert client.post(path, json=wrong, headers=here).status_code == 422
    right = {"old_password": PASSWORD, "new_password": "a new password"}
    assert client.post(path, json=right, headers=here).status_code == 204
    assert client.get("/manage/me", headers=here).status_code == 200
    assert client.get("/manage/me", headers=elsewhere).status_code == 401
    sign_in(client, "changer", "a new password")


def test_signing_out_ends_the_session(client):  # noqa: F811
    headers = sign_in(client, "test-editor")
    assert client.post("/manage/logout", headers=headers).status_code == 204
    assert client.get("/manage/me", headers=headers).status_code == 401


def test_an_expired_session_is_refused(client, editor):  # noqa: F811
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("UPDATE login_session SET expires_at = now() - interval '1 second'")
    assert client.get("/manage/me", headers=editor).status_code == 401


def test_too_many_wrong_passwords_lock_the_account(client):  # noqa: F811
    make_account("locked", "editor")
    wrong = {"username": "locked", "password": "wrong"}
    codes = [client.post("/manage/login", json=wrong).status_code for _ in range(11)]
    assert codes == [401] * 10 + [429]
    r = client.post("/manage/login", json={"username": "locked", "password": PASSWORD})
    assert r.status_code == 429  # the right password doesn't help while it is locked


def test_no_password_or_token_is_stored_or_logged(client):  # noqa: F811
    make_account("secretive", "editor")
    token = sign_in(client, "secretive")["Authorization"].removeprefix("Bearer ")
    hashed = query("SELECT password_hash FROM account WHERE username = 'secretive'")[0][0]
    assert hashed.startswith("$2a$10$") and PASSWORD not in hashed
    for table in ("account", "login_session", "audit_log"):
        text = str(query(f"SELECT t::text FROM {table} t"))
        assert PASSWORD not in text and token not in text
    assert "$2a$" not in str(query("SELECT t::text FROM audit_log t"))
