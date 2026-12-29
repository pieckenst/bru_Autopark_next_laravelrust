-- The business object id is stable within a park and a layer. Identical feature bodies are shared.
CREATE TABLE geo_sets (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, actor bigint NOT NULL REFERENCES users,
    kind text NOT NULL CHECK(kind IN ('stops','routes','matrix','schedules','depots','restrictions')),
    version text NOT NULL, starts date NOT NULL, ends date NOT NULL CHECK(ends>=starts),
    manifest jsonb NOT NULL, checksum text NOT NULL, validation jsonb,
    state text NOT NULL DEFAULT 'loaded' CHECK(state IN ('loaded','checked','approved','active','archived','rejected')),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(depot_id,kind,version), UNIQUE(depot_id,id)
);
CREATE UNIQUE INDEX geo_one_active ON geo_sets(depot_id,kind) WHERE state='active';
CREATE TABLE geo_objects (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, digest bytea NOT NULL, body jsonb NOT NULL,
    UNIQUE(depot_id,digest), UNIQUE(depot_id,id)
);
CREATE TABLE geo_members (
    depot_id bigint NOT NULL, dataset bigint NOT NULL, key text NOT NULL, object_id bigint NOT NULL,
    PRIMARY KEY(dataset,key),
    FOREIGN KEY(depot_id,dataset) REFERENCES geo_sets(depot_id,id),
    FOREIGN KEY(depot_id,object_id) REFERENCES geo_objects(depot_id,id)
);
CREATE TABLE geo_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, dataset bigint NOT NULL REFERENCES geo_sets,
    actor bigint NOT NULL REFERENCES users, state text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE VIEW geo_features AS
 SELECT m.dataset,m.key,m.object_id,o.body FROM geo_members m JOIN geo_objects o ON o.id=m.object_id;
CREATE VIEW geo_active AS
 SELECT s.depot_id,s.kind,s.version,s.starts,s.ends,s.manifest,f.*
 FROM geo_sets s JOIN geo_features f ON f.dataset=s.id WHERE s.state='active';

