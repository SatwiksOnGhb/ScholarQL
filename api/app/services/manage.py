"""Adding, editing, removing and restoring papers, and merging duplicate authors.

Each change is one SQL function (db/migrations/20261229000100 to 20261229000400), so PostgreSQL
does all of it or none. This connects as scholarql_editor, which can change data only through
those functions. MongoDB is updated after the commit.
"""

import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import psycopg
from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pymongo.errors import PyMongoError

from app.db import postgres
from app.errors import ApiError
from app.models.manage import (
    Account,
    AccountCreate,
    AccountRow,
    AccountUpdate,
    Activity,
    DuplicatePair,
    DuplicatePairs,
    EditableAuthor,
    EditablePaper,
    HiddenPaper,
    LoginRequest,
    LoginResponse,
    Merge,
    MergeChange,
    MergeRequest,
    Option,
    PaperChange,
    PaperCreate,
    PaperEdit,
    PaperUpdate,
    RemovedPaper,
)
from app.services import authors
from app.services.admin_auth import identify
from app.services.paper_lookup import NOT_READY
from app.services.search_sync import paper_text, sync, sync_authors

log = logging.getLogger(__name__)

# What to tell the person when a constraint stops a change
_CONSTRAINTS = {
    "account_username_key": (409, "conflict", "That username is taken"),
    "account_username_check": (
        422,
        "validation_error",
        "A username is 2 to 30 letters, numbers, dots, dashes or underscores",
    ),
    "account_display_name_check": (422, "validation_error", "A name is 1 to 60 characters"),
    "paper_title_check": (422, "validation_error", "The title can't be blank"),
    "paper_year_not_future": (
        422,
        "validation_error",
        "The year can't be later than next year",
    ),
    "author_orcid_valid": (
        422,
        "validation_error",
        "This ORCID has a typing mistake: its last digit doesn't fit the others",
    ),
    "paper_arxiv_unique_idx": (409, "conflict", "A paper with this arXiv ID already exists"),
    "paper_doi_unique_idx": (409, "conflict", "A paper with this DOI already exists"),
    "authorship_pkey": (422, "validation_error", "The same author is listed twice"),
    "authorship_author_id_fkey": (422, "validation_error", "One of the authors doesn't exist"),
    "author_affiliation_institution_id_fkey": (422, "validation_error", "Unknown institution"),
    "paper_venue_id_fkey": (422, "validation_error", "Unknown venue"),
    "paper_topic_topic_id_fkey": (422, "validation_error", "Unknown topic"),
    "citation_check": (422, "validation_error", "A paper can't cite itself"),
    "citation_cited_id_fkey": (
        422,
        "validation_error",
        "One of the cited papers isn't in the corpus",
    ),
}


@asynccontextmanager
async def connection() -> AsyncIterator[AsyncConnection]:
    """A pooled connection that knows who is asking. Leaving the block commits; an error rolls
    everything back and becomes a message for the person."""
    try:
        async with postgres.get_editor_pool().connection(timeout=5) as conn:
            await identify(conn)
            yield conn
    except NOT_READY as exc:
        log.warning("PostgreSQL not ready: %s", exc)
        raise ApiError(503, "service_unavailable", "The paper database is unavailable") from exc
    except psycopg.Error as exc:
        if exc.sqlstate == "SQ001":
            raise await _name_taken(exc) from exc
        if exc.sqlstate == "SQ009":
            detail = json.loads(exc.diag.message_detail or "{}")
            raise ApiError(
                409, "paper_exists", exc.diag.message_primary or "", detail or None
            ) from exc
        raise _explain(exc) from exc


