"use strict";

const path = require("node:path");

function createSessionStore({
  session,
  env = process.env,
  Pool,
  pool: suppliedPool,
  connectPgSimple
}) {
  if (!session || typeof session.Store !== "function") {
    throw new TypeError("An express-session module is required.");
  }

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    if (env.NODE_ENV === "production") {
      throw new Error("DATABASE_URL is required in production for persistent sessions.");
    }
    const filename = env.DB_PATH
      ? path.resolve(env.DB_PATH)
      : require("./db").DB_PATH;
    const { createSqliteSessionStore } = require("./sqlite-session-store");
    return {
      store: createSqliteSessionStore(session, filename),
      pool: null,
      kind: "sqlite"
    };
  }

  const PgPool = Pool || require("pg").Pool;
  const pgSessionFactory = connectPgSimple || require("connect-pg-simple");
  const pool = suppliedPool || new PgPool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });

  if (!suppliedPool) pool.on?.("error", error => {
    console.error("Unexpected PostgreSQL session-pool error:", error.message);
  });

  const PgSessionStore = pgSessionFactory(session);
  const store = new PgSessionStore({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true,
    pruneSessionInterval: 900
  });

  return { store, pool, kind: "postgres" };
}

module.exports = { createSessionStore };