CREATE FUNCTION geo_load(d bigint, uid bigint, meta jsonb, entries jsonb, expected text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
    signature text;
    target bigint;
BEGIN
    SELECT encode(sha256(convert_to(jsonb_build_array(meta,jsonb_agg(item ORDER BY item->>'id' COLLATE "C"))::text,'UTF8')),'hex')
    INTO signature FROM jsonb_array_elements(entries) item;
    IF expected IS NOT NULL AND expected<>signature THEN RETURN -1; END IF;
    SELECT id INTO target FROM geo_sets WHERE depot_id=d AND kind=meta->>'kind' AND version=meta->>'version' AND checksum=signature;
    IF FOUND THEN RETURN target; END IF;
    INSERT INTO geo_sets(depot_id,actor,kind,version,starts,ends,manifest,checksum)
    VALUES(d,uid,meta->>'kind',meta->>'version',(meta->>'starts')::date,(meta->>'ends')::date,meta,signature)
    ON CONFLICT DO NOTHING RETURNING id INTO target;
    IF target IS NULL THEN RETURN 0; END IF;
    INSERT INTO geo_objects(depot_id,digest,body)
    SELECT d,sha256(convert_to(item::text,'UTF8')),item FROM jsonb_array_elements(entries) item
    ON CONFLICT DO NOTHING;
    INSERT INTO geo_members(depot_id,dataset,key,object_id)
    SELECT d,target,item->>'id',o.id FROM jsonb_array_elements(entries) item
    JOIN geo_objects o ON o.depot_id=d AND o.digest=sha256(convert_to(item::text,'UTF8'));
    INSERT INTO geo_events(dataset,actor,state) VALUES(target,uid,'loaded');
    RETURN target;
END $$;

-- Validation is repeated with the current dependencies immediately before publication.
CREATE FUNCTION geo_issues(target bigint) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
    s geo_sets;
    problem text;
    issues jsonb := '[]';
    item jsonb;
    path bigint[];
    from_stop bigint;
    to_stop bigint;
    seen text[] := '{}';
    pair text;
    start_id bigint;
    step jsonb;
    offset_min int;
    distance_m int;
BEGIN
    SELECT * INTO STRICT s FROM geo_sets WHERE id=target;
    FOR item IN SELECT body FROM geo_features WHERE dataset=s.id ORDER BY key LOOP
      problem := NULL;
      pair := NULL;
      BEGIN
        IF s.kind='stops' THEN
            IF NOT EXISTS(SELECT FROM stops WHERE id=(item->>'stop')::bigint AND depot_id=s.depot_id)
               OR coalesce(length(btrim(item->>'direction')),0)=0 THEN
                problem := 'Нужны остановка парка и направление платформы';
            ELSIF EXISTS(SELECT FROM geo_sets old JOIN geo_features f ON f.dataset=old.id
                WHERE old.depot_id=s.depot_id AND old.kind='stops' AND old.state IN ('active','archived')
                AND f.key=item->>'id' AND f.body->'stop' IS DISTINCT FROM item->'stop') THEN
                problem := 'Изменена привязка постоянного кода платформы';
            END IF;
        ELSIF s.kind IN ('matrix','restrictions','depots') THEN
            SELECT (a.body->>'stop')::bigint,(b.body->>'stop')::bigint INTO from_stop,to_stop
            FROM geo_active a JOIN geo_active b ON b.dataset=a.dataset
            WHERE a.depot_id=s.depot_id AND a.kind='stops' AND a.starts<=s.starts AND a.ends>=s.ends
              AND a.key=item->>'from' AND b.key=item->>'to';
            IF from_stop IS NULL OR to_stop IS NULL OR from_stop=to_stop THEN
                problem := 'Нужны разные точки действующей остановочной сети на весь период';
            END IF;
            pair := from_stop||':'||to_stop;
            IF s.kind='matrix' AND NOT coalesce((item->>'meters')::int BETWEEN 1 AND 1000000
                AND (item->>'seconds')::int BETWEEN 1 AND 172800 AND item->>'time_basis' IN ('model','gps'),false) THEN
                problem := 'Проверь метры, секунды и происхождение времени';
            ELSIF s.kind='depots' THEN
                pair := item->>'yard';
                IF NOT EXISTS(SELECT FROM stops WHERE id=pair::bigint AND depot_id=s.depot_id) THEN
                    problem := 'Нет точки депо в парке';
                END IF;
            ELSIF s.kind='restrictions' AND coalesce(length(btrim(item->>'reason')),0)=0 THEN
                problem := 'Укажи основание запрета проезда';
            END IF;
        ELSIF s.kind='routes' THEN
            pair := item->>'line';
            SELECT array_agg(stop_id ORDER BY ordinal) INTO path FROM line_stops
            WHERE depot_id=s.depot_id AND line_id=pair::bigint;
            IF path IS NULL OR path IS DISTINCT FROM ARRAY(
                SELECT (p.body->>'stop')::bigint FROM jsonb_array_elements_text(item->'path') WITH ORDINALITY a(code,n)
                LEFT JOIN geo_active p ON p.depot_id=s.depot_id AND p.kind='stops' AND p.key=a.code
                AND p.starts<=s.starts AND p.ends>=s.ends ORDER BY a.n
            ) THEN
                problem := 'Нарушена последовательность обязательных платформ направления';
            ELSIF NOT coalesce((item->>'meters')::int BETWEEN 1 AND 1000000
                AND jsonb_array_length(item->'points')=cardinality(path)-2,false) THEN
                problem := 'Проверь длину и промежуточные остановки';
            ELSE
                offset_min := 0;
                distance_m := 0;
                start_id := 2;
                FOR step IN SELECT * FROM jsonb_array_elements(item->'points') LOOP
                    IF NOT coalesce((step->>'stop')::bigint=path[start_id] AND (step->>'arrival')::int>offset_min
                        AND (step->>'departure')::int BETWEEN (step->>'arrival')::int AND 2879
                        AND (step->>'meters')::int BETWEEN distance_m+1 AND (item->>'meters')::int-1,false) THEN
                        problem := 'Проверь время и накопленное расстояние по остановкам';
                    END IF;
                    offset_min := (step->>'departure')::int;
                    distance_m := (step->>'meters')::int;
                    start_id := start_id+1;
                END LOOP;
            END IF;
        ELSE
            pair := item->>'label';
            IF NOT EXISTS(SELECT FROM lines WHERE id=(item->>'line')::bigint AND depot_id=s.depot_id)
                OR NOT coalesce(length(btrim(pair))>0 AND octet_length(pair)<=500
                    AND (item->>'start')::int BETWEEN 0 AND 2879
                    AND (item->>'end')::int BETWEEN (item->>'start')::int+1 AND 2880
                    AND (item->>'weekdays')::int BETWEEN 1 AND 127
                    AND (item->>'demand')::int BETWEEN 1 AND 1000000
                    AND (item->>'fare')::int BETWEEN 1 AND 1000000,false) THEN
                problem := 'Проверь направление, обозначение, дни недели, время, спрос и тариф';
            END IF;
        END IF;
        IF pair=ANY(seen) THEN problem := 'Повтор объекта или направленной пары'; END IF;
        seen := array_append(seen,pair);
      EXCEPTION WHEN data_exception THEN problem := 'Неверный тип или диапазон реквизита'; END;
      IF problem IS NOT NULL THEN
          issues := issues || jsonb_build_array(jsonb_build_object('id',item->>'id','problem',problem));
      END IF;
    END LOOP;
    RETURN issues;
END $$;

-- Imported editions remain valid foreign-key targets after rollback. Only manual editions
-- participate in the original calendar exclusions. A manual detour always wins.
ALTER TABLE route_editions ADD COLUMN geo_set bigint REFERENCES geo_sets,
    ADD COLUMN geo_object bigint REFERENCES geo_objects,
    DROP CONSTRAINT distinct_editions;
ALTER TABLE route_editions ADD CONSTRAINT distinct_editions EXCLUDE USING gist
    (int8range(line_id,line_id,'[]') WITH &&, daterange(starts,ends,'[]') WITH &&)
    WHERE (NOT detour AND geo_set IS NULL);
CREATE UNIQUE INDEX geo_edition ON route_editions(geo_set,line_id);
CREATE OR REPLACE FUNCTION route_edition(lid bigint,day date) RETURNS route_editions LANGUAGE sql STABLE AS $$
 SELECT e FROM route_editions e LEFT JOIN geo_sets g ON g.id=e.geo_set
 WHERE e.line_id=lid AND day BETWEEN e.starts AND e.ends AND (g.id IS NULL OR g.state='active')
 ORDER BY e.detour DESC,e.geo_set NULLS LAST LIMIT 1
$$;

ALTER TABLE timetable_templates ADD COLUMN geo_set bigint REFERENCES geo_sets;
CREATE UNIQUE INDEX geo_template ON timetable_templates(geo_set,label);
CREATE FUNCTION geo_publish(target bigint,uid bigint) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE
    s geo_sets;
    old bigint;
BEGIN
    SELECT * INTO STRICT s FROM geo_sets WHERE id=target;
    SELECT id INTO old FROM geo_sets WHERE depot_id=s.depot_id AND kind=s.kind AND state='active';
    UPDATE geo_sets SET state='archived' WHERE id=old;
    IF FOUND THEN INSERT INTO geo_events(dataset,actor,state) VALUES(old,uid,'archived'); END IF;
    UPDATE geo_sets SET state='active' WHERE id=target;
    INSERT INTO geo_events(dataset,actor,state) VALUES(target,uid,'active');
    IF s.kind='stops' AND old IS NOT NULL AND EXISTS(
        SELECT FROM geo_features a JOIN geo_features b ON b.dataset=target AND a.key=b.key
        JOIN geo_active f ON f.depot_id=s.depot_id AND f.kind IN ('matrix','routes','depots','restrictions')
        WHERE a.dataset=old AND (a.body->'geometry',a.body->'direction') IS DISTINCT FROM
            (b.body->'geometry',b.body->'direction') AND
            (f.body->>'from'=a.key OR f.body->>'to'=a.key OR jsonb_exists(f.body->'path',a.key))
    ) THEN RETURN false; END IF;
    IF s.kind='stops' AND EXISTS(
        SELECT FROM geo_sets g WHERE g.depot_id=s.depot_id AND g.state='active'
          AND g.kind IN ('routes','matrix','restrictions','depots') AND geo_issues(g.id)<>'[]'::jsonb
    ) THEN RETURN false; END IF;
    IF s.kind='routes' THEN
        INSERT INTO route_editions(depot_id,line_id,actor,starts,ends,detour,reason,meters,points,last_offset,provenance,geo_object,geo_set)
        SELECT s.depot_id,(body->>'line')::bigint,uid,s.starts,s.ends,false,s.version,
            (body->>'meters')::int,body->'points',coalesce((body->'points'->-1->>'departure')::int,0),
            jsonb_build_object('source',s.manifest->'source','quality',s.manifest->'quality','retrieved',s.manifest->'retrieved'),
            object_id,s.id FROM geo_features WHERE dataset=s.id ON CONFLICT(geo_set,line_id) DO NOTHING;
    ELSIF s.kind='schedules' THEN
        UPDATE timetable_templates SET active=false WHERE geo_set=old;
        INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,last_date,weekdays,geo_set)
        SELECT s.depot_id,(body->>'line')::bigint,body->>'label',(body->>'start')::int,(body->>'end')::int,
            (body->>'demand')::int,(body->>'fare')::int,s.starts,s.ends,(body->>'weekdays')::int,s.id
        FROM geo_features WHERE dataset=s.id ON CONFLICT(geo_set,label) DO UPDATE SET active=true;
    END IF;
    RETURN true;
