#!/usr/bin/env node
"use strict";

// Requires the "pg" package and an already-created, empty DarZ PostgreSQL schema.
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");
const { importSqliteExport } = require("../src/postgres-import");

const ROOT = path.join(__dirname, "..");
const EXPORT_DIR = path.join(ROOT, "data", "exports");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in your private environment before importing.");
  if (!process.argv[2]) throw new Error("Usage: node scripts/import-postgres.js data/exports/<private-export>.json");

  const inputPath = path.resolve(process.argv[2]);
  if (path.dirname(inputPath) !== EXPORT_DIR) throw new Error(`For safety, import files must be inside ${EXPORT_DIR}`);
  const payload = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const counts = await importSqliteExport(pool, payload);
    console.log("PostgreSQL import completed and row counts verified.");
    for (const [table, count] of Object.entries(counts)) console.log(`  ${table}: ${count} rows`);
    console.log("Session records were not imported; users will need to sign in again.");
    console.log("Keep the original SQLite database and private export until the full app is verified.");
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error("PostgreSQL import failed:", error.message);
  process.exitCode = 1;
});
