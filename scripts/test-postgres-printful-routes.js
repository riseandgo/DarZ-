"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPostgresPrintfulRoutes } = require("../src/postgres-printful-routes");

function handler(router, method, routePath) {
  const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods[method]);
  assert.ok(layer, `Missing route ${method.toUpperCase()} ${routePath}`);
  return layer.route.stack.at(-1).handle;
}

(async () => {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "darz-pg-printful-"));
  const previousToken = process.env.PRINTFUL_API_TOKEN;
  delete process.env.PRINTFUL_API_TOKEN;
  try {
    const pool = { async query() { return { rows: [] }; }, async connect() { throw new Error("Unexpected database transaction"); } };
    const auth = { requireOwner(req, res, next) { next(); } };
    const router = createPostgresPrintfulRoutes({ pool, auth, uploadDir });
    let response, status = 0;

    const statusRoute = handler(router, "get", "/printful/status");
    await statusRoute({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.connected, false);
    assert.equal(response.storeId, "19178167");

    const importRoute = handler(router, "post", "/printful/import/:id");
    await importRoute({ params: { id: "abc" } }, { status(code) { status = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(status, 400);

    const refreshRoute = handler(router, "post", "/printful/refresh/:id");
    status = 0;
    await refreshRoute({ params: { id: "abc" } }, { status(code) { status = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(status, 400);

    const mockupRoute = handler(router, "post", "/printful/mockups/:id");
    status = 0;
    await mockupRoute({ params: { id: "abc" } }, { status(code) { status = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(status, 400);

    const catalog = handler(router, "get", "/printful/catalog");
    status = 0;
    await catalog({ query: { q: "a" } }, { status(code) { status = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(status, 400);

    const catalogItem = handler(router, "get", "/printful/catalog/:id");
    status = 0;
    await catalogItem({ params: { id: "x" } }, { status(code) { status = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(status, 400);

    status = 0;
    await importRoute({ params: { id: "12345" } }, { status(code) { status = code; return this; }, json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(status, 503);
    assert.match(response.error, /PRINTFUL_API_TOKEN/);

    console.log("PostgreSQL Printful route tests: 15 assertions passed, 0 failed");
  } finally {
    if (previousToken === undefined) delete process.env.PRINTFUL_API_TOKEN;
    else process.env.PRINTFUL_API_TOKEN = previousToken;
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
