#!/usr/bin/env node
"use strict";

// Applies the baseline only to a fresh database with no existing DarZ tables.
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const ROOT = path.join(__dirname, "..");
const TABLES = [
  "users", "enquiries", "configurations", "products", "pages", "media",
  "visual_edits", "visual_edit_revisions", "settings", "archived_builtin_pages",
  "printful_product_links", "checkout_quotes", "orders", "code_studio_files", "code_studio_revisions", "darz_schema_migrations"
];

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in your private environment first.");
  const sqlPath = path.join(ROOT, "migrations", "postgres", "001_initial_schema.sql");
  const sql = fs.readFileSync(sqlPath, "utf8");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    const result = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'"
    );
    const existing = new Set(result.rows.map(row => row.table_name));
    const conflicts = TABLES.filter(table => existing.has(table));
    if (conflicts.length) {
      throw new Error("Refusing to apply baseline: these DarZ tables already exist: " + conflicts.join(", "));
    }
    await client.query(sql);
    console.log("PostgreSQL baseline schema applied to the empty target database.");
    console.log("Schema version recorded: 1");
    console.log("No SQLite data was imported by this command.");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error("PostgreSQL schema setup failed:", error.message);
  process.exitCode = 1;
});
