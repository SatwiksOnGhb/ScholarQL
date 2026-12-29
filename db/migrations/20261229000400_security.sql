-- migrate:up

-- Database security:
--   1. hidden papers and row-level security: who may see which rows
--   2. an audit log written by triggers: who changed what, and when
--   3. views that show each role only what it needs
--   4. least privilege: the app changes data only through functions, never the tables
--
-- Three roles use the database. db/roles/ creates the logins; apply_role_grants() below is the
-- one place that says what they may do.
--   owner              migrations and data loading. The website never connects as this one.
--   scholarql_reader   public pages and generated SQL: SELECT only, visible papers only
--   scholarql_editor   the Manage page: reads everything, writes only through the functions

-- ---------------------------------------------------------------------------------------
-- 1. Hidden papers and row-level security
-- ---------------------------------------------------------------------------------------

CREATE TABLE hidden_paper (
    paper_id text PRIMARY KEY REFERENCES paper(paper_id) ON DELETE CASCADE,
    content jsonb NOT NULL DEFAULT '{}',  -- the MongoDB text, put back when it is shown again
    hidden_at timestamptz NOT NULL DEFAULT now()
);

-- SECURITY DEFINER: runs as its owner, because the reader may not read hidden_paper itself.
-- It returns IDs only, for the policies below.
CREATE FUNCTION hidden_papers() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
    SELECT coalesce(array_agg(paper_id), '{}') FROM hidden_paper;
$$;

-- PostgreSQL adds these conditions to every query on the tables, whatever the query says. A
-- role that may read hidden_paper (the editor) sees every row. Each (SELECT ...) runs once per
-- query, not once per row, so the check stays cheap. The owner is not restricted.
ALTER TABLE paper ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_papers ON paper FOR SELECT USING (
    (SELECT has_table_privilege('hidden_paper', 'SELECT'))
    OR paper_id <> ALL ((SELECT hidden_papers())::text[]));

ALTER TABLE authorship ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_papers ON authorship FOR SELECT USING (
    (SELECT has_table_privilege('hidden_paper', 'SELECT'))
    OR paper_id <> ALL ((SELECT hidden_papers())::text[]));

ALTER TABLE author_affiliation ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_papers ON author_affiliation FOR SELECT USING (
    (SELECT has_table_privilege('hidden_paper', 'SELECT'))
    OR paper_id <> ALL ((SELECT hidden_papers())::text[]));

ALTER TABLE paper_topic ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_papers ON paper_topic FOR SELECT USING (
    (SELECT has_table_privilege('hidden_paper', 'SELECT'))
    OR paper_id <> ALL ((SELECT hidden_papers())::text[]));

ALTER TABLE citation ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_papers ON citation FOR SELECT USING (
    (SELECT has_table_privilege('hidden_paper', 'SELECT'))
    OR (citing_id <> ALL ((SELECT hidden_papers())::text[])
        AND cited_id <> ALL ((SELECT hidden_papers())::text[])));

-- Row-level security doesn't reach inside a materialized view, so these leave hidden papers
-- out themselves.
DROP MATERIALIZED VIEW topic_year_trends;
CREATE MATERIALIZED VIEW topic_year_trends AS
SELECT t.topic_id, t.name AS topic_name, p.publication_year,
       count(DISTINCT pt.paper_id)::bigint AS paper_count
FROM paper_topic pt
JOIN topic t USING (topic_id)
JOIN paper p USING (paper_id)
WHERE p.publication_year IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM hidden_paper h WHERE h.paper_id = p.paper_id)
GROUP BY t.topic_id, t.name, p.publication_year;
CREATE UNIQUE INDEX topic_year_trends_pk ON topic_year_trends(topic_id, publication_year);

DROP MATERIALIZED VIEW author_stats;
CREATE MATERIALIZED VIEW author_stats AS
SELECT a.author_id, a.name, count(DISTINCT p.paper_id)::bigint AS paper_count,
       coalesce(sum(p.cited_by_count), 0)::bigint AS summed_citations,
       max(p.publication_year) AS latest_publication_year
FROM author a
LEFT JOIN authorship au USING (author_id)
LEFT JOIN paper p ON p.paper_id = au.paper_id
    AND NOT EXISTS (SELECT 1 FROM hidden_paper h WHERE h.paper_id = p.paper_id)
