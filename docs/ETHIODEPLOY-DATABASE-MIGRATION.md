# DarZ PostgreSQL migration audit

Audit branch: `ethio-deploy-prep`  
Audit date: 2026-12-06  
Scope: current application source on this branch. This is an inventory and implementation plan, not a completed migration.

## Findings verified from source

The application is tightly coupled to synchronous SQLite, not just to a SQLite connection:

| File | `db.prepare()` calls | `db.exec()` calls | `db.transaction()` calls |
|---|---:|---:|---:|
| `src/db.js` | 4 | 5 | 0 |
| `src/auth.js` | 10 | 0 | 0 |
| `src/admin-routes.js` | 69 | 0 | 4 |
| `src/public-routes.js` | 9 | 0 | 0 |
| `src/checkout.js` | 24 | 3 | 0 |
| **Total** | **116** | **8** | **4** |

There are 13 application tables created across the database and checkout modules:

- `users`
- `enquiries`
- `configurations`
- `products`
- `pages`
- `media`
- `visual_edits`
- `visual_edit_revisions`
- `settings`
- `archived_builtin_pages`
- `printful_product_links`
- `checkout_quotes`
- `orders`

The session middleware separately uses `connect-sqlite3` and a `sessions.sqlite` file. That store must be migrated too; it is not one of the 13 application tables.

## Compatibility issues to resolve

1. **Synchronous-to-asynchronous change:** `better-sqlite3` exposes synchronous `.get()`, `.all()`, `.run()` and synchronous transaction callbacks. The PostgreSQL `pg` driver is asynchronous. A safe migration therefore needs async route/service refactoring; a superficial adapter or connection-string swap is not sufficient.
2. **Generated IDs:** SQLite callers read `lastInsertRowid`. PostgreSQL inserts should use `RETURNING id`; every dependent caller must be updated and tested.
3. **Placeholders:** SQLite uses `?`; PostgreSQL uses numbered placeholders such as `$1`. SQL must be converted deliberately, including dynamically assembled queries.
4. **DDL and migrations:** `PRAGMA table_info`, SQLite `AUTOINCREMENT`, `INSERT OR IGNORE`, and SQLite conflict/schema patterns must be replaced with versioned PostgreSQL migrations and appropriate constraints.
5. **Transactions:** four transaction blocks exist in `src/admin-routes.js`. PostgreSQL transactions require one checked-out client for BEGIN/COMMIT/ROLLBACK; they cannot be implemented as a sequence of unrelated pool queries.
6. **Case-insensitive email:** `users.email` currently has SQLite `COLLATE NOCASE`. Preserve case-insensitive uniqueness and lookup semantics explicitly (for example, a normalized email column or PostgreSQL `citext` after checking extension availability).
7. **Time and types:** SQLite stores many timestamps as text and booleans as integers. Define PostgreSQL types and conversions without changing public API response formats unexpectedly.
8. **Foreign keys and IDs:** preserve primary keys, relationships, delete behaviour, and sequence positions during import. Validate every foreign key after migration.
9. **Checkout concurrency/idempotency:** order state transitions and webhook claims must remain atomic. Test duplicate Stripe and Printful events and concurrent fulfilment attempts.
10. **SQLite-specific expression:** checkout uses `replace(id,'-','')` to match external order IDs. Confirm PostgreSQL type/cast semantics and test this lookup.

## Recommended implementation sequence

### Phase A — Freeze the contract
- Record every table, column, index, unique constraint, foreign key, default and check constraint.
- Capture all SQL statements and their caller/response dependencies.
- Add tests for existing route behaviour before changing persistence.
- Keep the SQLite implementation and its smoke tests available as the baseline.

### Phase B — Introduce a persistence boundary
- Add a PostgreSQL repository/service layer with explicit async methods.
- Migrate one domain at a time: auth/users, public content, owner content/media metadata, then checkout/orders.
- Do not leave mixed synchronous and asynchronous database access hidden behind a misleading compatibility shim.
- Add PostgreSQL integration tests for each migrated domain.

### Phase C — Sessions and media
- Move sessions to a PostgreSQL-backed session store with secure cookies and proxy configuration.
- Move uploads and generated Printful mockups to durable object storage. Store stable object keys/URLs in the media table and support existing `/uploads/<filename>` references during transition.
- Do not use the ephemeral app filesystem as the permanent upload store.

### Phase D — Data transfer and verification
- Create a read-only SQLite export tool and a repeatable PostgreSQL import tool.
- Preserve explicit IDs, password hashes, timestamps and JSON payloads.
- Import into an empty target database only; never overwrite a live database automatically.
- Compare per-table row counts, primary-key ranges, unique constraints, foreign-key checks and representative records.
- Verify the imported owner role and customer accounts without printing password hashes or secrets.
- Retain the original SQLite file and a separate verified backup.

### Phase E — Deployment rehearsal
- Run the full smoke suite against PostgreSQL, not just SQLite.
- Test registration, login, logout, CSRF, owner/customer access boundaries, content publishing, media upload, cart, address checks, Stripe test checkout, webhook retries, Printful draft creation, shipment updates and order history.
- Measure peak memory and startup time under the free plan's 256 MB app limit.
- Only then consider a test deployment. Keep live payment credentials and DNS cutover out of this phase.

## Current decision

**No database driver or application route has been switched yet.** The next safe coding step is to capture the complete schema and establish PostgreSQL integration tests and migration tooling before refactoring the 116 synchronous query call sites. This avoids breaking the working DarZ site or risking customer/order data.
