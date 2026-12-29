-- The Manage page's login. It can read everything it shows, but change data only through the
-- functions apply_role_grants() lists (db/migrations/20261229000400_security.sql).
\set ON_ERROR_STOP on
\getenv editor_password SCHOLARQL_EDITOR_PASSWORD
SELECT format('CREATE ROLE scholarql_editor LOGIN PASSWORD %L', :'editor_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scholarql_editor')
\gexec
SELECT format('ALTER ROLE scholarql_editor LOGIN PASSWORD %L', :'editor_password')
\gexec

ALTER ROLE scholarql_editor SET statement_timeout = '30s';
ALTER ROLE scholarql_editor SET idle_in_transaction_session_timeout = '30s';
SELECT format('GRANT CONNECT ON DATABASE %I TO scholarql_editor', current_database())
\gexec
CALL apply_role_grants();
