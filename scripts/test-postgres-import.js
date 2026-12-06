"use strict";

const assert = require("node:assert/strict");
const { importSqliteExport, TABLES } = require("../src/postgres-import");

function fixture() {
  const schema = Object.fromEntries(TABLES.map(table => [table, [{ name: table === "settings" || table === "archived_builtin_pages" ? "key" : "id" }]]));
  const tables = Object.fromEntries(TABLES.map(table => [table, []]));
  schema.users = [{ name: "id" }, { name: "name" }];
  tables.users = [{ id: 42, name: "DarZ Owner" }];
  return { format: "darz-sqlite-migration-export", formatVersion: 1, tableOrder: [...TABLES], schema, tables };
}

function fakePool({ preexisting = {} } = {}) {
  const state = { ...preexisting };
  const calls = [];
  let released = 0;
  let rollbacks = 0;
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === "ROLLBACK") rollbacks++;
      const countMatch = sql.match(/SELECT COUNT\(\*\)::text AS count FROM public\."?([a-z_]+)"?/i);
      if (countMatch) return { rows: [{ count: String(state[countMatch[1]] || 0) }] };
      const insertMatch = sql.match(/INSERT INTO public\."?([a-z_]+)"?/i);
      if (insertMatch) state[insertMatch[1]] = (state[insertMatch[1]] || 0) + 1;
      return { rows: [] };
    },
    release() { released++; }
  };
  return { pool: { async connect() { return client; } }, state, calls, get released() { return released; }, get rollbacks() { return rollbacks; } };
}

(async () => {
  const payload = fixture();
  const f = fakePool();
  const counts = await importSqliteExport(f.pool, payload);
  assert.equal(counts.users, 1);
  assert.equal(f.state.users, 1);
  assert.equal(f.calls[0].sql, "BEGIN");
  assert.ok(f.calls.some(call => call.sql.includes('INSERT INTO public."users"')));
  assert.equal(f.calls.at(-1).sql, "COMMIT");
  assert.equal(f.released, 1);

  const occupied = fakePool({ preexisting: { products: 1 } });
  await assert.rejects(importSqliteExport(occupied.pool, payload), /not empty/);
  assert.equal(occupied.rollbacks, 1);
  assert.equal(occupied.state.users || 0, 0);
  assert.equal(occupied.released, 1);

  const invalid = { ...payload, tableOrder: [...payload.tableOrder].reverse() };
  const invalidPool = fakePool();
  await assert.rejects(importSqliteExport(invalidPool.pool, invalid), /table list/);
  assert.equal(invalidPool.calls.length, 0);

  console.log("PostgreSQL import tests: 12 assertions passed, 0 failed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
