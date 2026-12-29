-- The public login: website pages and generated SQL. SELECT only, visible papers only.
-- What it may read is in apply_role_grants() (db/migrations/20261229000400_security.sql).
\set ON_ERROR_STOP on
\getenv reader_password SCHOLARQL_READER_PASSWORD
SELECT format('CREATE ROLE scholarql_reader LOGIN PASSWORD %L', :'reader_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scholarql_reader')
\gexec
SELECT format('ALTER ROLE scholarql_reader LOGIN PASSWORD %L', :'reader_password')
\gexec

ALTER ROLE scholarql_reader SET default_transaction_read_only = on;
ALTER ROLE scholarql_reader SET statement_timeout = '8s';
ALTER ROLE scholarql_reader SET idle_in_transaction_session_timeout = '15s';
SELECT format('GRANT CONNECT ON DATABASE %I TO scholarql_reader', current_database())
\gexec
CALL apply_role_grants();
