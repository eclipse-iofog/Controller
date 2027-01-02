# Database migrations

## Fresh install (empty database)

New installations apply the **baseline 3.9.4** schema and seed files, then every version
newer than 3.9.4 in order. The runner in `src/data/providers/database-provider.js` uses this
path when `schema_version` is unset and `untilVersion` is not provided. `SchemaVersion` then
has one row for 3.9.4 and one for each later version. Baseline files do not create
hardware-inventory tables, architecture HAL/BLE foreign keys, or HAL/RESTBlue catalog rows.

The baseline, 3.9.0 and 3.9.4 files for MySQL have `TEXT` columns with `DEFAULT ''`, which MySQL refuses in its default strict
mode. The runner repeats such a statement without strict mode, and MySQL gives the column the default `NULL`. MariaDB accepts the
statement and keeps `''`. Do not use a default on a `TEXT` column in a new file.

Do **not** edit the baseline files to add later changes. Add a new version instead; a fresh
install picks it up after the baseline.

| Version | Migration | Seeder |
|---------|-----------|--------|
| 3.9.4 (fresh) | `db_migration_*_baseline_v3.9.4.sql` | `db_seeder_*_baseline_v3.9.4.sql` |
| 3.9.7 | `db_migration_*_v3.9.7.sql` | none |
| 3.9.7.1 | `db_migration_*_v3.9.7.1.sql` | none |
| 3.9.7.2 | `db_migration_*_v3.9.7.2.sql` | none |
| 3.9.7.3 | `db_migration_*_v3.9.7.3.sql` | none |
| 3.9.7.4 | `db_migration_*_v3.9.7.4.sql` | none |

## Upgrade from 3.8.0

Existing 3.8.0 databases apply **incremental** 3.9.0 migrate-then-seed, then **3.9.3**, then **3.9.4**, then **3.9.7**, then **3.9.7.1**, then **3.9.7.2**, then **3.9.7.3**, then **3.9.7.4**.
Do **not** edit a version file once it is in a release or a release candidate (`db_*_v3.8.0.sql` through `db_*_v3.9.7.3.sql` today). The incremental 3.9.0
migration drops architecture HAL/BLE foreign keys before deleting HAL/RESTBlue catalog rows.
The 3.9.3 step adds nullable `supplemental_groups` on `Microservices` only.
The 3.9.4 step adds `image_pull_status` on `MicroserviceStatuses`.
The 3.9.7 step adds the `NatsAccountDeleteClaims` table (signed NATS account delete claims).
The 3.9.7.1 step changes `ConfigMaps.data`, `Secrets.data`, `NatsAccounts.jwt` and `Microservices.config` to `LONGTEXT` on MySQL
and MariaDB, where `TEXT` holds at most 65,535 bytes. It changes nothing on SQLite and PostgreSQL. It is a version of its own
because v3.9.7-rc.1 databases already have 3.9.7.
The 3.9.7.2 step looks for the local AMQP listener of a router under the uuid of the router microservice. Controller stores it under
the uuid of the agent, so this step changes nothing. It stays because v3.9.7-rc.5 databases already have it.
The 3.9.7.3 step binds that listener (`<agent uuid>-amqp`) of existing routers to `127.0.0.1`. It is a data update, not a schema
change. It touches only this listener, and only where it still has the address `0.0.0.0`, so it is safe to run more than once.
The 3.9.7.4 step changes `Fogs.latitude` and `Fogs.longitude` to `DOUBLE` on MySQL and MariaDB, and `Fogs.gps_device` to `TEXT` on
MySQL, MariaDB and PostgreSQL. It changes nothing on SQLite.

A version without a seeder file has no seed data. The runner records its seeder version anyway.

`untilVersion: '3.8.0'` still builds a 3.8 fixture via the incremental chain (used by tests).
Never apply baseline 3.9.4 and the 3.8 chain on the same database.

| Version | Migration | Seeder |
|---------|-----------|--------|
| 3.8.0 | `db_migration_*_v3.8.0.sql` | `db_seeder_*_v3.8.0.sql` |
| 3.9.0 (upgrade) | `db_migration_*_v3.9.0.sql` | `db_seeder_*_v3.9.0.sql` |
| 3.9.3 (upgrade) | `db_migration_*_v3.9.3.sql` | `db_seeder_*_v3.9.3.sql` |
| 3.9.4 (upgrade) | `db_migration_*_v3.9.4.sql` | `db_seeder_*_v3.9.4.sql` |
| 3.9.7 | `db_migration_*_v3.9.7.sql` | none |
| 3.9.7.1 | `db_migration_*_v3.9.7.1.sql` | none |
| 3.9.7.2 | `db_migration_*_v3.9.7.2.sql` | none |
| 3.9.7.3 | `db_migration_*_v3.9.7.3.sql` | none |
| 3.9.7.4 | `db_migration_*_v3.9.7.4.sql` | none |

Greenfield only vs pre-3.8: wipe the data directory or database before upgrading from pre-3.8 builds.
There is no v3.7→v3.8 incremental migrator.

## Pre-3.8 historical files

| File pattern | Purpose |
|--------------|---------|
| `db_migration_*_v1.1.0.sql` | Legacy incremental schema through Controller ≤3.7 |
| `db_seeder_*_v1.0.2.sql` | Legacy seed data (`FogTypes`, `registry.hub.docker.com`) |

These files remain in the tree for reference only. **Do not** point the migration runner at them
for new installs.
