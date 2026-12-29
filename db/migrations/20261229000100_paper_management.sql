-- migrate:up

-- Adds to the initial schema:
--   1. index optimization: two duplicate indexes out, missing foreign-key and lookup indexes in
--   2. author identity: name matching, likely duplicates, reversible merges
--   3. adding, removing and restoring papers, each as one atomic function
-- Run on an existing database with db/upgrade.py; Docker and CI apply it after the initial schema.

-- ---------------------------------------------------------------------------------------
-- 1. Index optimization
-- ---------------------------------------------------------------------------------------

-- Same columns, same order, as an index a key constraint already creates: they only cost
-- disk space and an extra write per row.
DROP INDEX IF EXISTS citation_citing_idx;         -- = citation_pkey (citing_id, cited_id)
DROP INDEX IF EXISTS authorship_paper_order_idx;  -- = authorship_paper_id_author_order_key

-- PostgreSQL doesn't index foreign keys by itself. Without these, "papers on a topic" and
-- "authors at an institution" scan the whole table, and so does every delete of a parent row.
CREATE INDEX paper_topic_topic_idx ON paper_topic(topic_id, paper_id);
CREATE INDEX author_affiliation_institution_idx ON author_affiliation(institution_id, author_id);
CREATE INDEX topic_parent_idx ON topic(parent_topic_id);

-- The SQL engine compares names as lower(column) = lower('...'), which can't use an index on
-- the plain column. An index on the same expression can. It also gives the planner statistics
-- on lower(name): without them it expected 36 institutions to match a name instead of 1, and
-- chose to scan the whole affiliation table.
CREATE INDEX paper_title_lower_idx ON paper(lower(title));
CREATE INDEX author_name_lower_idx ON author(lower(name));
CREATE INDEX institution_name_lower_idx ON institution(lower(name));
CREATE INDEX venue_name_lower_idx ON venue(lower(name));
CREATE INDEX topic_name_lower_idx ON topic(lower(name));

-- ---------------------------------------------------------------------------------------
-- 2. Author identity
-- ---------------------------------------------------------------------------------------