def _explain(exc: psycopg.Error) -> Exception:
    known = _CONSTRAINTS.get(exc.diag.constraint_name or "")
    if known:
        return ApiError(*known)
    message = exc.diag.message_primary or "The database refused this change"
    if exc.sqlstate == "P0002":
        return ApiError(404, "not_found", message)
    if exc.sqlstate == "SQ006":
        return ApiError(403, "forbidden", message)
    if exc.sqlstate == "SQ007":
        return ApiError(401, "unauthorized", message)
    if exc.sqlstate == "SQ008":
        return ApiError(429, "rate_limited", message)
    if exc.sqlstate in ("SQ002", "SQ003", "SQ004", "SQ005"):
        return ApiError(409, "conflict", message)
    if exc.sqlstate == "22023" or isinstance(exc, psycopg.IntegrityError):
        return ApiError(422, "validation_error", message)
    return exc  # not something the person did: a 500, with the details in the log


async def _name_taken(exc: psycopg.Error) -> ApiError:
    """409 with the existing authors, so the page can ask which one it is."""
    detail = json.loads(exc.diag.message_detail or "{}")
    async with postgres.get_editor_pool().connection(timeout=5) as conn:
        found = await authors.describe(conn, detail["author_ids"])
    candidates = sorted(found.values(), key=lambda a: (-a.paper_count, a.author_id))
    return ApiError(
        409,
        "author_exists",
        exc.diag.message_primary or "",
        {"name": detail["name"], "candidates": [c.model_dump() for c in candidates]},
    )


async def log_in(body: LoginRequest) -> LoginResponse:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute("SELECT * FROM log_in(%s, %s)", (body.username, body.password))
        row = await cur.fetchone()
    if row is None:  # the same answer for both, so it doesn't give away which names exist
        raise ApiError(401, "unauthorized", "Wrong username or password")
    return LoginResponse(**row)


async def log_out() -> None:
    async with connection() as conn:
        await conn.execute("SELECT log_out()")


async def who_am_i() -> Account | None:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute("SELECT * FROM current_account()")
        row = await cur.fetchone()
    return Account(**row) if row else None


async def accounts() -> list[AccountRow]:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute("SELECT * FROM account_overview ORDER BY is_active DESC, username")
        return [AccountRow(**r) for r in await cur.fetchall()]


async def create_account(body: AccountCreate) -> None:
    async with connection() as conn:
        await conn.execute(
            "SELECT create_account(%s, %s, %s, %s)",
            (body.username, body.display_name, body.role, body.password),
        )


async def update_account(account_id: int, body: AccountUpdate) -> None:
    async with connection() as conn:
        await conn.execute(
            "SELECT update_account(%s, %s, %s, %s)",
            (account_id, body.role, body.is_active, body.password),
        )


async def change_my_password(old: str, new: str) -> None:
    async with connection() as conn:
        await conn.execute("SELECT change_my_password(%s, %s)", (old, new))


async def refresh_trends(authors: bool = False) -> None:
    """Runs after the response. The trends chart stays readable meanwhile. `authors` also
    refreshes the per-author totals, which is slower."""
    try:
        async with postgres.get_editor_pool().connection(timeout=30) as conn:
            await conn.execute("SELECT refresh_public_views(%s)", (authors,))
    except psycopg.Error as exc:
        log.warning("trends not refreshed: %s", exc)


async def add_paper(body: PaperCreate) -> PaperChange:
    byline = [a.model_dump(exclude_none=True) for a in body.authors]
    async with connection() as conn:
        paper_id = (
            await (
                await conn.execute(
                    """SELECT add_paper(%s, %s, %s, p_venue_id => %s, p_topic_ids => %s,
                                        p_cites => %s, p_arxiv_id => %s, p_doi => %s,
                                        p_confirm_duplicate => %s)""",
                    (
                        body.title,
                        body.year,
                        Jsonb(byline),
                        body.venue_id or None,
                        body.topic_ids,
                        body.cites,
                        body.arxiv_id,
                        body.doi,
                        body.confirm_duplicate,
                    ),
                )
            ).fetchone()
        )[0]
        author_ids = await _authors_of(conn, paper_id)
    abstract = (body.abstract or "").strip()
    updated = await sync(paper_id, author_ids, {"abstract": abstract})
    return PaperChange(paper_id=paper_id, title=body.title, search_updated=updated)


