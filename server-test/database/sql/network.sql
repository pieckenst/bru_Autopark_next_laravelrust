ALTER TABLE stops ADD COLUMN code text, ADD COLUMN latitude double precision CHECK(latitude BETWEEN -90 AND 90),
    ADD COLUMN longitude double precision CHECK(longitude BETWEEN -180 AND 180),
    ADD COLUMN address text, ADD COLUMN zone text, ADD COLUMN accessible boolean,
    ADD CHECK((latitude IS NULL)=(longitude IS NULL)), ADD UNIQUE(depot_id,code);

CREATE TABLE network_imports (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL REFERENCES depots,
    actor bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    version text NOT NULL, retrieved date NOT NULL, routes jsonb NOT NULL,
    fingerprint text NOT NULL,
    UNIQUE(depot_id,id), UNIQUE(depot_id,version), UNIQUE(depot_id,fingerprint)
);
CREATE TABLE network_promotions (
    depot_id bigint NOT NULL, batch bigint NOT NULL, external_id text NOT NULL, line_id bigint NOT NULL,
    PRIMARY KEY(batch,external_id), FOREIGN KEY(depot_id,batch) REFERENCES network_imports(depot_id,id),
    FOREIGN KEY(depot_id,line_id) REFERENCES lines(depot_id,id)
);

CREATE TABLE route_editions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, line_id bigint NOT NULL,
    actor bigint NOT NULL REFERENCES users, starts date NOT NULL, ends date NOT NULL CHECK(ends>=starts),
    detour boolean NOT NULL, reason text NOT NULL, meters integer NOT NULL CHECK(meters>0),
    points jsonb NOT NULL, last_offset int NOT NULL CHECK(last_offset>=0),
    UNIQUE(line_id,id), FOREIGN KEY(depot_id,line_id) REFERENCES lines(depot_id,id)
);
-- One regular edition per day. A temporary edition overrides the regular one on its dates.
ALTER TABLE route_editions ADD CONSTRAINT distinct_editions EXCLUDE USING gist
    (int8range(line_id,line_id,'[]') WITH &&, daterange(starts,ends,'[]') WITH &&) WHERE (NOT detour);
ALTER TABLE route_editions ADD CONSTRAINT distinct_detours EXCLUDE USING gist
    (int8range(line_id,line_id,'[]') WITH &&, daterange(starts,ends,'[]') WITH &&) WHERE (detour);
CREATE FUNCTION route_edition(lid bigint,day date) RETURNS route_editions LANGUAGE sql STABLE AS $$
 SELECT e FROM route_editions e WHERE e.line_id=lid AND day BETWEEN e.starts AND e.ends ORDER BY e.detour DESC LIMIT 1
$$;
CREATE FUNCTION route_fits(lid bigint,day date,duration int) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT coalesce((route_edition(lid,day)).last_offset,0)<duration
$$;
ALTER TABLE trips ADD COLUMN edition_id bigint, ADD FOREIGN KEY(line_id,edition_id) REFERENCES route_editions(line_id,id);
CREATE FUNCTION freeze_route() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT (route_edition(NEW.line_id,s.service_date)).id INTO NEW.edition_id FROM shifts s WHERE s.id=NEW.shift_id;
 RETURN NEW;
END $$;
CREATE TRIGGER freeze_route BEFORE INSERT ON trips FOR EACH ROW EXECUTE FUNCTION freeze_route();

-- Keep the existing projection order for downstream views. Historical trips retain their original distances.
CREATE OR REPLACE VIEW trip_status AS
    SELECT t.id,t.depot_id,t.shift_id,t.label,t.line_id,t.start_min,t.end_min,t.demand,t.fare,t.pinned,
      l.code,l.origin,l.destination,coalesce(e.meters,l.meters) AS meters,l.variant,a.crew_id,coalesce(a.deadhead,0) AS deadhead,
      dep.minute AS departed,arr.minute AS arrived,can.minute AS cancelled,can.note AS cancel_reason,
      sales.sold,sales.refunds,sales.revenue,greatest(t.demand,sales.sold-sales.refunds) AS required,t.edition_id
    FROM trips t JOIN line_details l ON l.id=t.line_id LEFT JOIN route_editions e ON e.id=t.edition_id
    LEFT JOIN active_plans p ON p.shift_id=t.shift_id
    LEFT JOIN assignments a ON a.plan_id=p.id AND a.trip_id=t.id
    LEFT JOIN trip_events dep ON dep.trip_id=t.id AND dep.kind='depart'
    LEFT JOIN trip_events arr ON arr.trip_id=t.id AND arr.kind='arrive'
    LEFT JOIN trip_events can ON can.trip_id=t.id AND can.kind='cancel'
    CROSS JOIN LATERAL (
        SELECT count(*) AS sold,count(refunded_at) AS refunds,
          coalesce(sum(fare) FILTER (WHERE refunded_at IS NULL),0) AS revenue
        FROM tickets WHERE trip_id=t.id
    ) sales;

CREATE FUNCTION network_register(did bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
   'batches',ARRAY(SELECT jsonb_build_object('id',id,'version',version,'retrieved',retrieved,'fingerprint',fingerprint,
      'routes',routes,'published',coalesce((SELECT jsonb_object_agg(external_id,line_id) FROM network_promotions p WHERE p.batch=i.id),'{}'))
      FROM network_imports i WHERE depot_id=did ORDER BY id DESC),
   'editions',ARRAY(SELECT e FROM route_editions e WHERE depot_id=did ORDER BY starts DESC,id DESC))
$$;

-- Preserve the existing label and generation conflict checks, then validate new trips against the effective path.
ALTER FUNCTION timetable_preview(bigint,date,date,bigint) RENAME TO timetable_candidates;
CREATE FUNCTION timetable_preview(did bigint, first_day date, last_day date, only_line bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH preview AS (SELECT timetable_candidates(did,first_day,last_day,only_line) AS body),
 checked AS (
    SELECT ord,CASE WHEN r->>'status'='new' AND NOT route_fits((r->>'line_id')::bigint,(r->>'day')::date,
        (r->>'end_min')::int-(r->>'start_min')::int)
        THEN r || jsonb_build_object('status','conflict','conflict','Промежуточная остановка позже окончания рейса')
        ELSE r END AS item FROM preview,jsonb_array_elements(body->'rows') WITH ORDINALITY p(r,ord)
 )
 SELECT jsonb_build_object('rows',coalesce(jsonb_agg(item ORDER BY ord),'[]'),
    'new',count(*) FILTER(WHERE item->>'status'='new'),
    'existing',count(*) FILTER(WHERE item->>'status'='existing'),
    'conflicts',count(*) FILTER(WHERE item->>'status'='conflict'),
    'new_shifts',count(DISTINCT item->>'day') FILTER(WHERE item->>'status'='new' AND item->>'shift_id' IS NULL))
 FROM checked
$$;
