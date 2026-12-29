-- migrate:up

-- edit_paper() changes any part of a paper in one transaction: its own row, authors,
-- institutions, topics and citations. All of it is saved, or none.

-- Papers edited by hand. Loading the harvest file again leaves them as they are.
CREATE TABLE edited_paper (
    paper_id text PRIMARY KEY,  -- no foreign key: it must outlive a remove and restore
    edited_at timestamptz NOT NULL DEFAULT now()
);

-- p_changes holds only what should change:
--   {"title", "year", "venue_id", "authors": [...], "topic_ids": [...], "cites": [...]}
-- A list replaces the old one, but rows that stay are not touched, so a topic keeps its
-- relevance score and an author keeps their institutions.
-- Author items, in byline order: {"author_id"} or {"name", "orcid", "confirm_new"}, each with
-- an optional "institution_ids" (left out = keep the current ones).
-- Returns {title, author_ids, deleted_author_ids}; author_ids are all authors from before or
-- after the edit. NULL if there is no such paper. SQ001 as in add_paper().
CREATE FUNCTION edit_paper(p_paper_id text, p_changes jsonb) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    target paper;
    before_ids text[];
    after_ids text[] := '{}';
    deleted text[] := '{}';
    item jsonb;
    position bigint;
    this_author text;
    this_name text;
    this_orcid text;
    matches jsonb;
BEGIN
    -- FOR UPDATE: a second edit of the same paper waits here until this one is finished
    SELECT * INTO target FROM paper WHERE paper_id = p_paper_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT coalesce(array_agg(author_id), '{}') INTO before_ids
    FROM authorship WHERE paper_id = p_paper_id;

    UPDATE paper SET
        title = CASE WHEN p_changes ? 'title' THEN trim(p_changes->>'title') ELSE title END,
        publication_year = CASE WHEN p_changes ? 'year' THEN (p_changes->>'year')::integer
                                ELSE publication_year END,
        venue_id = CASE WHEN p_changes ? 'venue_id' THEN nullif(p_changes->>'venue_id', '')
                        ELSE venue_id END
    WHERE paper_id = p_paper_id
    RETURNING title INTO target.title;

    IF p_changes ? 'authors' THEN
        IF jsonb_typeof(p_changes->'authors') <> 'array'
           OR jsonb_array_length(p_changes->'authors') = 0 THEN
            RAISE EXCEPTION 'A paper needs at least one author' USING ERRCODE = '22023';
        END IF;

        -- 1. Take off the authors who are no longer listed (their affiliations go too), and
        --    forget that a merge moved this paper to them
        DELETE FROM author_merge_paper mp USING author_merge m
        WHERE m.merge_id = mp.merge_id AND mp.paper_id = p_paper_id
          AND m.kept_id NOT IN (SELECT x->>'author_id' FROM jsonb_array_elements(p_changes->'authors') x
                                WHERE x->>'author_id' IS NOT NULL);
        DELETE FROM authorship
        WHERE paper_id = p_paper_id
          AND author_id NOT IN (SELECT x->>'author_id' FROM jsonb_array_elements(p_changes->'authors') x
                                WHERE x->>'author_id' IS NOT NULL);
        -- 2. Move the others out of the way: two authors can't hold one position, even briefly
        UPDATE authorship SET author_order = author_order + 10000 WHERE paper_id = p_paper_id;

        -- 3. Go through the new byline
        FOR item, position IN
            SELECT value, ordinality
            FROM jsonb_array_elements(p_changes->'authors') WITH ORDINALITY ORDER BY 2
        LOOP
            this_author := item->>'author_id';
            IF this_author IS NULL THEN
                -- Same rules as add_paper(): never guess who a name belongs to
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
            ELSIF this_author = ANY(after_ids) THEN
                RAISE EXCEPTION 'The same author is listed twice' USING ERRCODE = '22023';
            END IF;
            after_ids := after_ids || this_author;

            INSERT INTO authorship (paper_id, author_id, author_order)
            VALUES (p_paper_id, this_author, position)
            ON CONFLICT (paper_id, author_id) DO UPDATE SET author_order = EXCLUDED.author_order;

            IF jsonb_typeof(item->'institution_ids') = 'array' THEN
                DELETE FROM author_affiliation
                WHERE paper_id = p_paper_id AND author_id = this_author
                  AND NOT item->'institution_ids' ? institution_id;
                INSERT INTO author_affiliation (paper_id, author_id, institution_id)
                SELECT DISTINCT p_paper_id, this_author, i
                FROM jsonb_array_elements_text(item->'institution_ids') AS i
                ON CONFLICT DO NOTHING;
            END IF;
        END LOOP;

        -- 4. An author who now has no paper at all goes, as in remove_paper()
        WITH orphan AS (
            DELETE FROM author a
            WHERE a.author_id = ANY(before_ids)
              AND NOT EXISTS (SELECT 1 FROM authorship au WHERE au.author_id = a.author_id)
              AND NOT EXISTS (SELECT 1 FROM author_merge m WHERE m.kept_id = a.author_id)
            RETURNING a.author_id
        )
        SELECT coalesce(array_agg(author_id), '{}') INTO deleted FROM orphan;
    END IF;

    IF p_changes ? 'topic_ids' THEN
        DELETE FROM paper_topic
        WHERE paper_id = p_paper_id AND NOT p_changes->'topic_ids' ? topic_id;
        INSERT INTO paper_topic (paper_id, topic_id)
        SELECT DISTINCT p_paper_id, t FROM jsonb_array_elements_text(p_changes->'topic_ids') AS t
        ON CONFLICT DO NOTHING;
    END IF;

    -- Only what this paper cites. The trigger keeps the cited papers' counts right.
    IF p_changes ? 'cites' THEN
        DELETE FROM citation
        WHERE citing_id = p_paper_id AND NOT p_changes->'cites' ? cited_id;
        INSERT INTO citation (citing_id, cited_id, source)
        SELECT DISTINCT p_paper_id, c, 'other' FROM jsonb_array_elements_text(p_changes->'cites') AS c
        ON CONFLICT DO NOTHING;
    END IF;

    INSERT INTO edited_paper (paper_id) VALUES (p_paper_id)
    ON CONFLICT (paper_id) DO UPDATE SET edited_at = now();
    RETURN jsonb_build_object(
        'title', target.title,
        'author_ids', to_jsonb(ARRAY(SELECT DISTINCT unnest(before_ids || after_ids))),
        'deleted_author_ids', to_jsonb(deleted));
END;
$$;

REVOKE EXECUTE ON FUNCTION edit_paper(text, jsonb) FROM PUBLIC;

-- migrate:down
DROP FUNCTION edit_paper(text, jsonb);
DROP TABLE edited_paper;