async def _authors_of(conn: AsyncConnection, paper_id: str) -> list[str]:
    cur = await conn.execute("SELECT author_id FROM authorship WHERE paper_id = %s", (paper_id,))
    return [r[0] for r in await cur.fetchall()]


async def update_paper(paper_id: str, body: PaperUpdate) -> PaperChange:
    sent = body.model_dump(exclude_unset=True)
    for field in ("title", "year", "authors", "topic_ids", "cites"):
        if field in sent and sent[field] is None:
            raise ApiError(422, "validation_error", f"The {field} can't be empty")
    if "authors" in sent:  # a missing institution list means "keep them", so don't send null
        sent["authors"] = [{k: v for k, v in a.items() if v is not None} for a in sent["authors"]]
    new_abstract = "abstract" in sent
    abstract = (sent.pop("abstract", None) or "").strip()
    old_text = None
    if new_abstract:
        try:  # the old abstract is kept for undo, so don't go on without it
            old_text = await paper_text(paper_id, required=True)
        except PyMongoError as exc:
            log.warning("abstract not edited: %s", exc)
            raise ApiError(
                503, "service_unavailable", "The abstract can't be changed now: MongoDB is down"
            ) from exc
        if abstract == old_text.get("abstract", ""):
            new_abstract, old_text = False, None
    async with connection() as conn:
        edited = (
            await (
                await conn.execute(
                    "SELECT edit_paper(%s, %s, %s)",
                    (paper_id, Jsonb(sent), None if old_text is None else Jsonb(old_text)),
                )
            ).fetchone()
        )[0]
    if edited is None:
        raise ApiError(404, "not_found", f"Paper {paper_id} not found")
    text = {**old_text, "abstract": abstract} if new_abstract else None
    updated = await sync(paper_id, edited["author_ids"], text)
    return PaperChange(
        paper_id=paper_id,
        title=edited["title"],
        search_updated=updated,
        authors_removed=len(edited["deleted_author_ids"]),
    )


def _names(items: list[str]) -> str:
    return (
        ", ".join(items) if len(items) <= 3 else f"{', '.join(items[:2])} and {len(items) - 2} more"
    )


def _describe_edit(before: dict, after: dict, abstract: bool) -> list[str]:
    """What an edit changed, in words."""
    changes = []
    for key, label in (("title", "Title"), ("year", "Year"), ("venue", "Venue")):
        if key in before:
            old, new = (
                (state[key] or {}).get("name") if key == "venue" else state[key]
                for state in (before, after)
            )
            changes.append(f"{label}: {old or 'none'} → {new or 'none'}")
    for key, label in (("authors", "Authors"), ("topics", "Topics"), ("cites", "Citations")):
        if key not in before:
            continue
        id_key = "author_id" if key == "authors" else "id"
        old, new = ({x[id_key]: x["name"] for x in state[key]} for state in (before, after))
        added = [name for i, name in new.items() if i not in old]
        gone = [name for i, name in old.items() if i not in new]
        parts = [f"added {_names(added)}"] if added else []
        parts += [f"removed {_names(gone)}"] if gone else []
        if key == "authors":
            if [i for i in old if i in new] != [i for i in new if i in old]:
                parts.append("new order")
            where_old, where_new = (
                {x["author_id"]: x["institution_ids"] for x in state[key]}
                for state in (before, after)
            )
            if any(where_old[i] != where_new[i] for i in old if i in new):
                parts.append("institutions")
        changes.append(f"{label}: {'; '.join(parts) or 'details'}")
    if abstract:
        changes.append("Abstract")
    return changes


_EDIT_FIELDS = "edit_id", "paper_id", "title", "edited_at", "can_undo", "made_by"


async def edits(limit: int) -> list[PaperEdit]:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """SELECT e.edit_id, e.paper_id, p.title, e.before, e.after, e.edited_at,
                      e.old_content IS NOT NULL AS abstract,
                      is_latest_edit(e.edit_id) AS can_undo, a.display_name AS made_by
               FROM paper_edit e JOIN paper p USING (paper_id)
               LEFT JOIN account_overview a USING (account_id)
               ORDER BY e.edit_id DESC LIMIT %s""",
            (limit,),
        )
        return [
            PaperEdit(
                **{k: r[k] for k in _EDIT_FIELDS},
                changes=_describe_edit(r["before"], r["after"], r["abstract"]),
            )
            for r in await cur.fetchall()
        ]


