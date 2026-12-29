-- Set the router local AMQP listener to bind the loopback address on existing routers.
-- Only the per-router <uuid>-amqp listener is touched, and only where it still holds the
-- old 0.0.0.0 value, so the statement changes nothing else and is safe to run more than once.
-- The CASE guards the jsonb cast so it runs only on router rows: another microservice may hold a
-- config that is not JSON, and casting it to jsonb would otherwise fail the whole migration.
UPDATE "Microservices"
SET config = jsonb_set(config::jsonb, ARRAY['listeners', uuid || '-amqp', 'host'], '"127.0.0.1"'::jsonb)::text
WHERE (
    CASE WHEN catalog_item_id IN (
        SELECT id FROM "CatalogItems"
        WHERE name = 'Router' AND category = 'SYSTEM' AND publisher = 'Eclipse ioFog' AND registry_id = 1
    )
    THEN config::jsonb #>> ARRAY['listeners', uuid || '-amqp', 'host']
    ELSE NULL END
) = '0.0.0.0';