GROUP BY a.author_id, a.name;
CREATE UNIQUE INDEX author_stats_pk ON author_stats(author_id);

-- Hides or shows a paper. Returns {title, author_ids, content}, or NULL if there is no such
-- paper. p_content is the text MongoDB has; it is kept here while the paper is hidden.
CREATE FUNCTION set_paper_hidden(p_paper_id text, p_hidden boolean, p_content jsonb DEFAULT '{}')
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    paper_title text;
    kept jsonb;
BEGIN
    SELECT title INTO paper_title FROM paper WHERE paper_id = p_paper_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    IF p_hidden THEN
        -- Hiding twice must not replace the kept text with nothing
        INSERT INTO hidden_paper (paper_id, content) VALUES (p_paper_id, coalesce(p_content, '{}'))
        ON CONFLICT (paper_id) DO UPDATE SET content = EXCLUDED.content
            WHERE hidden_paper.content = '{}';
    ELSE
        DELETE FROM hidden_paper WHERE paper_id = p_paper_id RETURNING content INTO kept;
    END IF;
    RETURN jsonb_build_object(
        'title', paper_title,
        'author_ids', to_jsonb(ARRAY(SELECT author_id FROM authorship WHERE paper_id = p_paper_id)),
        'content', kept);
END;
$$;

-- Every edit writes edited_paper and every removal writes removed_paper, so this stops both.
-- Otherwise removing and restoring a hidden paper would make it public again.
CREATE FUNCTION refuse_hidden_paper() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM hidden_paper WHERE paper_id = NEW.paper_id) THEN
        RAISE EXCEPTION 'This paper is hidden. Show it before you edit or remove it'
            USING ERRCODE = 'SQ005';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER no_edit_while_hidden BEFORE INSERT ON edited_paper
FOR EACH ROW EXECUTE FUNCTION refuse_hidden_paper();
CREATE TRIGGER no_remove_while_hidden BEFORE INSERT ON removed_paper
FOR EACH ROW EXECUTE FUNCTION refuse_hidden_paper();

-- ---------------------------------------------------------------------------------------
-- 2. Audit log
-- ---------------------------------------------------------------------------------------

CREATE TABLE audit_log (
    audit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    changed_at timestamptz NOT NULL DEFAULT now(),  -- the same for one whole transaction
    transaction_id bigint NOT NULL DEFAULT (pg_current_xact_id()::text)::bigint,
    db_role text NOT NULL DEFAULT session_user,     -- who logged in, even inside a function
    action text NOT NULL,
    table_name text NOT NULL,
    row_id text,
    old_values jsonb,  -- for an UPDATE, only the columns that changed
    new_values jsonb
);
CREATE INDEX audit_log_time_idx ON audit_log(changed_at DESC, transaction_id);
CREATE INDEX audit_log_row_idx ON audit_log(table_name, row_id);

-- Trigger arguments: the columns that identify the row
CREATE FUNCTION write_audit() RETURNS trigger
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
    INSERT INTO audit_log (action, table_name, row_id, old_values, new_values)
    VALUES (TG_OP, TG_TABLE_NAME, id, old_row, new_row);
    RETURN NULL;
END;
$$;

-- Citation counts and PageRank are calculated from other rows, so an update of only those is
-- not logged: the UPDATE OF list leaves them out.
CREATE TRIGGER audit AFTER INSERT OR DELETE
    OR UPDATE OF paper_id, title, publication_year, publication_date, arxiv_id, doi, venue_id ON paper
