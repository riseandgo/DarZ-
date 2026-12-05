# DarZ website

DarZ is a Node.js + Express + SQLite website for DarZ Wear, customer accounts, owner-managed content, Stripe checkout and Printful fulfilment.

## Run locally

Use Node.js 22 (the current Codespaces setup uses 22.23.5):

```bash
npm install
npm start
```

Open http://localhost:3000.

Run the end-to-end smoke tests with:

```bash
npm test
```

The tests use a temporary database and do not alter the real `data/darz.sqlite` file.

## Main features

- Public product catalogue with published-only product and page APIs.
- Owner-only admin panel, Design Studio, Page Manager and media library.
- Customer registration, sign-in and My DarZ order history.
- Server-authoritative DarZ Wear variant pricing and checkout quotes.
- Stripe Checkout integration. The current Codespaces configuration is in Stripe test mode; live payments must only be enabled after the Stripe account is approved and correctly set up.
- Stripe payment webhook creates the Printful fulfilment order after confirmed payment.
- Printful `package_shipped` webhook updates shipment status and tracking details in My DarZ.
- Geoscape Australian address verification at checkout.
- Stripe payment receipts are requested for the checkout email address.

## Server environment

Configure these as private environment variables/secrets on the host. Never commit their values:

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Set to `production` on the live host. |
| `SESSION_SECRET` | Random secret, at least 32 characters. |
| `TRUST_PROXY` | Set to `true` when hosted behind a trusted reverse proxy. |
| `DARZ_BASE_URL` | Public HTTPS base URL, with no trailing slash. |
| `STRIPE_SECRET_KEY` | Stripe secret key; currently test-mode in Codespaces. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for `/webhooks/stripe`. |
| `PRINTFUL_API_TOKEN` | Private Printful API token. |
| `PRINTFUL_STORE_ID` | DarZ Wear Printful store ID (currently `19178167`). |
| `PRINTFUL_WEBHOOK_SECRET` | Random secret used in the Printful webhook URL. |
| `GEOSCAPE_API_KEY` | Geoscape address verification API key. |
| `OWNER_EMAIL`, `OWNER_PASSWORD` | Optional first-start owner bootstrap; never changes an existing account's role. |
| `DB_PATH` | Optional absolute path for the SQLite database. |

The app stores its SQLite database, session database and uploaded images beneath the directory containing `DB_PATH` (default: `data/`). **The whole data directory must be on persistent storage.** Run a single app instance with SQLite unless the database/session architecture is migrated to shared managed services.

## Hosting and data safety

Do not deploy the current app to a free host with an ephemeral filesystem. It stores customer accounts, orders, content, sessions and uploaded images on disk. Losing that directory would lose live business data. Back up the complete data directory before migrations and regularly after launch.

When moving from Codespaces to a permanent host:
1. Back up and migrate the complete `data/` directory.
2. Set the production environment variables above.
3. Update `DARZ_BASE_URL` to the new HTTPS address.
4. Reconfigure both Stripe and Printful webhooks to the new public host.
5. Verify login, admin access, checkout, payment webhook, Printful fulfilment and shipment tracking before accepting live payments.

## Current limitations

- Customer email verification and custom DarZ order/shipping emails are not yet implemented. Stripe's payment receipt email is enabled; a transactional email provider and verified sender address are still needed for DarZ-branded messages.
- SQLite is intended for one server instance with persistent storage.
- No password-reset-by-email flow is implemented.
