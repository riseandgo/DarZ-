# PostgreSQL route migration inventory

Status: the active `server.js` runtime remains SQLite. A separate `server-postgres.js` runtime now composes the PostgreSQL auth, public, admin, and checkout modules, but it is not production-enabled and has not been tested against a real PostgreSQL database.
Target branch: `ethio-deploy-prep`.

## Why authentication cannot be switched in isolation

The current auth middleware is synchronous because it calls better-sqlite3. PostgreSQL queries are asynchronous. Converting `currentUser`, `requireAuth`, and `requireOwner` to async therefore affects every route that uses those helpers, as well as the owner-only static page gate.

## Completed PostgreSQL groundwork

- `src/postgres-store.js` provides an injected async query/transaction boundary.
- `src/postgres-auth-store.js` provides async user lookup, owner existence checks, customer creation, race-safe first-owner creation, and non-destructive environment bootstrap.
- `src/postgres-auth.js` provides an opt-in async Express auth router, session regeneration, scrypt password verification, rate limits, CSRF token endpoint, async auth/owner middleware, and environment owner bootstrap. It is imported by the separate `server-postgres.js` runtime, not the active SQLite `server.js`.
- `scripts/test-postgres-auth.js` exercises password compatibility and the PostgreSQL Express registration/login/current-user/CSRF/owner middleware; run with `npm run test:postgres-auth`.
- `src/postgres-public-routes.js` is an opt-in async PostgreSQL implementation of the public API, including published product/page reads, visual edits, settings, enquiries, and customer configurations. It uses the PostgreSQL auth module for user identity.
- `scripts/test-postgres-public-routes.js` covers published product visibility, Printful variant pricing, category filtering, product lookup, site settings, enquiries, and configuration writes; run with `npm run test:postgres-public-routes`.
- `src/postgres-admin-content-routes.js` provides async PostgreSQL owner-only product/design and page-management routes, including publishing, unpublishing, duplication, built-in page archive/restore, image-library existence checks, and Printful variant counts.
- `scripts/test-postgres-admin-content-routes.js` covers owner content route registration, product listing/creation, page creation, and safe archive behavior; run with `npm run test:postgres-admin-content`.
- `src/postgres-admin-ops-routes.js` adds PostgreSQL dashboard counts, media upload/list/delete, visual editor draft/publish/history with transaction boundaries, customer management, enquiry management, and settings routes. New media bytes are stored in the PostgreSQL `media.content` BYTEA column (256 MB app cap), not container files.
- `scripts/test-postgres-admin-ops-routes.js` covers image validation, visual HTML sanitization, owner user listing, enquiry updates, visual-edit transactions, and settings writes; run with `npm run test:postgres-admin-ops`.
- `src/postgres-admin-code-routes.js` stores Code Studio overrides and revision history in PostgreSQL while retaining safe path validation, size limits, symlink checks, and content hashes. `createCodeOverrideMiddleware` serves saved overrides before the deployed public bundle.
- `scripts/test-postgres-admin-code-routes.js` tests Code Studio listing, reading, safe paths, backup history, restore, and stale-write rejection; run with `npm run test:postgres-admin-code`.
- `src/postgres-printful-routes.js` ports Printful status, synced products, import, refresh, mockup generation, and catalogue routes to PostgreSQL while keeping tokens server-side and using checked remote image hosts.
- `src/postgres-admin-routes.js` composes the new admin modules behind one database-backed owner check, avoiding repeated role lookups.
- `scripts/test-postgres-printful-routes.js` tests missing-token handling and input validation without contacting Printful; run with `npm run test:postgres-printful`.
- `src/postgres-checkout.js` provides PostgreSQL quote/order operations, Stripe checkout sessions, Stripe/Printful webhooks, customer order history, and owner order recovery. Stripe fulfilment claims and shipment updates use row-locked transactions.
- `scripts/test-postgres-checkout.js` tests price rules, Stripe signature verification, customer order privacy, expired quotes, owner recovery guards, and invalid webhook rejection; run with `npm run test:postgres-checkout`.
- `scripts/test-postgres-checkout-idempotency.js` simulates concurrent duplicate Stripe events and verifies only one Printful order is created by the transactional claim logic.
- `scripts/import-media-blobs.js` and `scripts/test-import-media-blobs.js` migrate and test durable media bytes in PostgreSQL.
- `scripts/test-postgres-auth-store.js` tests those auth-store behaviors without requiring a live database.
- `src/session-store.js` uses PostgreSQL sessions when `DATABASE_URL` exists and a persistent SQLite session store locally.
- `server-postgres.js` verifies the schema and media blobs before startup, and uses PostgreSQL-backed media serving and Code Studio overrides. Production mode is deliberately blocked until real integration and hosting checks pass.
- PostgreSQL schema, SQLite export, guarded record import, and media blob import tooling exist, but have not been rehearsed against a real hosted database.