async def undo_edit(edit_id: int) -> PaperChange:
    async with connection() as conn:
        undone = (await (await conn.execute("SELECT undo_paper_edit(%s)", (edit_id,))).fetchone())[
            0
        ]
    updated = await sync(undone["paper_id"], undone["author_ids"], undone["content"])
    return PaperChange(
        paper_id=undone["paper_id"],
        title=undone["title"],
        search_updated=updated,
        authors_removed=len(undone["deleted_author_ids"]),
    )


async def editable(paper_id: str) -> EditablePaper:
    async with connection() as conn:
        async with conn.cursor(row_factory=dict_row) as cur:
            await cur.execute(
                """SELECT p.paper_id, p.title, p.publication_year AS year,
                          CASE WHEN v.venue_id IS NOT NULL
                               THEN jsonb_build_object('id', v.venue_id, 'name', v.name)
                          END AS venue,
                          ARRAY(SELECT jsonb_build_object('id', t.topic_id, 'name', t.name)
                                FROM paper_topic pt JOIN topic t USING (topic_id)
                                WHERE pt.paper_id = p.paper_id
                                ORDER BY pt.is_primary DESC, pt.relevance DESC NULLS LAST, t.name)
                              AS topics,
                          ARRAY(SELECT jsonb_build_object('id', c.paper_id, 'name', c.title)
                                FROM citation ci JOIN paper c ON c.paper_id = ci.cited_id
                                WHERE ci.citing_id = p.paper_id ORDER BY c.title, c.paper_id)
                              AS cites,
                          ARRAY(SELECT jsonb_build_object('author_id', au.author_id, 'institutions',
                                    ARRAY(SELECT jsonb_build_object('id', i.institution_id,
                                                                    'name', i.name)
                                          FROM author_affiliation af
                                          JOIN institution i USING (institution_id)
                                          WHERE af.paper_id = au.paper_id
                                            AND af.author_id = au.author_id ORDER BY i.name))
                                FROM authorship au WHERE au.paper_id = p.paper_id
                                ORDER BY au.author_order) AS byline
                   FROM paper p LEFT JOIN venue v USING (venue_id) WHERE p.paper_id = %s""",
                (paper_id,),
            )
            row = await cur.fetchone()
        if row is None:
            raise ApiError(404, "not_found", f"Paper {paper_id} not found")
        byline = row.pop("byline")
        found = await authors.describe(conn, [a["author_id"] for a in byline])
    return EditablePaper(
        **row,
        abstract=(await paper_text(paper_id)).get("abstract"),
        authors=[
            EditableAuthor(author=found[a["author_id"]], institutions=a["institutions"])
            for a in byline
        ],
    )


async def remove_paper(paper_id: str) -> PaperChange:
    text = await paper_text(paper_id)
    async with connection() as conn:
        removed = (
            await (
                await conn.execute("SELECT remove_paper(%s, %s)", (paper_id, Jsonb(text)))
            ).fetchone()
        )[0]
        if removed is None:
            # Already removed: finish the MongoDB side in case it failed last time
            row = await (
                await conn.execute(
                    """SELECT title, ARRAY(SELECT x->>'author_id'
                                           FROM jsonb_array_elements(snapshot->'authors') AS x)
                       FROM removed_paper WHERE paper_id = %s""",
                    (paper_id,),
                )
            ).fetchone()
            if row is None:
                raise ApiError(404, "not_found", f"Paper {paper_id} not found")
            removed = {"title": row[0], "author_ids": row[1], "deleted_author_ids": []}
    updated = await sync(paper_id, removed["author_ids"])
    return PaperChange(
        paper_id=paper_id,
        title=removed["title"],
        search_updated=updated,
        authors_removed=len(removed["deleted_author_ids"]),
    )


