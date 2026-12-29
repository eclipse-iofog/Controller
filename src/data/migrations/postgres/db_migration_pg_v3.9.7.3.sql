-- Bind the local AMQP listener of existing routers to the loopback address.
-- The listener is stored under the uuid of the agent (<iofog_uuid>-amqp), not under the uuid of the
-- router microservice. Only this listener changes, and only where it still has the address 0.0.0.0,
-- so the statement is safe to run more than once.
-- CASE checks its conditions in order, so only router rows whose text has the form of a JSON object are cast to jsonb.
UPDATE "Microservices"
SET config = jsonb_set(config::jsonb, ARRAY['listeners', iofog_uuid || '-amqp', 'host'], '"127.0.0.1"'::jsonb)::text
WHERE (
    CASE WHEN catalog_item_id IN (
        SELECT id FROM "CatalogItems"
        WHERE name = 'Router' AND category = 'SYSTEM' AND publisher = 'Eclipse ioFog' AND registry_id = 1
    ) THEN
        CASE WHEN config LIKE '{%}'
        THEN config::jsonb #>> ARRAY['listeners', iofog_uuid || '-amqp', 'host']
        END
    END
) = '0.0.0.0';
