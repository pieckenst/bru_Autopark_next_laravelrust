-- Preserve the identity and provenance of the existing fixture depot.
DO $$
DECLARE
    depot bigint;
    number integer := 1;
    candidate text;
BEGIN
    SELECT id INTO depot FROM depots WHERE name='Учебный парк' AND demo FOR UPDATE;
    IF depot IS NULL THEN RETURN; END IF;
    LOOP
        candidate := 'Автопарк №' || number;
        EXIT WHEN NOT EXISTS (SELECT 1 FROM depots WHERE name=candidate);
        number := number + 1;
    END LOOP;
    UPDATE depots SET name=candidate WHERE id=depot;
END $$;