-- One comparable form for a name: no accents, case, dots, hyphens or apostrophes, so
-- "Wěi Zhāng" and "Wei Zhang", or "J.-P. Serre" and "J P Serre", give the same key.
CREATE FUNCTION author_name_key(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT trim(regexp_replace(
        regexp_replace(lower(normalize(p_name, NFKD)), '[\u0300-\u036f''\u2019]', '', 'g'),
        '[\s!-/:-@\[-`{-~\u2010-\u2015]+', ' ', 'g'));
$$;

CREATE INDEX author_name_key_idx ON author(author_name_key(name));
-- Not unique: OpenAlex itself gives a few hundred ORCIDs to two author records, and those
-- are exactly the duplicates the view below finds.
CREATE INDEX author_orcid_idx ON author(orcid) WHERE orcid IS NOT NULL;
ALTER TABLE author ADD CONSTRAINT author_orcid_format
    CHECK (orcid IS NULL OR orcid ~ '^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$');

-- A merge moves one author's papers to another. These two tables remember what moved, so a
-- wrong merge can be undone. removed_id has no foreign key: that author row no longer exists.
CREATE TABLE author_merge (
    merge_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kept_id text NOT NULL REFERENCES author(author_id) ON DELETE CASCADE,
    removed_id text NOT NULL UNIQUE,
    removed_name text NOT NULL,
    removed_orcid text,
    removed_h_index integer,
    filled_orcid boolean NOT NULL DEFAULT false,  -- the kept author got its ORCID from this merge
    reason text,
    merged_at timestamptz NOT NULL DEFAULT now(),
    CHECK (kept_id <> removed_id)
);
CREATE INDEX author_merge_kept_idx ON author_merge(kept_id);

CREATE TABLE author_merge_paper (
    merge_id bigint NOT NULL REFERENCES author_merge(merge_id) ON DELETE CASCADE,
    paper_id text NOT NULL REFERENCES paper(paper_id) ON DELETE CASCADE,
    PRIMARY KEY (merge_id, paper_id)
);
CREATE INDEX author_merge_paper_paper_idx ON author_merge_paper(paper_id);

-- Changing an authorship's author now carries its affiliations along.
ALTER TABLE author_affiliation
    DROP CONSTRAINT author_affiliation_paper_id_author_id_fkey,
    ADD CONSTRAINT author_affiliation_paper_id_author_id_fkey
        FOREIGN KEY (paper_id, author_id) REFERENCES authorship(paper_id, author_id)
        ON UPDATE CASCADE ON DELETE CASCADE;

-- Pairs of author records that may be one person: the same ORCID, or the same name plus a
-- shared co-author or institution. Pairs with two different ORCIDs, or who wrote a paper
-- together, are different people and are left out. Suggestions only: a person confirms each.
CREATE MATERIALIZED VIEW author_duplicate_candidate AS
WITH person AS (
    SELECT author_id, orcid, author_name_key(name) AS name_key FROM author
), pair AS (
    SELECT a.author_id AS author_a, b.author_id AS author_b, true AS same_orcid
    FROM person a JOIN person b ON b.orcid = a.orcid AND a.author_id < b.author_id
    UNION ALL
    SELECT a.author_id, b.author_id, false
    FROM person a JOIN person b ON b.name_key = a.name_key AND a.author_id < b.author_id
    WHERE a.name_key LIKE '% %' AND (a.orcid IS NULL OR b.orcid IS NULL)
), member AS (
    SELECT author_a AS author_id FROM pair UNION SELECT author_b FROM pair
), coauthor AS (
    SELECT DISTINCT m.author_id, other.author_id AS coauthor_id
    FROM member m
    JOIN authorship mine ON mine.author_id = m.author_id
    JOIN authorship other ON other.paper_id = mine.paper_id AND other.author_id <> m.author_id
), workplace AS (
    SELECT DISTINCT m.author_id, af.institution_id
    FROM member m
    JOIN authorship mine ON mine.author_id = m.author_id
    JOIN author_affiliation af ON af.paper_id = mine.paper_id AND af.author_id = m.author_id
), shared_coauthor AS (
    SELECT p.author_a, p.author_b, count(*) AS n
    FROM pair p
    JOIN coauthor x ON x.author_id = p.author_a
    JOIN coauthor y ON y.author_id = p.author_b AND y.coauthor_id = x.coauthor_id
    GROUP BY 1, 2
), shared_workplace AS (
    SELECT p.author_a, p.author_b, count(*) AS n
    FROM pair p
    JOIN workplace x ON x.author_id = p.author_a
    JOIN workplace y ON y.author_id = p.author_b AND y.institution_id = x.institution_id
    GROUP BY 1, 2
)
SELECT p.author_a, p.author_b, p.same_orcid,
       coalesce(sc.n, 0)::integer AS shared_coauthors,
       coalesce(sw.n, 0)::integer AS shared_institutions
FROM pair p
LEFT JOIN shared_coauthor sc USING (author_a, author_b)
LEFT JOIN shared_workplace sw USING (author_a, author_b)
WHERE (p.same_orcid OR sc.n > 0 OR sw.n > 0)
  AND NOT EXISTS (SELECT 1 FROM coauthor c
                  WHERE c.author_id = p.author_a AND c.coauthor_id = p.author_b);
CREATE UNIQUE INDEX author_duplicate_candidate_pk ON author_duplicate_candidate(author_a, author_b);

-- Errors raised below, by SQLSTATE, so the API can tell them apart:
--   SQ001  the name or ORCID already belongs to an author: choose one, or confirm it's a new person
--   SQ002  the two authors are certainly different people
--   SQ003  the author must be un-merged first

CREATE FUNCTION merge_authors(p_keep_id text, p_remove_id text, p_reason text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
    keep author;
    gone author;
    shared_paper text;
    new_merge_id bigint;
BEGIN
    IF p_keep_id = p_remove_id THEN
        RAISE EXCEPTION 'Choose two different authors' USING ERRCODE = '22023';
    END IF;
    -- Lock both rows in ID order, so two opposite merges can't deadlock
    PERFORM 1 FROM author WHERE author_id IN (p_keep_id, p_remove_id) ORDER BY author_id FOR UPDATE;
    SELECT * INTO keep FROM author WHERE author_id = p_keep_id;
    SELECT * INTO gone FROM author WHERE author_id = p_remove_id;
    IF keep.author_id IS NULL OR gone.author_id IS NULL THEN
        RAISE EXCEPTION 'Author % not found',
            CASE WHEN keep.author_id IS NULL THEN p_keep_id ELSE p_remove_id END
            USING ERRCODE = 'P0002';
    END IF;
    IF keep.orcid <> gone.orcid THEN
        RAISE EXCEPTION '% and % have different ORCIDs, so they are different people',
            p_keep_id, p_remove_id USING ERRCODE = 'SQ002';
    END IF;
    SELECT p.title INTO shared_paper
    FROM authorship x JOIN authorship y USING (paper_id) JOIN paper p USING (paper_id)
    WHERE x.author_id = p_keep_id AND y.author_id = p_remove_id LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'They wrote "%" together, so they are different people', shared_paper
            USING ERRCODE = 'SQ002';
    END IF;
    IF EXISTS (SELECT 1 FROM author_merge WHERE kept_id = p_remove_id) THEN
        RAISE EXCEPTION 'Other records were merged into %. Undo those first, or keep that one',
            p_remove_id USING ERRCODE = 'SQ003';
    END IF;

    INSERT INTO author_merge (kept_id, removed_id, removed_name, removed_orcid, removed_h_index,
                              filled_orcid, reason)
    VALUES (keep.author_id, gone.author_id, gone.name, gone.orcid, gone.h_index,
            keep.orcid IS NULL AND gone.orcid IS NOT NULL, p_reason)
    RETURNING merge_id INTO new_merge_id;
    INSERT INTO author_merge_paper
        SELECT new_merge_id, paper_id FROM authorship WHERE author_id = gone.author_id;
    UPDATE authorship SET author_id = keep.author_id WHERE author_id = gone.author_id;
    DELETE FROM author WHERE author_id = gone.author_id;
    IF keep.orcid IS NULL AND gone.orcid IS NOT NULL THEN
        UPDATE author SET orcid = gone.orcid WHERE author_id = keep.author_id;
    END IF;
    RETURN new_merge_id;
END;
$$;

CREATE FUNCTION undo_author_merge(p_merge_id bigint)
RETURNS TABLE(kept_author_id text, restored_author_id text)
LANGUAGE plpgsql AS $$
DECLARE
    m author_merge;
BEGIN
    SELECT * INTO m FROM author_merge WHERE merge_id = p_merge_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Merge % not found', p_merge_id USING ERRCODE = 'P0002';
    END IF;
    IF m.filled_orcid THEN
        UPDATE author SET orcid = NULL WHERE author_id = m.kept_id;
    END IF;
    INSERT INTO author (author_id, name, orcid, h_index)
    VALUES (m.removed_id, m.removed_name, m.removed_orcid, m.removed_h_index);
    UPDATE authorship au SET author_id = m.removed_id
    FROM author_merge_paper mp
    WHERE mp.merge_id = m.merge_id AND au.paper_id = mp.paper_id AND au.author_id = m.kept_id;
    DELETE FROM author_merge WHERE merge_id = m.merge_id;
    RETURN QUERY SELECT m.kept_id, m.removed_id;
END;
$$;

-- ---------------------------------------------------------------------------------------
-- 3. Adding, removing and restoring papers
-- ---------------------------------------------------------------------------------------

-- Papers and authors added here have no OpenAlex ID; L1, L2... and LA1, LA2... can't clash with one.
CREATE SEQUENCE local_paper_seq;
CREATE SEQUENCE local_author_seq;

-- A removed paper with everything that pointed to it, so it can be put back.
CREATE TABLE removed_paper (
    paper_id text PRIMARY KEY,
    title text NOT NULL,
    snapshot jsonb NOT NULL,
    removed_at timestamptz NOT NULL DEFAULT now()
);

-- p_authors is an array in byline order. Each item is an existing author,
--   {"author_id": "A123", "institution_id": "I1"}
-- or a new one,
--   {"name": "Asha Rao", "orcid": null, "institution_id": "I1", "confirm_new": false}
-- A function runs inside one transaction: if any step fails, none of it is kept.
CREATE FUNCTION add_paper(
    p_title text,
    p_year integer,
    p_authors jsonb,
    p_venue_id text DEFAULT NULL,
    p_topic_ids text[] DEFAULT '{}',
    p_cites text[] DEFAULT '{}',
    p_arxiv_id text DEFAULT NULL,
    p_doi text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
    new_paper_id text := 'L' || nextval('local_paper_seq');
    item jsonb;
    position bigint;
    this_author text;
    this_name text;
    this_orcid text;
    matches jsonb;
BEGIN
    IF jsonb_typeof(p_authors) IS DISTINCT FROM 'array' OR jsonb_array_length(p_authors) = 0 THEN
        RAISE EXCEPTION 'A paper needs at least one author' USING ERRCODE = '22023';
    END IF;

    INSERT INTO paper (paper_id, title, publication_year, venue_id, arxiv_id, doi)
    VALUES (new_paper_id, trim(p_title), p_year, p_venue_id, nullif(trim(p_arxiv_id), ''),
            nullif(lower(trim(p_doi)), ''));

    FOR item, position IN
        SELECT value, ordinality FROM jsonb_array_elements(p_authors) WITH ORDINALITY ORDER BY 2
    LOOP
        this_author := item->>'author_id';
        IF this_author IS NULL THEN
            this_name := trim(item->>'name');
            this_orcid := nullif(item->>'orcid', '');
            SELECT jsonb_agg(author_id ORDER BY author_id) INTO matches
            FROM author WHERE orcid = this_orcid;
            IF matches IS NOT NULL THEN
                RAISE EXCEPTION 'ORCID % already belongs to an author. Choose that author', this_orcid
                    USING ERRCODE = 'SQ001',
                          DETAIL = jsonb_build_object('name', this_name, 'author_ids', matches)::text;
            END IF;
            IF NOT coalesce((item->>'confirm_new')::boolean, false) THEN
                SELECT jsonb_agg(author_id ORDER BY author_id) INTO matches
                FROM author WHERE author_name_key(name) = author_name_key(this_name);
                IF matches IS NOT NULL THEN
                    RAISE EXCEPTION 'There is already an author called %. Choose one, or confirm this is someone else',
                        this_name
                        USING ERRCODE = 'SQ001',
                              DETAIL = jsonb_build_object('name', this_name, 'author_ids', matches)::text;
                END IF;
            END IF;
            this_author := 'LA' || nextval('local_author_seq');
            INSERT INTO author (author_id, name, orcid) VALUES (this_author, this_name, this_orcid);
        END IF;
        INSERT INTO authorship (paper_id, author_id, author_order)
        VALUES (new_paper_id, this_author, position);
        IF nullif(item->>'institution_id', '') IS NOT NULL THEN
            INSERT INTO author_affiliation (paper_id, author_id, institution_id)
            VALUES (new_paper_id, this_author, item->>'institution_id');
        END IF;
    END LOOP;

    INSERT INTO paper_topic (paper_id, topic_id)
        SELECT DISTINCT new_paper_id, t FROM unnest(p_topic_ids) AS t;
    INSERT INTO citation (citing_id, cited_id, source)
        SELECT DISTINCT new_paper_id, c, 'other' FROM unnest(p_cites) AS c;
    RETURN new_paper_id;
END;
$$;

-- Returns {"title", "author_ids", "deleted_author_ids"}, or NULL if there is no such paper.
-- Authors left with no papers go too. p_content holds the text MongoDB has for the paper.
CREATE FUNCTION remove_paper(p_paper_id text, p_content jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    target paper;
    authors text[];
    deleted text[];
BEGIN
    SELECT * INTO target FROM paper WHERE paper_id = p_paper_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT array_agg(author_id ORDER BY author_order) INTO authors
    FROM authorship WHERE paper_id = p_paper_id;

    INSERT INTO removed_paper (paper_id, title, snapshot)
    SELECT p_paper_id, target.title, jsonb_build_object(
        'paper', to_jsonb(target),
        'content', p_content,
        'authors', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'author_id', a.author_id, 'name', a.name, 'orcid', a.orcid, 'h_index', a.h_index,
                'author_order', au.author_order,
                'institution_ids', ARRAY(SELECT af.institution_id FROM author_affiliation af
                                         WHERE af.paper_id = au.paper_id AND af.author_id = au.author_id)))
            FROM authorship au JOIN author a USING (author_id) WHERE au.paper_id = p_paper_id), '[]'),
        'topics', coalesce((SELECT jsonb_agg(to_jsonb(pt)) FROM paper_topic pt
                            WHERE pt.paper_id = p_paper_id), '[]'),
        'citations', coalesce((SELECT jsonb_agg(to_jsonb(c)) FROM citation c
                               WHERE p_paper_id IN (c.citing_id, c.cited_id)), '[]'),
        'merge_ids', coalesce((SELECT jsonb_agg(merge_id) FROM author_merge_paper
                               WHERE paper_id = p_paper_id), '[]'));

    DELETE FROM paper WHERE paper_id = p_paper_id;  -- cascades to the associative tables

    WITH orphan AS (
        DELETE FROM author a
        WHERE a.author_id = ANY(authors)
          AND NOT EXISTS (SELECT 1 FROM authorship au WHERE au.author_id = a.author_id)
          AND NOT EXISTS (SELECT 1 FROM author_merge m WHERE m.kept_id = a.author_id)
        RETURNING a.author_id
    )
    SELECT array_agg(author_id) INTO deleted FROM orphan;
    RETURN jsonb_build_object('title', target.title,
                              'author_ids', coalesce(to_jsonb(authors), '[]'),
                              'deleted_author_ids', coalesce(to_jsonb(deleted), '[]'));