FOR EACH ROW EXECUTE FUNCTION write_audit('paper_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON author
FOR EACH ROW EXECUTE FUNCTION write_audit('author_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON authorship
FOR EACH ROW EXECUTE FUNCTION write_audit('paper_id', 'author_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON author_affiliation
FOR EACH ROW EXECUTE FUNCTION write_audit('paper_id', 'author_id', 'institution_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON paper_topic
FOR EACH ROW EXECUTE FUNCTION write_audit('paper_id', 'topic_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON citation
FOR EACH ROW EXECUTE FUNCTION write_audit('citing_id', 'cited_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON author_merge
FOR EACH ROW EXECUTE FUNCTION write_audit('kept_id', 'removed_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON hidden_paper
FOR EACH ROW EXECUTE FUNCTION write_audit('paper_id');

-- Append-only, for the owner too. (The owner could still drop these triggers: no table can be
-- protected from its own owner, which is why the website doesn't connect as the owner.)
CREATE FUNCTION refuse_audit_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'The audit log can''t be changed' USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION refuse_audit_change();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON audit_log
FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_change();

-- For the data pipeline: one audit entry for the whole load, for the rest of this connection
CREATE FUNCTION start_bulk_load(p_what text) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO audit_log (action, table_name, new_values)
    VALUES ('BULK LOAD', '(many)', jsonb_build_object('what', p_what));
    SELECT set_config('scholarql.bulk_load', 'on', false);
$$;

-- ---------------------------------------------------------------------------------------
-- 3. Views
-- ---------------------------------------------------------------------------------------

-- What the public paper list shows. security_invoker: it runs with the caller's own rights, so
-- row-level security still applies. (By default a view runs as its owner and would skip it.)
CREATE VIEW public_paper WITH (security_invoker = true) AS
SELECT p.paper_id, p.title, p.publication_year, p.venue_id, v.name AS venue_name,
       p.cited_by_count, p.pagerank_score
FROM paper p LEFT JOIN venue v USING (venue_id);

-- The other way round: this one does run as its owner. The editor may not read audit_log, only
-- this summary: one row per transaction, without the old and new values.
CREATE VIEW recent_activity WITH (security_barrier = true) AS
SELECT changed_at, transaction_id, db_role,
       coalesce(
           min(coalesce(new_values, old_values)->>'title') FILTER (WHERE table_name = 'paper'),
           min(new_values->>'removed_name') FILTER (WHERE table_name = 'author_merge'),
           min(old_values->>'removed_name') FILTER (WHERE table_name = 'author_merge'),
           min(new_values->>'what') FILTER (WHERE action = 'BULK LOAD'),
           (SELECT p.title FROM paper p WHERE p.paper_id = min(split_part(row_id, ' / ', 1))
                FILTER (WHERE table_name IN ('paper', 'hidden_paper', 'authorship',
                                             'author_affiliation', 'paper_topic', 'citation'))),
           min(row_id)) AS subject,
       jsonb_agg(DISTINCT jsonb_build_object('table', table_name, 'action', action)) AS changes,
       count(*) AS row_count
FROM audit_log
GROUP BY changed_at, transaction_id, db_role;

-- ---------------------------------------------------------------------------------------
-- 4. Least privilege
-- ---------------------------------------------------------------------------------------

-- The editor has no INSERT, UPDATE or DELETE on any table. These functions run as their owner,
-- so calling one is the only way it can change data, and their checks can't be skipped. A fixed
-- search_path stops a caller from slipping in a table of their own with the same name.
ALTER FUNCTION add_paper(text, integer, jsonb, text, text[], text[], text, text)
    SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION edit_paper(text, jsonb, jsonb) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION undo_paper_edit(bigint) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION remove_paper(text, jsonb) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION restore_paper(text) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION merge_authors(text, text, text) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION undo_author_merge(bigint) SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION set_paper_hidden(text, boolean, jsonb)
    SECURITY DEFINER SET search_path = public, pg_temp;

-- Only an owner can refresh a materialized view, and the editor isn't one
CREATE FUNCTION refresh_public_views(p_authors boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY topic_year_trends;
    IF p_authors THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY author_stats;
    END IF;
END;
$$;

-- What each role may do. Takes everything away first, so running it again (or after a
-- pg_dump --no-privileges copy) always gives the same result.
CREATE PROCEDURE apply_role_grants()
LANGUAGE plpgsql AS $$
DECLARE
    routine regprocedure;
    who text;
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
    END LOOP;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;

    FOREACH who IN ARRAY ARRAY['scholarql_reader', 'scholarql_editor'] LOOP
        CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = who);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', who);
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', who);
        EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', who);
        EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', who);
        EXECUTE format('GRANT SELECT ON institution, venue, author, topic, paper, authorship,
            author_affiliation, paper_topic, citation, topic_year_trends, author_stats,
            public_paper TO %I', who);
        EXECUTE format('GRANT EXECUTE ON FUNCTION citation_chain(text, integer), coauthors(text),
            author_name_key(text), hidden_papers() TO %I', who);
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scholarql_editor') THEN
        GRANT SELECT ON hidden_paper, removed_paper, edited_paper, paper_edit, author_merge,
            author_merge_paper, author_duplicate_candidate, recent_activity TO scholarql_editor;
        GRANT EXECUTE ON FUNCTION
            add_paper(text, integer, jsonb, text, text[], text[], text, text),
            edit_paper(text, jsonb, jsonb), undo_paper_edit(bigint),
            remove_paper(text, jsonb), restore_paper(text),
            merge_authors(text, text, text), undo_author_merge(bigint),
            set_paper_hidden(text, boolean, jsonb), refresh_public_views(boolean)
            TO scholarql_editor;
    END IF;
END;
$$;

CALL apply_role_grants();

-- migrate:down
DROP PROCEDURE apply_role_grants();
DROP FUNCTION refresh_public_views(boolean);
ALTER FUNCTION add_paper(text, integer, jsonb, text, text[], text[], text, text)
    SECURITY INVOKER RESET search_path;
ALTER FUNCTION edit_paper(text, jsonb, jsonb) SECURITY INVOKER RESET search_path;
ALTER FUNCTION undo_paper_edit(bigint) SECURITY INVOKER RESET search_path;
ALTER FUNCTION remove_paper(text, jsonb) SECURITY INVOKER RESET search_path;
ALTER FUNCTION restore_paper(text) SECURITY INVOKER RESET search_path;
ALTER FUNCTION merge_authors(text, text, text) SECURITY INVOKER RESET search_path;
ALTER FUNCTION undo_author_merge(bigint) SECURITY INVOKER RESET search_path;
DROP VIEW recent_activity;
DROP VIEW public_paper;
DROP FUNCTION start_bulk_load(text);
DROP TRIGGER audit ON paper;
DROP TRIGGER audit ON author;
DROP TRIGGER audit ON authorship;
DROP TRIGGER audit ON author_affiliation;
DROP TRIGGER audit ON paper_topic;
DROP TRIGGER audit ON citation;
DROP TRIGGER audit ON author_merge;
DROP TABLE audit_log;
DROP TRIGGER no_edit_while_hidden ON edited_paper;
DROP TRIGGER no_remove_while_hidden ON removed_paper;
DROP FUNCTION set_paper_hidden(text, boolean, jsonb);
DROP POLICY visible_papers ON paper;
DROP POLICY visible_papers ON authorship;
DROP POLICY visible_papers ON author_affiliation;
DROP POLICY visible_papers ON paper_topic;
DROP POLICY visible_papers ON citation;
ALTER TABLE paper DISABLE ROW LEVEL SECURITY;
ALTER TABLE authorship DISABLE ROW LEVEL SECURITY;
ALTER TABLE author_affiliation DISABLE ROW LEVEL SECURITY;
ALTER TABLE paper_topic DISABLE ROW LEVEL SECURITY;
ALTER TABLE citation DISABLE ROW LEVEL SECURITY;
DROP MATERIALIZED VIEW topic_year_trends;
CREATE MATERIALIZED VIEW topic_year_trends AS
SELECT t.topic_id, t.name AS topic_name, p.publication_year,
       count(DISTINCT pt.paper_id)::bigint AS paper_count
FROM paper_topic pt JOIN topic t USING (topic_id) JOIN paper p USING (paper_id)
WHERE p.publication_year IS NOT NULL
GROUP BY t.topic_id, t.name, p.publication_year;
CREATE UNIQUE INDEX topic_year_trends_pk ON topic_year_trends(topic_id, publication_year);
DROP MATERIALIZED VIEW author_stats;
CREATE MATERIALIZED VIEW author_stats AS
SELECT a.author_id, a.name, count(DISTINCT au.paper_id)::bigint AS paper_count,
       coalesce(sum(p.cited_by_count), 0)::bigint AS summed_citations,
       max(p.publication_year) AS latest_publication_year
FROM author a LEFT JOIN authorship au USING (author_id) LEFT JOIN paper p USING (paper_id)
GROUP BY a.author_id, a.name;
CREATE UNIQUE INDEX author_stats_pk ON author_stats(author_id);
DROP TABLE hidden_paper;
DROP FUNCTION write_audit();
DROP FUNCTION refuse_audit_change();
DROP FUNCTION refuse_hidden_paper();
DROP FUNCTION hidden_papers();
