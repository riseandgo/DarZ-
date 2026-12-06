#!/usr/bin/env node
"use strict";

// Copies the existing SQLite upload files into the PostgreSQL media.content blobs.
// Run after importing the media metadata rows and before starting the PG runtime.
const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");

const ROOT = path.join(__dirname, "..");
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(ROOT, "data", "uploads");
const MAX_MEDIA_STORAGE_BYTES = 256 * 1024 * 1024;

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in your private environment first.");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    const pending = await pool.query("SELECT id,filename,size FROM media WHERE content IS NULL ORDER BY id");
    const existing = await pool.query("SELECT COALESCE(SUM(size),0)::bigint AS used FROM media WHERE content IS NOT NULL");
    let totalBytes = Number(existing.rows[0]?.used || 0), copiedBytes = 0, copied = 0;
    for (const row of pending.rows) {
      const filename = String(row.filename || "");
      if (!/^[a-f0-9]{32}\.(png|jpg|gif|webp)$/i.test(filename)) {
        throw new Error("Invalid media filename in PostgreSQL row " + row.id + ".");
      }
      const filePath = path.join(UPLOAD_DIR, filename);
      if (!fs.existsSync(filePath)) throw new Error("Missing source upload file: " + filename);
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size !== Number(row.size)) {
        throw new Error("Source upload size does not match media row " + row.id + ".");
      }
      if (totalBytes + stat.size > MAX_MEDIA_STORAGE_BYTES) {
        throw new Error("DarZ media exceeds the 256 MB PostgreSQL media storage budget.");
      }
      const bytes = fs.readFileSync(filePath);
      const result = await pool.query(
        "UPDATE media SET content=$1 WHERE id=$2 AND content IS NULL",
        [bytes, row.id]
      );
      if (result.rowCount) {
        totalBytes += bytes.length;
        copiedBytes += bytes.length;
        copied++;
      }
    }
    const verify = await pool.query("SELECT COUNT(*)::int AS missing FROM media WHERE content IS NULL");
    if (verify.rows[0].missing) throw new Error(verify.rows[0].missing + " media rows still have no stored file content.");
    const total = await pool.query("SELECT COALESCE(SUM(size),0)::bigint AS bytes FROM media");
    console.log("PostgreSQL media import completed.");
    console.log("Files copied in this run: " + copied);
    console.log("Bytes copied in this run: " + copiedBytes);
    console.log("Total stored media bytes: " + Number(total.rows[0].bytes || 0));
    console.log("All media rows have durable PostgreSQL file content.");
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error("PostgreSQL media import failed:", error.message);
  process.exitCode = 1;
});
