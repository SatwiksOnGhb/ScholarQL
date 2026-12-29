"""The Manage page's API: sign-in, adding/editing/removing papers, author identity.

Runs on the pilot PostgreSQL. MongoDB is faked, except in the last test, which needs
TEST_MONGODB_URI (any MongoDB; it uses a throwaway database).
"""

import os
from datetime import UTC, datetime

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.errors import CheckViolation

from app.config import Settings, settings
from app.db import mongo
from app.limits import limiter
from app.main import app
from app.services import embeddings, manage, search_sync
from tests.conftest import TEST_DATABASE_URL, app_on_test_database, needs_postgres

PASSWORD = "correct horse"
QLORA = "W7133233472"
TEST_MONGODB_URI = os.environ.get("TEST_MONGODB_URI")


def make_account(username, role, password=PASSWORD):
    """A fresh account, as the database owner."""
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("DELETE FROM account WHERE username = %s", (username,))
        name = username.replace("-", " ").title()
        conn.execute("SELECT create_account(%s, %s, %s, %s)", (username, name, role, password))


def sign_in(client, username, password=PASSWORD):
    r = client.post("/manage/login", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


@pytest.fixture(scope="module")
def client():
    saved = limiter.enabled
    limiter.enabled = False
    if TEST_DATABASE_URL:
        make_account("test-admin", "admin")
        make_account("test-editor", "editor")
        make_account("other-editor", "editor")
    try:
        with app_on_test_database(), TestClient(app) as c:
            yield c
    finally:
        limiter.enabled = saved


@pytest.fixture
def signed_in(client):
    return sign_in(client, "test-admin")


@pytest.fixture
def editor(client):
    return sign_in(client, "test-editor")


@pytest.fixture
def no_mongo(monkeypatch):
    """Record what would be written to MongoDB."""
    calls = []

    async def fake_sync(paper_id, author_ids, text=None):
        calls.append((paper_id, sorted(author_ids), text))
        return True

    async def fake_text(paper_id, required=False):
        return {"abstract": "kept abstract"}

    async def fake_profiles(author_ids):
        calls.append(("profiles", sorted(author_ids), None))

    monkeypatch.setattr(manage, "sync", fake_sync)
    monkeypatch.setattr(manage, "paper_text", fake_text)
    monkeypatch.setattr(manage, "sync_authors", fake_profiles)
    return calls


def query(sql, *params):
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        return conn.execute(sql, params).fetchall()


def totals():
    tables = "paper author authorship author_affiliation paper_topic citation".split()
    return [query(f"SELECT count(*) FROM {t}")[0][0] for t in tables]


# --- Sign-in ---------------------------------------------------------------------------


@needs_postgres
def test_wrong_password_is_refused(client):
    for body in (
        {"username": "test-admin", "password": "nope"},
        {"username": "no-such-person", "password": PASSWORD},
    ):
        r = client.post("/manage/login", json=body)
        assert r.status_code == 401 and "token" not in r.text
        assert r.json()["error"]["message"] == "Wrong username or password"


@needs_postgres
@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("post", "/manage/papers"),
        ("get", f"/manage/papers/{QLORA}"),
        ("patch", f"/manage/papers/{QLORA}"),
        ("delete", f"/manage/papers/{QLORA}"),
        ("get", "/manage/removed"),
        ("get", "/manage/edits"),
        ("post", "/manage/edits/1/undo"),
        ("post", "/manage/removed/L1/restore"),
        ("post", f"/manage/papers/{QLORA}/hide"),
        ("get", "/manage/hidden"),
        ("post", f"/manage/hidden/{QLORA}/show"),
        ("get", "/manage/activity"),
        ("get", "/manage/me"),
        ("post", "/manage/logout"),
        ("post", "/manage/me/password"),
        ("get", "/manage/accounts"),
        ("post", "/manage/accounts"),
        ("patch", "/manage/accounts/1"),
        ("get", "/manage/duplicates"),
        ("post", "/manage/merges"),
        ("post", "/manage/merges/1/undo"),
        ("get", "/manage/options?kind=venue&q=ab"),
    ],
)
def test_changes_need_a_valid_token(client, signed_in, method, path):
    good = signed_in["Authorization"].removeprefix("Bearer ")
    for token in (None, "", "x.y", good[:-1], good + "0", "' OR 1=1 --"):
        headers = {"Authorization": f"Bearer {token}"} if token is not None else {}
        r = client.request(method, path, headers=headers)
        assert r.status_code == 401, token


