-- No source is inferred for pre-existing coordinates, demo transfers or imported estimates.
ALTER TABLE stops ADD COLUMN provenance jsonb CHECK(provenance IS NULL OR latitude IS NOT NULL);
ALTER TABLE route_editions ADD COLUMN provenance jsonb, ADD COLUMN geometry jsonb
    CHECK(geometry IS NULL OR (provenance IS NOT NULL AND geometry->>'type'='LineString'
        AND jsonb_array_length(geometry->'coordinates') BETWEEN 2 AND 2000));

CREATE TABLE road_versions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, origin bigint NOT NULL, destination bigint NOT NULL,
    starts date NOT NULL, minutes integer NOT NULL CHECK(minutes>0), meters integer NOT NULL CHECK(meters>0),
    provenance jsonb, actor bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    CHECK(origin<>destination),
    FOREIGN KEY(depot_id,origin) REFERENCES stops(depot_id,id),
    FOREIGN KEY(depot_id,destination) REFERENCES stops(depot_id,id)
);
CREATE INDEX road_versions_lookup ON road_versions(depot_id,origin,destination,starts DESC,id DESC);

-- Each correction takes effect on its service date, including on shifts crossing midnight.
CREATE FUNCTION road_matrix(d bigint, day date) RETURNS jsonb LANGUAGE sql STABLE AS $$
    WITH candidates AS (
        SELECT origin,destination,minutes,meters,starts,id AS version,provenance
        FROM road_versions WHERE depot_id=d AND starts<=day
        UNION ALL
        SELECT origin,destination,minutes,meters,NULL,NULL,NULL FROM transfers WHERE depot_id=d
    ), active AS (
        SELECT DISTINCT ON (origin,destination) * FROM candidates
        ORDER BY origin,destination,starts DESC NULLS LAST,version DESC
    )
    SELECT coalesce(jsonb_agg(a ORDER BY origin,destination),'[]') FROM active a
$$;

ALTER TABLE shifts ADD COLUMN yard bigint, ADD COLUMN verified_only boolean NOT NULL DEFAULT false,
    ADD FOREIGN KEY(depot_id,yard) REFERENCES stops(depot_id,id);
ALTER TABLE assignments ADD COLUMN inbound jsonb, ADD COLUMN homebound jsonb;

CREATE OR REPLACE FUNCTION planning_input(sid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
    'prep',s.prep,'yard',s.yard,'verified_only',s.verified_only,
    'trips',coalesce((SELECT jsonb_agg(to_jsonb(t)||jsonb_build_object('inbound',a.inbound,'homebound',a.homebound)
        ORDER BY coalesce(t.departed,t.start_min), t.departed IS NULL,t.id)
        FROM trip_status t LEFT JOIN active_plans p ON p.shift_id=t.shift_id
        LEFT JOIN assignments a ON a.plan_id=p.id AND a.trip_id=t.id WHERE t.shift_id=s.id),'[]'),
    'crews',coalesce((SELECT jsonb_agg(c ORDER BY length(c.number),c.number,c.id) FROM crew_status c WHERE c.shift_id=s.id),'[]'),
    'transfers',road_matrix(s.depot_id,s.service_date)
 ) FROM shifts s WHERE s.id=sid;
$$;
