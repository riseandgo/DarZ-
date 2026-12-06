# PostgreSQL schema and data migration runbook

This is a manual, staged migration toolchain. The existing `npm start` runtime remains SQLite. The separate `npm run start:postgres` runtime composes the new PostgreSQL routes, but production startup is intentionally blocked until a real PostgreSQL rehearsal and the deployment checklist pass.

## 1. Export the existing SQLite data

On `ethio-deploy-prep`:

```bash
npm run export:sqlite
```

The exporter writes a private JSON file under `data/exports/`. It includes password hashes and customer/order data. Do not commit or share it.

## 2. Run code and mocked tests

```bash
npm test
npm run test:postgres
```

The PostgreSQL tests use mocked pools for route and transaction behavior. They do not prove real-server compatibility. A separate disposable PostgreSQL integration rehearsal is mandatory.

## 3. Create a fresh, empty PostgreSQL database

Set `DATABASE_URL` as a private Codespaces secret/environment variable. Never paste it into source, chat, or terminal screenshots.

```bash
npm run apply:postgres-schema
```

The schema command checks for existing DarZ tables and refuses to overwrite them. It applies `migrations/postgres/001_initial_schema.sql`, including the durable media blob and Code Studio tables, and records schema version 1. It does not import data. Do not run this against an existing or production database.

## 4. Import database records and media files

Use the exact private export path printed by the export command:

```bash
npm run import:postgres -- data/exports/darz-sqlite-export-YYYY-MM-DDTHH-MM-SS-sssZ.json
npm run import:media
```

The importer:
- validates the export format and exact allowlisted table list;
- starts one PostgreSQL transaction;
- refuses to import if any target DarZ application table contains rows;
- inserts explicit IDs and values using parameterized statements;
- advances identity sequences after preserving IDs;
- checks constraints and verifies every table's row count;
- rolls back on an error.

The media step copies each existing upload from `data/uploads` into the PostgreSQL `media.content` BYTEA column. It checks filenames, source sizes, missing files, and the 256 MB media storage budget. The PostgreSQL runtime refuses startup while any media row has no content blob.

## 5. Verify before any application cutover

Compare all 13 SQLite-export table counts with the importer output. Verify the media blob count and bytes. Then inspect representative products, pages, owner/customer roles, Printful links, checkout quotes and orders using a read-only inspection script or PostgreSQL client. Do not print password hashes or shipping addresses in logs.

The existing SQLite database remains the source of truth until the complete PostgreSQL runtime passes real integration tests. Do not point production traffic at this database yet.

## Commands

- `npm run check:postgres` — Node syntax checks for the SQLite guard, PostgreSQL server, route modules and test scripts.
- `npm run test:postgres` — combined syntax, store, route, import, media-import and session test suite. These tests are mocked; no live PostgreSQL is required.
- `npm run test:postgres-routes` — runs the PostgreSQL auth, public, admin, Printful, checkout and webhook route suites.
- `npm run test:import-media` — tests the media importer's copy, missing-file, size-mismatch and storage-budget safeguards.
- `npm run start:postgres` — starts the opt-in PostgreSQL runtime in non-production/staging mode; production mode intentionally refuses startup until the real-database, migration, payment/webhook and hosting checks pass.
- `npm start` — local SQLite runtime; production mode intentionally refuses startup.
- `npm run export:sqlite` — read-only export; does not require PostgreSQL.
- `npm run apply:postgres-schema` — requires `pg` and `DATABASE_URL`; fresh empty target only.
- `npm run import:postgres -- <export-file>` — requires `pg`, `DATABASE_URL`, baseline schema already applied, and a private export file.
- `npm run import:media` — requires `DATABASE_URL`, imported media metadata, and the original `data/uploads` directory.

## Important boundaries

- The new PostgreSQL runtime is separate from the existing SQLite runtime; `npm start` does not switch to PostgreSQL.
- Uploaded media bytes and Code Studio overrides/revisions are now designed to persist in PostgreSQL, not the app container.
- The PostgreSQL media blob budget is capped at 256 MB to leave room within EthioDeploy's 512 MB database allowance.
- Live Stripe test-mode checkout, Printful API calls, Geoscape address verification, concurrency, cold starts and webhook retries still need staging tests.
- No production credentials, DNS changes, or customer-facing launch should happen until the readiness checklist is cleared.
