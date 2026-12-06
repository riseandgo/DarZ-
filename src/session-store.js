function createSessionStore({
  session,
  env = process.env,
  Pool,
  connectPgSimple
}) {
  if (!session || typeof session.MemoryStore !== "function") {
    throw new TypeError("An express-session module is required.");
  }

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    if (env.NODE_ENV === "production") {
      throw new Error("DATABASE_URL is required in production for persistent sessions.");
    }
    return {
      store: new session.MemoryStore(),
      pool: null,
      kind: "memory"
    };
  }

  const PgPool = Pool || require("pg").Pool;
  const pgSessionFactory = connectPgSimple || require("connect-pg-simple");
  const pool = new PgPool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });

  pool.on?.("error", error => {
    // Do not log connection strings or credentials.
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
