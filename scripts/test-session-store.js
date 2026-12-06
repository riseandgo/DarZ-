"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSessionStore } = require("../src/session-store");

class BaseStore {}
class MemoryStore {}
const fakeSession = { Store: BaseStore, MemoryStore };

function testDevelopmentUsesPersistentSqliteStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "darz-session-test-"));
  const filename = path.join(dir, "sessions.sqlite");
  try {
    const result = createSessionStore({
      session: fakeSession,
      env: { NODE_ENV: "development", DB_PATH: filename }
    });
    assert.equal(result.kind, "sqlite");
    assert.equal(result.pool, null);

    const sid = "test-session";
    const value = { cookie: { maxAge: 60000 }, user: { id: 7, role: "owner" } };
    result.store.set(sid, value, error => assert.ifError(error));
    result.store.close();

    const restarted = createSessionStore({
      session: fakeSession,
      env: { NODE_ENV: "development", DB_PATH: filename }
    });
    restarted.store.get(sid, (error, stored) => {
      assert.ifError(error);
      assert.deepEqual(stored.user, value.user);
    });
    restarted.store.destroy(sid, error => assert.ifError(error));
    restarted.store.get(sid, (error, stored) => {
      assert.ifError(error);
      assert.equal(stored, null);
    });
    restarted.store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testProductionRequiresDatabaseUrl() {
  assert.throws(
    () => createSessionStore({ session: fakeSession, env: { NODE_ENV: "production" } }),
    /DATABASE_URL is required in production/
  );
}

function testPostgresStoreAcceptsSharedApplicationPool() {
  const sharedPool = { on() {} };
  let storeOptions;
  class FakePgStore {
    constructor(options) { storeOptions = options; }
  }
  class UnexpectedPool {
    constructor() { throw new Error("A second PostgreSQL pool must not be created."); }
  }
  const result = createSessionStore({
    session: fakeSession,
    env: { NODE_ENV: "production", DATABASE_URL: "postgres://example.invalid/darz" },
    pool: sharedPool,
    Pool: UnexpectedPool,
    connectPgSimple() { return FakePgStore; }
  });
  assert.equal(result.pool, sharedPool);
  assert.equal(storeOptions.pool, sharedPool);
  assert.equal(result.store instanceof FakePgStore, true);
}

function testPostgresStoreUsesSharedPoolAndCreatesDedicatedTable() {
  let poolOptions, poolErrorHandler, storeOptions, suppliedSession;
  class FakePool {
    constructor(options) { poolOptions = options; }
    on(event, handler) { if (event === "error") poolErrorHandler = handler; }
  }
  class FakePgStore {
    constructor(options) { storeOptions = options; }
  }
  const result = createSessionStore({
    session: fakeSession,
    env: { NODE_ENV: "production", DATABASE_URL: "postgres://example.invalid/darz" },
    Pool: FakePool,
    connectPgSimple(session) { suppliedSession = session; return FakePgStore; }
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
  ["development sessions persist in SQLite across store restarts", testDevelopmentUsesPersistentSqliteStore],
  ["production refuses to start without DATABASE_URL", testProductionRequiresDatabaseUrl],
  ["PostgreSQL sessions accept the shared application pool", testPostgresStoreAcceptsSharedApplicationPool],
  ["PostgreSQL sessions use a pooled connection and dedicated table", testPostgresStoreUsesSharedPoolAndCreatesDedicatedTable]
];

for (const [name, test] of tests) {
  test();
  console.log("PASS", name);
}
console.log(`\\n${tests.length} session-store tests passed.`);
