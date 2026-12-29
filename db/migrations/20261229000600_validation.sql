-- migrate:up
-- Validation rules that belong to the data, not to one form: whatever writes to these tables
-- (the Manage page, a script, psql) has to obey them.

-- The last character of an ORCID is a check digit (ISO 7064 MOD 11-2), so one mistyped digit or
-- two swapped ones can be caught without asking orcid.org.
CREATE FUNCTION valid_orcid(p_orcid text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
DECLARE
    digits text := replace(p_orcid, '-', '');
    total integer := 0;
    expected integer;
BEGIN
    IF p_orcid !~ '^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$' THEN
        RETURN false;
    END IF;
    FOR i IN 1..15 LOOP
        total := (total + substr(digits, i, 1)::integer) * 2 % 11;
    END LOOP;
    expected := (12 - total) % 11;
    RETURN right(digits, 1) = CASE expected WHEN 10 THEN 'X' ELSE expected::text END;
END;
$$;

-- Say which rows are in the way, instead of only "violated by some row"
DO $$
DECLARE
    bad text;
BEGIN
    SELECT string_agg(author_id || ' ' || orcid, ', ') INTO bad
    FROM author WHERE NOT valid_orcid(orcid);
    IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'Correct or clear these ORCIDs first: %', left(bad, 500);
    END IF;
    SELECT string_agg(paper_id || ' ' || publication_year, ', ') INTO bad
    FROM paper WHERE publication_year > extract(year FROM now()) + 1;
    IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'Correct the year of these papers first: %', left(bad, 500);
    END IF;
END $$;

ALTER TABLE author ADD CONSTRAINT author_orcid_valid CHECK (valid_orcid(orcid));
-- Next year is allowed: papers are announced before their conference. The limit only ever moves
-- forward, so a row that is valid today stays valid when a backup is restored later.
ALTER TABLE paper ADD CONSTRAINT paper_year_not_future
    CHECK (publication_year <= extract(year FROM now()) + 1);

-- The same title in the same year is almost always the same paper, but not quite always (the
-- corpus has one such pair), so this asks for a confirmation rather than being a UNIQUE index.
--   SQ009  a paper with this title and year is already here: confirm to add it anyway
CREATE FUNCTION paper_title_key(p_title text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT lower(regexp_replace(trim(p_title), '\s+', ' ', 'g'))
$$;

DROP FUNCTION add_paper(text, integer, jsonb, text, text[], text[], text, text);
CREATE FUNCTION add_paper(
    p_title text, p_year integer, p_authors jsonb, p_venue_id text DEFAULT NULL,
    p_topic_ids text[] DEFAULT '{}', p_cites text[] DEFAULT '{}',
    p_arxiv_id text DEFAULT NULL, p_doi text DEFAULT NULL,
    p_confirm_duplicate boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    twin paper;
BEGIN
    PERFORM require_account();
    IF NOT coalesce(p_confirm_duplicate, false) THEN
        -- Two people adding the same paper at once: the second waits, then sees the first
        PERFORM pg_advisory_xact_lock(hashtext(paper_title_key(p_title) || p_year));
        SELECT * INTO twin FROM paper
        WHERE publication_year = p_year AND paper_title_key(title) = paper_title_key(p_title)
        ORDER BY paper_id LIMIT 1;
        IF FOUND THEN
            RAISE EXCEPTION 'A paper with this title and year is already here'
                USING ERRCODE = 'SQ009',
                      DETAIL = jsonb_build_object(
                          'paper_id', twin.paper_id, 'title', twin.title,
                          'hidden', EXISTS (SELECT 1 FROM hidden_paper h
                                            WHERE h.paper_id = twin.paper_id))::text;
        END IF;
    END IF;
    RETURN apply_add_paper(p_title, p_year, p_authors, p_venue_id, p_topic_ids, p_cites,
                           p_arxiv_id, p_doi);
END;
$$;

-- The same grants as before, with add_paper's new argument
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
            add_paper(text, integer, jsonb, text, text[], text[], text, text, boolean),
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
ALTER TABLE paper DROP CONSTRAINT paper_year_not_future;
ALTER TABLE author DROP CONSTRAINT author_orcid_valid;
DROP FUNCTION valid_orcid(text);
DROP FUNCTION add_paper(text, integer, jsonb, text, text[], text[], text, text, boolean);
DROP FUNCTION paper_title_key(text);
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
