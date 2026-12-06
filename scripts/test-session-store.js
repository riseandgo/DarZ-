"use strict";

const assert = require("node:assert/strict");
const { createSessionStore } = require("../src/session-store");

class MemoryStore {}
const fakeSession = { MemoryStore };

function testDevelopmentUsesMemoryStoreWithoutDatabaseUrl() {
  const result = createSessionStore({
    session: fakeSession,
    env: { NODE_ENV: "development" }
  });
  assert.ok(result.store instanceof MemoryStore);
  assert.equal(result.pool, null);
  assert.equal(result.kind, "memory");
}

function testProductionRequiresDatabaseUrl() {
  assert.throws(
    () => createSessionStore({
      session: fakeSession,
      env: { NODE_ENV: "production" }
    }),
    /DATABASE_URL is required in production/
  );
}

function testPostgresStoreUsesSharedPoolAndCreatesDedicatedTable() {
  let poolOptions;
  let poolErrorHandler;
  let storeOptions;
  let suppliedSession;
  class FakePool {
    constructor(options) { poolOptions = options; }
    on(event, handler) {
      if (event === "error") poolErrorHandler = handler;
    }
  }
  class FakePgStore {
    constructor(options) { storeOptions = options; }
  }
  const result = createSessionStore({
    session: fakeSession,
    env: { NODE_ENV: "production", DATABASE_URL: "postgres://example.invalid/darz" },
    Pool: FakePool,
    connectPgSimple(session) {
      suppliedSession = session;
      return FakePgStore;
    }
  });

  assert.equal(suppliedSession, fakeSession);
  assert.deepEqual(poolOptions, {
    connectionString: "postgres://example.invalid/darz",
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });
  assert.equal(storeOptions.pool, result.pool);
  assert.equal(storeOptions.tableName, "user_sessions");
  assert.equal(storeOptions.createTableIfMissing, true);
  assert.equal(storeOptions.pruneSessionInterval, 900);
  assert.equal(typeof poolErrorHandler, "function");
  assert.equal(result.store instanceof FakePgStore, true);
  assert.equal(result.kind, "postgres");
}

const tests = [
  ["development uses memory sessions without a database URL", testDevelopmentUsesMemoryStoreWithoutDatabaseUrl],
  ["production refuses to start without DATABASE_URL", testProductionRequiresDatabaseUrl],
  ["PostgreSQL sessions use a pooled connection and dedicated table", testPostgresStoreUsesSharedPoolAndCreatesDedicatedTable]
];

for (const [name, test] of tests) {
  test();
  console.log("PASS", name);
}
console.log(`\n${tests.length} session-store tests passed.`);
