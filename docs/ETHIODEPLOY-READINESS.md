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
3. **Durable media storage.** The current PostgreSQL media and Printful routes still write image files to the local upload directory. EthioDeploy wipes container-local files on redeploy. Implement and test object storage (or another durable file service), migrate existing media binaries, and keep public media URLs stable before hosting.
4. **Durable Code Studio storage.** Code Studio currently edits files in the app container and saves backups locally. Those edits/backups would be lost on redeploy. Persist code edits and backups outside the container or disable Code Studio in hosted production until a durable design is implemented.
5. **Data migration rehearsal.** Export a verified copy of the SQLite database, import it into the disposable PostgreSQL database, verify all 13 table counts and foreign keys, and separately migrate the actual upload files. Never use the only copy of the SQLite database.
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
