# DarZ website (v2)

Node.js + Express + SQLite (same stack as v1). Start with `npm start`, open http://localhost:3000. See **HOW-TO-USE.txt** for step-by-step instructions.

## Structure
- `server.js` – app setup (security headers, sessions, routing)
- `src/db.js` – SQLite schema (additive migrations; existing accounts preserved)
- `src/auth.js` – register/login/logout, scrypt hashing, CSRF, role checks, first-run owner setup
- `src/admin-routes.js` – owner-only API (`/api/owner/*`, every route behind `requireOwner`)
- `src/public-routes.js` – public API (published content only), enquiries, saved configurations
- `src/content.js` – input validation/sanitising for products and pages
- `public/` – public site (`js/render.js` is shared with the owner preview)
- `admin/` – owner panel; served only to the owner by the server (never publicly)
- `scripts/smoke-test.js` – `npm test` end-to-end checks; `scripts/make-owner.js` – promote an account
- `data/` – database and uploads (back this up)

## Security model
- Roles are stored server-side and re-read from the database on every owner request. Public registration always creates `customer`.
- Owner pages/scripts (`/admin/*`) return 403/redirect for non-owners; hiding buttons is not relied on.
- Passwords: scrypt with per-user salt. Sessions: HttpOnly SameSite cookies stored in SQLite; CSRF token on all writes; rate-limited sign-in.
- Uploads: images only, type verified from file bytes, random filenames, SVG refused, 8 MB limit.
- Page buttons accept only http(s), mailto, tel or site-relative links. Content is HTML-escaped on render; CSP blocks inline scripts.

## Known limits
No email verification/password reset, no audit log, single owner. SQLite suits a single server; use a managed DB and shared session store for multi-server hosting. No payments are taken. Vehicle specs and prices come only from what the owner enters.
