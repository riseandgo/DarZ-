// Authentication, sessions, CSRF and role checks.
const crypto = require("node:crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { db } = require("./db");

// Same format as the original project ("salt:hash", scrypt) so existing accounts keep working.
const hashPassword = (password, salt = crypto.randomBytes(16).toString("hex")) =>
  `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
const verifyPassword = (password, stored) => {
  const [salt, expected] = String(stored).split(":");
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const exp = Buffer.from(expected, "hex");
  return actual.length === exp.length && crypto.timingSafeEqual(actual, exp);
};
const DUMMY_HASH = hashPassword("dummy-password-for-timing");

const cleanText = (v, max) => String(v ?? "").trim().slice(0, max);
const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

const currentUser = req => {
  if (!req.session || !req.session.user) return null;
  return db.prepare("SELECT id,name,email,role FROM users WHERE id = ?").get(req.session.user.id) || null;
};
// Role is always re-read from the database, never trusted from the cookie/session.
const requireAuth = (req, res, next) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in first.", code: "AUTH" });
  req.user = user; next();
};
const requireOwner = (req, res, next) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in first.", code: "AUTH" });
  if (user.role !== "owner") return res.status(403).json({ error: "Owner access required.", code: "FORBIDDEN" });
  req.user = user; next();
};
const csrf = (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const a = Buffer.from(req.get("X-CSRF-Token") || "");
  const b = Buffer.from(req.session.csrfToken || "");
  if (!a.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({ error: "Your security token expired. Please try again.", code: "CSRF" });
  }
  next();
};

const failedOnly = { windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, standardHeaders: "draft-8", legacyHeaders: false,
  message: { error: "Too many attempts. Please wait 15 minutes and try again." } };
const loginLimiter = rateLimit(failedOnly);
const registerLimiter = rateLimit({ ...failedOnly, skipSuccessfulRequests: false, limit: 20 });

const startSession = (req, res, userId, message) => {
  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: "Could not start a session. Please try again." });
    req.session.user = { id: userId };
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    req.session.save(e2 => {
      if (e2) return res.status(500).json({ error: "Could not save your session." });
      const user = db.prepare("SELECT id,name,email,role FROM users WHERE id = ?").get(userId);
      res.json({ message, user });
    });
  });
};

const isLoopback = req => {
  if (req.get("x-forwarded-for") || req.get("forwarded")) return false;
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
};

const router = express.Router();

router.get("/csrf", (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
  res.json({ token: req.session.csrfToken });
});
router.get("/health", (req, res) => res.json({ ok: true }));

router.post("/auth/register", registerLimiter, (req, res) => {
  const name = cleanText(req.body.name, 100);
  const email = cleanText(req.body.email, 254).toLowerCase();
  const password = String(req.body.password || "");
  if (!name) return res.status(400).json({ error: "Please enter your full name." });
  if (!validEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });
  if (password.length < 12) return res.status(400).json({ error: "Your password must be at least 12 characters long." });
  if (password.length > 200) return res.status(400).json({ error: "Your password is too long (200 characters maximum)." });
  try {
    // Role is fixed server-side. Anything the browser sends as "role" is ignored.
    const r = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,'customer')").run(name, email, hashPassword(password));
    startSession(req, res, Number(r.lastInsertRowid), "Your DarZ customer account has been created.");
  } catch (e) {
    if (String(e.code).startsWith("SQLITE_CONSTRAINT")) return res.status(409).json({ error: "An account with that email already exists. Try signing in instead." });
    console.error("Register error:", e);
    res.status(500).json({ error: "Registration failed because of a server error. Please try again." });
  }
});

router.post("/auth/login", loginLimiter, (req, res) => {
  const email = cleanText(req.body.email, 254).toLowerCase();
  const password = String(req.body.password || "");
  if (!email || !password) return res.status(400).json({ error: "Enter your email and password." });
  const user = db.prepare("SELECT id,password_hash FROM users WHERE email = ?").get(email);
  const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) return res.status(401).json({ error: "Email or password is incorrect." });
  startSession(req, res, user.id, "Signed in successfully.");
});

router.get("/auth/me", (req, res) => res.json({ user: currentUser(req) }));

router.post("/auth/logout", (req, res) => {
  req.session.destroy(() => res.clearCookie("DarZ.sid", { sameSite: "lax", secure: process.env.NODE_ENV === "production" }).json({ message: "Signed out." }));
});

// First-run owner creation: only possible while NO owner exists AND the request comes from the same computer.
router.get("/setup/status", (req, res) => {
  const hasOwner = !!db.prepare("SELECT 1 FROM users WHERE role='owner' LIMIT 1").get();
  res.json({ needsOwner: !hasOwner, allowed: !hasOwner && isLoopback(req) });
});
router.post("/setup/owner", registerLimiter, (req, res) => {
  if (db.prepare("SELECT 1 FROM users WHERE role='owner' LIMIT 1").get()) return res.status(403).json({ error: "An owner account already exists." });
  if (!isLoopback(req)) return res.status(403).json({ error: "First-time setup can only be done on the computer that runs the server." });
  const name = cleanText(req.body.name, 100) || "DarZ Owner";
  const email = cleanText(req.body.email, 254).toLowerCase();
  const password = String(req.body.password || "");
  if (!validEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });
  if (password.length < 12) return res.status(400).json({ error: "The owner password must be at least 12 characters." });
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) return res.status(409).json({ error: "That email already has a customer account. Use scripts/make-owner.js to promote it (see HOW-TO-USE.txt)." });
  const r = db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,'owner')").run(name, email, hashPassword(password));
  startSession(req, res, Number(r.lastInsertRowid), "Owner account created.");
});

// Optional: create the owner from environment variables (hosting). Never changes an existing account.
function bootstrapOwnerFromEnv() {
  if (!process.env.OWNER_EMAIL || !process.env.OWNER_PASSWORD) return;
  const email = process.env.OWNER_EMAIL.trim().toLowerCase();
  if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) return console.log("Configured owner email already exists; no role changes were made.");
  db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,'owner')")
    .run(process.env.OWNER_NAME || "DarZ Owner", email, hashPassword(process.env.OWNER_PASSWORD));
  console.log("DarZ owner account created from environment settings.");
}

module.exports = { router, csrf, requireAuth, requireOwner, currentUser, hashPassword, verifyPassword, cleanText, validEmail, bootstrapOwnerFromEnv };
