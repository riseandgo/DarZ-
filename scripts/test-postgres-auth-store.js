"use strict";

const assert = require("node:assert/strict");
const { createPostgresAuthStore } = require("../src/postgres-auth-store");

function fakePool({ owner = null, existing = null, insertError = null } = {}) {
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT id, name, email, role FROM users")) {
        return { rows: [{ id: 8, name: "Owner", email: "owner@darz.au", role: "owner" }] };
      }
      if (sql.startsWith("SELECT id, name, email, role, password_hash")) {
        return { rows: [{ id: 8, name: "Owner", email: "owner@darz.au", role: "owner", password_hash: "salt:hash" }] };
      }
      if (sql.startsWith("SELECT id FROM users WHERE role")) return { rows: owner ? [{ id: owner }] : [] };
      if (sql.startsWith("SELECT id FROM users WHERE LOWER(email)")) return { rows: existing ? [{ id: existing }] : [] };
      if (sql.startsWith("INSERT INTO users")) {
        if (insertError) throw insertError;
        return { rows: [{ id: 9, name: values[0], email: values[1], role: sql.includes("'owner'") ? "owner" : "customer" }] };
      }
      return { rows: [] };
    },
    release() { released++; }
  };
  const pool = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT 1 FROM users WHERE role")) return { rows: owner ? [{ "?column?": 1 }] : [] };
      if (sql.startsWith("SELECT id, name, email, role FROM users")) return { rows: [{ id: 8, name: "Owner", email: "owner@darz.au", role: "owner" }] };
      if (sql.startsWith("SELECT id, name, email, role, password_hash")) return { rows: [{ id: 8, name: "Owner", email: "owner@darz.au", role: "owner", password_hash: "salt:hash" }] };
      if (sql.startsWith("INSERT INTO users")) return { rows: [{ id: 9, name: values[0], email: values[1], role: "customer" }] };
      return { rows: [] };
    },
    async connect() { return client; }
  };
  return { pool, calls, get released() { return released; } };
}

(async () => {
  assert.throws(() => createPostgresAuthStore(null), TypeError);

  const basic = fakePool();
  const store = createPostgresAuthStore(basic.pool);
  assert.equal(await store.hasOwner(), false);
  assert.equal((await store.findUserById(8)).role, "owner");
  assert.equal((await store.findLoginUserByEmail("OWNER@DARZ.AU")).password_hash, "salt:hash");
  const customer = await store.createCustomer({ name: "Customer", email: "customer@darz.au", passwordHash: "s:h" });
  assert.equal(customer.role, "customer");
  assert.deepEqual(basic.calls[0].values, [8]);
  assert.deepEqual(basic.calls[1].values, ["OWNER@DARZ.AU"]);
  assert.deepEqual(basic.calls[2].values, ["Customer", "customer@darz.au", "s:h"]);

  const ownerExists = fakePool({ owner: 8 });
  assert.equal(await createPostgresAuthStore(ownerExists.pool).hasOwner(), true);

  const first = fakePool();
  const firstStore = createPostgresAuthStore(first.pool);
  const created = await firstStore.createFirstOwner({ name: "Owner", email: "owner@darz.au", passwordHash: "s:h" });
  assert.equal(created.created, true);
  assert.equal(created.user.role, "owner");
  assert.deepEqual(first.calls.map(call => call.sql), [
    "BEGIN", "SELECT pg_advisory_xact_lock(hashtext($1))",
    "SELECT id FROM users WHERE role = 'owner' LIMIT 1",
    "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
    "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, 'owner') RETURNING id, name, email, role",
    "COMMIT"
  ]);
  assert.equal(first.released, 1);

  const occupied = fakePool({ owner: 3 });
  const occupiedResult = await createPostgresAuthStore(occupied.pool)
    .createFirstOwner({ name: "Other", email: "other@darz.au", passwordHash: "s:h" });
  assert.deepEqual(occupiedResult, { created: false, reason: "owner-exists" });
  assert.equal(occupied.calls.at(-1).sql, "ROLLBACK");
  assert.equal(occupied.released, 1);

  const emailTaken = fakePool({ existing: 4 });
  const emailResult = await createPostgresAuthStore(emailTaken.pool)
    .createFirstOwner({ name: "Other", email: "taken@darz.au", passwordHash: "s:h" });
  assert.deepEqual(emailResult, { created: false, reason: "email-exists" });
  assert.equal(emailTaken.calls.at(-1).sql, "ROLLBACK");

  const bootstrapOwner = fakePool({ owner: 5 });
  const bootstrapResult = await createPostgresAuthStore(bootstrapOwner.pool)
    .createOwnerFromEnvironment({ name: "Owner", email: "owner@darz.au", passwordHash: "s:h" });
  assert.deepEqual(bootstrapResult, { created: false, reason: "owner-exists" });
  assert.equal(bootstrapOwner.calls.at(-1).sql, "COMMIT");

  const failed = fakePool({ insertError: new Error("database unavailable") });
  await assert.rejects(
    createPostgresAuthStore(failed.pool).createFirstOwner({ name: "Owner", email: "owner@darz.au", passwordHash: "s:h" }),
    /database unavailable/
  );
  assert.equal(failed.calls.at(-1).sql, "ROLLBACK");
  assert.equal(failed.released, 1);

  console.log("PostgreSQL auth-store tests: 20 assertions passed, 0 failed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
