"use strict";

const assert = require("node:assert/strict");
const { createPostgresStore } = require("../src/postgres-store");

(async () => {
  const calls = [];
  let released = 0;
  let ended = 0;
  const client = {
    async query(sql, values) { calls.push({ sql, values }); return { rows: [{ ok: true }], rowCount: 1 }; },
    release() { released++; }
  };
  const pool = {
    async query(sql, values) { calls.push({ sql, values }); return { rows: [{ id: 7 }], rowCount: 1 }; },
    async connect() { return client; },
    async end() { ended++; }
  };
  const store = createPostgresStore(pool);

  const read = await store.query("SELECT $1::int AS id", [7]);
  assert.equal(read.rows[0].id, 7);
  assert.deepEqual(calls[0], { sql: "SELECT $1::int AS id", values: [7] });

  const value = await store.transaction(async tx => {
    await tx.query("UPDATE products SET name=$1 WHERE id=$2", ["DarZ", 2]);
    return "committed";
  });
  assert.equal(value, "committed");
  assert.deepEqual(calls.slice(1).map(x => x.sql), ["BEGIN", "UPDATE products SET name=$1 WHERE id=$2", "COMMIT"]);
  assert.equal(released, 1);

  const expected = new Error("forced failure");
  await assert.rejects(store.transaction(async tx => {
    await tx.query("DELETE FROM products WHERE id=$1", [2]);
    throw expected;
  }), error => error === expected);
  assert.deepEqual(calls.slice(-3).map(x => x.sql), ["BEGIN", "DELETE FROM products WHERE id=$1", "ROLLBACK"]);
  assert.equal(released, 2);

  await assert.rejects(store.query("  "), TypeError);
  await assert.rejects(store.query("SELECT 1", "not-an-array"), TypeError);
  await store.close();
  assert.equal(ended, 1);

  console.log("PostgreSQL store tests: 10 passed, 0 failed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
