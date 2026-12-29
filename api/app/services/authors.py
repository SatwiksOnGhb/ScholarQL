"""Author lookups that tell people with the same name apart (PostgreSQL)."""

from psycopg import AsyncConnection
from psycopg.rows import dict_row

from app.models.manage import AuthorMatch

# %s is a list of author IDs. Institution and title come from the most recent paper.
_DETAILS = """
SELECT a.author_id, a.name, a.orcid, latest.title AS latest_paper,
       latest.institution_name,
       (SELECT count(*) FROM authorship au WHERE au.author_id = a.author_id) AS paper_count
FROM author a
LEFT JOIN LATERAL (
    SELECT p.title,
           (SELECT i.name
            FROM author_affiliation af JOIN institution i USING (institution_id)
            WHERE af.paper_id = au.paper_id AND af.author_id = au.author_id
            ORDER BY af.institution_id LIMIT 1) AS institution_name
    FROM authorship au JOIN paper p USING (paper_id)
    WHERE au.author_id = a.author_id
    ORDER BY p.publication_year DESC NULLS LAST, p.paper_id LIMIT 1
) latest ON true
WHERE a.author_id = ANY(%s)
"""


async def describe(conn: AsyncConnection, author_ids: list[str]) -> dict[str, AuthorMatch]:
    async with conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(_DETAILS, (author_ids,))
        return {r["author_id"]: AuthorMatch(**r) for r in await cur.fetchall()}


async def find(conn: AsyncConnection, q: str, limit: int) -> list[AuthorMatch]:
    """Authors by ORCID, or by name with accents and case ignored. Exact names first, then
    names that contain the text, most papers first."""
    async with conn.cursor(row_factory=dict_row) as cur:
        await cur.execute(
            """WITH hit AS (
                   SELECT author_id, true AS exact FROM author
                   WHERE author_name_key(name) = author_name_key(%(q)s) OR orcid = upper(%(q)s)
                   UNION
                   (SELECT author_id, false FROM author
                    WHERE name ILIKE %(like)s AND author_name_key(name) <> author_name_key(%(q)s)
                    LIMIT 500)
               )
               SELECT hit.author_id FROM hit
               LEFT JOIN authorship au USING (author_id)
               GROUP BY hit.author_id, hit.exact
               ORDER BY hit.exact DESC, count(au.paper_id) DESC, hit.author_id
               LIMIT %(limit)s""",
            {"q": q, "like": f"%{_escape_like(q)}%", "limit": limit},
        )
        ids = [r["author_id"] for r in await cur.fetchall()]
    found = await describe(conn, ids)
    return [found[i] for i in ids]


def _escape_like(text: str) -> str:
    return text.replace("\\", r"\\").replace("%", r"\%").replace("_", r"\_")