END $$;

-- Resolve shared geometry only for the register. Keep the existing import metadata.
ALTER FUNCTION network_register(bigint) RENAME TO original_network_register;
CREATE FUNCTION network_register(did bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT original_network_register(did) || jsonb_build_object('editions',ARRAY(
    SELECT to_jsonb(e)||jsonb_build_object('geometry',coalesce(e.geometry,o.body->'geometry'),'state',g.state)
    FROM route_editions e LEFT JOIN geo_objects o ON o.id=e.geo_object LEFT JOIN geo_sets g ON g.id=e.geo_set
    WHERE e.depot_id=did ORDER BY e.starts DESC,e.id DESC))
$$;

CREATE FUNCTION geo_stops(d bigint,day date) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH platforms AS (
    SELECT (body->>'stop')::bigint AS stop_id,jsonb_agg(jsonb_build_object('key',key,'dataset',dataset,
        'coordinates',body->'geometry'->'coordinates','direction',body->'direction','quality',manifest->'quality')
        ORDER BY key) AS items
    FROM geo_active WHERE depot_id=d AND kind='stops' AND day BETWEEN starts AND ends GROUP BY 1
 )
 SELECT coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('platforms',coalesce(p.items,'[]')) ORDER BY s.id),'[]')
 FROM stops s LEFT JOIN platforms p ON p.stop_id=s.id WHERE s.depot_id=d
