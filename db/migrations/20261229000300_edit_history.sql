-- migrate:up

-- Every edit is remembered with the values from before and after it, so the Manage page can
-- show what changed and undo it.
CREATE TABLE paper_edit (
    edit_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    paper_id text NOT NULL,  -- no foreign key: the history must outlive a remove and restore
    before jsonb NOT NULL,   -- only the parts that changed, in the shape of paper_state()
    after jsonb NOT NULL,
    old_content jsonb,       -- the MongoDB text from before, if the abstract was edited
    edited_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX paper_edit_paper_idx ON paper_edit(paper_id, edit_id);

-- Everything edit_paper() can change, as one JSON value
CREATE FUNCTION paper_state(p_paper_id text) RETURNS jsonb
LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object(
        'title', p.title,
        'year', p.publication_year,
        'venue', (SELECT jsonb_build_object('id', v.venue_id, 'name', v.name)
                  FROM venue v WHERE v.venue_id = p.venue_id),
        'authors', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                       'author_id', a.author_id, 'name', a.name, 'orcid', a.orcid,
                       'h_index', a.h_index,
                       'institution_ids', ARRAY(SELECT af.institution_id FROM author_affiliation af
                                                WHERE af.paper_id = au.paper_id
                                                  AND af.author_id = au.author_id ORDER BY 1),
                       'merge_ids', ARRAY(SELECT mp.merge_id
                                          FROM author_merge_paper mp JOIN author_merge m USING (merge_id)
                                          WHERE mp.paper_id = au.paper_id
                                            AND m.kept_id = au.author_id ORDER BY 1))
                   ORDER BY au.author_order)
            FROM authorship au JOIN author a USING (author_id)
            WHERE au.paper_id = p.paper_id), '[]'),
        'topics', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', t.topic_id, 'name', t.name,
                       'relevance', pt.relevance, 'is_primary', pt.is_primary) ORDER BY t.topic_id)
            FROM paper_topic pt JOIN topic t USING (topic_id)
            WHERE pt.paper_id = p.paper_id), '[]'),
        'cites', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', c.cited_id, 'name', q.title,
                       'source', c.source) ORDER BY c.cited_id)
            FROM citation c JOIN paper q ON q.paper_id = c.cited_id
            WHERE c.citing_id = p.paper_id), '[]'))
    FROM paper p WHERE p.paper_id = p_paper_id;
$$;

-- The edit itself keeps its code under a new name; edit_paper() now also writes the history,
-- in the same transaction.
ALTER FUNCTION edit_paper(text, jsonb) RENAME TO apply_paper_edit;

