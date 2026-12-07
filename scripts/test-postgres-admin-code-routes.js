"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPostgresAdminCodeRoutes, createCodeOverrideMiddleware, cleanCodePath } = require("../src/postgres-admin-code-routes");

function fakePool() {
  const files = new Map();
  const revisions = [];
  let nextRevision = 1;
  const pool = {
    files, revisions,
    async query(sql, values = []) {
      if (sql.startsWith("SELECT content,updated_at FROM code_studio_files")) {
        const content = files.get(values[0]);
        return { rows: content === undefined ? [] : [{ content, updated_at: "2026-12-06" }] };
      }
      if (sql.startsWith("SELECT path,octet_length(content)::int AS size,updated_at FROM code_studio_files")) {
        return { rows: [...files.entries()].map(([filePath, content]) => ({ path: filePath, size: Buffer.byteLength(content), updated_at: "2026-12-06" })) };
      }
      if (sql.startsWith("SELECT path,content FROM code_studio_files")) {
        return { rows: [...files.entries()].map(([filePath, content]) => ({ path: filePath, content })) };
      }
      if (sql.startsWith("SELECT id,octet_length(content)::int AS size,created_at FROM code_studio_revisions")) {
        return { rows: revisions.filter(item => item.path === values[0]).slice(-10).reverse().map(item => ({ id: item.id, size: Buffer.byteLength(item.content), created_at: "2026-12-06" })) };
      }
      if (sql.startsWith("SELECT path,content FROM code_studio_revisions")) {
        return { rows: revisions.filter(item => String(item.id) === String(values[0])).map(item => ({ path: item.path, content: item.content })) };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql.startsWith("SELECT content FROM code_studio_files")) {
            const content = files.get(values[0]);
            return { rows: content === undefined ? [] : [{ content }] };
          }
          if (sql.startsWith("INSERT INTO code_studio_revisions")) {
            revisions.push({ id: nextRevision++, path: values[0], content: values[1] });
            return { rows: [] };
          }
          if (sql.startsWith("DELETE FROM code_studio_revisions")) {
            const matching = revisions.filter(item => item.path === values[0]);
            const keep = new Set(matching.slice(-10).map(item => item.id));
            for (let i = revisions.length - 1; i >= 0; i--) {
              if (revisions[i].path === values[0] && !keep.has(revisions[i].id)) revisions.splice(i, 1);
            }
            return { rows: [] };
          }
          if (sql.startsWith("INSERT INTO code_studio_files")) {
            files.set(values[0], values[1]);
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };
  return pool;
}

function handler(router, method, routePath) {
  const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods[method]);
  assert.ok(layer, `Missing route ${method.toUpperCase()} ${routePath}`);
  return layer.route.stack.at(-1).handle;
}

(async () => {
  assert.equal(cleanCodePath("index.html"), "index.html");
  assert.equal(cleanCodePath("../secret.txt"), null);
  assert.equal(cleanCodePath(".env"), null);
  assert.equal(cleanCodePath("folder\\file.js"), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "darz-code-test-"));
  const publicDir = path.join(root, "public");
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, "index.html"), "<h1>Original</h1>");
  fs.mkdirSync(path.join(publicDir, "assets"));
  fs.writeFileSync(path.join(publicDir, "assets", "site.css"), "body { margin: 0; }");

  try {
    const pool = fakePool();
    const auth = { requireOwner(req, res, next) { next(); } };
    const router = createPostgresAdminCodeRoutes({ auth, pool, publicDir });
    let response;

    const list = handler(router, "get", "/code/files");
    await list({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.files.length, 2);

    const read = handler(router, "get", "/code/file");
    await read({ query: { path: "index.html" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    const originalHash = response.hash;
    assert.equal(response.content, "<h1>Original</h1>");

    const save = handler(router, "put", "/code/file");
    await save(
      { body: { path: "index.html", content: "<h1>Updated</h1>", expectedHash: originalHash } },
      { json(body) { response = body; return this; }, status(code) { this.code = code; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(pool.files.get("index.html"), "<h1>Updated</h1>");
    assert.equal(fs.readFileSync(path.join(publicDir, "index.html"), "utf8"), "<h1>Original</h1>");

    const middleware = createCodeOverrideMiddleware({ pool });
    let served = "";
    await middleware(
      { method: "GET", path: "/" },
      { set() { return this; }, type(value) { this.contentType = value; return this; }, send(value) { served = value; return this; } },
      () => { throw new Error("Expected the PostgreSQL code override to serve the file."); }
    );
    assert.equal(served, "<h1>Updated</h1>");

    const history = handler(router, "get", "/code/history");
    await history({ query: { path: "index.html" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.history.length, 1);
    const backupId = response.history[0].id;

    const restore = handler(router, "post", "/code/restore/:id");
    await restore({ params: { id: backupId } }, { json(body) { response = body; return this; }, status(code) { this.code = code; return this; } }, error => { if (error) throw error; });
    assert.equal(pool.files.get("index.html"), "<h1>Original</h1>");
    assert.equal(response.content, "<h1>Original</h1>");

    for (let i = 0; i < 12; i++) {
      await restore(
        { params: { id: backupId } },
        { json(body) { response = body; return this; }, status(code) { this.code = code; return this; } },
        error => { if (error) throw error; }
      );
    }
    assert.ok(pool.revisions.filter(item => item.path === "index.html").length <= 10,
      "Restore must retain no more than 10 revisions.");

    let staleStatus = 0;
    await save(
      { body: { path: "index.html", content: "bad overwrite", expectedHash: "stale" } },
      { status(code) { staleStatus = code; return this; }, json() { return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(staleStatus, 409);

    console.log("PostgreSQL Code Studio route tests: 19 assertions passed, 0 failed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