$$;

CREATE VIEW geo_edges AS
 SELECT f.*, (a.body->>'stop')::bigint AS origin,(b.body->>'stop')::bigint AS destination
 FROM geo_active f JOIN geo_active a ON a.depot_id=f.depot_id AND a.kind='stops' AND a.key=f.body->>'from'
 JOIN geo_active b ON b.dataset=a.dataset AND b.key=f.body->>'to'
 WHERE f.kind IN ('matrix','restrictions','depots');

-- The previous road_versions/transfers selector stays authoritative outside the imported coverage.
ALTER FUNCTION road_matrix(bigint,date) RENAME TO recorded_roads;
CREATE FUNCTION road_matrix(d bigint, day date) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH edges AS MATERIALIZED (
    SELECT * FROM geo_edges WHERE depot_id=d AND day BETWEEN starts AND ends AND kind IN ('matrix','restrictions')
 ), chosen AS (
    SELECT origin,destination,jsonb_build_object('origin',origin,'destination',destination,
        'minutes',ceil((body->>'seconds')::numeric/60)::int,'meters',(body->>'meters')::int,
        'dataset',dataset,'feature',key,'time_basis',body->'time_basis','starts',starts,
        'provenance',jsonb_build_object('source',manifest->'source','quality',manifest->'quality','retrieved',manifest->'retrieved')) AS leg
    FROM edges WHERE kind='matrix'
    UNION ALL
    SELECT (v->>'origin')::bigint,(v->>'destination')::bigint,v FROM jsonb_array_elements(recorded_roads(d,day)) v
    WHERE NOT EXISTS(SELECT FROM edges e WHERE e.kind='matrix' AND (e.origin,e.destination)=((v->>'origin')::bigint,(v->>'destination')::bigint))
 )
 SELECT coalesce(jsonb_agg(leg ORDER BY origin,destination),'[]') FROM chosen c
 WHERE NOT EXISTS(SELECT FROM edges e WHERE e.kind='restrictions' AND (e.origin,e.destination)=(c.origin,c.destination))
