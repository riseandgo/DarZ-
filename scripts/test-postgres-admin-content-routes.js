"use strict";

const assert = require("node:assert/strict");
const { createPostgresAdminContentRoutes } = require("../src/postgres-admin-content-routes");

const productRow = {
  id: 5, slug: "new-darz-product", name: "New DarZ Product", category: "DarZ Wear",
  model: "", summary: "", description: "", status: "draft", price_mode: "coming_soon",
  price_aud: null, colour: "#aeb6c0", images_json: "[]", materials_json: "[]",
  specs_json: "[]", components_json: "[]", created_at: "2026-12-01",
  updated_at: "2026-12-01", published_at: null
};

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT * FROM products WHERE id")) return { rows: [{ ...productRow, id: Number(values[0]) }] };
      if (sql.startsWith("SELECT * FROM products ORDER BY")) return { rows: [productRow] };
      if (sql.startsWith("SELECT variants_json FROM printful_product_links")) return { rows: [{ variants_json: '[{"id":101},{"id":102}]' }] };
      if (sql.startsWith("SELECT 1 FROM products WHERE slug")) return { rows: [] };
      if (sql.startsWith("SELECT filename FROM media")) return { rows: [] };
      if (sql.startsWith("INSERT INTO products")) return { rows: [{ id: 5 }] };
      if (sql.startsWith("SELECT * FROM pages WHERE id")) return { rows: [{ id: 7, slug: "darz-news", title: "DarZ News", layout: "standard", blocks_json: "[]", status: "draft", nav_location: "none", nav_label: "", nav_order: 100, created_at: "2026-12-01", updated_at: "2026-12-01", published_at: null, is_archived: 0 }] };
      if (sql.startsWith("SELECT 1 FROM pages WHERE slug")) return { rows: [] };
      if (sql.startsWith("INSERT INTO pages")) return { rows: [{ id: 7 }] };
      if (sql.startsWith("SELECT slug FROM archived_builtin_pages")) return { rows: [] };
      if (sql.startsWith("SELECT * FROM pages ORDER BY")) return { rows: [] };
      return { rows: [], rowCount: 1 };
    }
  };
}

function handler(router, method, path) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer, `Missing route ${method.toUpperCase()} ${path}`);
  return layer.route.stack.at(-1).handle;
}

(async () => {
  const pool = fakePool();
  const auth = { requireOwner(req, res, next) { next(); } };
  const router = createPostgresAdminContentRoutes({ pool, auth });

  let response;
  const listProducts = handler(router, "get", "/products");
  await listProducts({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(response.products.length, 1);
  assert.equal(response.products[0].printfulVariantCount, 2);

  const createProduct = handler(router, "post", "/products");
  await createProduct(
    { body: { name: "New DarZ Product", slug: "new-darz-product", category: "DarZ Wear", priceMode: "coming_soon" } },
    { status(code) { this.code = code; return this; }, json(body) { response = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.equal(response.product.slug, "new-darz-product");
  assert.match(pool.calls.find(call => call.sql.startsWith("INSERT INTO products")).sql, /RETURNING id/);

  const createPage = handler(router, "post", "/pages");
  await createPage(
    { body: { title: "DarZ News", slug: "darz-news", layout: "standard", navLocation: "none", blocks: [] } },
    { status(code) { this.code = code; return this; }, json(body) { response = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.equal(response.page.slug, "darz-news");
  assert.match(pool.calls.find(call => call.sql.startsWith("INSERT INTO pages")).sql, /RETURNING id/);

  const archivePage = handler(router, "delete", "/pages/:id");
  await archivePage(
    { params: { id: "7" } },
    { json(body) { response = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.match(response.message, /archived/);
  assert.match(pool.calls.at(-1).sql, /is_archived=1/);

  console.log("PostgreSQL admin content-route tests: 12 assertions passed, 0 failed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
