# PostgreSQL route migration inventory

Status: source audit only; no application routes have been switched to PostgreSQL.
Target branch: `ethio-deploy-prep`.

## Why authentication cannot be switched in isolation

The current auth middleware is synchronous because it calls better-sqlite3. PostgreSQL queries are asynchronous. Converting `currentUser`, `requireAuth`, and `requireOwner` to async therefore affects every route that uses those helpers, and the database calls inside those route handlers must also be migrated.

## Route modules and dependencies

### `src/admin-routes.js`

- Applies `router.use(requireOwner)` to the entire owner API.
- Contains a large number of synchronous database operations (approximately 69 `db.prepare()` call sites in the audited version).
- Contains multi-statement transactions for Printful product import/refresh and visual-edit save/publish.
- Uses SQLite-specific behavior including `lastInsertRowid`, `INSERT OR IGNORE`, and better-sqlite3 transaction wrappers.
- Every handler in this router must be converted to async PostgreSQL queries as a coherent unit. The Printful import and visual-edit transaction boundaries must be preserved.

### `src/public-routes.js`

- Uses `currentUser(req)` when saving an enquiry and applies `requireAuth` to configuration saving.
- Contains synchronous product, page, media, and enquiry queries.
- Must be migrated together with the async auth middleware; otherwise current-user lookup and protected configuration writes will have incompatible return types.

### `src/checkout.js`

- Uses both `requireAuth` and `requireOwner`.
- Contains startup-time SQLite DDL and `PRAGMA table_info` migrations.
- Contains synchronous quote/order reads and writes, plus asynchronous Stripe and Printful network operations.
- Order status transitions and idempotency claims must become atomic PostgreSQL updates. The existing claim-before-fulfilment behavior must not be weakened.
- The Printful webhook currently finds orders using SQLite `replace(id,'-','')`; use a PostgreSQL-compatible expression or, preferably, store/query a dedicated normalized external ID with an index.
- This module needs especially careful integration tests because a database migration must not create duplicate fulfilment orders or lose webhook updates.

### `server.js`

- Imports the SQLite database module indirectly for local data/upload paths.
- Configures `connect-sqlite3` for sessions.
- Calls owner bootstrap during startup.
- Must initialize the PostgreSQL pool and run safe migrations before routes accept traffic, use a durable session store, and close the pool on graceful shutdown.
- Hosting must bind to `0.0.0.0` and read `PORT`; verify those settings in the final hosting configuration.

## Recommended migration sequence

1. Finish schema parity and data-export/import tooling.
2. Add PostgreSQL driver and durable session-store packages with a synchronized lockfile.
3. Migrate auth service, middleware, sessions, and owner bootstrap.
4. Migrate public routes and verify customer account/configuration/enquiry flows.
5. Migrate admin routes in logical groups, preserving transactions and owner-only access.
6. Migrate checkout and webhooks with PostgreSQL integration tests for concurrency and idempotency.
7. Remove SQLite-only runtime assumptions only after all production paths have moved.
8. Test the full application against a disposable PostgreSQL database before any production data import or deployment cutover.

## Safety rule

Do not make a partial runtime switch where auth uses PostgreSQL but protected route data remains in SQLite (or vice versa) unless the dual-database boundary is explicitly designed and tested. Keep the existing SQLite app as the working fallback until end-to-end PostgreSQL tests pass.
