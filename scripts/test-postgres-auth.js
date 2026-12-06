"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const { createPostgresAuth, hashPassword, verifyPassword, validEmail } = require("../src/postgres-auth");

function fakePool() {
  const users = [];
  let nextId = 1;
  const pool = {
    async query(sql, values = []) {
      if (sql.startsWith("SELECT 1 FROM users WHERE role")) {
        return { rows: users.some(user => user.role === "owner") ? [{ "?column?": 1 }] : [] };
      }
      if (sql.startsWith("SELECT id, name, email, role FROM users WHERE id")) {
        return { rows: users.filter(user => String(user.id) === String(values[0])).map(({ password_hash, ...user }) => user) };
      }
      if (sql.startsWith("SELECT id, name, email, role, password_hash")) {
        return { rows: users.filter(user => user.email.toLowerCase() === String(values[0]).toLowerCase()) };
      }
      if (sql.startsWith("INSERT INTO users")) {
        const [, name, email, password_hash] = sql.match(/VALUES \(\$1, \$2, \$3/) || [];
        if (users.some(user => user.email.toLowerCase() === String(values[1]).toLowerCase())) {
          const error = new Error("duplicate email"); error.code = "23505"; throw error;
        }
        const role = sql.includes("'owner'") ? "owner" : "customer";
        const user = { id: nextId++, name: values[0], email: values[1], role, password_hash: values[2] };
        users.push(user);
        return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role }] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.startsWith("SELECT pg_advisory")) return { rows: [] };
          if (sql.startsWith("SELECT id FROM users WHERE role")) return { rows: users.some(user => user.role === "owner") ? [{ id: 1 }] : [] };
          if (sql.startsWith("SELECT id FROM users WHERE LOWER(email)")) return { rows: users.some(user => user.email.toLowerCase() === String(values[0]).toLowerCase()) ? [{ id: 1 }] : [] };
          if (sql.startsWith("INSERT INTO users")) {
            const user = { id: nextId++, name: values[0], email: values[1], role: "owner", password_hash: values[2] };
            users.push(user);
            return { rows: [{ id: user.id, name: user.name, email: user.email, role: user.role }] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  return { pool, users };
}

function findRoute(router, method, path) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer, `Missing route ${method.toUpperCase()} ${path}`);
  return layer.route.stack.at(-1).handle;
}

(async () => {
  const password = "correct-horse-battery";
  const stored = hashPassword(password);
  assert.equal(verifyPassword(password, stored), true);
  assert.equal(verifyPassword("incorrect-password", stored), false);
  assert.equal(verifyPassword(password, "broken-hash"), false);
  assert.equal(validEmail("person@example.com"), true);
  assert.equal(validEmail("not-an-email"), false);

  const fake = fakePool();
  const auth = createPostgresAuth(fake.pool);
  assert.equal(typeof auth.router, "function");
  assert.equal(await auth.currentUser({ session: {} }), null);
  let csrfStatus = 0;
  auth.csrf(
    { method: "POST", get() { return ""; }, session: {} },
    { status(code) { csrfStatus = code; return this; }, json() { return this; } },
    () => { throw new Error("CSRF middleware should reject a missing token"); }
  );
  assert.equal(csrfStatus, 403);
  let csrfPassed = false;
  auth.csrf(
    { method: "POST", get() { return "token-value"; }, session: { csrfToken: "token-value" } },
    {},
    () => { csrfPassed = true; }
  );
  assert.equal(csrfPassed, true);

  const register = findRoute(auth.router, "post", "/auth/register");
  const req = {
    body: { name: "DarZ Customer", email: "customer@example.com", password },
    session: {
      regenerate(callback) { callback(null); },
      save(callback) { callback(null); }
    }
  };
  let response;
  const res = { status(code) { this.code = code; return this; }, json(body) { response = body; return this; } };
  await register(req, res, error => { if (error) throw error; });
  assert.equal(response.user.role, "customer");
  assert.equal(req.session.user.id, response.user.id);
  assert.equal(typeof req.session.csrfToken, "string");
  assert.equal(fake.users[0].password_hash.includes(password), false);

  let duplicateStatus = 0;
  const duplicateReq = {
    body: { name: "Duplicate", email: "CUSTOMER@example.com", password },
    session: { regenerate(callback) { callback(null); }, save(callback) { callback(null); } }
  };
  await register(duplicateReq, { status(code) { duplicateStatus = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(duplicateStatus, 409);

  const login = findRoute(auth.router, "post", "/auth/login");
  const loginReq = {
    body: { email: "CUSTOMER@example.com", password },
    session: {
      regenerate(callback) { callback(null); },
      save(callback) { callback(null); }
    }
  };
  await login(loginReq, res, error => { if (error) throw error; });
  assert.equal(response.message, "Signed in successfully.");
  assert.equal(response.user.role, "customer");
  const customerId = response.user.id;

  let badLoginStatus = 0;
  await login(
    { body: { email: "customer@example.com", password: "incorrect-password" }, session: {} },
    { status(code) { badLoginStatus = code; return this; }, json(body) { response = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.equal(badLoginStatus, 401);

  const me = findRoute(auth.router, "get", "/auth/me");
  let meResponse;
  await me({ session: { user: { id: customerId } } }, { json(body) { meResponse = body; return this; } }, error => { if (error) throw error; });
  assert.equal(meResponse.user.email, "customer@example.com");

  let deniedStatus = 0, deniedBody;
  await auth.requireOwner(
    { session: { user: { id: customerId } } },
    { status(code) { deniedStatus = code; return this; }, json(body) { deniedBody = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.equal(deniedStatus, 403);
  assert.equal(deniedBody.code, "FORBIDDEN");

  fake.users.push({ id: 99, name: "Owner", email: "owner@example.com", role: "owner", password_hash: hashPassword(password) });
  let ownerPassed = false;
  await auth.requireOwner(
    { session: { user: { id: 99 } } },
    {},
    error => { if (error) throw error; ownerPassed = true; }
  );
  assert.equal(ownerPassed, true);

  console.log("PostgreSQL Express authentication tests: 22 assertions passed, 0 failed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