def test_connection_strings_are_stripped():
    s = Settings(mongodb_uri="mongodb://h/?w=majority\n")
    assert s.mongodb_uri == "mongodb://h/?w=majority"


# --- Papers ----------------------------------------------------------------------------


@needs_postgres
def test_add_edit_remove_restore(client, signed_in, no_mongo):
    before = totals()
    institution = query("SELECT institution_id FROM institution LIMIT 1")[0][0]
    existing = query("SELECT author_id FROM authorship WHERE paper_id = %s LIMIT 1", QLORA)[0][0]
    cited = query("SELECT cited_by_count FROM paper WHERE paper_id = %s", QLORA)[0][0]
    body = {
        "title": "  A   test paper ",
        "year": 2024,
        "authors": [
            {"name": "Zelda Q. Testperson", "institution_id": institution},
            {"author_id": existing},
        ],
        "topic_ids": ["cs.LG"],
        "cites": [QLORA],
        "arxiv_id": "2499.00001",
        "abstract": "About testing.",
    }
    r = client.post("/manage/papers", json=body, headers=signed_in)
    assert r.status_code == 201, r.text
    pid = r.json()["paper_id"]
    assert no_mongo[-1][0] == pid and no_mongo[-1][2] == {"abstract": "About testing."}
    paper = client.get(f"/papers/{pid}").json()
    assert paper["title"] == "A test paper"
    assert [a["name"] for a in paper["authors"]][0] == "Zelda Q. Testperson"
    count = "SELECT cited_by_count FROM paper WHERE paper_id = %s"
    assert query(count, QLORA)[0][0] == cited + 1

    r = client.patch(f"/manage/papers/{pid}", json={"title": "Renamed"}, headers=signed_in)
    assert r.json()["title"] == "Renamed" and no_mongo[-1][2] is None
    assert client.get(f"/papers/{pid}").json()["year"] == 2024
    bad = client.patch(f"/manage/papers/{pid}", json={"title": None}, headers=signed_in)
    assert bad.status_code == 422

    r = client.delete(f"/manage/papers/{pid}", headers=signed_in)
    assert r.status_code == 200 and r.json()["authors_removed"] == 1
    assert client.get(f"/papers/{pid}").status_code == 404
    assert totals() == before and query(count, QLORA)[0][0] == cited
    # Again: nothing to do in PostgreSQL, but MongoDB gets another try
    assert client.delete(f"/manage/papers/{pid}", headers=signed_in).status_code == 200

    removed = client.get("/manage/removed", headers=signed_in).json()["papers"]
    assert removed[0]["paper_id"] == pid
    r = client.post(f"/manage/removed/{pid}/restore", headers=signed_in)
    assert r.status_code == 200 and no_mongo[-1][2] == {"abstract": "kept abstract"}
    restored = client.get(f"/papers/{pid}").json()
    assert restored["title"] == "Renamed" and len(restored["authors"]) == 2
    assert query(count, QLORA)[0][0] == cited + 1

    client.delete(f"/manage/papers/{pid}", headers=signed_in)
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("DELETE FROM removed_paper WHERE paper_id = %s", (pid,))
    assert totals() == before
    assert client.delete(f"/manage/papers/{pid}", headers=signed_in).status_code == 404


