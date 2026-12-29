"""Keep MongoDB (search text, vectors, author profiles) in step with a change in PostgreSQL.

PostgreSQL commits first and is the source of truth. The two databases can't share one
transaction, so if MongoDB is unreachable the change still stands and the caller reports
search_updated = False; doing the same change again repairs it.

It reads PostgreSQL as the public role on purpose: a hidden paper looks like one that is gone,
so it leaves MongoDB and its authors' profiles too.
"""

import logging

import numpy as np
from bson.binary import Binary, BinaryVectorDtype
from psycopg.rows import dict_row
from pymongo import DeleteOne, ReplaceOne
from pymongo.errors import PyMongoError

from app.config import settings
from app.db import mongo, postgres
from app.services.embeddings import embed_paper

log = logging.getLogger(__name__)


def _stored(vector: list[float]) -> list[float] | Binary:
    """Atlas holds packed float32 vectors to fit the free tier (jobs/copy_to_atlas.py); the
    local database holds plain arrays, which is all its validator accepts."""
    if "mongodb.net" in settings.mongodb_uri:
        return Binary.from_vector(vector, BinaryVectorDtype.FLOAT32)
    return vector


async def paper_text(paper_id: str, required: bool = False) -> dict:
    """The abstract and TLDR kept for a paper. If MongoDB doesn't answer: {}, or the error if
    they are `required`."""
    try:
        doc = await mongo.get_db().paper_content.find_one(
            {"_id": paper_id}, {"_id": 0, "abstract": 1, "tldr": 1}
        )
        return {k: v for k, v in (doc or {}).items() if v}
    except PyMongoError as exc:
        if required:
            raise
        log.warning("could not read paper_content: %s", exc)
        return {}


async def sync(paper_id: str, author_ids: list[str], text: dict | None = None) -> bool:
    """Make MongoDB match PostgreSQL for one paper and these authors. `text` holds a new
    abstract (and TLDR); None keeps the stored one. Returns whether it worked."""
    try:
        await _sync_paper(paper_id, text)
        await sync_authors(author_ids)
        return True
    except PyMongoError as exc:
        log.warning("MongoDB not updated for %s: %s", paper_id, exc)
        return False


async def _sync_paper(paper_id: str, text: dict | None) -> None:
    content = mongo.get_db().paper_content
    async with postgres.get_pool().connection() as conn:
        paper = await (
            await conn.execute(
                "SELECT title, publication_year, venue_id FROM paper WHERE paper_id = %s",
                (paper_id,),
            )
        ).fetchone()
    if text is None:
        text = await paper_text(paper_id)
    # No abstract means nothing to search by, as in the embedding job; the year is required
    if paper is None or not text.get("abstract") or paper[1] is None:
        await content.delete_one({"_id": paper_id})
        return
    title, year, venue_id = paper
    vector = await embed_paper(title, text["abstract"])
    await content.replace_one(
        {"_id": paper_id},
        {
            "_id": paper_id,
            "abstract": text["abstract"],
            "tldr": text.get("tldr"),
            "embedding": _stored(vector),
            "year": year,
            "venue_id": venue_id,
        },
        upsert=True,
    )


async def sync_authors(author_ids: list[str]) -> None:
    """Rebuild these authors' profiles the way jobs/embed/build_authors.py does: the mean of
    their papers' vectors, with the institution on their latest paper. Authors who are gone,
    or have no paper with an abstract, lose their profile."""
    if not author_ids:
        return
    async with postgres.get_pool().connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """SELECT a.author_id, a.name, au.paper_id,
                      (SELECT min(af.institution_id) FROM author_affiliation af
                       WHERE af.paper_id = au.paper_id AND af.author_id = au.author_id)
                          AS institution_id
               FROM author a JOIN authorship au USING (author_id) JOIN paper p USING (paper_id)
               WHERE a.author_id = ANY(%s)
               ORDER BY p.publication_year NULLS FIRST, au.paper_id""",
            (author_ids,),
        )
        rows = await cur.fetchall()

    db = mongo.get_db()
    vectors = {
        d["_id"]: np.asarray(d["embedding"], dtype=np.float32)
        async for d in db.paper_content.find(
            {"_id": {"$in": list({r["paper_id"] for r in rows})}, "embedding": {"$exists": True}},
            {"embedding": 1},
        )
    }
    profiles: dict[str, dict] = {}
    for r in rows:
        if r["paper_id"] not in vectors:
            continue
        p = profiles.setdefault(
            r["author_id"],
            {"_id": r["author_id"], "name": r["name"], "institution_id": None, "paper_ids": []},
        )
        p["paper_ids"].append(r["paper_id"])
        p["institution_id"] = r["institution_id"] or p["institution_id"]

    ops: list[ReplaceOne | DeleteOne] = []
    for author_id in set(author_ids):
        profile = profiles.get(author_id)
        if profile is None:
            ops.append(DeleteOne({"_id": author_id}))
            continue
        mean = np.mean([vectors[pid] for pid in profile["paper_ids"]], axis=0)
        mean /= np.linalg.norm(mean)
        profile["embedding"] = _stored([float(x) for x in mean])
        ops.append(ReplaceOne({"_id": author_id}, profile, upsert=True))
    await db.author_profiles.bulk_write(ops, ordered=False)
