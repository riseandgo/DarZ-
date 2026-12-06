"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPostgresAdminCodeRoutes, cleanCodePath } = require("../src/postgres-admin-code-routes");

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
  const dataDir = path.join(root, "data");
  fs.mkdirSync(publicDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(publicDir, "index.html"), "<h1>Original</h1>");
  fs.mkdirSync(path.join(publicDir, "assets"));
  fs.writeFileSync(path.join(publicDir, "assets", "site.css"), "body { margin: 0; }");

  try {
    const auth = { requireOwner(req, res, next) { next(); } };
    const router = createPostgresAdminCodeRoutes({ auth, publicDir, dataDir });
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
    assert.equal(fs.readFileSync(path.join(publicDir, "index.html"), "utf8"), "<h1>Updated</h1>");

    const history = handler(router, "get", "/code/history");
    await history({ query: { path: "index.html" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.history.length, 1);
    const backupId = response.history[0].id;

    const restore = handler(router, "post", "/code/restore/:id");
    await restore({ params: { id: backupId } }, { json(body) { response = body; return this; }, status(code) { this.code = code; return this; } }, error => { if (error) throw error; });
    assert.equal(fs.readFileSync(path.join(publicDir, "index.html"), "utf8"), "<h1>Original</h1>");

    let staleStatus = 0;
    await save(
      { body: { path: "index.html", content: "bad overwrite", expectedHash: "stale" } },
      { status(code) { staleStatus = code; return this; }, json() { return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(staleStatus, 409);

    console.log("PostgreSQL Code Studio route tests: 15 assertions passed, 0 failed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
