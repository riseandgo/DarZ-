// DarZ website server. Run with: npm start
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// Minimal .env loader (no extra package). Real environment variables always win.
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch { /* no .env file: fine */ }

if (process.env.NODE_ENV === "production") {
  throw new Error("The SQLite runtime is blocked in production. Use the PostgreSQL runtime only after the deployment readiness blockers are cleared.");
}

const express = require("express");
const session = require("express-session");
const { createSessionStore } = require("./src/session-store");
const helmet = require("helmet");
const { DATA_DIR, UPLOAD_DIR } = require("./src/db");
const auth = require("./src/auth");
const adminRoutes = require("./src/admin-routes");
const publicRoutes = require("./src/public-routes");
const checkout = require("./src/checkout");

const app = express();
const { store: sessionStore, pool: sessionPool, kind: sessionStoreKind } = createSessionStore({ session });
const PORT = Number(process.env.PORT || 3000);
const PROD = process.env.NODE_ENV === "production";
const HOST = process.env.HOST || (PROD ? "0.0.0.0" : "127.0.0.1");
if (process.env.TRUST_PROXY) app.set("trust proxy", process.env.TRUST_PROXY === "true" ? 1 : process.env.TRUST_PROXY);

// Session secret: from the environment, otherwise generated once and kept in data/ so logins survive restarts.
let secret = process.env.SESSION_SECRET;
if (!secret || secret.length < 32) {
  if (PROD) throw new Error("Set SESSION_SECRET to a random value of at least 32 characters.");
  const f = path.join(DATA_DIR, ".session-secret");
  try { secret = fs.readFileSync(f, "utf8").trim(); } catch { /* create below */ }
  if (!secret || secret.length < 32) { secret = crypto.randomBytes(48).toString("hex"); fs.writeFileSync(f, secret, { mode: 0o600 }); }
}

app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    fontSrc: ["'self'", "https://fonts.gstatic.com"], imgSrc: ["'self'", "data:", "https://files.cdn.printful.com"], connectSrc: ["'self'"],
    frameSrc: ["'self'"], frameAncestors: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"],
    upgradeInsecureRequests: PROD ? [] : null
  } }
}));
// Stripe needs the untouched request bytes to verify its webhook signature.
app.post("/webhooks/stripe", express.raw({ type: "application/json" }), checkout.handleStripeWebhook);
app.use(express.json({ limit: "256kb" }));
app.post("/webhooks/printful/:secret", checkout.handlePrintfulWebhook);
app.use(session({
  name: "DarZ.sid", secret, resave: false, saveUninitialized: false,
  store: sessionStore,
  cookie: { httpOnly: true, sameSite: "lax", secure: PROD, maxAge: 1000 * 60 * 60 * 8 }
}));

// API
app.use("/api", auth.csrf);
app.use("/api", checkout.router);
app.use("/api", auth.router);
app.use("/api/owner", adminRoutes);
app.use("/api", publicRoutes);
app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

// Uploaded images (public: they are only ever used on published pages).
app.use("/uploads", express.static(UPLOAD_DIR, { maxAge: "7d", dotfiles: "ignore", index: false, setHeaders: r => r.setHeader("Content-Disposition", "inline") }));

// Owner pages: the server decides, not the browser. Non-owners never receive these files.
const ownerPage = (req, res, next) => {
  res.set("Cache-Control", "no-store, private");
  res.vary("Cookie");

  const user = auth.currentUser(req);
  const isPageRequest = req.path === "/" || req.path.endsWith(".html");

  if (user && user.role !== "owner") return res.status(403).end();
  if (!user) {
    if (isPageRequest) return res.redirect(302, "/account?next=admin");
    return res.status(404).end();
  }

  next();
};
app.get("/owner", (req, res) => res.redirect("/admin"));
app.use("/admin", ownerPage, express.static(path.join(__dirname, "admin"), { index: "index.html", extensions: ["html"], setHeaders: r => r.setHeader("Cache-Control", "no-store") }));

app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], index: "index.html" }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return res.status(413).json({ error: "That is too large to upload or save." });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request." });
  console.error(err);
  res.status(500).json({ error: "Server error. Please try again." });
});

auth.bootstrapOwnerFromEnv();
const server = app.listen(PORT, HOST, () => {
  console.log(`DarZ website running at http://localhost:${PORT}`);
  console.log(`Session store: ${sessionStoreKind}`);
});

function shutdown(signal) {
  console.log(`${signal} received; shutting down DarZ cleanly.`);
  server.close(async () => {
    if (sessionPool) {
      try { await sessionPool.end(); }
      catch (error) { console.error("Error closing PostgreSQL session pool:", error.message); }
    }
    if (!sessionPool && typeof sessionStore.close === "function") {
      try { sessionStore.close(); }
      catch (error) { console.error("Error closing SQLite session store:", error.message); }
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
