"""Shared fixtures. Tests marked `needs_postgres` run against a real PostgreSQL with A's schema
and the pilot seed (CI starts one; locally: `docker compose up postgres`, then
TEST_DATABASE_URL=postgresql://scholarql:scholarql@localhost:5432/scholarql uv run pytest).
"""

import os
from contextlib import contextmanager

import pytest

from app.config import settings

TEST_DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
# A's read-only role, as B's engine uses it in production; defaults to the owner connection
TEST_READER_URL = os.environ.get("TEST_READER_URL") or TEST_DATABASE_URL

# The Manage page's role; defaults to the owner connection
TEST_EDITOR_URL = os.environ.get("TEST_EDITOR_URL") or TEST_DATABASE_URL

needs_postgres = pytest.mark.skipif(
    not TEST_DATABASE_URL, reason="set TEST_DATABASE_URL to a database with the pilot seed"
)


@contextmanager
def app_on_test_database():
    """Point the API at the test database, with the same separate roles as in production."""
    names = "database_url", "scholarql_database_url", "editor_database_url"
    saved = [getattr(settings, n) for n in names]
    if TEST_DATABASE_URL:
        urls = TEST_DATABASE_URL, TEST_READER_URL, TEST_EDITOR_URL
        for name, url in zip(names, urls, strict=True):
            setattr(settings, name, url)
    try:
        yield
    finally:
        for name, value in zip(names, saved, strict=True):
            setattr(settings, name, value)