## Route modules and dependencies

### `src/admin-routes.js` and PostgreSQL admin route modules

- The existing `src/admin-routes.js` remains the active SQLite router and applies `router.use(requireOwner)` to the entire owner API.
- `src/postgres-admin-content-routes.js` contains the PostgreSQL owner-only product and page CRUD/publish/archive routes.
- `src/postgres-admin-ops-routes.js` contains the PostgreSQL operational routes for dashboard, media, visual edits, customers, enquiries, and settings.
- The PostgreSQL admin modules are composed by `src/postgres-admin-routes.js` and mounted by the separate `server-postgres.js` runtime; the existing `server.js` still runs SQLite.
- The old `src/admin-routes.js` remains active and still contains approximately 69 synchronous `db.prepare()` call sites, filesystem operations, and SQLite transactions.
- The PostgreSQL replacements have mocked route coverage only. Printful has not yet been tested against the live Printful account, media blob import has not yet been rehearsed, and the composed runtime has not yet been tested against a real PostgreSQL server.

### `src/public-routes.js` and `src/postgres-public-routes.js`

- The existing `src/public-routes.js` remains the active SQLite router.
- `src/postgres-public-routes.js` now provides an async PostgreSQL replacement for public products, pages, site settings, published visual edits, enquiries, and customer configurations.
- The PostgreSQL version uses parameterized queries and async user identity lookups; it preserves published-only visibility and the DarZ Wear Printful variant retail-price behavior.
- It is not wired into `server.js` yet; it must switch at the same time as admin and checkout routes so all user IDs refer to one database.

### `src/checkout.js` and `src/postgres-checkout.js`

- The existing `src/checkout.js` remains the active SQLite checkout/webhook module and still performs startup-time SQLite DDL.
- `src/postgres-checkout.js` is the async PostgreSQL counterpart. It keeps the server-authoritative price/address checks and Stripe/Printful flows, removes runtime DDL, and uses row-locked PostgreSQL transactions for fulfilment claims and shipment updates.
- The PostgreSQL checkout module has mocked route tests only. Real Stripe test-mode, Printful, address-verification, concurrency, and webhook-retry integration tests are still required before cutover.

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
4. Run the PostgreSQL route suites, migrate media bytes into `media.content`, and live-test product/page, operations, Code Studio, and Printful admin flows against real PostgreSQL.
5. Integrate the PostgreSQL checkout/webhook module and test it against Stripe test mode, Printful, address verification, and real PostgreSQL concurrency/idempotency scenarios.
6. Run the entire app against a disposable PostgreSQL database before importing production data.
7. Only after all application paths pass, rehearse data import and plan hosting cutover.
8. Remove SQLite-only runtime assumptions only after all production paths have moved.

## Safety rule

Do not make a partial runtime switch where authentication uses PostgreSQL but protected route data remains in SQLite (or vice versa) unless the dual-database boundary is explicitly designed and tested. Keep the existing SQLite app as the working fallback until end-to-end PostgreSQL tests pass.
