# PostgreSQL authentication and session migration

Status: the existing `server.js` runtime still uses SQLite. A separate PostgreSQL-native runtime (`server-postgres.js`) composes the new async auth, public, admin, and checkout modules, but is not production-enabled. Durable media and Code Studio storage, real PostgreSQL integration tests, and data migration rehearsal remain blockers.
Target branch: `ethio-deploy-prep`.

## Current implementation

- `src/auth.js` still imports the synchronous `db` from `src/db.js`.
- `currentUser(req)` synchronously re-reads `id,name,email,role` from SQLite on each request. This is important: role authorization is not trusted from the session cookie.
- `requireAuth` and `requireOwner` remain synchronous Express middleware.
- Registration, login, and first-owner setup still use SQLite.
- Password hashes use the existing scrypt format (`salt:hex-digest`).
- `src/postgres-auth-store.js` provides asynchronous PostgreSQL operations for user lookup, owner existence checks, customer creation, race-safe first-owner creation, and non-destructive environment bootstrap.
- `src/postgres-auth.js` provides an opt-in async Express auth router and middleware. It preserves the scrypt hash format, generic login errors, timing-safe comparison, failed-login rate limiting, session regeneration, CSRF token endpoint/middleware, and database-backed role rechecks.
- `server-postgres.js` composes the new PostgreSQL auth/public/admin/checkout modules. It checks the baseline schema before listening and uses one PostgreSQL pool for both application queries and sessions. Production startup is deliberately blocked until media and Code Studio storage are durable.
- `scripts/test-postgres-auth-store.js` exercises parameterized lookups/inserts, transaction boundaries, owner-exists and email-exists guards, rollback, and client release. Run it with `npm run test:postgres-auth-store`.
- `scripts/test-postgres-auth.js` exercises the Express registration/login/current-user handlers and password hash compatibility. Run it with `npm run test:postgres-auth`.
- `src/session-store.js` uses `connect-pg-simple` when `DATABASE_URL` is configured; local development uses the persistent SQLite session store. It can share the PostgreSQL application pool to avoid creating a second pool.
- The session cookie is HTTP-only and SameSite=Lax. Secure cookies are enabled in production. Proxy trust is opt-in via `TRUST_PROXY`.
- The local first-run owner setup still relies on a loopback-only check. It must not be used as the hosted bootstrap mechanism.

## Migration requirements

1. Keep the existing scrypt password format unchanged so existing hashes remain verifiable.
2. Wire the PostgreSQL auth data layer into async Express handlers and middleware only as part of a coordinated route migration.
3. Continue re-reading the user's role from PostgreSQL for every protected request. Never authorize an owner from role data stored only in the session.
4. Use parameterized PostgreSQL SQL and `INSERT ... RETURNING id`.
5. Keep owner bootstrap race-safe. The new store serializes first-owner creation with a transaction-scoped advisory lock and never promotes an existing customer.
6. Replace the loopback-only hosted first-run dependency with a controlled one-time deployment bootstrap. Do not expose an unauthenticated public owner-creation endpoint.
7. Keep PostgreSQL-backed sessions in production and persistent SQLite sessions for local development.
8. Configure Express proxy trust deliberately for the hosting proxy.
9. Preserve logout/session regeneration, CSRF, rate limits, generic login errors, and timing-safe password comparison.
10. Add integration tests against a real PostgreSQL service for registration, duplicate email, login success/failure, customer-vs-owner access, session persistence across restart, owner bootstrap races, and CSRF.

## Remaining implementation order

1. Run the new PostgreSQL syntax and mocked route tests, then test the composed runtime against a real disposable PostgreSQL database.
2. Migrate public routes and the owner page gate so every role lookup uses the same PostgreSQL user source.
3. Migrate owner/admin routes in coherent groups, preserving transaction boundaries.
4. Migrate checkout and webhooks with concurrency/idempotency integration tests.
5. Run the entire app against a disposable PostgreSQL database before importing production data or switching hosting.

## Deployment blockers still open

- The business-data runtime remains SQLite; PostgreSQL sessions alone do not make the app PostgreSQL-ready.
- The PostgreSQL auth router exists but is not yet wired into Express runtime; this is intentional until all routes use the same PostgreSQL user source.
- Owner/admin/public/checkout routes still contain synchronous SQLite calls.
- The PostgreSQL schema and data import have not been rehearsed against a real hosted database.
- No DarZ business data has been migrated.
- No production deployment has been switched to PostgreSQL.