@needs_postgres
@pytest.mark.parametrize(
    ("change", "status", "text"),
    [
        ({"cites": ["W_nope"]}, 422, "cited papers"),
        ({"venue_id": "nope"}, 422, "venue"),
        ({"topic_ids": ["nope"]}, 422, "topic"),
        ({"arxiv_id": "2305.14314"}, 409, "arXiv ID"),
        ({"arxiv_id": "not an id"}, 422, "looks like 2305.14314"),
        ({"year": 3000}, 422, "between 1900 and"),
        ({"year": datetime.now(UTC).year + 2}, 422, "between 1900 and"),
        ({"title": "Null\x00byte"}, 422, "invisible character"),
        ({"doi": "hello"}, 422, "starts with 10."),
        ({"authors": [{"name": "A. Typo", "orcid": "0000-0002-1825-0091"}]}, 422, "typing mistake"),
        ({"title": "   "}, 422, "at least 3 characters"),
        ({"authors": []}, 422, "At least 1"),
        ({"authors": [{"orcid": "0000-0002-1825-0097"}]}, 422, "needs an author_id or a name"),
        ({"authors": [{"author_id": "A_nope"}]}, 422, "authors"),
        ({"authors": [{"name": "New One", "institution_id": "nope"}]}, 422, "institution"),
    ],
)
def test_bad_papers_change_nothing(client, signed_in, no_mongo, change, status, text):
    before = totals()
    body = {"title": "Bad paper", "year": 2024, "authors": [{"name": "Nobody Q. Knows"}], **change}
    r = client.post("/manage/papers", json=body, headers=signed_in)
    assert r.status_code == status, r.text
    assert text in r.json()["error"]["message"]
    assert totals() == before and no_mongo == []


@needs_postgres
def test_a_second_paper_with_the_same_title_asks_first(client, signed_in, no_mongo):
    title, year = query("SELECT title, publication_year FROM paper WHERE paper_id = %s", QLORA)[0]
    author = query("SELECT author_id FROM authorship WHERE paper_id = %s LIMIT 1", QLORA)[0][0]
    body = {"title": f" {title.upper()} ", "year": year, "authors": [{"author_id": author}]}
    before = totals()
    r = client.post("/manage/papers", json=body, headers=signed_in)
    assert r.status_code == 409 and r.json()["error"]["code"] == "paper_exists"
    assert r.json()["error"]["details"]["paper_id"] == QLORA and totals() == before
    r = client.post("/manage/papers", json={**body, "confirm_duplicate": True}, headers=signed_in)
    assert r.status_code == 201, r.text
    pid = r.json()["paper_id"]
    client.delete(f"/manage/papers/{pid}", headers=signed_in)
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("DELETE FROM removed_paper WHERE paper_id = %s", (pid,))


@needs_postgres
@pytest.mark.parametrize(
    ("sql", "constraint"),
    [
        ("UPDATE author SET orcid = '0000-0002-1825-0091'", "author_orcid_valid"),
        ("UPDATE paper SET publication_year = 2099", "paper_year_not_future"),
    ],
)
def test_the_database_checks_even_the_owner(sql, constraint):
    with psycopg.connect(TEST_DATABASE_URL) as conn, pytest.raises(CheckViolation) as error:
        conn.execute(sql)
    assert error.value.diag.constraint_name == constraint


def test_an_error_never_repeats_a_password(client):
    r = client.post("/manage/login", json={"username": "admin", "password": "secret\x00word"})
    assert r.status_code == 422 and "secret" not in r.text


# --- Author identity -------------------------------------------------------------------


@needs_postgres
def test_existing_name_asks_who_it_is(client, signed_in, no_mongo):
    author_id, name = query("SELECT author_id, name FROM author ORDER BY author_id LIMIT 1")[0]
    body = {"title": "Whose is it", "year": 2024, "authors": [{"name": name.upper()}]}
    r = client.post("/manage/papers", json=body, headers=signed_in)
    assert r.status_code == 409 and r.json()["error"]["code"] == "author_exists"
    candidate = r.json()["error"]["details"]["candidates"][0]
    assert candidate["author_id"] == author_id and candidate["paper_count"] >= 1

    body["authors"][0]["confirm_new"] = True
    pid = client.post("/manage/papers", json=body, headers=signed_in).json()["paper_id"]
    page = client.get(f"/papers/{pid}").json()
    assert page["authors"][0]["author_id"] != author_id and page["authors"][0]["namesakes"] == 1
    found = client.get("/authors", params={"q": name}).json()["authors"]
    assert {author_id, page["authors"][0]["author_id"]} <= {a["author_id"] for a in found}
    client.delete(f"/manage/papers/{pid}", headers=signed_in)


def _links(paper_id):
    """Every row in the linked tables that belongs to a paper, scores included."""
    return [
        query(f"SELECT * FROM {table} WHERE {column} = %s ORDER BY 1, 2, 3", paper_id)
        for table, column in [
            ("authorship", "paper_id"),
            ("author_affiliation", "paper_id"),
            ("paper_topic", "paper_id"),
            ("citation", "citing_id"),
            ("citation", "cited_id"),
        ]
    ]


