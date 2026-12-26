CREATE OR REPLACE FUNCTION geo_cache_osm_stops(d bigint, places jsonb) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE added integer;
BEGIN
    IF jsonb_typeof(places) IS DISTINCT FROM 'array' OR jsonb_array_length(places) NOT BETWEEN 1 AND 25000 THEN
        RAISE EXCEPTION 'Проверь состав набора наблюдений OSM' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT FROM jsonb_array_elements(places) p WHERE
        (p->>'id' ~ '^node/[1-9][0-9]{0,18}$') IS NOT TRUE
        OR NOT pg_input_is_valid(substr(p->>'id',6),'bigint')) THEN
        RAISE EXCEPTION 'Проверь идентификатор узла OSM' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT FROM jsonb_array_elements(places) p WHERE
            jsonb_typeof(p) IS DISTINCT FROM 'object'
            OR p->>'kind' IS DISTINCT FROM 'stop'
            OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string'
            OR (p->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$') IS NOT TRUE
            OR length(trim(p->>'name')) NOT BETWEEN 1 AND 1000
            OR to_char((p->>'date')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') IS DISTINCT FROM p->>'date'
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
EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION 'Проверь координаты, имя и дату снимка OSM' USING ERRCODE='23514';
END $$;
