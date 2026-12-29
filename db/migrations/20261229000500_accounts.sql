-- migrate:up

-- Accounts for the Manage page. Visitors still need none.
--   editor   adds and edits papers, and undoes their own edits
--   admin    everything: also remove, hide, merge, undo anyone's edits, and manage accounts
--
-- The website logs in to PostgreSQL as scholarql_editor for everyone, so the database has to know
-- which person is behind each request. The API passes the person's session token along, and the
-- functions below look it up. The API can't just claim to be somebody: without a valid token
-- there is no account, and no change.

CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- crypt() for password hashes, gen_random_bytes()

CREATE TABLE account (
    account_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9][a-z0-9._-]{1,29}$'),
    display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 60),
    role text NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'admin')),
    password_hash text NOT NULL CHECK (password_hash LIKE '$2a$%'),  -- bcrypt, never the password
    is_active boolean NOT NULL DEFAULT true,
    failed_logins smallint NOT NULL DEFAULT 0,
    locked_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Only a hash of each token is stored, so reading this table doesn't let anyone sign in.
CREATE TABLE login_session (
    token_hash bytea PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES account(account_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX login_session_account_idx ON login_session(account_id);

-- ---------------------------------------------------------------------------------------
-- 1. Who is asking?
-- ---------------------------------------------------------------------------------------

CREATE FUNCTION token_hash(p_token text) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT sha256(convert_to(p_token, 'UTF8')); $$;

-- The owner runs migrations, data loads and the demos without an account
CREATE FUNCTION is_owner_login() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT pg_has_role(session_user,
        (SELECT relowner FROM pg_class WHERE oid = 'public.account'::regclass), 'MEMBER');
$$;

-- The API sets scholarql.session to the token for one transaction. No row = not signed in.
CREATE FUNCTION current_account()
RETURNS TABLE(account_id bigint, username text, display_name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT a.account_id, a.username, a.display_name, a.role
    FROM login_session s JOIN account a USING (account_id)
    WHERE s.token_hash = token_hash(nullif(current_setting('scholarql.session', true), ''))
      AND s.expires_at > now() AND a.is_active;
$$;

CREATE FUNCTION current_account_id() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT account_id FROM current_account();
$$;

CREATE FUNCTION is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT is_owner_login() OR EXISTS (SELECT 1 FROM current_account() WHERE role = 'admin');
$$;

--   SQ006  this account may not do that
--   SQ007  not signed in
CREATE FUNCTION require_account(p_role text DEFAULT 'editor') RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF is_owner_login() THEN
        RETURN;
    END IF;
    IF current_account_id() IS NULL THEN
        RAISE EXCEPTION 'Sign in to make changes' USING ERRCODE = 'SQ007';
    END IF;
    IF p_role = 'admin' AND NOT is_admin() THEN
        RAISE EXCEPTION 'Only an admin can do this' USING ERRCODE = 'SQ006';
    END IF;
END;
$$;

-- ---------------------------------------------------------------------------------------
-- 2. The audit log now names the person
-- ---------------------------------------------------------------------------------------

-- No foreign key and a copy of the name: the log must stay true whatever happens to an account
ALTER TABLE audit_log ADD COLUMN account_id bigint, ADD COLUMN account_name text;
ALTER TABLE audit_log ALTER COLUMN account_id SET DEFAULT current_account_id();
CREATE FUNCTION current_account_name() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT display_name FROM current_account();
$$;
ALTER TABLE audit_log ALTER COLUMN account_name SET DEFAULT current_account_name();

-- As before, but a password hash is never written to the log, only that it changed
CREATE OR REPLACE FUNCTION write_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    old_row jsonb;
    new_row jsonb;
    changed text[];
    id text;
BEGIN
    -- Loading 50,000 papers would write over a million entries. start_bulk_load() records it
    -- as one instead. Only the owner can use this: for any other login the setting is ignored.
    IF current_setting('scholarql.bulk_load', true) = 'on' AND pg_has_role(
        session_user, (SELECT relowner FROM pg_class WHERE oid = TG_RELID), 'MEMBER') THEN
        RETURN NULL;
    END IF;

    IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;
    SELECT string_agg(coalesce(new_row, old_row)->>TG_ARGV[i], ' / ' ORDER BY i) INTO id
    FROM generate_series(0, TG_NARGS - 1) AS i;
    IF TG_OP = 'UPDATE' THEN
        SELECT array_agg(key) INTO changed
        FROM jsonb_each(new_row) WHERE value IS DISTINCT FROM old_row->key;
        IF changed IS NULL THEN
            RETURN NULL;
        END IF;
        SELECT jsonb_object_agg(key, value) INTO old_row
        FROM jsonb_each(old_row) WHERE key = ANY(changed);
        SELECT jsonb_object_agg(key, value) INTO new_row
        FROM jsonb_each(new_row) WHERE key = ANY(changed);
    END IF;
    IF old_row ? 'password_hash' THEN
        old_row := old_row || '{"password_hash": "(not logged)"}';
    END IF;
    IF new_row ? 'password_hash' THEN
        new_row := new_row || '{"password_hash": "(not logged)"}';
    END IF;
    INSERT INTO audit_log (action, table_name, row_id, old_values, new_values)
    VALUES (TG_OP, TG_TABLE_NAME, id, old_row, new_row);
    RETURN NULL;
END;
$$;
CREATE TRIGGER audit AFTER INSERT OR DELETE
    OR UPDATE OF username, display_name, role, is_active, password_hash ON account
FOR EACH ROW EXECUTE FUNCTION write_audit('username');

-- An admin sees every entry, an editor only their own
DROP VIEW recent_activity;
CREATE VIEW recent_activity WITH (security_barrier = true) AS
SELECT changed_at, transaction_id, db_role, account_name,
       coalesce(
           min(coalesce(new_values, old_values)->>'title') FILTER (WHERE table_name = 'paper'),
           min(coalesce(new_values, old_values)->>'removed_name')
               FILTER (WHERE table_name = 'author_merge'),
           min(new_values->>'what') FILTER (WHERE action = 'BULK LOAD'),
           (SELECT p.title FROM paper p WHERE p.paper_id = min(split_part(row_id, ' / ', 1))
                FILTER (WHERE table_name IN ('paper', 'hidden_paper', 'authorship',
                                             'author_affiliation', 'paper_topic', 'citation'))),
           min(row_id)) AS subject,
       jsonb_agg(DISTINCT jsonb_build_object('table', table_name, 'action', action)) AS changes,
       count(*) AS row_count
FROM audit_log
WHERE (SELECT is_admin()) OR account_id = (SELECT current_account_id())
GROUP BY changed_at, transaction_id, db_role, account_name;

-- ---------------------------------------------------------------------------------------
-- 3. Row-level security per person
-- ---------------------------------------------------------------------------------------

-- Hidden papers: admins only now, not everyone who can open the Manage page
ALTER POLICY visible_papers ON paper USING (
    (SELECT is_admin()) OR paper_id <> ALL ((SELECT hidden_papers())::text[]));
ALTER POLICY visible_papers ON authorship USING (
    (SELECT is_admin()) OR paper_id <> ALL ((SELECT hidden_papers())::text[]));
ALTER POLICY visible_papers ON author_affiliation USING (
    (SELECT is_admin()) OR paper_id <> ALL ((SELECT hidden_papers())::text[]));
ALTER POLICY visible_papers ON paper_topic USING (
    (SELECT is_admin()) OR paper_id <> ALL ((SELECT hidden_papers())::text[]));
ALTER POLICY visible_papers ON citation USING (
    (SELECT is_admin()) OR (citing_id <> ALL ((SELECT hidden_papers())::text[])
                            AND cited_id <> ALL ((SELECT hidden_papers())::text[])));

-- An edit belongs to whoever made it. Edits from before accounts have no owner: admins only.
ALTER TABLE paper_edit ADD COLUMN account_id bigint REFERENCES account(account_id) ON DELETE SET NULL;
ALTER TABLE paper_edit ALTER COLUMN account_id SET DEFAULT current_account_id();
CREATE INDEX paper_edit_account_idx ON paper_edit(account_id);
ALTER TABLE paper_edit ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_edits ON paper_edit FOR SELECT
    USING ((SELECT is_admin()) OR account_id = (SELECT current_account_id()));

ALTER TABLE hidden_paper ENABLE ROW LEVEL SECURITY;
CREATE POLICY admins ON hidden_paper FOR SELECT USING ((SELECT is_admin()));
ALTER TABLE removed_paper ENABLE ROW LEVEL SECURITY;
CREATE POLICY admins ON removed_paper FOR SELECT USING ((SELECT is_admin()));
ALTER TABLE author_merge ENABLE ROW LEVEL SECURITY;
CREATE POLICY admins ON author_merge FOR SELECT USING ((SELECT is_admin()));
ALTER TABLE author_merge_paper ENABLE ROW LEVEL SECURITY;
CREATE POLICY admins ON author_merge_paper FOR SELECT USING ((SELECT is_admin()));

-- An editor can't see other people's edits, but has to be told that one is in the way
CREATE FUNCTION is_latest_edit(p_edit_id bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT NOT EXISTS (SELECT 1 FROM paper_edit e JOIN paper_edit later USING (paper_id)
                       WHERE e.edit_id = p_edit_id AND later.edit_id > e.edit_id);
$$;

-- ---------------------------------------------------------------------------------------
-- 4. Every change checks the account first
-- ---------------------------------------------------------------------------------------

-- The functions that do the work keep their code under a new name that no login may call. The
-- ones with the old names check the account, then call them.
ALTER FUNCTION add_paper(text, integer, jsonb, text, text[], text[], text, text) RENAME TO apply_add_paper;
ALTER FUNCTION remove_paper(text, jsonb) RENAME TO apply_remove_paper;
ALTER FUNCTION restore_paper(text) RENAME TO apply_restore_paper;
ALTER FUNCTION merge_authors(text, text, text) RENAME TO apply_merge_authors;
ALTER FUNCTION undo_author_merge(bigint) RENAME TO apply_undo_author_merge;
ALTER FUNCTION set_paper_hidden(text, boolean, jsonb) RENAME TO apply_paper_hidden;
ALTER FUNCTION edit_paper(text, jsonb, jsonb) RENAME TO apply_logged_paper_edit;
ALTER FUNCTION undo_paper_edit(bigint) RENAME TO apply_undo_paper_edit;

CREATE FUNCTION add_paper(
    p_title text, p_year integer, p_authors jsonb, p_venue_id text DEFAULT NULL,
    p_topic_ids text[] DEFAULT '{}', p_cites text[] DEFAULT '{}',
    p_arxiv_id text DEFAULT NULL, p_doi text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account();
    RETURN apply_add_paper(p_title, p_year, p_authors, p_venue_id, p_topic_ids, p_cites,
                           p_arxiv_id, p_doi);
END;
$$;

CREATE FUNCTION edit_paper(p_paper_id text, p_changes jsonb, p_old_content jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account();
    IF p_changes ? 'cites' AND NOT is_admin() THEN
        -- The editor's list leaves out hidden papers they can't see: keep those citations
        p_changes := jsonb_set(p_changes, '{cites}', (p_changes->'cites') || coalesce((
            SELECT jsonb_agg(c.cited_id) FROM citation c JOIN hidden_paper h ON h.paper_id = c.cited_id
            WHERE c.citing_id = p_paper_id AND NOT p_changes->'cites' ? c.cited_id), '[]'));
    END IF;
    RETURN apply_logged_paper_edit(p_paper_id, p_changes, p_old_content);
END;
$$;

CREATE FUNCTION undo_paper_edit(p_edit_id bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account();
    -- Somebody else's edit looks the same as one that doesn't exist
    IF NOT is_admin() AND NOT EXISTS (SELECT 1 FROM paper_edit WHERE edit_id = p_edit_id
                                      AND account_id = current_account_id()) THEN
        RAISE EXCEPTION 'Edit % not found', p_edit_id USING ERRCODE = 'P0002';
    END IF;
    RETURN apply_undo_paper_edit(p_edit_id);
END;
$$;

CREATE FUNCTION remove_paper(p_paper_id text, p_content jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account('admin');
    RETURN apply_remove_paper(p_paper_id, p_content);
END;
$$;

CREATE FUNCTION restore_paper(p_paper_id text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account('admin');
    RETURN apply_restore_paper(p_paper_id);
END;
$$;

CREATE FUNCTION set_paper_hidden(p_paper_id text, p_hidden boolean, p_content jsonb DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account('admin');
    RETURN apply_paper_hidden(p_paper_id, p_hidden, p_content);
END;
$$;

CREATE FUNCTION merge_authors(p_keep_id text, p_remove_id text, p_reason text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account('admin');
    RETURN apply_merge_authors(p_keep_id, p_remove_id, p_reason);
END;
$$;

CREATE FUNCTION undo_author_merge(p_merge_id bigint)
RETURNS TABLE(kept_author_id text, restored_author_id text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account('admin');
    RETURN QUERY SELECT * FROM apply_undo_author_merge(p_merge_id);
END;
$$;

-- ---------------------------------------------------------------------------------------
-- 5. Signing in and managing accounts
-- ---------------------------------------------------------------------------------------

-- bcrypt with a random salt: slow on purpose, so a stolen hash is expensive to guess. It only
-- reads the first 72 bytes, so longer passwords are refused rather than cut short.
CREATE FUNCTION hash_password(p_password text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
    IF length(p_password) < 10 OR octet_length(p_password) > 72 THEN
        RAISE EXCEPTION 'A password needs 10 to 72 characters' USING ERRCODE = '22023';
    END IF;
    RETURN crypt(p_password, gen_salt('bf', 10));
END;
$$;

-- Returns the new session, or no row if the name or password is wrong. It doesn't raise an
-- error for that, because an error would also roll back the count of failed tries.
CREATE FUNCTION log_in(p_username text, p_password text)
RETURNS TABLE(token text, expires_at timestamptz, username text, display_name text, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
    a account;
    correct boolean;
BEGIN
    SELECT * INTO a FROM account WHERE username = lower(trim(p_username)) FOR UPDATE;
    -- For an unknown name, check against a made-up hash: it takes as long, so the time doesn't
    -- give away which names exist
    correct := crypt(p_password, coalesce(a.password_hash, gen_salt('bf', 10))) = a.password_hash;
    IF a.account_id IS NULL THEN
        RETURN;
    END IF;
    IF a.locked_until > now() THEN
        RAISE EXCEPTION 'Too many wrong passwords. Try again in a few minutes'
            USING ERRCODE = 'SQ008';
    END IF;
    IF NOT correct OR NOT a.is_active THEN
        UPDATE account SET
            failed_logins = CASE WHEN failed_logins >= 9 THEN 0 ELSE failed_logins + 1 END,
            locked_until = CASE WHEN failed_logins >= 9 THEN now() + interval '5 minutes' END
        WHERE account_id = a.account_id;
        INSERT INTO audit_log (action, table_name, row_id, account_id, account_name)
        VALUES ('SIGN-IN FAILED', 'account', a.username, NULL, NULL);
        RETURN;
    END IF;
    UPDATE account SET failed_logins = 0, locked_until = NULL WHERE account_id = a.account_id;
    DELETE FROM login_session WHERE expires_at < now();
    token := encode(gen_random_bytes(32), 'hex');
    expires_at := now() + interval '2 hours';
    INSERT INTO login_session VALUES (token_hash(token), a.account_id, expires_at);
    INSERT INTO audit_log (action, table_name, row_id, account_id, account_name)
    VALUES ('SIGN-IN', 'account', a.username, a.account_id, a.display_name);
    username := a.username; display_name := a.display_name; role := a.role;
    RETURN NEXT;
END;
$$;

CREATE FUNCTION log_out() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
    DELETE FROM login_session
    WHERE token_hash = token_hash(nullif(current_setting('scholarql.session', true), ''));
$$;

CREATE FUNCTION create_account(p_username text, p_display_name text, p_role text, p_password text)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    new_id bigint;
BEGIN
    PERFORM require_account('admin');
    INSERT INTO account (username, display_name, role, password_hash)
    VALUES (lower(trim(p_username)), trim(p_display_name), p_role, hash_password(p_password))
    RETURNING account_id INTO new_id;
    RETURN new_id;
END;
$$;

-- NULL leaves a value as it is. A new password, a new role or switching the account off ends
-- its sessions. There is no delete: the history keeps pointing at a real account.
CREATE FUNCTION update_account(
    p_account_id bigint, p_role text DEFAULT NULL, p_active boolean DEFAULT NULL,
    p_password text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    PERFORM require_account('admin');
    -- Locks every admin, so two admins can't switch each other off at the same moment
    PERFORM 1 FROM account WHERE role = 'admin' ORDER BY account_id FOR UPDATE;
    UPDATE account SET
        role = coalesce(p_role, role),
        is_active = coalesce(p_active, is_active),
        password_hash = CASE WHEN p_password IS NULL THEN password_hash
                             ELSE hash_password(p_password) END,
        failed_logins = 0, locked_until = NULL
    WHERE account_id = p_account_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account % not found', p_account_id USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM account WHERE role = 'admin' AND is_active) THEN
        RAISE EXCEPTION 'There has to be at least one active admin' USING ERRCODE = 'SQ003';
    END IF;
    DELETE FROM login_session WHERE account_id = p_account_id
        AND token_hash IS DISTINCT FROM
            token_hash(nullif(current_setting('scholarql.session', true), ''));
END;
$$;

CREATE FUNCTION change_my_password(p_old text, p_new text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    me account;
BEGIN
    SELECT * INTO me FROM account WHERE account_id = current_account_id() FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Sign in first' USING ERRCODE = 'SQ007';
    END IF;
    IF crypt(p_old, me.password_hash) <> me.password_hash THEN
        RAISE EXCEPTION 'The current password is wrong' USING ERRCODE = '22023';
    END IF;
    UPDATE account SET password_hash = hash_password(p_new) WHERE account_id = me.account_id;
    DELETE FROM login_session WHERE account_id = me.account_id  -- signs out other devices
        AND token_hash <> token_hash(current_setting('scholarql.session', true));
END;
$$;

-- What an admin sees. No login may read account itself, so the hashes stay inside.
CREATE VIEW account_overview WITH (security_barrier = true) AS
SELECT account_id, username, display_name, role, is_active, created_at,
       (SELECT max(l.changed_at) FROM audit_log l
        WHERE l.account_id = a.account_id AND l.action = 'SIGN-IN') AS last_sign_in
FROM account a WHERE (SELECT is_admin());
CREATE INDEX audit_log_sign_in_idx ON audit_log(account_id, changed_at) WHERE action = 'SIGN-IN';

-- ---------------------------------------------------------------------------------------
-- 6. What each database login may do
-- ---------------------------------------------------------------------------------------

CREATE OR REPLACE PROCEDURE apply_role_grants()
LANGUAGE plpgsql AS $$
DECLARE
    routine regprocedure;
    who text;
    logins text[] := ARRAY(SELECT rolname FROM pg_roles
                           WHERE rolname IN ('scholarql_reader', 'scholarql_editor'));
BEGIN
    -- PostgreSQL lets everyone run a new function unless told otherwise. Extensions keep theirs.
    FOR routine IN
        SELECT p.oid::regprocedure FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                            AND d.deptype = 'e')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', routine);
        FOREACH who IN ARRAY logins LOOP
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', routine, who);
        END LOOP;
    END LOOP;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;

    FOREACH who IN ARRAY logins LOOP
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', who);
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', who);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', who);
        EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', who);
        EXECUTE format('GRANT SELECT ON institution, venue, author, topic, paper, authorship,
            author_affiliation, paper_topic, citation, topic_year_trends, author_stats,
            public_paper TO %I', who);
        EXECUTE format('GRANT EXECUTE ON FUNCTION citation_chain(text, integer), coauthors(text),
            author_name_key(text), hidden_papers(), is_admin() TO %I', who);
    END LOOP;

    IF 'scholarql_editor' = ANY(logins) THEN
        GRANT SELECT ON hidden_paper, removed_paper, edited_paper, paper_edit, author_merge,
            author_merge_paper, author_duplicate_candidate, recent_activity, account_overview
            TO scholarql_editor;
        GRANT EXECUTE ON FUNCTION
            add_paper(text, integer, jsonb, text, text[], text[], text, text),
            edit_paper(text, jsonb, jsonb), undo_paper_edit(bigint), is_latest_edit(bigint),
            remove_paper(text, jsonb), restore_paper(text),
            merge_authors(text, text, text), undo_author_merge(bigint),
            set_paper_hidden(text, boolean, jsonb), refresh_public_views(boolean),
            current_account(), current_account_id(), log_in(text, text), log_out(),
            create_account(text, text, text, text), change_my_password(text, text),
            update_account(bigint, text, boolean, text)
            TO scholarql_editor;
    END IF;
END;
$$;

CALL apply_role_grants();

-- migrate:down
DO $$ BEGIN
    RAISE EXCEPTION 'Not reversible: accounts would be lost. Restore a backup from before it instead';
END $$;
