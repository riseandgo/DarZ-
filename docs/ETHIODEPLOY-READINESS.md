# EthioDeploy deployment readiness

<em>Status: NOT READY TO DEPLOY.</em> This branch is still a preparation branch. Do not merge it into the working branch, point production traffic at it, or add live payment credentials yet.

Target branch: `ethio-deploy-prep`.

## Current application state

- `npm start` still runs the existing SQLite application in `server.js`.
- `npm run start:postgres` now starts a separate PostgreSQL-native runtime in `server-postgres.js`. It is opt-in and must not be used until a real PostgreSQL database has been migrated and the checks below pass.
- The PostgreSQL runtime has separate async authentication, public API, owner content, owner operations, Code Studio, Printful, checkout, and webhook modules.
- The existing SQLite app remains the working fallback and source of truth.
- PostgreSQL schema/export/import tooling exists, but no real database has been created, applied, imported, or tested in this branch.
- The new PostgreSQL route tests are mocked. They do not prove compatibility with a live PostgreSQL server or live Stripe, Printful, or Geoscape services.

## Hosting constraints to design around

EthioDeploy's published free-plan documentation reviewed on 2026-12-06 describes:

- 256 MB app memory and 0.5 CPU.
- Managed PostgreSQL with 512 MB storage.
- App sleep after 30 minutes without traffic, with a cold start on the next request.
- Container-local files are wiped on each deployment; uploads and mutable files need durable external storage.
- Free HTTPS subdomain; custom domains are not included on Free.
- No guaranteed uptime SLA.

References:
- https://ethiodeploy.com/free-backend-hosting
- https://ethiodeploy.com/deploy/express
- https://ethiodeploy.com/free-postgres-hosting
- https://ethiodeploy.com/terms

## What has been built in this branch

- PostgreSQL baseline schema and migration-version table.
- Guarded SQLite export and PostgreSQL import tooling.
- PostgreSQL session store support, with a shared pool option.
- PostgreSQL async auth store and opt-in Express authentication router/middleware.
- PostgreSQL public API routes.
- PostgreSQL owner product/page routes, owner dashboard/media/visual-edit/customer/enquiry/settings routes, Code Studio routes, and Printful routes.
- PostgreSQL checkout, Stripe webhook, Printful shipment webhook, customer order history, and owner retry routes.
- `server-postgres.js` composes these modules and checks required schema tables before listening.
- `npm run check:postgres` and `npm run test:postgres` are the new syntax and mocked-test entry points.

## Blocking work before deployment

1. **Run the code checks.** Run `npm test` and `npm run test:postgres` in the Codespace. No claim is made that these newly added tests have passed until their actual output is checked.
2. **Real PostgreSQL rehearsal.** Create a disposable PostgreSQL database, apply the baseline schema, run the app against it, and test every route against PostgreSQL. Mocked tests are not enough.
3. **Durable media storage.** New PostgreSQL uploads and Printful images are now stored as `BYTEA` blobs in the PostgreSQL `media.content` column, with a 256 MB app-level storage cap. Existing media metadata is imported with the SQL export, but its file bytes must still be copied from `data/uploads` using `npm run import:media`. Verify every row has content and all `/uploads/...` URLs work after a fresh app restart.
4. **Durable Code Studio storage.** Code Studio edits and revision history now use PostgreSQL tables (`code_studio_files` and `code_studio_revisions`). The deployed source bundle remains the fallback; a middleware serves database overrides before static files. Test save, history, restore and public serving across a server restart and a fresh deployment.
5. **Data migration rehearsal.** Export a verified copy of the SQLite database, import it into the disposable PostgreSQL database, verify all 13 table counts and foreign keys, then run `npm run import:media` and verify the blob count/bytes. Never use the only copy of the SQLite database.
6. **Live integration tests.** Test Stripe test-mode checkout and webhook retries, Printful shipping/order creation and shipment webhooks, and Geoscape address verification against the deployed staging URL.
7. **Hosting resource tests.** Measure startup time, peak memory, checkout cold-start behavior, webhook retry behavior, and database connection usage within the 256 MB app / 512 MB database limits.
8. **Environment and proxy configuration.** Set `DATABASE_URL`, `SESSION_SECRET` (32+ characters), `TRUST_PROXY=1` (or the correct trusted proxy setting), `OWNER_EMAIL`, `OWNER_PASSWORD`, `STRIPE_SECRET_KEY` (test mode initially), `STRIPE_WEBHOOK_SECRET`, `PRINTFUL_API_TOKEN`, `PRINTFUL_WEBHOOK_SECRET`, `PRINTFUL_STORE_ID`, `GEOSCAPE_API_KEY`, and `DARZ_BASE_URL` only in the hosting dashboard. Never commit or paste secrets.
9. **Account eligibility.** EthioDeploy's published terms do not clearly establish under-18 account eligibility. Do not assume signup is permitted; resolve this without bypassing age requirements.
10. **Final cutover.** Only after all checks pass should the PostgreSQL runtime be selected as the hosting start command. Keep the SQLite app and its verified backup until the new runtime is stable.

## Safety rules

- Keep `ethio-deploy-prep` separate from the working branch.
- Do not deploy the PostgreSQL runtime to a live public site yet.
- Do not use live Stripe credentials or charge customers during migration testing.
- Do not point DNS or tell customers the website is live until all blockers are cleared.
- Do not delete or overwrite the original SQLite database.