@needs_postgres
def test_edit_authors_topics_citations(client, signed_in, no_mongo):
    before, totals_before = _links(QLORA), totals()
    url = f"/manage/papers/{QLORA}"
    paper = client.get(url, headers=signed_in).json()
    byline = [{"author_id": a["author"]["author_id"]} for a in paper["authors"]]
    topics = [t["id"] for t in paper["topics"]]
    cites = [c["id"] for c in paper["cites"]]
    assert len(byline) >= 3 and topics

    # Sending back what is there changes nothing: affiliations and topic scores survive
    same = {"authors": byline, "topic_ids": topics, "cites": cites}
    assert client.patch(url, json=same, headers=signed_in).status_code == 200
    assert _links(QLORA) == before

    target, count = query(
        """SELECT paper_id, cited_by_count FROM paper
           WHERE paper_id <> %s AND paper_id <> ALL(%s) ORDER BY paper_id LIMIT 1""",
        QLORA,
        cites,
    )[0]
    institution = query("SELECT institution_id FROM institution LIMIT 1")[0][0]
    new = {"name": "Edith Q. Editor", "institution_ids": [institution]}
    changes = {
        "authors": [new, *reversed(byline[1:])],  # one added, one dropped, the rest reordered
        "topic_ids": [],
        "cites": [target],
        "year": 2022,
    }
    r = client.patch(url, json=changes, headers=signed_in)
    assert r.status_code == 200, r.text
    after = client.get(url, headers=signed_in).json()
    assert after["authors"][0]["author"]["name"] == "Edith Q. Editor"
    assert after["authors"][0]["institutions"][0]["id"] == institution
    ids = [a["author"]["author_id"] for a in after["authors"][1:]]
    assert ids == [a["author_id"] for a in reversed(byline[1:])]
    kept = {a["author"]["author_id"]: a["institutions"] for a in paper["authors"]}
    assert all(a["institutions"] == kept[i] for a, i in zip(after["authors"][1:], ids, strict=True))
    assert (after["year"], [t["id"] for t in after["topics"]]) == (2022, [])
    assert [c["id"] for c in after["cites"]] == [target]
    counted = "SELECT cited_by_count FROM paper WHERE paper_id = %s"
    assert query(counted, target)[0][0] == count + 1
    # MongoDB must rebuild the dropped author's profile too
    dropped = byline[0]["author_id"]
    assert dropped in no_mongo[-1][1] and set(ids) <= set(no_mongo[-1][1])
    assert query("SELECT 1 FROM edited_paper WHERE paper_id = %s", QLORA)

    # A second edit, with a new abstract; they are undone last first
    again = {"title": "Second edit", "abstract": "New abstract."}
    assert client.patch(url, json=again, headers=signed_in).status_code == 200
    assert no_mongo[-1][2] == {"abstract": "New abstract."}
    second, first = client.get("/manage/edits", headers=signed_in).json()["edits"][:2]
    assert (second["can_undo"], first["can_undo"]) == (True, False)
    assert second["changes"] == [f"Title: {paper['title']} → Second edit", "Abstract"]
    text = "; ".join(first["changes"])
    assert f"Year: {paper['year']} → 2022" in text and "added Edith Q. Editor" in text
    assert "new order" in text and "Topics: removed" in text and "Citations: added" in text

    def undo(edit):
        return client.post(f"/manage/edits/{edit['edit_id']}/undo", headers=signed_in)

    assert undo(first).status_code == 409
    assert undo(second).json()["title"] == paper["title"]
    assert no_mongo[-1][2] == {"abstract": "kept abstract"}

    # Removing and restoring the paper in between keeps its history
    client.delete(url, headers=signed_in)
    assert undo(first).status_code == 404
    client.post(f"/manage/removed/{QLORA}/restore", headers=signed_in)
    assert undo(first).status_code == 200
    # Exactly as before: order, institutions, topic scores, citation sources, no leftovers
    assert _links(QLORA) == before and totals() == totals_before
    assert client.get(url, headers=signed_in).json() == paper
    assert query(counted, target)[0][0] == count
    assert undo(first).status_code == 404
    with psycopg.connect(TEST_DATABASE_URL) as conn:
        conn.execute("DELETE FROM edited_paper WHERE paper_id = %s", (QLORA,))