END;
$$;

-- Puts a removed paper back. Citations to papers that are gone by now are skipped, and an
-- author who was merged in the meantime is replaced by the one they were merged into.
-- Returns {"title", "author_ids", "content"}, or NULL if nothing by that ID was removed.
CREATE FUNCTION restore_paper(p_paper_id text) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    snap jsonb;
    item jsonb;
    this_author text;
    into_merge author_merge;
    authors text[] := '{}';
BEGIN
    DELETE FROM removed_paper WHERE paper_id = p_paper_id RETURNING snapshot INTO snap;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    -- The count starts at 0; the citation trigger rebuilds it as the citations go back in
    INSERT INTO paper SELECT * FROM jsonb_populate_record(
        NULL::paper, (snap->'paper') || '{"cited_by_count": 0}');

    FOR item IN SELECT value FROM jsonb_array_elements(snap->'authors')
                ORDER BY (value->>'author_order')::int
    LOOP
        this_author := item->>'author_id';
        SELECT * INTO into_merge FROM author_merge WHERE removed_id = this_author;
        IF FOUND THEN
            this_author := into_merge.kept_id;
            INSERT INTO author_merge_paper VALUES (into_merge.merge_id, p_paper_id);
        ELSE
            INSERT INTO author (author_id, name, orcid, h_index)
            VALUES (this_author, item->>'name', item->>'orcid', (item->>'h_index')::int)
            ON CONFLICT (author_id) DO NOTHING;
        END IF;
        INSERT INTO authorship VALUES (p_paper_id, this_author, (item->>'author_order')::smallint);
        INSERT INTO author_affiliation
            SELECT p_paper_id, this_author, i FROM jsonb_array_elements_text(item->'institution_ids') AS i;
        authors := authors || this_author;
    END LOOP;

    INSERT INTO paper_topic
        SELECT * FROM jsonb_populate_recordset(NULL::paper_topic, snap->'topics');
    INSERT INTO citation
        SELECT c.* FROM jsonb_populate_recordset(NULL::citation, snap->'citations') c
        WHERE EXISTS (SELECT 1 FROM paper WHERE paper_id = c.citing_id)
          AND EXISTS (SELECT 1 FROM paper WHERE paper_id = c.cited_id);
    INSERT INTO author_merge_paper
        SELECT m.merge_id, p_paper_id FROM author_merge m
        WHERE m.merge_id IN (SELECT value::bigint FROM jsonb_array_elements_text(snap->'merge_ids'))
        ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('title', snap#>>'{paper,title}', 'author_ids', to_jsonb(authors),
                              'content', snap->'content');
