"use strict";

// Small async PostgreSQL boundary. The caller supplies a pg-compatible Pool;
// keeping the driver injected lets this module be tested without connecting to
// a live database. Runtime routes remain on SQLite until explicitly migrated.
function createPostgresStore(pool) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL Pool with query() and connect() is required.");
  }

  async function query(text, values = []) {
    if (typeof text !== "string" || !text.trim()) throw new TypeError("SQL query must be a non-empty string.");
    if (!Array.isArray(values)) throw new TypeError("SQL values must be an array.");
    return pool.query(text, values);
  }

  async function transaction(work) {
    if (typeof work !== "function") throw new TypeError("Transaction work must be a function.");
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      const tx = {
        query: async (text, values = []) => {
          if (typeof text !== "string" || !text.trim()) throw new TypeError("SQL query must be a non-empty string.");
          if (!Array.isArray(values)) throw new TypeError("SQL values must be an array.");
          return client.query(text, values);
        }
      };
      const result = await work(tx);
      await client.query("COMMIT");
      began = false;
      return result;
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) {
          error.rollbackError = rollbackError;
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ query, transaction, close: () => pool.end() });
}

module.exports = { createPostgresStore };
