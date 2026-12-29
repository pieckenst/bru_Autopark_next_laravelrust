ALTER TABLE geo_uploads ADD COLUMN receipts text[];
ALTER TABLE geo_sets ADD CONSTRAINT geo_kind_string CHECK (
    jsonb_typeof(manifest->'kind') IS NOT DISTINCT FROM 'string' AND kind=manifest->>'kind'
);
CREATE OR REPLACE FUNCTION geo_stage(d bigint,uid bigint,token text,n bigint,parts bigint,chunk text,signature text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE upload geo_uploads;
BEGIN
    IF token !~ '^[0-9a-f]{64}$' OR parts NOT BETWEEN 1 AND 48 OR n NOT BETWEEN 1 AND parts
        OR octet_length(chunk) NOT BETWEEN 1 AND 600000 OR encode(sha256(convert_to(chunk,'UTF8')),'hex')<>signature
    THEN RETURN false; END IF;
    PERFORM 1 FROM depots WHERE id=d FOR UPDATE;
    DELETE FROM geo_uploads WHERE depot_id=d AND dataset IS NULL AND touched<now()-interval '24 hours';
    SELECT * INTO upload FROM geo_uploads WHERE depot_id=d AND actor=uid AND bundle=token FOR UPDATE;
    IF NOT FOUND THEN
        IF (SELECT count(*) FROM geo_uploads WHERE depot_id=d AND actor=uid AND dataset IS NULL)>=3 THEN RETURN false; END IF;
        INSERT INTO geo_uploads(depot_id,actor,bundle,total) VALUES(d,uid,token,parts);
    ELSIF upload.total<>parts THEN RETURN false;
    ELSIF upload.dataset IS NOT NULL THEN
        -- Legacy completions have no verifiable boundaries. complete remains replayable.
        RETURN coalesce(upload.receipts[n::int]=signature,false);
    ELSE UPDATE geo_uploads SET touched=now() WHERE depot_id=d AND actor=uid AND bundle=token;
    END IF;
    INSERT INTO geo_parts VALUES(d,uid,token,n,chunk) ON CONFLICT DO NOTHING;
    RETURN EXISTS(SELECT FROM geo_parts WHERE depot_id=d AND actor=uid AND bundle=token AND part=n AND payload=chunk);
END $$;

CREATE OR REPLACE FUNCTION geo_assemble(d bigint,uid bigint,token text) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT content FROM (
        SELECT string_agg(payload,'' ORDER BY part) AS content
        FROM geo_parts JOIN geo_uploads USING(depot_id,actor,bundle)
        WHERE depot_id=d AND actor=uid AND bundle=token AND touched>=now()-interval '24 hours'
        GROUP BY total HAVING count(*)=total AND min(part)=1 AND max(part)=total
    ) complete WHERE encode(sha256(convert_to(content,'UTF8')),'hex')=token
$$;
