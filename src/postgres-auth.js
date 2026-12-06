"use strict";

// PostgreSQL-backed Express authentication. This is intentionally opt-in until
// every route and the server's owner-page gate use the same PostgreSQL users table.
const crypto = require("node:crypto");
const express = require("express");
const rateLimit = require("express-rate-limit");
const { createPostgresAuthStore } = require("./postgres-auth-store");

const hashPassword = (password, salt = crypto.randomBytes(16).toString("hex")) =>
  `${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
const verifyPassword = (password, stored) => {
  const [salt, expected] = String(stored || "").split(":");
  if (!salt || !/^[a-f0-9]{128}$/i.test(expected || "")) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const exp = Buffer.from(expected, "hex");
  return actual.length === exp.length && crypto.timingSafeEqual(actual, exp);
};
const DUMMY_HASH = hashPassword("dummy-password-for-timing");
const cleanText = (value, max) => String(value ?? "").trim().slice(0, max);
const validEmail = email => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const failedOnly = {
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait 15 minutes and try again." }
};

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createPostgresAuth(pool) {
  const store = createPostgresAuthStore(pool);
  const router = express.Router();
  const loginLimiter = rateLimit(failedOnly);
  const registerLimiter = rateLimit({ ...failedOnly, skipSuccessfulRequests: false, limit: 20 });

  const csrf = (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const supplied = Buffer.from(req.get("X-CSRF-Token") || "");
    const expected = Buffer.from(req.session?.csrfToken || "");
    if (!supplied.length || supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      return res.status(403).json({ error: "Your security token expired. Please try again.", code: "CSRF" });
    }
    next();
  };

  // Never trust role or profile data stored in the session. Re-read it from PG
  // for every protected request, matching the existing SQLite security model.
  async function currentUser(req) {
    const id = req.session?.user?.id;
    if (id == null) return null;
    return store.findUserById(id);
  }

  const requireAuth = asyncRoute(async (req, res, next) => {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: "Please sign in first.", code: "AUTH" });
    req.user = user;
    next();
  });

  const requireOwner = asyncRoute(async (req, res, next) => {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: "Please sign in first.", code: "AUTH" });
    if (user.role !== "owner") return res.status(403).json({ error: "Owner access required.", code: "FORBIDDEN" });
    req.user = user;
    next();
  });

  const startSession = async (req, res, user, message) => {
    await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
    req.session.user = { id: user.id };
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
    res.json({ message, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  };

  const isLoopback = req => {
    if (req.get("x-forwarded-for") || req.get("forwarded")) return false;
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  };

  router.get("/csrf", (req, res) => {
    if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    res.json({ token: req.session.csrfToken });
  });
  router.get("/health", (req, res) => res.json({ ok: true }));

  router.post("/auth/register", registerLimiter, asyncRoute(async (req, res) => {
    const name = cleanText(req.body.name, 100);
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = String(req.body.password || "");
    if (!name) return res.status(400).json({ error: "Please enter your full name." });
    if (!validEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });
    if (password.length < 12) return res.status(400).json({ error: "Your password must be at least 12 characters long." });
    if (password.length > 200) return res.status(400).json({ error: "Your password is too long (200 characters maximum)." });
    try {
      const user = await store.createCustomer({ name, email, passwordHash: hashPassword(password) });
      await startSession(req, res, user, "Your DarZ customer account has been created.");
    } catch (error) {
      if (error.code === "23505") return res.status(409).json({ error: "An account with that email already exists. Try signing in instead." });
      throw error;
    }
  }));

  router.post("/auth/login", loginLimiter, asyncRoute(async (req, res) => {
    const email = cleanText(req.body.email, 254).toLowerCase();
    const password = String(req.body.password || "");
    if (!email || !password) return res.status(400).json({ error: "Enter your email and password." });
    if (password.length > 200) return res.status(400).json({ error: "Your password is too long (200 characters maximum)." });
    const user = await store.findLoginUserByEmail(email);
    const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ error: "Email or password is incorrect." });
    await startSession(req, res, user, "Signed in successfully.");
  }));

  router.get("/auth/me", asyncRoute(async (req, res) => res.json({ user: await currentUser(req) })));
  router.post("/auth/logout", (req, res) => {
    req.session.destroy(() => res.clearCookie("DarZ.sid", {
      sameSite: "lax", secure: process.env.NODE_ENV === "production"
    }).json({ message: "Signed out." }));
  });

  // Local-only first-owner setup remains deliberately unavailable behind a
  // proxy. Hosted first-owner creation must use OWNER_EMAIL/OWNER_PASSWORD.
  router.get("/setup/status", asyncRoute(async (req, res) => {
    const hasOwner = await store.hasOwner();
    res.json({ needsOwner: !hasOwner, allowed: !hasOwner && isLoopback(req) });
  }));
  router.post("/setup/owner", registerLimiter, asyncRoute(async (req, res) => {
    if (!(await store.hasOwner())) {
      if (!isLoopback(req)) return res.status(403).json({ error: "First-time setup can only be done on the computer that runs the server." });
      const name = cleanText(req.body.name, 100) || "DarZ Owner";
      const email = cleanText(req.body.email, 254).toLowerCase();
      const password = String(req.body.password || "");
      if (!validEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });
      if (password.length < 12 || password.length > 200) return res.status(400).json({ error: "The owner password must be between 12 and 200 characters." });
      const result = await store.createFirstOwner({ name, email, passwordHash: hashPassword(password) });
      if (!result.created) return res.status(403).json({ error: result.reason === "owner-exists" ? "An owner account already exists." : "That email already has an account." });
      return startSession(req, res, result.user, "Owner account created.");
    }
    return res.status(403).json({ error: "An owner account already exists." });
  }));

  async function bootstrapOwnerFromEnv() {
    if (!process.env.OWNER_EMAIL || !process.env.OWNER_PASSWORD) return { created: false, reason: "not-configured" };
    const email = process.env.OWNER_EMAIL.trim().toLowerCase();
    if (!validEmail(email) || process.env.OWNER_PASSWORD.length < 12 || process.env.OWNER_PASSWORD.length > 200) {
      throw new Error("OWNER_EMAIL or OWNER_PASSWORD is invalid; owner bootstrap was not attempted.");
    }
    const result = await store.createOwnerFromEnvironment({
      name: cleanText(process.env.OWNER_NAME || "DarZ Owner", 100),
      email,
      passwordHash: hashPassword(process.env.OWNER_PASSWORD)
    });
    if (result.created) console.log("DarZ PostgreSQL owner account created from environment settings.");
    else console.log("DarZ PostgreSQL owner bootstrap skipped: " + result.reason + ".");
    return result;
  }

  return Object.freeze({ router, csrf, currentUser, requireAuth, requireOwner, bootstrapOwnerFromEnv, store });
}

module.exports = { createPostgresAuth, hashPassword, verifyPassword, cleanText, validEmail, asyncRoute };
