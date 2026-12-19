-- Parts are private to the importing employee. No set can reference staging data.
CREATE TABLE geo_uploads (
    depot_id bigint NOT NULL REFERENCES depots, actor bigint NOT NULL REFERENCES users,
    bundle text NOT NULL CHECK(bundle ~ '^[0-9a-f]{64}$'),
    total int NOT NULL CHECK(total BETWEEN 1 AND 48),
    dataset bigint, touched timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(depot_id,actor,bundle),
    FOREIGN KEY(depot_id,dataset) REFERENCES geo_sets(depot_id,id)
);
CREATE TABLE geo_parts (
    depot_id bigint NOT NULL, actor bigint NOT NULL, bundle text NOT NULL,
    part int NOT NULL CHECK(part BETWEEN 1 AND 48),
    payload text NOT NULL CHECK(octet_length(payload) BETWEEN 1 AND 600000),
    PRIMARY KEY(depot_id,actor,bundle,part),
    FOREIGN KEY(depot_id,actor,bundle) REFERENCES geo_uploads ON DELETE CASCADE
);

CREATE FUNCTION geo_stage(d bigint,uid bigint,token text,n bigint,parts bigint,chunk text,signature text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE upload geo_uploads;
BEGIN
    IF token !~ '^[0-9a-f]{64}$' OR parts NOT BETWEEN 1 AND 48 OR n NOT BETWEEN 1 AND parts
        OR octet_length(chunk) NOT BETWEEN 1 AND 600000 OR encode(sha256(convert_to(chunk,'UTF8')),'hex')<>signature
    THEN RETURN false; END IF;
    DELETE FROM geo_uploads WHERE depot_id=d AND dataset IS NULL AND touched<now()-interval '24 hours';
    SELECT * INTO upload FROM geo_uploads WHERE depot_id=d AND actor=uid AND bundle=token FOR UPDATE;
    IF NOT FOUND THEN
        IF (SELECT count(*) FROM geo_uploads WHERE depot_id=d AND actor=uid AND dataset IS NULL)>=3 THEN RETURN false; END IF;
        INSERT INTO geo_uploads(depot_id,actor,bundle,total) VALUES(d,uid,token,parts);
    ELSIF upload.total<>parts THEN RETURN false;
    ELSIF upload.dataset IS NOT NULL THEN RETURN true;
    ELSE UPDATE geo_uploads SET touched=now() WHERE depot_id=d AND actor=uid AND bundle=token;
    END IF;
    INSERT INTO geo_parts VALUES(d,uid,token,n,chunk) ON CONFLICT DO NOTHING;
    RETURN EXISTS(SELECT FROM geo_parts WHERE depot_id=d AND actor=uid AND bundle=token AND part=n AND payload=chunk);
END $$;

CREATE FUNCTION geo_assemble(d bigint,uid bigint,token text) RETURNS text LANGUAGE sql STABLE AS $$
    SELECT content FROM (
        SELECT string_agg(payload,'' ORDER BY part) AS content
        FROM geo_parts JOIN geo_uploads USING(depot_id,actor,bundle)
        WHERE depot_id=d AND actor=uid AND bundle=token
        GROUP BY total HAVING count(*)=total AND min(part)=1 AND max(part)=total
    ) complete WHERE encode(sha256(convert_to(content,'UTF8')),'hex')=token
$$;
