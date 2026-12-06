"use strict";

// PostgreSQL user/authentication data access.
// This module is deliberately separate from the current SQLite auth routes until
// the complete route migration can switch over atomically.
function createPostgresAuthStore(pool) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL Pool with query() and connect() is required.");
  }

  async function hasOwner() {
    const result = await pool.query("SELECT 1 FROM users WHERE role = 'owner' LIMIT 1");
    return result.rows.length > 0;
  }

  async function findUserById(id) {
    const result = await pool.query(
      "SELECT id, name, email, role FROM users WHERE id = $1",
      [id]
    );
    return result.rows[0] || null;
  }

  async function findLoginUserByEmail(email) {
    const result = await pool.query(
      "SELECT id, name, email, role, password_hash FROM users WHERE LOWER(email) = LOWER($1)",
      [email]
    );
    return result.rows[0] || null;
  }

  async function createCustomer({ name, email, passwordHash }) {
    const result = await pool.query(
      "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, 'customer') RETURNING id, name, email, role",
      [name, email, passwordHash]
    );
    return result.rows[0];
  }

  // Serializes first-owner creation across app instances. The lock and owner
  // check share one transaction so two simultaneous setup requests cannot
  // both create an owner.
  async function createFirstOwner({ name, email, passwordHash }) {
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["darz:first-owner"]);
      const owner = await client.query("SELECT id FROM users WHERE role = 'owner' LIMIT 1");
      if (owner.rows.length) {
        await client.query("ROLLBACK");
        began = false;
        return { created: false, reason: "owner-exists" };
      }
      const existing = await client.query(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [email]
      );
      if (existing.rows.length) {
        await client.query("ROLLBACK");
        began = false;
        return { created: false, reason: "email-exists" };
      }
      const inserted = await client.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, 'owner') RETURNING id, name, email, role",
        [name, email, passwordHash]
      );
      await client.query("COMMIT");
      began = false;
      return { created: true, user: inserted.rows[0] };
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) { error.rollbackError = rollbackError; }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function createOwnerFromEnvironment({ name, email, passwordHash }) {
    // Hosting bootstrap is intentionally non-destructive: an existing email
    // is never promoted and an existing owner is never changed.
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["darz:first-owner"]);
      const owner = await client.query("SELECT id FROM users WHERE role = 'owner' LIMIT 1");
      if (owner.rows.length) {
        await client.query("COMMIT");
        began = false;
        return { created: false, reason: "owner-exists" };
      }
      const existing = await client.query(
        "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
        [email]
      );
      if (existing.rows.length) {
        await client.query("COMMIT");
        began = false;
        return { created: false, reason: "email-exists" };
      }
      const inserted = await client.query(
        "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, 'owner') RETURNING id, name, email, role",
        [name, email, passwordHash]
      );
      await client.query("COMMIT");
      began = false;
      return { created: true, user: inserted.rows[0] };
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); }
        catch (rollbackError) { error.rollbackError = rollbackError; }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({
    hasOwner,
    findUserById,
    findLoginUserByEmail,
    createCustomer,
    createFirstOwner,
    createOwnerFromEnvironment
  });
}

module.exports = { createPostgresAuthStore };
