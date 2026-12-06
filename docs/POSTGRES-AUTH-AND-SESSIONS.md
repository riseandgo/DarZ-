# PostgreSQL authentication and session migration

Status: design/audit only. The production authentication path still uses SQLite.
Target branch: `ethio-deploy-prep`.

## Current implementation

- `src/auth.js` imports the synchronous `db` from `src/db.js`.
- `currentUser(req)` synchronously re-reads `id,name,email,role` from `users` on each request. This is important: role authorization is not trusted from the session cookie.
- `requireAuth` and `requireOwner` are synchronous Express middleware.
- Registration and first-owner setup use synchronous inserts and `lastInsertRowid`.
- Login reads `password_hash` synchronously and verifies it with Node's scrypt implementation.
- `bootstrapOwnerFromEnv()` creates an owner only if the configured email does not already exist. It does not promote an existing customer account.
- `/setup/status` and `/setup/owner` rely on a loopback-only check. That is suitable for local first-run setup but cannot be relied on behind a hosted reverse proxy.
- `server.js` uses `connect-sqlite3` and stores sessions in `sessions.sqlite` under the local data directory.
- The session cookie is HTTP-only and SameSite=Lax. Secure cookies are enabled in production. Proxy trust is opt-in via `TRUST_PROXY`.

## Migration requirements

1. Keep the existing scrypt password format (`salt:hex-digest`) unchanged. Existing password hashes should remain verifiable after moving user rows.
2. Implement async PostgreSQL-backed equivalents for current-user lookup, registration, login, owner checks, and owner bootstrap. Express handlers and middleware must await database calls and forward unexpected errors to the error handler.
3. Continue re-reading the user's role from PostgreSQL for every protected request. Never authorize an owner from role data stored only in the session.
4. Use parameterized PostgreSQL SQL and `INSERT ... RETURNING id`; do not emulate SQLite's `lastInsertRowid`.
5. Make owner bootstrap race-safe. A unique constraint and transaction/conditional insert must ensure two simultaneous startups cannot create conflicting owner state. Never silently promote an existing customer.
6. Replace the loopback-only hosted first-run dependency with an explicit, one-time deployment bootstrap process. Prefer a secret supplied at deployment startup, create only when no owner exists, and avoid logging credentials. Remove the bootstrap secret after the owner account is confirmed. Do not expose an unauthenticated public owner-creation endpoint.
7. Move sessions to a durable PostgreSQL-backed session store (or another explicitly selected durable shared store). Do not use Express's in-memory store or local SQLite sessions for hosted production.
8. Configure Express proxy trust deliberately for the hosting proxy and ensure secure cookies work over HTTPS. Do not blindly trust arbitrary forwarded headers.
9. Preserve logout/session regeneration behavior, CSRF token behavior, rate limits, generic login errors, and timing-safe password comparison.
10. Add integration tests against a real PostgreSQL service for registration, duplicate email, login success/failure, customer-vs-owner access, session persistence across app restart, owner bootstrap idempotency/races, and CSRF.

## Recommended implementation order

1. Add and lock the PostgreSQL driver and selected PostgreSQL session-store dependency.
2. Build the PostgreSQL pool from `DATABASE_URL` with production-safe TLS settings appropriate to the provider.
3. Implement and test the async auth service without switching existing routes yet.
4. Implement the durable session store and test session persistence.
5. Migrate route middleware and all call sites together; avoid mixing sync and async auth assumptions.
6. Add a controlled one-time owner bootstrap operation.
7. Only after database and auth integration tests pass, connect the hosted runtime to PostgreSQL.

## Deployment blockers still open

- No PostgreSQL driver is currently declared in `package.json`.
- No PostgreSQL session-store dependency is currently declared.
- `server.js` still imports the SQLite database and SQLite session store.
- Existing auth routes still use synchronous SQLite statements.
- The draft PostgreSQL schema and data migration have not been applied to a live database.
- No user/account/session data has been migrated.
- No hosted deployment has been switched to PostgreSQL.

This document records the required behavior; it does not claim that authentication or sessions have been migrated.
