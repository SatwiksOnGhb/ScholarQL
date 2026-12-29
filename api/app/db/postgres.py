"""PostgreSQL connection pools (psycopg 3, async), one for each database role.

`get_pool()` logs in as the read-only role: public pages, where row-level security leaves out
hidden papers. `get_editor_pool()` is for the Manage page only. Neither is the owner.
Routes get a read-only connection with `conn: AsyncConnection = Depends(get_conn)`.
"""

from collections.abc import AsyncIterator

from psycopg import AsyncConnection
from psycopg.rows import tuple_row
from psycopg_pool import AsyncConnectionPool

from app.config import settings

_pool: AsyncConnectionPool | None = None
_editor_pool: AsyncConnectionPool | None = None


async def _reset(conn: AsyncConnection) -> None:
    """Give every borrowed connection the default tuple rows again. The papers router sets
    dict rows on its connection; without this, the next borrower (search titles, venue list,
    reviewer finder) would get dicts and unpack their keys instead of their values."""
    conn.row_factory = tuple_row


async def open_pool() -> None:
    global _pool, _editor_pool
    reader = settings.scholarql_database_url or settings.database_url
    editor = settings.editor_database_url or settings.database_url
    _pool = AsyncConnectionPool(reader, min_size=1, max_size=10, open=False, reset=_reset)
    _editor_pool = AsyncConnectionPool(editor, min_size=0, max_size=4, open=False, reset=_reset)
    # Doesn't wait for a first connection, so the API still starts if Postgres is down
    await _pool.open(wait=False)
    await _editor_pool.open(wait=False)


async def close_pool() -> None:
    global _pool, _editor_pool
    for pool in (_pool, _editor_pool):
        if pool is not None:
            await pool.close()
    _pool = _editor_pool = None


def get_pool() -> AsyncConnectionPool:
    if _pool is None:
        raise RuntimeError("Postgres pool is not open")
    return _pool


def get_editor_pool() -> AsyncConnectionPool:
    """Only for routes behind the admin sign-in."""
    if _editor_pool is None:
        raise RuntimeError("Postgres pool is not open")
    return _editor_pool


async def get_conn() -> AsyncIterator[AsyncConnection]:
    """FastAPI dependency: borrow a connection for the length of one request."""
    async with get_pool().connection() as conn:
        yield conn


async def ping() -> bool:
    try:
        async with get_pool().connection(timeout=2) as conn:
            await conn.execute("SELECT 1")
        return True
    except Exception:
        return False
