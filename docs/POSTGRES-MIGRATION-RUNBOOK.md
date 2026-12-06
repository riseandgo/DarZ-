# PostgreSQL schema and data migration runbook

This is a manual, staged migration toolchain. It is not connected to the live DarZ runtime and must only be used against a disposable/new PostgreSQL database during rehearsal.

## 1. Export the existing SQLite data

On `ethio-deploy-prep`:

```bash
npm run export:sqlite
```

The exporter writes a private JSON file under `data/exports/`. It includes password hashes and customer/order data. Do not commit or share it.

## 2. Install the PostgreSQL driver when ready to rehearse

The current application still has no `pg` dependency. Before running the PostgreSQL scripts, install it on this branch:

```bash
npm install pg
```

This should update both `package.json` and `package-lock.json`. Commit both together. Do not manually edit the lockfile.

## 3. Create a fresh, empty PostgreSQL database

Set `DATABASE_URL` as a private Codespaces secret/environment variable. Never paste it into source, chat, or terminal screenshots.

The schema command checks for existing DarZ tables and refuses to overwrite them:

```bash
npm run apply:postgres-schema
```

It applies `migrations/postgres/001_initial_schema.sql` and records schema version 1. It does not import data.

## 4. Import the private export

Use the exact private export path printed by the export command:

```bash
npm run import:postgres -- data/exports/darz-sqlite-export-YYYY-MM-DDTHH-MM-SS-sssZ.json
```

The importer:
- validates the export format and exact allowlisted table list;
- starts one PostgreSQL transaction;
- refuses to import if any target DarZ application table contains rows;
- inserts explicit IDs and values using parameterized statements;
- advances identity sequences after preserving IDs;
- checks constraints and verifies every table's row count;
- rolls back on an error.

The import script does not merge data, overwrite existing rows, or import active sessions.

## 5. Verify before any application cutover

Compare all 13 table counts printed by the exporter and importer. Then verify representative products, pages, owner/customer roles, Printful links, checkout quotes and orders using a read-only inspection script or PostgreSQL client. Do not print password hashes or shipping addresses in logs.

The existing SQLite database remains the source of truth until the PostgreSQL app passes full integration tests. Do not point the production website at this database yet.

## Commands available

- `npm run export:sqlite` — read-only export; no PostgreSQL dependency.
- `npm run test:postgres-store` — unit tests for the injected async store.
- `npm run test:postgres-import` — mocked importer safety tests.
- `npm run apply:postgres-schema` — requires `pg` and `DATABASE_URL`; fresh empty target only.
- `npm run import:postgres -- <export-file>` — requires `pg`, `DATABASE_URL`, baseline schema already applied, and a private export file.

None of these commands switches the running DarZ website from SQLite to PostgreSQL.
