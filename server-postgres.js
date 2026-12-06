// PostgreSQL-native DarZ runtime. Use with a migrated PostgreSQL database only:
// npm run start:postgres
"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Local development convenience; real environment variables always win.
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (match && !line.trim().startsWith("#") && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
    }
  }
} catch { /* No local .env file is fine. */ }

const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const { Pool } = require("pg");
const { createSessionStore } = require("./src/session-store");
const { createPostgresAuth, asyncRoute } = require("./src/postgres-auth");
const { createPostgresPublicRoutes } = require("./src/postgres-public-routes");
const { createPostgresAdminRoutes } = require("./src/postgres-admin-routes");
const { createCodeOverrideMiddleware } = require("./src/postgres-admin-code-routes");
const { createPostgresCheckout } = require("./src/postgres-checkout");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const ADMIN_DIR = path.join(ROOT, "admin");

const PROD = process.env.NODE_ENV === "production";
if (PROD) {
  throw new Error("PostgreSQL production startup is intentionally disabled until real-database, media migration, payment/webhook, and hosting checks pass. See docs/ETHIODEPLOY-READINESS.md.");
}
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the PostgreSQL DarZ runtime.");
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error("Set SESSION_SECRET to a random value of at least 32 characters.");
}
if (PROD && !process.env.TRUST_PROXY) {
  throw new Error("Set TRUST_PROXY=1 so secure session cookies work behind the hosting proxy.");
}

const appPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 8),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: 20000
});
appPool.on("error", error => console.error("Unexpected PostgreSQL pool error:", error.message));

const { store: sessionStore, kind: sessionStoreKind } = createSessionStore({
  session, pool: appPool
});

const app = express();
if (process.env.TRUST_PROXY) {
  const trustProxy = process.env.TRUST_PROXY;
  app.set("trust proxy", trustProxy === "true" ? 1 : (/^\\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy));
}
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"], imgSrc: ["'self'", "data:", "https://files.cdn.printful.com"],
    connectSrc: ["'self'"], frameSrc: ["'self'"], frameAncestors: ["'self'"], objectSrc: ["'none'"],
    baseUri: ["'self'"], formAction: ["'self'"], upgradeInsecureRequests: PROD ? [] : null
  } }
}));

const auth = createPostgresAuth(appPool);
const publicRoutes = createPostgresPublicRoutes({ pool: appPool, auth });
const adminRoutes = createPostgresAdminRoutes({
  pool: appPool, auth, publicDir: PUBLIC_DIR
});
const checkout = createPostgresCheckout({ pool: appPool, auth });

// Stripe needs untouched request bytes for signature verification.
app.post("/webhooks/stripe", express.raw({ type: "application/json" }), asyncRoute(checkout.handleStripeWebhook));
app.use(express.json({ limit: "256kb" }));
app.post("/webhooks/printful/:secret", asyncRoute(checkout.handlePrintfulWebhook));

app.use(session({
  name: "DarZ.sid", secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false,
  store: sessionStore,
  cookie: { httpOnly: true, sameSite: "lax", secure: PROD, maxAge: 1000 * 60 * 60 * 8 }
}));

app.use("/api", auth.csrf);
app.use("/api", checkout.router);
app.use("/api", auth.router);
app.use("/api/owner", adminRoutes);
app.use("/api", publicRoutes);
app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

app.get("/uploads/:filename", asyncRoute(async (req, res) => {
  const filename = String(req.params.filename || "");
  if (!/^[a-f0-9]{32}\.(png|jpg|gif|webp)$/i.test(filename)) return res.status(404).end();
  const result = await appPool.query("SELECT mime,content FROM media WHERE filename=$1 LIMIT 1", [filename]);
  const media = result.rows[0];
  if (!media || !Buffer.isBuffer(media.content) || !media.content.length) return res.status(404).end();
  const allowedTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  res.set("Cache-Control", "public, max-age=604800, immutable");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Disposition", "inline");
  res.type(allowedTypes.has(media.mime) ? media.mime : "application/octet-stream").send(media.content);
}));

const ownerPage = asyncRoute(async (req, res, next) => {
  res.set("Cache-Control", "no-store, private");
  res.vary("Cookie");
  const user = await auth.currentUser(req);
  const isPageRequest = req.path === "/" || req.path.endsWith(".html");
  if (user && user.role !== "owner") return res.status(403).end();
  if (!user) {
    if (isPageRequest) return res.redirect(302, "/account?next=admin");
    return res.status(404).end();
  }
  next();
});
app.get("/owner", (req, res) => res.redirect("/admin"));
app.use("/admin", ownerPage, express.static(ADMIN_DIR, {
  index: "index.html", extensions: ["html"],
  setHeaders: response => response.setHeader("Cache-Control", "no-store")
}));

app.use(createCodeOverrideMiddleware({ pool: appPool }));
app.use(express.static(PUBLIC_DIR, { extensions: ["html"], index: "index.html" }));
app.get("*", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html")));

app.use((error, req, res, next) => {
  if (error.type === "entity.too.large") return res.status(413).json({ error: "That is too large to upload or save." });
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request." });
  console.error(error);
  res.status(500).json({ error: "Server error. Please try again." });
});

async function verifyPostgresSchema() {
  await appPool.query("SELECT 1");
  const required = [
    "users", "enquiries", "configurations", "products", "pages", "media",
    "visual_edits", "visual_edit_revisions", "settings", "archived_builtin_pages",
    "printful_product_links", "checkout_quotes", "orders", "code_studio_files", "code_studio_revisions", "darz_schema_migrations"
  ];
  const result = await appPool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name=ANY($1::text[])",
    [required]
  );
  const present = new Set(result.rows.map(row => row.table_name));
  const missing = required.filter(table => !present.has(table));
  if (missing.length) throw new Error("PostgreSQL schema is incomplete. Missing tables: " + missing.join(", "));
  const mediaColumn = await appPool.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='media' AND column_name='content'"
  );
  if (!mediaColumn.rows.length) throw new Error("PostgreSQL media.content is missing. Apply the updated baseline schema.");
  const missingMedia = await appPool.query("SELECT COUNT(*)::int AS count FROM media WHERE content IS NULL");
  if (Number(missingMedia.rows[0]?.count || 0)) {
    throw new Error("Some imported media files are not stored in PostgreSQL yet. Run npm run import:media before startup.");
  }
  const version = await appPool.query("SELECT version FROM darz_schema_migrations WHERE version=1");
  if (!version.rows.length) throw new Error("PostgreSQL baseline migration version 1 has not been applied.");
}

let server;
let stopping = false;
async function start() {
  await verifyPostgresSchema();
  await auth.bootstrapOwnerFromEnv();
  server = app.listen(PORT, HOST, () => {
    console.log(`DarZ PostgreSQL website running at http://${HOST}:${PORT}`);
    console.log(`Application database: PostgreSQL; session store: ${sessionStoreKind}`);
  });
}
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received; shutting down DarZ PostgreSQL runtime.`);
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
  try { await appPool.end(); }
  catch (error) { console.error("Error closing PostgreSQL pool:", error.message); }
  process.exit(0);
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));

start().catch(async error => {
  console.error("DarZ PostgreSQL startup failed:", error.message);
  try { await appPool.end(); } catch {}
  process.exitCode = 1;
});
