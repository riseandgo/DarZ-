"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createPostgresAdminOpsRoutes, detectImage, cleanVisualContent } = require("../src/postgres-admin-ops-routes");

function fakePool() {
  const calls = [];
  const clientCalls = [];
  const pool = {
    calls, clientCalls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT key,value FROM settings")) return { rows: [{ key: "slogan", value: "So smooth you can see the starz" }] };
      if (sql.startsWith("SELECT u.id,u.name")) return { rows: [{ id: 2, name: "Customer", email: "customer@example.com", role: "customer", enquiries: 1, configurations: 2 }] };
      if (sql.startsWith("UPDATE enquiries")) return { rowCount: 1, rows: [] };
      if (sql.startsWith("SELECT * FROM media")) return { rows: [] };
      if (sql.startsWith("SELECT COALESCE(SUM(size),0)::bigint AS used")) return { rows: [{ used: "0" }] };
      if (sql.startsWith("INSERT INTO media")) return { rows: [{ id: 42 }], rowCount: 1 };
      if (sql.startsWith("SELECT * FROM enquiries")) return { rows: [] };
      if (sql.startsWith("SELECT id,content_json")) return { rows: [] };
      if (sql.includes("COUNT(*)::int")) return { rows: [{ c: 1 }] };
      return { rows: [], rowCount: 1 };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          clientCalls.push({ sql, values });
          if (sql.startsWith("SELECT draft_json FROM visual_edits")) return { rows: [] };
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
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
  assert.equal(detectImage(png).mime, "image/png");
  assert.equal(detectImage(Buffer.from("<svg></svg>")), null);
  const cleaned = cleanVisualContent({ html: '<p>Hello</p><script>alert(1)</script>' });
  assert.match(cleaned.html, /Hello/);
  assert.doesNotMatch(cleaned.html, /script|alert/);
  assert.equal(cleanVisualContent({ html: "<script>alert(1)</script>" }), null);

  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "darz-pg-ops-"));
  try {
    const pool = fakePool();
    const auth = { requireOwner(req, res, next) { next(); } };
    const router = createPostgresAdminOpsRoutes({ pool, auth, uploadDir });
    let response;

    const upload = handler(router, "post", "/media");
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
    let uploadStatus = 0;
    await upload(
      { body: pngBytes, get() { return "darz-test.png"; } },
      { status(code) { uploadStatus = code; return this; }, json(body) { response = body; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(uploadStatus, 201);
    assert.match(response.media.url, /^\/uploads\/[a-f0-9]{32}\.png$/);
    assert.deepEqual(pool.calls.find(call => call.sql.startsWith("INSERT INTO media")).values[4], pngBytes);

    const settings = handler(router, "get", "/settings");
    await settings({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.settings.slogan, "So smooth you can see the starz");

    const users = handler(router, "get", "/users");
    await users({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.users[0].role, "customer");
    assert.equal(JSON.stringify(response).includes("password_hash"), false);

    const updateEnquiry = handler(router, "patch", "/enquiries/:id");
    await updateEnquiry(
      { params: { id: "3" }, body: { status: "handled" } },
      { json(body) { response = body; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(response.message, "Marked as handled.");
    assert.deepEqual(pool.calls.at(-1).values, ["handled", 3]);

    const saveVisual = handler(router, "put", "/visual-edits");
    await saveVisual(
      { body: { pageKey: "home", elementKey: "hero-title", content: { html: "<p>Updated title</p>" } } },
      { json(body) { response = body; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(response.content.html, "<p>Updated title</p>");
    assert.equal(pool.clientCalls.at(-1).sql, "COMMIT");

    const updateSettings = handler(router, "put", "/settings");
    await updateSettings(
      { body: { slogan: "DarZ test slogan" } },
      { json(body) { response = body; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(response.message, "Settings saved.");
    assert.ok(pool.clientCalls.some(call => call.sql.startsWith("INSERT INTO settings")));

    console.log("PostgreSQL admin operations-route tests: 23 assertions passed, 0 failed");
  } finally {
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
