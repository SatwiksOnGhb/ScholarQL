#!/bin/sh
# The first account for the Manage page, so somebody can sign in and add the others.
psql -v ON_ERROR_STOP=1 -q --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v password="${ADMIN_PASSWORD:-scholarql-admin}" <<'EOSQL' || exit 1
SELECT create_account('admin', 'Admin', 'admin', :'password')
WHERE NOT EXISTS (SELECT 1 FROM account);
EOSQL
