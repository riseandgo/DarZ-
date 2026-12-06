"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { importMediaBlobs, MAX_MEDIA_STORAGE_BYTES } = require("./import-media-blobs");

function fakePool(rows, existingBytes = 0) {
  const stored = new Map();
  return {
    stored,
    async query(sql, values = []) {
      if (sql.startsWith("SELECT id,filename,size FROM media")) return { rows: rows.filter(row => !stored.has(row.id)) };
      if (sql.startsWith("SELECT COALESCE(SUM(size),0)::bigint AS used")) return { rows: [{ used: existingBytes + [...stored.values()].reduce((sum, item) => sum + item.length, 0) }] };
      if (sql.startsWith("UPDATE media SET content")) {
        stored.set(values[1], values[0]);
        return { rowCount: 1 };
      }
      if (sql.startsWith("SELECT COUNT(*)::int AS missing")) return { rows: [{ missing: rows.filter(row => !stored.has(row.id)).length }] };
      if (sql.startsWith("SELECT COALESCE(SUM(size),0)::bigint AS bytes")) return { rows: [{ bytes: existingBytes + [...stored.values()].reduce((sum, item) => sum + item.length, 0) }] };
      return { rows: [] };
    }
  };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "darz-media-import-"));
  try {
    const filename = "a".repeat(32) + ".png";
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
    fs.writeFileSync(path.join(root, filename), bytes);
    const pool = fakePool([{ id: 1, filename, size: bytes.length }]);
    const result = await importMediaBlobs({ pool, uploadDir: root });
    assert.equal(result.copied, 1);
    assert.equal(result.copiedBytes, bytes.length);
    assert.deepEqual(pool.stored.get(1), bytes);
    assert.equal(result.totalBytes, bytes.length);

    const missing = fakePool([{ id: 2, filename: "b".repeat(32) + ".png", size: 10 }]);
    await assert.rejects(importMediaBlobs({ pool: missing, uploadDir: root }), /Missing source upload file/);

    const mismatch = fakePool([{ id: 3, filename, size: bytes.length + 1 }]);
    await assert.rejects(importMediaBlobs({ pool: mismatch, uploadDir: root }), /size does not match/);

    const overBudget = fakePool([], MAX_MEDIA_STORAGE_BYTES + 1);
    await assert.rejects(importMediaBlobs({ pool: overBudget, uploadDir: root }), /256 MB/);

    console.log("PostgreSQL media blob import tests: 8 assertions passed, 0 failed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
