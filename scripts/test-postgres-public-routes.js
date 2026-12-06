"use strict";

const assert = require("node:assert/strict");
const { createPostgresPublicRoutes, mapPublicProduct, darzWearRetailPrice } = require("../src/postgres-public-routes");

const productRow = {
  id: "2", slug: "darz-outback-tee", name: "DarZ Outback Tee", category: "DarZ Wear",
  model: "Gildan 64000", summary: "Made for the road ahead.", description: "A test shirt.",
  status: "published", price_mode: "coming_soon", price_aud: null, colour: "#000000",
  images_json: "[]", materials_json: "[]", specs_json: "[]", components_json: "[]",
  created_at: "2026-12-01", updated_at: "2026-12-01", published_at: "2026-12-01",
  printful_variants_json: JSON.stringify([
    { id: 5001, variant_id: 474, size: "S", color: "Black", retail_price: "39.89", currency: "AUD", synced: true },
    { id: 5002, variant_id: 475, size: "2XL", color: "Black", retail_price: "42.89", currency: "AUD", synced: true }
  ])
};

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("FROM products p LEFT JOIN printful_product_links")) return { rows: [productRow] };
      if (sql.includes("FROM pages WHERE slug")) return { rows: [] };
      if (sql.includes("SELECT key, value FROM settings")) return { rows: [{ key: "announcement", value: "Hello DarZ" }] };
      if (sql.includes("FROM pages WHERE status")) return { rows: [] };
      if (sql.includes("FROM archived_builtin_pages")) return { rows: [] };
      return { rows: [] };
    }
  };
}

function routeHandler(router, method, path) {
  const layer = router.stack.find(item => item.route?.path === path && item.route.methods[method]);
  assert.ok(layer, `Missing route ${method.toUpperCase()} ${path}`);
  return layer.route.stack.at(-1).handle;
}

(async () => {
  assert.equal(darzWearRetailPrice("2XL", null), 42.89);
  assert.equal(darzWearRetailPrice("3XL", null), 45.89);
  assert.equal(darzWearRetailPrice("M", null), 39.89);

  const mapped = mapPublicProduct(productRow);
  assert.equal(mapped.priceMode, "price");
  assert.equal(mapped.priceAud, 39.89);
  assert.equal(mapped.printfulVariants.length, 2);
  assert.equal(mapped.printfulVariants[1].syncVariantId, 5002);

  const pool = fakePool();
  const auth = {
    async currentUser() { return null; },
    requireAuth(req, res, next) { req.user = { id: 7, role: "customer" }; next(); }
  };
  const router = createPostgresPublicRoutes({ pool, auth });
  const getProducts = routeHandler(router, "get", "/products");
  let response;
  await getProducts({ query: {} }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(response.products.length, 1);
  assert.equal(response.products[0].priceAud, 39.89);
  assert.match(pool.calls[0].sql, /p\.status='published'/);

  await getProducts({ query: { category: "darz-wear" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(response.products.length, 1);
  await getProducts({ query: { category: "vehicles" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(response.products.length, 0);

  const productBySlug = routeHandler(router, "get", "/products/:slug");
  await productBySlug({ params: { slug: "darz-outback-tee" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(response.product.slug, "darz-outback-tee");
  assert.deepEqual(pool.calls.at(-1).values, ["darz-outback-tee"]);

  const site = routeHandler(router, "get", "/site");
  await site({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
  assert.equal(response.settings.slogan, "So smooth you can see the starz");
  assert.equal(response.settings.announcement, "Hello DarZ");
  assert.equal(response.categories[0].slug, "darz-wear");

  const enquiry = routeHandler(router, "post", "/enquiries");
  await enquiry(
    { body: { name: "Pat", email: "pat@example.com", topic: "Question", message: "Hello" } },
    { json(body) { response = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.equal(response.message, "Thanks — your enquiry has been received.");
  assert.match(pool.calls.at(-1).sql, /INSERT INTO enquiries/);
  assert.equal(pool.calls.at(-1).values[0], null);

  const saveConfiguration = routeHandler(router, "post", "/configurations");
  await saveConfiguration(
    { body: { configuration: { model: "DarZ" } }, user: { id: 7 } },
    { json(body) { response = body; return this; } },
    error => { if (error) throw error; }
  );
  assert.equal(response.message, "Configuration saved to your customer account.");
  assert.deepEqual(pool.calls.at(-1).values, [7, JSON.stringify({ model: "DarZ" })]);

  console.log("PostgreSQL public-route tests: 27 assertions passed, 0 failed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
