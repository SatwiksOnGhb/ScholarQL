#!/bin/sh
# The Manage page's role: reads everything it shows, changes data only through functions.
SCHOLARQL_EDITOR_PASSWORD="${SCHOLARQL_EDITOR_PASSWORD:-scholarql_editor}" \
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -f /scholarql-db/roles/editor.sql || exit 1