async def restore_paper(paper_id: str) -> PaperChange:
    async with connection() as conn:
        restored = (await (await conn.execute("SELECT restore_paper(%s)", (paper_id,))).fetchone())[
            0
        ]
    if restored is None:
        raise ApiError(404, "not_found", f"No removed paper {paper_id}")
    updated = await sync(paper_id, restored["author_ids"], restored["content"])
    return PaperChange(paper_id=paper_id, title=restored["title"], search_updated=updated)


async def removed_papers(limit: int) -> list[RemovedPaper]:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """SELECT paper_id, title, removed_at FROM removed_paper
               ORDER BY removed_at DESC, paper_id LIMIT %s""",
            (limit,),
        )
        return [RemovedPaper(**r) for r in await cur.fetchall()]


async def hide_paper(paper_id: str) -> PaperChange:
    """Hide a paper from everyone but the editor. It leaves MongoDB too, because row-level
    security can't protect a copy there; its text is kept in PostgreSQL until it is shown."""
    try:
        text = await paper_text(paper_id, required=True)
    except PyMongoError as exc:
        log.warning("paper not hidden: %s", exc)
        raise ApiError(
            503, "service_unavailable", "The paper can't be hidden now: MongoDB is down"
        ) from exc
    return await _set_hidden(paper_id, True, text)


async def show_paper(paper_id: str) -> PaperChange:
    return await _set_hidden(paper_id, False, {})


async def _set_hidden(paper_id: str, hidden: bool, text: dict) -> PaperChange:
    async with connection() as conn:
        done = (
            await (
                await conn.execute(
                    "SELECT set_paper_hidden(%s, %s, %s)", (paper_id, hidden, Jsonb(text))
                )
            ).fetchone()
        )[0]
    if done is None:
        raise ApiError(404, "not_found", f"Paper {paper_id} not found")
    updated = await sync(paper_id, done["author_ids"], done["content"])
    return PaperChange(paper_id=paper_id, title=done["title"], search_updated=updated)


async def hidden_papers(limit: int) -> list[HiddenPaper]:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """SELECT h.paper_id, p.title, h.hidden_at
               FROM hidden_paper h JOIN paper p USING (paper_id)
               ORDER BY h.hidden_at DESC, h.paper_id LIMIT %s""",
            (limit,),
        )
        return [HiddenPaper(**r) for r in await cur.fetchall()]


# What the audited tables are called on the Manage page
_ROW_WORDS = {
    "paper": "paper details",
    "author": "author records",
    "authorship": "byline",
    "author_affiliation": "institutions",
    "paper_topic": "topics",
    "citation": "citations",
}


def _activity_kind(changes: list[dict]) -> str:
    """One word for a whole transaction, which can touch rows in many tables."""
    done = {(c["table"], c["action"]) for c in changes}
    actions = {action for _, action in done}
    for action, kind in (
        ("SIGN-IN", "signed_in"),
        ("SIGN-IN FAILED", "sign_in_failed"),
        ("BULK LOAD", "bulk_load"),
    ):
        if action in actions:
            return kind
    for table, inserted, deleted in (
        ("author_merge", "merged", "unmerged"),
        ("hidden_paper", "hidden", "shown"),
        ("paper", "added", "removed"),
    ):
        if (table, "INSERT") in done:
            return inserted
        if (table, "DELETE") in done:
            return deleted
    return "account" if any(table == "account" for table, _ in done) else "changed"


async def activity(limit: int) -> list[Activity]:
    """The latest transactions, from the recent_activity view (audit_log itself is off limits)."""
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """SELECT changed_at, transaction_id, db_role, account_name, subject, changes, row_count
               FROM recent_activity ORDER BY changed_at DESC, transaction_id DESC LIMIT %s""",
            (limit,),
        )
        rows = await cur.fetchall()
    return [
        Activity(
            transaction_id=r["transaction_id"],
            changed_at=r["changed_at"],
            db_role=r["db_role"],
            account_name=r["account_name"],
            subject=r["subject"] or "",
            row_count=r["row_count"],
            kind=_activity_kind(r["changes"]),
            changes=sorted(
                {_ROW_WORDS[t] for c in r["changes"] if (t := c["table"]) in _ROW_WORDS}
            ),
        )
        for r in rows
    ]