$$;

-- Freeze the sources of a trip when its schedule and approved itinerary are bound.
ALTER TABLE trips ADD COLUMN geo_sources bigint[];
CREATE OR REPLACE FUNCTION freeze_route() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT (route_edition(NEW.line_id,s.service_date)).id INTO NEW.edition_id FROM shifts s WHERE s.id=NEW.shift_id;
 NEW.geo_sources := ARRAY(
   SELECT geo_set FROM route_editions WHERE id=NEW.edition_id AND geo_set IS NOT NULL
   UNION SELECT geo_set FROM timetable_templates WHERE id=NEW.timetable_template_id AND geo_set IS NOT NULL
   UNION SELECT g.id FROM geo_sets g JOIN shifts s ON s.depot_id=g.depot_id
     WHERE s.id=NEW.shift_id AND g.kind='stops' AND g.state='active' AND s.service_date BETWEEN g.starts AND g.ends
       AND EXISTS(SELECT FROM route_editions e WHERE e.id=NEW.edition_id AND e.geo_set IS NOT NULL)
   ORDER BY 1
 );
 RETURN NEW;
END $$;

CREATE FUNCTION geo_sources(sid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH source_ids AS (
   SELECT unnest(t.geo_sources) AS id FROM trips t WHERE t.shift_id=sid
   UNION
   SELECT g.id FROM shifts s JOIN geo_sets g ON s.depot_id=g.depot_id
    WHERE s.id=sid AND g.state='active' AND s.service_date BETWEEN g.starts AND g.ends
    AND (g.kind IN ('stops','matrix','restrictions') OR (g.kind='depots' AND s.yard IS NOT NULL))
   UNION
   SELECT (a.inbound->>'dataset')::bigint FROM active_plans p JOIN assignments a ON a.plan_id=p.id
    JOIN trip_events e ON e.trip_id=a.trip_id AND e.kind='depart' WHERE p.shift_id=sid
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'version',version,'checksum',checksum)
    ORDER BY kind,id),'[]') FROM geo_sets WHERE id IN (SELECT id FROM source_ids)
$$;
ALTER FUNCTION planning_input(bigint) RENAME TO planning_without_sources;
CREATE FUNCTION planning_input(sid bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT planning_without_sources(s.id) || jsonb_build_object('sources',geo_sources(s.id),
      'yard_exit',gate.origin,'yard_entry',gate.destination)
 FROM shifts s LEFT JOIN geo_edges gate ON gate.depot_id=s.depot_id AND gate.kind='depots'
    AND gate.body->>'yard'=s.yard::text AND s.service_date BETWEEN gate.starts AND gate.ends
 WHERE s.id=sid
$$;

-- A plan and every assignment inherit the calculation snapshot. Initial plans have no calculation.
CREATE TABLE geo_plan_sources (
    plan_id bigint PRIMARY KEY REFERENCES plans, sources jsonb NOT NULL
);
CREATE FUNCTION geo_freeze_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO geo_plan_sources VALUES(NEW.id,coalesce(
        (SELECT snapshot->'sources' FROM calculations WHERE id=NEW.calculation_id),geo_sources(NEW.shift_id)));
    RETURN NEW;
END $$;
CREATE TRIGGER freeze_plan_sources AFTER INSERT ON plans FOR EACH ROW EXECUTE FUNCTION geo_freeze_plan();

CREATE FUNCTION geo_catalog(d bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'manifest',g.manifest,'state',g.state,'checksum',g.checksum,
   'count',(SELECT count(*) FROM geo_members WHERE dataset=g.id),'validation',g.validation,
   'history',ARRAY(SELECT jsonb_build_object('state',state,'at',occurred_at,'actor',actor)
      FROM geo_events WHERE dataset=g.id ORDER BY id)) ORDER BY g.id DESC),'[]')
 FROM geo_sets g WHERE g.depot_id=d
$$;