@needs_postgres
def test_an_edit_that_changes_nothing_is_not_listed(client, signed_in, no_mongo):
    title = query("SELECT title FROM paper WHERE paper_id = %s", QLORA)[0][0]
    body = {"title": title, "abstract": "kept abstract"}
    r = client.patch(f"/manage/papers/{QLORA}", json=body, headers=signed_in)
    assert r.status_code == 200 and not query("SELECT 1 FROM paper_edit WHERE paper_id = %s", QLORA)


@needs_postgres
@pytest.mark.parametrize(
    ("change", "status"),
    [
        ({"cites": [QLORA]}, 422),  # itself
        ({"cites": ["W_nope"]}, 422),
        ({"topic_ids": ["nope"]}, 422),
        ({"topic_ids": None}, 422),
        ({"authors": []}, 422),
        ({"authors": [{"author_id": "A_nope"}]}, 422),
        ({"authors": [{"name": "tim DETTMERS"}]}, 409),
        ({"authors": "twice"}, 422),
    ],
)
def test_a_bad_edit_changes_nothing(client, signed_in, no_mongo, change, status):
    """The title is changed first, so it shows whether the failed edit was rolled back."""
    before = _links(QLORA), query("SELECT * FROM paper WHERE paper_id = %s", QLORA)
    if change.get("authors") == "twice":
        change = {"authors": [{"author_id": before[0][0][0][1]}] * 2}
    r = client.patch(
        f"/manage/papers/{QLORA}", json={"title": "Half done", **change}, headers=signed_in
    )
    assert r.status_code == status, r.text
    after = _links(QLORA), query("SELECT * FROM paper WHERE paper_id = %s", QLORA)
    assert after == before and no_mongo == []


@needs_postgres
def test_name_key_ignores_accents_and_punctuation():
    keys = query(
        "SELECT author_name_key(n) FROM unnest(ARRAY['Wěi Zhāng', 'WEI-ZHANG', 'J.-P. O’Neil']) n"
    )
    assert [k[0] for k in keys] == ["wei zhang", "wei zhang", "j p oneil"]


@needs_postgres
def test_merge_and_undo(client, signed_in, no_mongo):
    def add(title, **author):
        author = {"confirm_new": True, **author}
        r = client.post(
            "/manage/papers",
            json={"title": title, "year": 2024, "authors": [author]},
            headers=signed_in,
        )
        assert r.status_code == 201, r.text
        pid = r.json()["paper_id"]
        return pid, client.get(f"/papers/{pid}").json()["authors"][0]["author_id"]

    institution = query("SELECT institution_id FROM institution LIMIT 1")[0][0]
    p1, keep = add("Merge one", name="Mira Mergeable")
    p2, gone = add(
        "Merge two", name="M. Mergeable", orcid="0000-0002-1825-0097", institution_id=institution
    )
    p3, other = add("Merge three", name="Someone Else", orcid="0000-0001-5109-3700")

    def merge(a, b):
        body = {"keep_id": a, "remove_id": b}
        return client.post("/manage/merges", json=body, headers=signed_in)

    assert merge(gone, other).status_code == 409  # different ORCIDs
    assert merge(keep, keep).status_code == 422
    assert merge(keep, "A_nope").status_code == 404
    together = query("SELECT author_id FROM authorship WHERE paper_id = %s LIMIT 2", QLORA)
    r = merge(together[0][0], together[1][0])
    assert r.status_code == 409 and "together" in r.json()["error"]["message"]

    r = merge(keep, gone)
    assert r.status_code == 201, r.text
    merge_id = r.json()["merge_id"]
    author = client.get(f"/papers/{p2}").json()["authors"][0]
    assert author["author_id"] == keep and author["orcid"] == "0000-0002-1825-0097"
    assert author["institution"]["institution_id"] == institution  # the affiliation moved too
    listed = client.get("/manage/merges", headers=signed_in).json()["merges"][0]
    assert (listed["removed_name"], listed["papers_moved"]) == ("M. Mergeable", 1)
    r = merge(other, keep)
    assert r.status_code == 409  # the kept record can't disappear while it holds a merge

    # Removing and restoring a paper in between must not break the undo
    client.delete(f"/manage/papers/{p2}", headers=signed_in)
    assert client.post(f"/manage/removed/{p2}/restore", headers=signed_in).status_code == 200
    assert client.post(f"/manage/merges/{merge_id}/undo", headers=signed_in).status_code == 200
    author = client.get(f"/papers/{p2}").json()["authors"][0]
    assert author["author_id"] == gone and author["name"] == "M. Mergeable"
    assert author["institution"]["institution_id"] == institution
    assert client.get(f"/papers/{p1}").json()["authors"][0]["orcid"] is None
    for pid in (p1, p2, p3):
        client.delete(f"/manage/papers/{pid}", headers=signed_in)