END;
$$;

CREATE OR REPLACE PROCEDURE refresh_analytics()
LANGUAGE plpgsql AS $$
BEGIN
    REFRESH MATERIALIZED VIEW topic_year_trends;
    REFRESH MATERIALIZED VIEW author_stats;
    REFRESH MATERIALIZED VIEW author_duplicate_candidate;
END;
$$;

-- Same rule as the PageRank and refresh procedures: only the owner role may call these
REVOKE EXECUTE ON FUNCTION add_paper(text, integer, jsonb, text, text[], text[], text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION remove_paper(text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION restore_paper(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION merge_authors(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION undo_author_merge(bigint) FROM PUBLIC;

-- migrate:down
CREATE OR REPLACE PROCEDURE refresh_analytics()
LANGUAGE plpgsql AS $$
BEGIN
    REFRESH MATERIALIZED VIEW topic_year_trends;
    REFRESH MATERIALIZED VIEW author_stats;
END;
$$;
DROP FUNCTION IF EXISTS restore_paper(text);
DROP FUNCTION IF EXISTS remove_paper(text, jsonb);
DROP FUNCTION IF EXISTS add_paper(text, integer, jsonb, text, text[], text[], text, text);
DROP TABLE IF EXISTS removed_paper;
DROP SEQUENCE IF EXISTS local_author_seq;
DROP SEQUENCE IF EXISTS local_paper_seq;
DROP FUNCTION IF EXISTS undo_author_merge(bigint);
DROP FUNCTION IF EXISTS merge_authors(text, text, text);
DROP MATERIALIZED VIEW IF EXISTS author_duplicate_candidate;
DROP TABLE IF EXISTS author_merge_paper;
DROP TABLE IF EXISTS author_merge;
ALTER TABLE author_affiliation
    DROP CONSTRAINT author_affiliation_paper_id_author_id_fkey,
    ADD CONSTRAINT author_affiliation_paper_id_author_id_fkey
        FOREIGN KEY (paper_id, author_id) REFERENCES authorship(paper_id, author_id) ON DELETE CASCADE;
ALTER TABLE author DROP CONSTRAINT IF EXISTS author_orcid_format;
DROP INDEX IF EXISTS author_orcid_idx;
DROP INDEX IF EXISTS author_name_key_idx;
DROP FUNCTION IF EXISTS author_name_key(text);
DROP INDEX IF EXISTS topic_name_lower_idx;
DROP INDEX IF EXISTS venue_name_lower_idx;
DROP INDEX IF EXISTS institution_name_lower_idx;
DROP INDEX IF EXISTS author_name_lower_idx;
DROP INDEX IF EXISTS paper_title_lower_idx;
DROP INDEX IF EXISTS topic_parent_idx;
DROP INDEX IF EXISTS author_affiliation_institution_idx;
DROP INDEX IF EXISTS paper_topic_topic_idx;
CREATE INDEX IF NOT EXISTS authorship_paper_order_idx ON authorship(paper_id, author_order);
CREATE INDEX IF NOT EXISTS citation_citing_idx ON citation(citing_id, cited_id);
