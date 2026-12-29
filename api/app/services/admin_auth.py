"""Who is using the Manage page.

PostgreSQL decides who somebody is and what they may do (db/migrations/20261229000500_accounts.sql).
This only carries the session token from the request to the database. Every manage query sends it
along, and the functions and row-level security there look it up.
"""

from contextvars import ContextVar

from psycopg import AsyncConnection

session_token: ContextVar[str] = ContextVar("session_token", default="")  # one per request


async def identify(conn: AsyncConnection) -> None:
    """For this transaction only (`true`), because the pool hands the connection to others."""
    await conn.execute("SELECT set_config('scholarql.session', %s, true)", (session_token.get(),))
