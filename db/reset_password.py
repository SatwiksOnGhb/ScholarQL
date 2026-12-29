"""Set a new password for a Manage account when no admin can sign in any more.

    uv run --project pipeline python db/reset_password.py admin          # local
    uv run --project pipeline python db/reset_password.py admin --neon   # live site

It connects as the database owner, so it only works for somebody who has the .env file. An admin
who can still sign in should use Manage -> Accounts instead.
"""

from __future__ import annotations

import argparse
import getpass
import os
import sys

import psycopg
from dotenv import load_dotenv
from upgrade import ROOT, local_dsn


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("username")
    parser.add_argument("--neon", action="store_true", help="use NEON_DATABASE_URL from .env")
    args = parser.parse_args()
    load_dotenv(ROOT / ".env")
    dsn = os.environ.get("NEON_DATABASE_URL") if args.neon else local_dsn()
    if not dsn:
        sys.exit("Set NEON_DATABASE_URL in .env first.")
    password = getpass.getpass("New password (nothing shows while you type): ")
    if password != getpass.getpass("The same again: "):
        sys.exit("They don't match. Nothing was changed.")
    with psycopg.connect(dsn, connect_timeout=20) as conn:
        row = conn.execute(
            "SELECT account_id FROM account WHERE username = %s", (args.username.lower(),)
        ).fetchone()
        if row is None:
            sys.exit(f"There is no account called {args.username}.")
        try:
            conn.execute(
                "SELECT update_account(%s, p_active => true, p_password => %s)", (row[0], password)
            )
        except psycopg.Error as exc:
            sys.exit(exc.diag.message_primary or "The database refused it.")
    print(f"Done. {args.username} can sign in with the new password.")


if __name__ == "__main__":
    main()