@needs_postgres
def test_duplicates_and_options(client, signed_in):
    r = client.get("/manage/duplicates", params={"same_orcid": False}, headers=signed_in)
    assert r.status_code == 200 and set(r.json()) == {"pairs", "total"}
    params = {"kind": "topic", "q": "cs.lg"}
    r = client.get("/manage/options", params=params, headers=signed_in)
    assert r.json()["options"][0]["id"] == "cs.LG"


# --- MongoDB for real ------------------------------------------------------------------


class FakeModel:
    def passage_embed(self, texts):
        return [[float(len(t) % 7 + 1)] + [0.5] * 383 for t in texts]


@needs_postgres
@pytest.mark.skipif(not TEST_MONGODB_URI, reason="set TEST_MONGODB_URI to run against MongoDB")
def test_mongodb_follows_postgres(signed_in_real):
    client, headers, db = signed_in_real
    body = {
        "title": "Synced paper",
        "year": 2024,
        "abstract": "First abstract.",
        "authors": [{"name": "Synced Q. Author"}],
    }
    r = client.post("/manage/papers", json=body, headers=headers).json()
    assert r["search_updated"] is True
    pid = r["paper_id"]
    author = client.get(f"/papers/{pid}").json()["authors"][0]["author_id"]
    assert len(db.paper_content.find_one({"_id": pid})["embedding"]) == 384
    assert db.author_profiles.find_one({"_id": author})["paper_ids"] == [pid]

    client.patch(f"/manage/papers/{pid}", json={"year": 2020}, headers=headers)
    doc = db.paper_content.find_one({"_id": pid})
    assert (doc["year"], doc["abstract"]) == (2020, "First abstract.")

    # A hidden paper leaves MongoDB too, and comes back with its text
    assert client.post(f"/manage/papers/{pid}/hide", headers=headers).json()["search_updated"]
    assert db.paper_content.count_documents({"_id": pid}) == 0
    assert db.author_profiles.count_documents({"_id": author}) == 0
    assert client.post(f"/manage/hidden/{pid}/show", headers=headers).json()["search_updated"]
    assert db.paper_content.find_one({"_id": pid})["abstract"] == "First abstract."

    assert client.delete(f"/manage/papers/{pid}", headers=headers).json()["search_updated"]
    assert db.paper_content.count_documents({"_id": pid}) == 0
    assert db.author_profiles.count_documents({"_id": author}) == 0

    client.post(f"/manage/removed/{pid}/restore", headers=headers)
    assert db.paper_content.find_one({"_id": pid})["abstract"] == "First abstract."
    assert db.author_profiles.find_one({"_id": author})["name"] == "Synced Q. Author"
    client.delete(f"/manage/papers/{pid}", headers=headers)


@pytest.fixture
def signed_in_real(client, signed_in, monkeypatch):
    from pymongo import AsyncMongoClient, MongoClient

    name = "scholarql_test_manage"
    sync_client = MongoClient(TEST_MONGODB_URI)
    sync_client.drop_database(name)
    monkeypatch.setattr(settings, "mongodb_db", name)
    real = AsyncMongoClient(TEST_MONGODB_URI, type_registry=mongo.TYPE_REGISTRY, w="majority")
    monkeypatch.setattr(mongo, "_client", real)
    monkeypatch.setattr(embeddings, "_get_model", FakeModel)
    assert search_sync.settings is settings
    yield client, signed_in, sync_client[name]
    sync_client.drop_database(name)