-- p_old_content: the MongoDB text from before, if the abstract is being changed too
CREATE FUNCTION edit_paper(p_paper_id text, p_changes jsonb, p_old_content jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    old_state jsonb;
    new_state jsonb;
    result jsonb;
    changed text[];
BEGIN
    PERFORM 1 FROM paper WHERE paper_id = p_paper_id FOR UPDATE;
    old_state := paper_state(p_paper_id);
    result := apply_paper_edit(p_paper_id, p_changes);
    IF result IS NULL THEN
        RETURN NULL;
    END IF;
    new_state := paper_state(p_paper_id);
    SELECT coalesce(array_agg(key), '{}') INTO changed
    FROM jsonb_each(old_state) WHERE value IS DISTINCT FROM new_state->key;

    IF cardinality(changed) > 0 OR p_old_content IS NOT NULL THEN
        INSERT INTO paper_edit (paper_id, before, after, old_content)
        SELECT p_paper_id,
               (SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM jsonb_each(old_state)
                WHERE key = ANY(changed)),
               (SELECT coalesce(jsonb_object_agg(key, value), '{}') FROM jsonb_each(new_state)
                WHERE key = ANY(changed)),
               p_old_content;
    END IF;
    RETURN result;
END;
$$;

-- Put back what an edit changed. Later edits of the same paper have to be undone first (SQ004).
-- Returns {paper_id, title, author_ids, deleted_author_ids, content}; content is the old
-- MongoDB text, or null if the abstract wasn't edited.
CREATE FUNCTION undo_paper_edit(p_edit_id bigint) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
    e paper_edit;
    changes jsonb := '{}';
    result jsonb;
BEGIN
    SELECT * INTO e FROM paper_edit WHERE edit_id = p_edit_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Edit % not found', p_edit_id USING ERRCODE = 'P0002';
    END IF;
    PERFORM 1 FROM paper WHERE paper_id = e.paper_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This paper has been removed. Restore it first' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (SELECT 1 FROM paper_edit x WHERE x.paper_id = e.paper_id AND x.edit_id > e.edit_id) THEN
        RAISE EXCEPTION 'This paper was edited again later. Undo that edit first'
            USING ERRCODE = 'SQ004';
    END IF;

    IF e.before ? 'title' THEN
        changes := changes || jsonb_build_object('title', e.before->'title');
    END IF;
    IF e.before ? 'year' THEN
        changes := changes || jsonb_build_object('year', e.before->'year');
    END IF;
    IF e.before ? 'venue' THEN
        changes := changes || jsonb_build_object('venue_id', e.before->'venue'->'id');
    END IF;
    IF e.before ? 'topics' THEN
        changes := changes || jsonb_build_object('topic_ids',
            ARRAY(SELECT x->>'id' FROM jsonb_array_elements(e.before->'topics') x));
    END IF;
    IF e.before ? 'cites' THEN  -- a paper that has been removed since can't be cited again
        changes := changes || jsonb_build_object('cites',
            ARRAY(SELECT p.paper_id FROM jsonb_array_elements(e.before->'cites') x
                  JOIN paper p ON p.paper_id = x->>'id'));
    END IF;
    IF e.before ? 'authors' THEN
        -- Authors the edit deleted come back; one merged since then is now the kept author
        INSERT INTO author (author_id, name, orcid, h_index)
        SELECT x->>'author_id', x->>'name', x->>'orcid', (x->>'h_index')::integer
        FROM jsonb_array_elements(e.before->'authors') x
        WHERE NOT EXISTS (SELECT 1 FROM author_merge m WHERE m.removed_id = x->>'author_id')
        ON CONFLICT (author_id) DO NOTHING;
        changes := changes || jsonb_build_object('authors', (
            SELECT jsonb_agg(jsonb_build_object('author_id', who, 'institution_ids', institutions)
                             ORDER BY first_at)
            FROM (SELECT coalesce(m.kept_id, x.value->>'author_id') AS who,
                         min(x.ordinality) AS first_at,
                         (array_agg(x.value->'institution_ids' ORDER BY x.ordinality))[1] AS institutions
                  FROM jsonb_array_elements(e.before->'authors') WITH ORDINALITY x
                  LEFT JOIN author_merge m ON m.removed_id = x.value->>'author_id'
                  GROUP BY 1) byline));
    END IF;

    result := apply_paper_edit(e.paper_id, changes);

    -- Details of rows that were deleted and are back: scores, sources, merge bookkeeping
    UPDATE paper_topic pt SET relevance = (x->>'relevance')::double precision,
                              is_primary = (x->>'is_primary')::boolean
    FROM jsonb_array_elements(coalesce(e.before->'topics', '[]')) x
    WHERE pt.paper_id = e.paper_id AND pt.topic_id = x->>'id';
    UPDATE citation c SET source = x->>'source'
    FROM jsonb_array_elements(coalesce(e.before->'cites', '[]')) x
    WHERE c.citing_id = e.paper_id AND c.cited_id = x->>'id';
    INSERT INTO author_merge_paper (merge_id, paper_id)
    SELECT m.merge_id, e.paper_id
    FROM jsonb_array_elements(coalesce(e.before->'authors', '[]')) x
    CROSS JOIN LATERAL jsonb_array_elements_text(x->'merge_ids') AS old(merge_id)
    JOIN author_merge m ON m.merge_id = old.merge_id::bigint AND m.kept_id = x->>'author_id'
    ON CONFLICT DO NOTHING;

    DELETE FROM paper_edit WHERE edit_id = e.edit_id;
    RETURN result || jsonb_build_object('paper_id', e.paper_id, 'content', e.old_content);
END;
$$;

REVOKE EXECUTE ON FUNCTION edit_paper(text, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION undo_paper_edit(bigint) FROM PUBLIC;

-- migrate:down
DROP FUNCTION undo_paper_edit(bigint);
DROP FUNCTION edit_paper(text, jsonb, jsonb);
ALTER FUNCTION apply_paper_edit(text, jsonb) RENAME TO edit_paper;
DROP FUNCTION paper_state(text);
DROP TABLE paper_edit;
