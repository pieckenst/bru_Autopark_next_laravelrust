-- Unassigned public observations are evidence for matching, never active platform bindings.
CREATE TABLE geo_osm_stops (
    depot_id bigint NOT NULL REFERENCES depots,
    node_id bigint NOT NULL CHECK (node_id>0),
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    received_at timestamptz NOT NULL DEFAULT now(),
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 1000),
    geometry jsonb NOT NULL CHECK (geo_shape_valid(geometry,'Point') IS TRUE),
    source text GENERATED ALWAYS AS ('https://www.openstreetmap.org/node/' || node_id::text) STORED,
    license text NOT NULL DEFAULT 'ODbL 1.0' CHECK (license='ODbL 1.0'),
    PRIMARY KEY (depot_id,node_id,observed_at)
);
CREATE TRIGGER geo_guard_osm BEFORE UPDATE OR DELETE ON geo_osm_stops
FOR EACH ROW EXECUTE FUNCTION geo_guard();

-- Keep the existing immutable GeoJSON objects as the sole approved source.
CREATE VIEW geo_verified_platforms AS
 SELECT depot_id,dataset,object_id,key,version,starts,ends,body->'geometry' AS geometry,
        (body->>'stop')::bigint AS stop_id,body->>'direction' AS direction,
        manifest->>'source' AS source,manifest->>'retrieved' AS retrieved
 FROM geo_active WHERE kind='stops' AND manifest->>'quality'='verified';

CREATE FUNCTION geo_cache_osm_stops(d bigint, places jsonb) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE added integer;
BEGIN
    IF jsonb_typeof(places) IS DISTINCT FROM 'array' OR jsonb_array_length(places) NOT BETWEEN 1 AND 25000
        OR EXISTS(SELECT FROM jsonb_array_elements(places) p WHERE
            p->>'kind' IS DISTINCT FROM 'stop' OR (p->>'id' ~ '^node/[1-9][0-9]*$') IS NOT TRUE
            OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string'
            OR (p->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$') IS NOT TRUE
            OR jsonb_array_length(p->'points') IS DISTINCT FROM 1
            OR geo_point_valid(p->'points'->0) IS NOT TRUE) THEN
        RAISE EXCEPTION 'Проверь координаты, имя и дату снимка OSM' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM depots WHERE id=d FOR UPDATE;
    INSERT INTO geo_osm_stops(depot_id,node_id,observed_at,name,geometry)
    SELECT d,substr(p->>'id',6)::bigint,(p->>'date')::timestamptz,p->>'name',
           jsonb_build_object('type','Point','coordinates',p->'points'->0)
    FROM jsonb_array_elements(places) p ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS added = ROW_COUNT;
    IF EXISTS(SELECT FROM jsonb_array_elements(places) p JOIN geo_osm_stops o
        ON o.depot_id=d AND o.node_id=substr(p->>'id',6)::bigint AND o.observed_at=(p->>'date')::timestamptz
        WHERE o.name<>p->>'name' OR o.geometry->'coordinates'<>p->'points'->0) THEN
        RAISE EXCEPTION 'Для этого снимка OSM уже сохранены другие координаты или название' USING ERRCODE='23514';
    END IF;
    RETURN added;
END $$;