_OPTIONS = {
    "venue": ("venue", "venue_id", "paper"),
    "institution": ("institution", "institution_id", "author_affiliation"),
    "topic": ("topic", "topic_id", "paper_topic"),
}


async def options(kind: str, q: str, limit: int) -> list[Option]:
    """Venues, institutions or topics whose name contains `q`, most used first."""
    table, key, used_in = _OPTIONS[kind]  # fixed names, never user input
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            f"""SELECT t.{key} AS id, t.name,
                       (SELECT count(DISTINCT u.paper_id) FROM {used_in} u
                        WHERE u.{key} = t.{key}) AS paper_count
                FROM {table} t WHERE strpos(lower(t.name), lower(%s)) > 0
                ORDER BY lower(t.name) = lower(%s) DESC, paper_count DESC, t.{key} LIMIT %s""",
            (q, q, limit),
        )
        return [Option(**r) for r in await cur.fetchall()]


async def duplicates(same_orcid: bool, limit: int, offset: int) -> DuplicatePairs:
    async with connection() as conn:
        async with conn.cursor(row_factory=dict_row) as cur:
            # The view is a snapshot, so skip authors who have been merged or removed since
            await cur.execute(
                """SELECT c.*, count(*) OVER () AS total
                   FROM author_duplicate_candidate c
                   JOIN author a ON a.author_id = c.author_a
                   JOIN author b ON b.author_id = c.author_b
                   WHERE c.same_orcid = %s
                   ORDER BY c.shared_coauthors DESC, c.shared_institutions DESC, author_a, author_b
                   LIMIT %s OFFSET %s""",
                (same_orcid, limit, offset),
            )
            rows = await cur.fetchall()
        ids = [r[side] for r in rows for side in ("author_a", "author_b")]
        found = await authors.describe(conn, ids)
    return DuplicatePairs(
        pairs=[
            DuplicatePair(
                a=found[r["author_a"]],
                b=found[r["author_b"]],
                same_orcid=r["same_orcid"],
                shared_coauthors=r["shared_coauthors"],
                shared_institutions=r["shared_institutions"],
            )
            for r in rows
        ],
        total=rows[0]["total"] if rows else 0,
    )


async def _sync_profiles(author_ids: list[str]) -> bool:
    try:
        await sync_authors(author_ids)
        return True
    except PyMongoError as exc:
        log.warning("author profiles not updated: %s", exc)
        return False


async def merge(body: MergeRequest) -> MergeChange:
    async with connection() as conn:
        merge_id = (
            await (
                await conn.execute(
                    "SELECT merge_authors(%s, %s, %s)", (body.keep_id, body.remove_id, body.reason)
                )
            ).fetchone()
        )[0]
    updated = await _sync_profiles([body.keep_id, body.remove_id])
    return MergeChange(merge_id=merge_id, search_updated=updated)


async def undo_merge(merge_id: int) -> MergeChange:
    async with connection() as conn:
        kept, restored = await (
            await conn.execute("SELECT * FROM undo_author_merge(%s)", (merge_id,))
        ).fetchone()
    return MergeChange(merge_id=merge_id, search_updated=await _sync_profiles([kept, restored]))


async def merges(limit: int) -> list[Merge]:
    async with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """SELECT m.merge_id, m.kept_id, a.name AS kept_name, m.removed_id, m.removed_name,
                      m.merged_at,
                      (SELECT count(*) FROM author_merge_paper mp WHERE mp.merge_id = m.merge_id)
                          AS papers_moved
               FROM author_merge m JOIN author a ON a.author_id = m.kept_id
               ORDER BY m.merged_at DESC, m.merge_id DESC LIMIT %s""",
            (limit,),
        )
        return [Merge(**r) for r in await cur.fetchall()]
