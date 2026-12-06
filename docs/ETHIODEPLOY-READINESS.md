# EthioDeploy deployment readiness

This branch is a staging/preparation branch. Do not merge it into the working branch or deploy it until the blockers below are resolved and tested.

## Verified application facts

- The app starts with `npm start` (`node server.js`).
- `server.js` reads `process.env.PORT` and uses `0.0.0.0` in production.
- Production requires `SESSION_SECRET` (at least 32 characters).
- The app currently uses `better-sqlite3` directly throughout `src/db.js`, `src/auth.js`, `src/admin-routes.js`, `src/public-routes.js`, and `src/checkout.js`.
- The SQLite database defaults to `data/darz.sqlite`; uploads are written to `data/uploads`.
- Express sessions currently use `connect-sqlite3` and a SQLite file under the data directory.
- The app creates checkout tables and applies SQLite-specific schema migrations in `src/checkout.js`.
- Stripe webhook signature verification requires the raw request body and is mounted before `express.json()`.
- Printful webhook endpoint is `/webhooks/printful/:secret`.
- The existing app uses server-side environment variables for payment, fulfilment, address verification and owner bootstrap.

## EthioDeploy free-plan constraints to design around

Checked against EthioDeploy's published free-hosting and Express deployment documentation on 2026-12-06:

- One project.
- 256 MB memory and 0.5 CPU.
- Managed PostgreSQL/MySQL/Redis add-on, 512 MB storage.
- App sleeps after 30 minutes without traffic and wakes on the next request (up to about 30 seconds).
- Container-local files are wiped on every deployment; uploads must use external/object storage.
- Free project gets an HTTPS `.ethiodeploy.app` subdomain; custom domains are not included on Free.
- The service states it does not provide a guaranteed uptime SLA.

References:
- https://ethiodeploy.com/free-backend-hosting
- https://ethiodeploy.com/deploy/express
- https://ethiodeploy.com/free-postgres-hosting
- https://ethiodeploy.com/terms

## Database migration audit

A source-level audit is recorded in [ETHIODEPLOY-DATABASE-MIGRATION.md](./ETHIODEPLOY-DATABASE-MIGRATION.md). It confirms 116 synchronous `db.prepare()` call sites, 8 `db.exec()` calls and 4 synchronous transaction blocks across the five database-consuming modules, plus 13 application tables and a separate SQLite session store. This confirms the migration requires deliberate asynchronous refactoring and integration tests; it is not a safe one-file driver replacement.

## Blocking work before deployment

1. **Database migration (major):** replace the direct better-sqlite3 API with a deliberate database layer backed by PostgreSQL. This is not a connection-string-only change: current code uses SQLite prepared statements, `? ` placeholders, `.run()`/`.get()`/`.all()`, `lastInsertRowid`, `INSERT OR IGNORE`, `ON CONFLICT`, SQLite PRAGMA, SQLite DDL, and SQLite-specific SQL functions. Preserve IDs, password hashes, product data, pages, visual edits, settings, checkout quotes, orders and Printful mappings. Build an export/import utility and verify row counts and foreign keys before cutover.
2. **Sessions:** replace connect-sqlite3 with a PostgreSQL-backed session store (or another durable supported store). Keep secure cookie settings and trust-proxy configuration correct behind HTTPS.
3. **Uploads:** move uploaded DarZ media to durable object storage. Do not rely on the app container's local filesystem. Keep existing public URLs working or add a safe URL migration.
4. **Runtime limits:** assess memory use and native dependencies under 256 MB; do not assume the full owner dashboard and mockup workflows fit without testing.
5. **Webhooks/retries:** test Stripe webhook delivery during cold starts and implement/verify idempotent retry behaviour. Test Printful shipment webhooks against the deployed URL.
6. **Environment configuration:** configure secrets only in the hosting dashboard, never commit them. Required values include `SESSION_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PRINTFUL_API_TOKEN`, `PRINTFUL_WEBHOOK_SECRET`, `PRINTFUL_STORE_ID`, `GEOSCAPE_API_KEY`, and `OWNER_EMAIL`/`OWNER_PASSWORD` if using first-run owner bootstrap. Confirm any other variables used by the current code before deployment.
7. **Production verification:** run the full smoke suite, then test registration/login/logout, owner-only routes, product browsing, cart, address verification, Stripe test checkout, Stripe webhook, Printful draft order, shipment webhook, and order history.

## Safety rules

- Keep `owner-checkout-test` as the working branch.
- Never deploy this staging branch with real payment credentials until test-mode checkout and webhooks pass.
- Never copy secrets into source files, commits, screenshots or chat.
- Never migrate the only copy of the SQLite database. Make a verified backup first and retain the original.
- Do not switch DNS or tell customers the site is live until all checks pass.
- EthioDeploy's published terms do not state a clear minimum account age; independent under-18 account eligibility remains unverified. Do not assume signup is permitted.
