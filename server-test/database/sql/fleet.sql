-- Depot is the authorization and serialization boundary. Times are service-day minutes.
CREATE TABLE depots (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE,
    revision bigint NOT NULL DEFAULT 1,
    demo boolean NOT NULL DEFAULT false
);
CREATE TABLE depot_access (
    depot_id bigint REFERENCES depots, user_id bigint REFERENCES users,
    role text NOT NULL CHECK (role IN ('admin','dispatcher','mechanic','stock','cashier','viewer')),
    PRIMARY KEY (depot_id,user_id)
);
CREATE TABLE stops (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, name text NOT NULL,
    UNIQUE (depot_id,id), UNIQUE(depot_id,name)
);
CREATE TABLE transfers (
    depot_id bigint NOT NULL, origin bigint, destination bigint,
    minutes integer NOT NULL CHECK(minutes > 0), meters integer NOT NULL CHECK(meters > 0),
    PRIMARY KEY (depot_id,origin,destination), CHECK(origin <> destination),
    FOREIGN KEY(depot_id,origin) REFERENCES stops(depot_id,id),
    FOREIGN KEY(depot_id,destination) REFERENCES stops(depot_id,id)
);
CREATE TABLE lines (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, code text NOT NULL, variant integer NOT NULL DEFAULT 1,
    meters integer NOT NULL CHECK (meters > 0),
    UNIQUE(depot_id,id), UNIQUE(depot_id,code,variant)
);
CREATE TABLE line_stops (
    depot_id bigint NOT NULL, line_id bigint, ordinal integer CHECK(ordinal>0), stop_id bigint NOT NULL,
    PRIMARY KEY(line_id,ordinal),
    FOREIGN KEY(depot_id,line_id) REFERENCES lines(depot_id,id),
    FOREIGN KEY(depot_id,stop_id) REFERENCES stops(depot_id,id)
);
CREATE TABLE buses (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, number text NOT NULL, model text NOT NULL,
    capacity integer NOT NULL CHECK(capacity>0), odometer bigint NOT NULL DEFAULT 0 CHECK(odometer>=0),
    norm_ml_km integer NOT NULL CHECK(norm_ml_km>0),
    UNIQUE(depot_id,id), UNIQUE(depot_id,number)
);
CREATE TABLE drivers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, name text NOT NULL, license_until date NOT NULL,
    UNIQUE(depot_id,id)
);
CREATE TABLE shifts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL REFERENCES depots, service_date date NOT NULL,
    prep integer NOT NULL DEFAULT 5 CHECK(prep BETWEEN 0 AND 120),
    UNIQUE(depot_id,id), UNIQUE(depot_id,service_date)
);
CREATE TABLE crews (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, shift_id bigint NOT NULL, bus_id bigint NOT NULL, driver_id bigint NOT NULL,
    location bigint NOT NULL, available integer NOT NULL, until_min integer NOT NULL,
    reserve boolean NOT NULL DEFAULT false, absent boolean NOT NULL DEFAULT false,
    break_start integer, break_end integer,
    CHECK(available>=0 AND available<until_min AND until_min<=2880),
    CHECK((break_start IS NULL AND break_end IS NULL) OR
      (break_start IS NOT NULL AND break_end IS NOT NULL AND break_start>=available AND break_start<break_end AND break_end<=until_min)),
    UNIQUE(shift_id,id), UNIQUE(shift_id,bus_id), UNIQUE(shift_id,driver_id),
    FOREIGN KEY(depot_id,shift_id) REFERENCES shifts(depot_id,id),
    FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id),
    FOREIGN KEY(depot_id,driver_id) REFERENCES drivers(depot_id,id),
    FOREIGN KEY(depot_id,location) REFERENCES stops(depot_id,id)
);
CREATE TABLE trips (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    depot_id bigint NOT NULL, shift_id bigint NOT NULL, label text NOT NULL, line_id bigint NOT NULL,
    start_min integer NOT NULL, end_min integer NOT NULL, demand integer NOT NULL CHECK(demand>0),
    fare bigint NOT NULL CHECK(fare>0), pinned boolean NOT NULL DEFAULT false,
    CHECK(start_min>=0 AND start_min<end_min AND end_min<=2880),
    UNIQUE(shift_id,id), UNIQUE(shift_id,label),
    FOREIGN KEY(depot_id,shift_id) REFERENCES shifts(depot_id,id),
    FOREIGN KEY(depot_id,line_id) REFERENCES lines(depot_id,id)
);
CREATE TABLE calculations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL REFERENCES shifts,
    revision bigint NOT NULL, actor bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    snapshot jsonb NOT NULL, alternatives jsonb NOT NULL, UNIQUE(shift_id,id)
);
CREATE TABLE plans (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL REFERENCES shifts,
    version integer NOT NULL CHECK(version>0), actor bigint NOT NULL REFERENCES users,
    method text NOT NULL, calculation_id bigint UNIQUE, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(shift_id,id), UNIQUE(shift_id,version),
    FOREIGN KEY(shift_id,calculation_id) REFERENCES calculations(shift_id,id)
);
CREATE TABLE assignments (
    shift_id bigint NOT NULL, plan_id bigint, trip_id bigint, crew_id bigint, deadhead integer NOT NULL DEFAULT 0 CHECK(deadhead>=0),
    PRIMARY KEY(plan_id,trip_id),
    FOREIGN KEY(shift_id,plan_id) REFERENCES plans(shift_id,id),
    FOREIGN KEY(shift_id,trip_id) REFERENCES trips(shift_id,id),
    FOREIGN KEY(shift_id,crew_id) REFERENCES crews(shift_id,id)
);
CREATE TABLE trip_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL, trip_id bigint NOT NULL,
    kind text NOT NULL CHECK(kind IN ('depart','arrive','cancel')), minute integer NOT NULL CHECK(minute BETWEEN 0 AND 2880),
    crew_id bigint, actor bigint NOT NULL REFERENCES users, note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(trip_id,kind), CHECK (kind='cancel' OR crew_id IS NOT NULL),
    FOREIGN KEY(shift_id,trip_id) REFERENCES trips(shift_id,id),
    FOREIGN KEY(shift_id,crew_id) REFERENCES crews(shift_id,id)
);
CREATE TABLE incidents (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, bus_id bigint NOT NULL,
    defect text NOT NULL, actor bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz, inspector bigint REFERENCES users, inspection text,
    UNIQUE(depot_id,id), FOREIGN KEY(depot_id,bus_id) REFERENCES buses(depot_id,id)
);
CREATE UNIQUE INDEX one_ban ON incidents(bus_id) WHERE closed_at IS NULL;
CREATE TABLE affected_trips (
    incident_id bigint REFERENCES incidents, trip_id bigint REFERENCES trips, PRIMARY KEY(incident_id,trip_id)
);
CREATE TABLE bays (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL REFERENCES depots, name text NOT NULL,
    UNIQUE(depot_id,id), UNIQUE(depot_id,name)
);
CREATE TABLE work_orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, incident_id bigint NOT NULL UNIQUE,
    bay_id bigint NOT NULL, starts timestamp NOT NULL, ends timestamp NOT NULL, CHECK(starts<ends),
    finished_at timestamptz, work text, labor_cost bigint CHECK(labor_cost>=0),
    UNIQUE(depot_id,id),
    FOREIGN KEY(depot_id,incident_id) REFERENCES incidents(depot_id,id),
    FOREIGN KEY(depot_id,bay_id) REFERENCES bays(depot_id,id)
);
CREATE TABLE parts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL REFERENCES depots,
    sku text NOT NULL, name text NOT NULL, price bigint NOT NULL CHECK(price>=0),
    UNIQUE(depot_id,id), UNIQUE(depot_id,sku)
);
CREATE TABLE stock_moves (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, depot_id bigint NOT NULL, part_id bigint NOT NULL,
    order_id bigint, kind text NOT NULL CHECK(kind IN ('receive','reserve','release','consume','return','request','fulfill')),
    qty integer NOT NULL CHECK(qty>0), price bigint NOT NULL CHECK(price>=0),
    actor bigint NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((order_id IS NULL) = (kind='receive')),
    FOREIGN KEY(depot_id,part_id) REFERENCES parts(depot_id,id),
    FOREIGN KEY(depot_id,order_id) REFERENCES work_orders(depot_id,id)
);
CREATE INDEX stock_by_part ON stock_moves(part_id,order_id);
CREATE TABLE fuel_entries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL, crew_id bigint NOT NULL,
    odometer bigint NOT NULL, km bigint NOT NULL CHECK(km>=0), ml bigint NOT NULL CHECK(ml>0),
    cost bigint NOT NULL CHECK(cost>=0), actor bigint NOT NULL REFERENCES users,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY(shift_id,crew_id) REFERENCES crews(shift_id,id)
);
CREATE TABLE tickets (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, trip_id bigint NOT NULL REFERENCES trips,
    channel text NOT NULL CHECK(channel IN ('cashdesk','conductor','validator','qr','online')),
    fare bigint NOT NULL CHECK(fare>0), actor bigint NOT NULL REFERENCES users, sold_at timestamptz NOT NULL DEFAULT now(),
    refunded_at timestamptz, refunded_by bigint REFERENCES users, refund_reason text
);
CREATE INDEX tickets_by_trip ON tickets(trip_id);
CREATE TABLE operations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL REFERENCES shifts,
    actor bigint NOT NULL REFERENCES users, operation_key text NOT NULL, action text NOT NULL,
    payload jsonb NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(actor,shift_id,operation_key)
);
CREATE INDEX history_by_shift ON operations(shift_id,id DESC);
