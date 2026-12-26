CREATE TABLE tariffs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,depot_id bigint NOT NULL,
    title text NOT NULL, line_id bigint, starts date NOT NULL, ends date NOT NULL,
    price bigint NOT NULL CHECK(price>0), active boolean NOT NULL DEFAULT true, CHECK(starts<=ends),
    actor bigint NOT NULL REFERENCES users, UNIQUE(depot_id,title,starts),
    FOREIGN KEY(depot_id,line_id) REFERENCES lines(depot_id,id)
);
ALTER TABLE tickets ADD COLUMN tariff_id bigint REFERENCES tariffs;
ALTER TABLE tickets ADD COLUMN payment_method text NOT NULL DEFAULT 'unknown'
 CHECK(payment_method IN ('unknown','cash','card','bank','mobile','pass'));
CREATE TABLE payments (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ticket_id bigint NOT NULL REFERENCES tickets,
    kind text NOT NULL CHECK(kind IN ('sale','refund')), amount bigint NOT NULL,
    method text NOT NULL, actor bigint NOT NULL REFERENCES users, recorded_at timestamptz NOT NULL,
    CHECK((kind='sale' AND amount>0) OR (kind='refund' AND amount<0)), UNIQUE(ticket_id,kind)
);
INSERT INTO payments(ticket_id,kind,amount,method,actor,recorded_at)
 SELECT id,'sale',fare,payment_method,actor,sold_at FROM tickets
 UNION ALL SELECT id,'refund',-fare,payment_method,coalesce(refunded_by,actor),refunded_at FROM tickets WHERE refunded_at IS NOT NULL;
CREATE FUNCTION record_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO payments(ticket_id,kind,amount,method,actor,recorded_at)
   VALUES(NEW.id,'sale',NEW.fare,NEW.payment_method,NEW.actor,NEW.sold_at);
 ELSIF NEW.refunded_at IS NOT NULL AND OLD.refunded_at IS NULL THEN
   INSERT INTO payments(ticket_id,kind,amount,method,actor,recorded_at)
   VALUES(NEW.id,'refund',-NEW.fare,NEW.payment_method,NEW.refunded_by,NEW.refunded_at);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ticket_payment AFTER INSERT OR UPDATE OF refunded_at ON tickets FOR EACH ROW EXECUTE FUNCTION record_payment();

ALTER TABLE parts ADD COLUMN unit text NOT NULL DEFAULT 'шт.';
ALTER TABLE parts ADD COLUMN minimum integer NOT NULL DEFAULT 0 CHECK(minimum>=0);
ALTER TABLE parts ADD COLUMN supplier text;
CREATE OR REPLACE VIEW inventory AS
    SELECT p.id,p.depot_id,p.sku,p.name,p.price,coalesce(sum(received-used),0) AS on_hand,coalesce(sum(reserved),0) AS reserved,
      coalesce(sum(received-used-reserved),0) AS free,coalesce(sum(requested),0) AS requested,p.unit,p.minimum,p.supplier
    FROM parts p LEFT JOIN part_balances b ON b.part_id=p.id GROUP BY p.id;
