#!/usr/bin/env node
"use strict";

// Read-only, consistent SQLite export for a deliberate PostgreSQL migration.
// The export contains personal data and password hashes: keep it private.
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

const ROOT = path.join(__dirname, "..");
const EXPORT_DIR = path.join(ROOT, "data", "exports");
const TABLES = [
  "users",
  "enquiries",
  "configurations",
  "products",
  "pages",
  "media",
  "visual_edits",
  "visual_edit_revisions",
  "settings",
  "archived_builtin_pages",
  "printful_product_links",
  "checkout_quotes",
  "orders"
];

function main() {
  const dbPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.join(ROOT, "data", "darz.sqlite");

  fs.mkdirSync(EXPORT_DIR, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outputPath = path.resolve(process.argv[2] || path.join(EXPORT_DIR, `darz-sqlite-export-${stamp}.json`));
  if (path.dirname(outputPath) !== EXPORT_DIR) {
    throw new Error(`For safety, export files must be saved inside ${EXPORT_DIR}`);
  }
  if (!fs.existsSync(dbPath)) throw new Error(`SQLite database not found: ${dbPath}`);

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const missing = TABLES.filter(table => !existing.has(table));
    if (missing.length) throw new Error(`SQLite database is missing expected tables: ${missing.join(", ")}`);

    const payload = db.transaction(() => {
      const tables = {};
      const schema = {};
      for (const table of TABLES) {
        // Table names are fixed by the allowlist above, never supplied by a user.
        schema[table] = db.prepare(`PRAGMA table_info("${table}")`).all().map(column => ({
          name: column.name,
          type: column.type,
          notnull: column.notnull,
          defaultValue: column.dflt_value,
          primaryKeyOrder: column.pk
        }));
        tables[table] = db.prepare(`SELECT * FROM "${table}"`).all();
      }
      return {
        format: "darz-sqlite-migration-export",
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        source: { databaseFile: path.basename(dbPath), sqliteVersion: db.prepare("SELECT sqlite_version() AS version").get().version },
        tableOrder: TABLES,
        schema,
        tables
      };
    }).deferred();

    const fd = fs.openSync(outputPath, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(payload));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.chmodSync(outputPath, 0o600);

    console.log("SQLite export completed (read-only).");
    console.log(`File: ${outputPath}`);
    for (const table of TABLES) console.log(`  ${table}: ${payload.tables[table].length} rows`);
    console.log("The export contains customer data and password hashes. Do not commit it or share it publicly.");
    console.log("SQLite source database was not modified.");
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  console.error("SQLite export failed:", error.message);
  process.exitCode = 1;
}
