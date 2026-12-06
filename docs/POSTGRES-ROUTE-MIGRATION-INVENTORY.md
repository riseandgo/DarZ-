# PostgreSQL route migration inventory

Status: no application business-data routes have been switched to PostgreSQL. PostgreSQL session storage is wired for hosted production; a PostgreSQL-backed Express auth router and middleware module now exist, but are deliberately not wired into the running app until all user/role lookups share PostgreSQL.
Target branch: `ethio-deploy-prep`.

## Why authentication cannot be switched in isolation

The current auth middleware is synchronous because it calls better-sqlite3. PostgreSQL queries are asynchronous. Converting `currentUser`, `requireAuth`, and `requireOwner` to async therefore affects every route that uses those helpers, as well as the owner-only static page gate.

## Completed PostgreSQL groundwork

- `src/postgres-store.js` provides an injected async query/transaction boundary.
- `src/postgres-auth-store.js` provides async user lookup, owner existence checks, customer creation, race-safe first-owner creation, and non-destructive environment bootstrap.
- `src/postgres-auth.js` provides an opt-in async Express auth router, session regeneration, scrypt password verification, rate limits, CSRF token endpoint, async auth/owner middleware, and environment owner bootstrap. It is not yet imported by `server.js`.
- `scripts/test-postgres-auth.js` exercises password compatibility and the PostgreSQL Express registration/login/current-user/CSRF/owner middleware; run with `npm run test:postgres-auth`.
- `src/postgres-public-routes.js` is an opt-in async PostgreSQL implementation of the public API, including published product/page reads, visual edits, settings, enquiries, and customer configurations. It uses the PostgreSQL auth module for user identity.
- `scripts/test-postgres-public-routes.js` covers published product visibility, Printful variant pricing, category filtering, product lookup, site settings, enquiries, and configuration writes; run with `npm run test:postgres-public-routes`.
- `src/postgres-admin-content-routes.js` provides async PostgreSQL owner-only product/design and page-management routes, including publishing, unpublishing, duplication, built-in page archive/restore, image-library existence checks, and Printful variant counts.
- `scripts/test-postgres-admin-content-routes.js` covers owner content route registration, product listing/creation, page creation, and safe archive behavior; run with `npm run test:postgres-admin-content`.
- `src/postgres-admin-ops-routes.js` adds PostgreSQL dashboard counts, media upload/list/delete, visual editor draft/publish/history with transaction boundaries, customer management, enquiry management, and settings routes.
- `scripts/test-postgres-admin-ops-routes.js` covers image validation, visual HTML sanitization, owner user listing, enquiry updates, visual-edit transactions, and settings writes; run with `npm run test:postgres-admin-ops`.
- `src/postgres-admin-code-routes.js` ports the filesystem-only Code Studio API to PostgreSQL owner middleware while retaining safe path validation, size limits, symlink checks, content hashes, atomic saves, and file backups.
- `scripts/test-postgres-admin-code-routes.js` tests Code Studio listing, reading, safe paths, backup history, restore, and stale-write rejection; run with `npm run test:postgres-admin-code`.
- `src/postgres-printful-routes.js` ports Printful status, synced products, import, refresh, mockup generation, and catalogue routes to PostgreSQL while keeping tokens server-side and using checked remote image hosts.
- `scripts/test-postgres-printful-routes.js` tests missing-token handling and input validation without contacting Printful; run with `npm run test:postgres-printful`.
- `scripts/test-postgres-auth-store.js` tests those auth-store behaviors without requiring a live database.
- `src/session-store.js` uses PostgreSQL sessions when `DATABASE_URL` exists and a persistent SQLite session store locally.
- PostgreSQL schema, SQLite export, and guarded import tooling exist, but have not been rehearsed against a real hosted database.

## Route modules and dependencies

### `src/admin-routes.js` and `src/postgres-admin-content-routes.js`

- The existing `src/admin-routes.js` remains the active SQLite router and applies `router.use(requireOwner)` to the entire owner API.
- `src/postgres-admin-content-routes.js` contains the PostgreSQL owner-only product and page CRUD/publish/archive routes.
- `src/postgres-admin-ops-routes.js` contains the PostgreSQL operational routes for dashboard, media, visual edits, customers, enquiries, and settings.
- The product/page, operations, Code Studio, and Printful routers are not mounted in the server yet. The new Printful tests cover validation and configuration handling, not a live Printful round trip.
- Contains a large number of synchronous database operations (approximately 69 `db.prepare()` call sites in the audited version).
- Contains multi-statement transactions for Printful product import/refresh and visual-edit save/publish.
- Uses SQLite-specific behavior including `lastInsertRowid`, `INSERT OR IGNORE`, and better-sqlite3 transaction wrappers.
- Every handler in this router must be converted to async PostgreSQL queries as a coherent unit. The Printful import and visual-edit transaction boundaries must be preserved.

### `src/public-routes.js` and `src/postgres-public-routes.js`

- The existing `src/public-routes.js` remains the active SQLite router.
- `src/postgres-public-routes.js` now provides an async PostgreSQL replacement for public products, pages, site settings, published visual edits, enquiries, and customer configurations.
- The PostgreSQL version uses parameterized queries and async user identity lookups; it preserves published-only visibility and the DarZ Wear Printful variant retail-price behavior.
- It is not wired into `server.js` yet; it must switch at the same time as admin and checkout routes so all user IDs refer to one database.

### `src/checkout.js`

- Uses both `requireAuth` and `requireOwner`.
- Contains startup-time SQLite DDL and `PRAGMA table_info` migrations.
- Contains synchronous quote/order reads and writes, plus asynchronous Stripe and Printful network operations.
- Order status transitions and idempotency claims must become atomic PostgreSQL updates. The existing claim-before-fulfilment behavior must not be weakened.
- The Printful webhook currently finds orders using SQLite `replace(id,'-','')`; use a PostgreSQL-compatible expression or, preferably, store/query a dedicated normalized external ID with an index.
- This module needs especially careful integration tests because a database migration must not create duplicate fulfilment orders or lose webhook updates.

### `server.js`

- Still imports SQLite for application data and upload paths.
- Uses PostgreSQL-backed sessions when `DATABASE_URL` is configured; local development uses the custom persistent SQLite session store.
- The owner bootstrap function called at startup still writes to SQLite and must move with the auth routes.
- Must initialize the PostgreSQL application pool and complete required schema checks before routes accept traffic, then close all pools on graceful shutdown.
- Hosting must bind to `0.0.0.0` and read `PORT`; verify those settings in the final hosting configuration.

## Recommended migration sequence

1. Finish schema parity and data-export/import tooling.
2. Integrate and test the new async auth module with the owner-only page gate and route-level identity lookups as one coherent change.
3. Integrate the PostgreSQL public router and verify customer account/configuration/enquiry flows alongside the new async auth module.
4. Integrate and live-test the PostgreSQL product/page, operations, Code Studio, and Printful admin routers, preserving owner-only access and transaction boundaries.
5. Migrate checkout and webhooks with PostgreSQL integration tests for concurrency and idempotency.
6. Run the entire app against a disposable PostgreSQL database before importing production data.
7. Only after all application paths pass, rehearse data import and plan hosting cutover.
8. Remove SQLite-only runtime assumptions only after all production paths have moved.

## Safety rule

Do not make a partial runtime switch where authentication uses PostgreSQL but protected route data remains in SQLite (or vice versa) unless the dual-database boundary is explicitly designed and tested. Keep the existing SQLite app as the working fallback until end-to-end PostgreSQL tests pass.
