"use strict";

// PostgreSQL owner content-management routes (products and pages).
// This module is opt-in until the remaining admin features and checkout are migrated.
const express = require("express");
const C = require("./content");
const { asyncRoute } = require("./postgres-auth");

const BUILTIN_PAGES = [
  ["home", "Home"], ["vehicles", "Vehicles"], ["wear", "DarZ Wear"],
  ["scents", "DarZ Scents"], ["mini", "DarZ Mini"], ["gear", "DarZ Gear"],
  ["mech", "DarZ Mech"], ["carz", "DarZ CarZ"], ["studio", "Design Studio"],
  ["configure", "Configure"], ["about", "About"], ["contact", "Contact"],
  ["support", "Support"], ["products", "Products"]
];

function createPostgresAdminContentRoutes({ pool, auth, protect = true }) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (!auth || typeof auth.requireOwner !== "function") throw new TypeError("PostgreSQL owner middleware is required.");

  const router = express.Router();
  if (protect) router.use(auth.requireOwner);

  const now = () => new Date().toISOString().replace("T", " ").slice(0, 19);
  const bad = (res, message, status = 400) => res.status(status).json({ error: message });
  const idOf = req => {
    const id = Number(req.params.id);
    return Number.isSafeInteger(id) && id > 0 ? id : -1;
  };
  const getProduct = async id => {
    const result = await pool.query("SELECT * FROM products WHERE id = $1", [id]);
    return C.productFromRow(result.rows[0]);
  };
  const getPage = async id => {
    const result = await pool.query("SELECT * FROM pages WHERE id = $1", [id]);
    return C.pageFromRow(result.rows[0]);
  };
  const uniqueSlug = async (table, base, excludeId = 0) => {
    if (!["products", "pages"].includes(table)) throw new Error("Invalid slug table.");
    const root = base || "item";
    let slug = root, suffix = 2;
    while (true) {
      const result = await pool.query(`SELECT id FROM ${table} WHERE slug = $1 AND id <> $2 LIMIT 1`, [slug, excludeId]);
      if (!result.rows.length && !(table === "pages" && C.RESERVED_SLUGS.has(slug))) return slug;
      slug = `${root.slice(0, 55)}-${suffix++}`;
    }
  };
  const missingImages = async images => {
    if (!images.length) return [];
    const filenames = images.map(url => url.replace("/uploads/", ""));
    const result = await pool.query("SELECT filename FROM media WHERE filename = ANY($1::text[])", [filenames]);
    const known = new Set(result.rows.map(row => row.filename));
    return filenames.filter(filename => !known.has(filename));
  };
  const withPrintfulCount = async product => {
    const result = await pool.query("SELECT variants_json FROM printful_product_links WHERE local_product_id = $1", [product.id]);
    let variants = [];
    try { variants = JSON.parse(result.rows[0]?.variants_json || "[]"); } catch {}
    return { ...product, printfulVariantCount: variants.filter(variant => variant && variant.id != null).length };
  };

  // ---------- Products / designs ----------
  router.get("/products", asyncRoute(async (req, res) => {
    const result = await pool.query("SELECT * FROM products ORDER BY updated_at DESC, id DESC");
    const products = await Promise.all(result.rows.map(row => withPrintfulCount(C.productFromRow(row))));
    res.json({ products });
  }));

  router.get("/products/:id", asyncRoute(async (req, res) => {
    const product = await getProduct(idOf(req));
    product ? res.json({ product: await withPrintfulCount(product) }) : bad(res, "Design not found.", 404);
  }));

  router.get("/products/:id/printful-preview", asyncRoute(async (req, res) => {
    const id = idOf(req);
    const productResult = await pool.query("SELECT id,name,status FROM products WHERE id = $1", [id]);
    const product = productResult.rows[0];
    if (!product) return bad(res, "Design not found.", 404);
    const linkResult = await pool.query("SELECT printful_product_id,variants_json FROM printful_product_links WHERE local_product_id = $1", [id]);
    const link = linkResult.rows[0];
    if (!link) return bad(res, "This product is not linked to Printful.", 404);
    let raw = [];
    try { raw = JSON.parse(link.variants_json || "[]"); } catch { return bad(res, "Saved Printful variants could not be read.", 500); }
    const variants = raw.filter(v => v && v.id != null).map(v => ({
      syncVariantId: Number(v.id), size: String(v.size || "").slice(0, 40),
      colour: String(v.color || v.color_name || "").slice(0, 60),
      name: String(v.name || "").slice(0, 120), synced: v.synced !== false
    })).filter(v => Number.isSafeInteger(v.syncVariantId) && v.syncVariantId > 0);
    res.json({ product: { id: product.id, name: product.name, status: product.status }, printfulProductId: link.printful_product_id, variants });
  }));

  router.post("/products", asyncRoute(async (req, res) => {
    const { value, error } = C.cleanProduct(req.body);
    if (error) return bad(res, error);
    if ((await missingImages(value.images)).length) return bad(res, "One of the images is not in the Media Library.");
    if (value.slug) {
      const existing = await pool.query("SELECT 1 FROM products WHERE slug = $1 LIMIT 1", [value.slug]);
      if (existing.rows.length) return bad(res, "That web address is already used by another product.", 409);
    }
    const slug = value.slug || await uniqueSlug("products", C.slugify(value.name));
    const result = await pool.query(`INSERT INTO products
      (slug,name,category,model,summary,description,status,price_mode,price_aud,colour,images_json,materials_json,specs_json,components_json)
      VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [slug, value.name, value.category, value.model, value.summary, value.description, value.priceMode, value.priceAud,
      value.colour, JSON.stringify(value.images), JSON.stringify(value.materials), JSON.stringify(value.specs), JSON.stringify(value.components)]);
    res.status(201).json({ product: await getProduct(result.rows[0].id), message: "Draft saved." });
  }));

  router.put("/products/:id", asyncRoute(async (req, res) => {
    const id = idOf(req), current = await getProduct(id);
    if (!current) return bad(res, "Design not found.", 404);
    const { value, error } = C.cleanProduct(req.body);
    if (error) return bad(res, error);
    if ((await missingImages(value.images)).length) return bad(res, "One of the images is not in the Media Library.");
    const slug = value.slug || current.slug;
    const duplicate = await pool.query("SELECT 1 FROM products WHERE slug = $1 AND id <> $2 LIMIT 1", [slug, id]);
    if (duplicate.rows.length) return bad(res, "That web address is already used by another product.", 409);
    if (current.status === "published") {
      const problems = C.productPublishProblems({ name: value.name, category: value.category, price_mode: value.priceMode, price_aud: value.priceAud });
      if (problems.length) return bad(res, `A published product needs ${problems.join(" and ")}. Unpublish it first if it is not ready.`);
    }
    await pool.query(`UPDATE products SET slug=$1,name=$2,category=$3,model=$4,summary=$5,description=$6,
      price_mode=$7,price_aud=$8,colour=$9,images_json=$10,materials_json=$11,specs_json=$12,components_json=$13,updated_at=$14
      WHERE id=$15`,
    [slug, value.name, value.category, value.model, value.summary, value.description, value.priceMode, value.priceAud,
      value.colour, JSON.stringify(value.images), JSON.stringify(value.materials), JSON.stringify(value.specs),
      JSON.stringify(value.components), now(), id]);
    res.json({ product: await getProduct(id), message: current.status === "published" ? "Saved. The public website has been updated." : "Draft saved." });
  }));

  router.patch("/products/:id/price", asyncRoute(async (req, res) => {
    const id = idOf(req), current = await getProduct(id);
    if (!current) return bad(res, "Design not found.", 404);
    const { value, error } = C.cleanProduct({ ...current, priceMode: req.body.priceMode, priceAud: req.body.priceAud });
    if (error) return bad(res, error);
    if (current.status === "published" && C.productPublishProblems({ name: value.name, category: value.category, price_mode: value.priceMode, price_aud: value.priceAud }).length) {
      return bad(res, "Enter a price, or choose Coming soon / Price on application.");
    }
    await pool.query("UPDATE products SET price_mode=$1,price_aud=$2,updated_at=$3 WHERE id=$4", [value.priceMode, value.priceAud, now(), id]);
    res.json({ product: await getProduct(id), message: "Price updated." });
  }));

  router.post("/products/:id/publish", asyncRoute(async (req, res) => {
    const id = idOf(req);
    const result = await pool.query("SELECT * FROM products WHERE id = $1", [id]);
    const row = result.rows[0];
    if (!row) return bad(res, "Design not found.", 404);
    const problems = C.productPublishProblems(row);
    if (problems.length) return bad(res, `Before publishing, add ${problems.join(" and ")}.`);
    const stamp = now();
    await pool.query("UPDATE products SET status='published',published_at=COALESCE(published_at,$1),updated_at=$2 WHERE id=$3", [stamp, stamp, id]);
    res.json({ product: await getProduct(id), message: "Published. It is now live on the website." });
  }));

  router.post("/products/:id/unpublish", asyncRoute(async (req, res) => {
    const id = idOf(req);
    if (!(await getProduct(id))) return bad(res, "Design not found.", 404);
    await pool.query("UPDATE products SET status='draft',updated_at=$1 WHERE id=$2", [now(), id]);
    res.json({ product: await getProduct(id), message: "Unpublished. It is now private." });
  }));

  router.post("/products/:id/duplicate", asyncRoute(async (req, res) => {
    const product = await getProduct(idOf(req));
    if (!product) return bad(res, "Design not found.", 404);
    const name = `${product.name} (copy)`.slice(0, 120);
    const slug = await uniqueSlug("products", C.slugify(name));
    const result = await pool.query(`INSERT INTO products
      (slug,name,category,model,summary,description,status,price_mode,price_aud,colour,images_json,materials_json,specs_json,components_json)
      VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [slug, name, product.category, product.model, product.summary, product.description, product.priceMode, product.priceAud,
      product.colour, JSON.stringify(product.images), JSON.stringify(product.materials), JSON.stringify(product.specs), JSON.stringify(product.components)]);
    res.status(201).json({ product: await getProduct(result.rows[0].id), message: "Duplicated as a private draft." });
  }));

  router.delete("/products/:id", asyncRoute(async (req, res) => {
    const result = await pool.query("DELETE FROM products WHERE id=$1", [idOf(req)]);
    result.rowCount ? res.json({ message: "Design deleted." }) : bad(res, "Design not found.", 404);
  }));

  // ---------- Pages ----------
  router.get("/pages", asyncRoute(async (req, res) => {
    const [archivedResult, customResult] = await Promise.all([
      pool.query("SELECT slug FROM archived_builtin_pages"),
      pool.query("SELECT * FROM pages ORDER BY updated_at DESC,id DESC")
    ]);
    const archived = new Set(archivedResult.rows.map(row => row.slug));
    const custom = customResult.rows.map(row => ({ ...C.pageFromRow(row), type: "custom" }));
    const builtins = BUILTIN_PAGES.map(([slug, title]) => ({
      id: `builtin:${slug}`, slug: slug === "home" ? "" : slug, builtinSlug: slug,
      title, type: "builtin", status: "published", navLocation: "none",
      navLabel: "", navOrder: 0, isArchived: archived.has(slug)
    }));
    res.json({ pages: [...custom, ...builtins] });
  }));

  router.post("/builtin-pages/:slug/archive", asyncRoute(async (req, res) => {
    const slug = req.params.slug;
    if (!BUILTIN_PAGES.some(page => page[0] === slug)) return bad(res, "Built-in page not found.", 404);
    await pool.query("INSERT INTO archived_builtin_pages (slug) VALUES ($1) ON CONFLICT (slug) DO NOTHING", [slug]);
    res.json({ message: "Built-in page archived. You can restore it at any time." });
  }));

  router.post("/builtin-pages/:slug/restore", asyncRoute(async (req, res) => {
    const slug = req.params.slug;
    if (!BUILTIN_PAGES.some(page => page[0] === slug)) return bad(res, "Built-in page not found.", 404);
    await pool.query("DELETE FROM archived_builtin_pages WHERE slug=$1", [slug]);
    res.json({ message: "Built-in page restored." });
  }));

  router.get("/pages/:id", asyncRoute(async (req, res) => {
    const page = await getPage(idOf(req));
    page ? res.json({ page }) : bad(res, "Page not found.", 404);
  }));

  router.post("/pages", asyncRoute(async (req, res) => {
    const body = { ...req.body };
    if (!String(body.slug || "").trim()) body.slug = await uniqueSlug("pages", C.slugify(body.title));
    const { value, error } = C.cleanPage(body);
    if (error) return bad(res, error);
    const duplicate = await pool.query("SELECT 1 FROM pages WHERE slug=$1 LIMIT 1", [value.slug]);
    if (duplicate.rows.length) return bad(res, "Another page already uses that address.", 409);
    const result = await pool.query(`INSERT INTO pages (slug,title,layout,blocks_json,status,nav_location,nav_label,nav_order)
      VALUES ($1,$2,$3,$4,'draft',$5,$6,$7) RETURNING id`,
    [value.slug, value.title, value.layout, JSON.stringify(value.blocks), value.navLocation, value.navLabel, value.navOrder]);
    res.status(201).json({ page: await getPage(result.rows[0].id), message: "Draft saved." });
  }));

  router.put("/pages/:id", asyncRoute(async (req, res) => {
    const id = idOf(req), current = await getPage(id);
    if (!current) return bad(res, "Page not found.", 404);
    const { value, error } = C.cleanPage({ ...req.body, slug: req.body.slug || current.slug });
    if (error) return bad(res, error);
    const duplicate = await pool.query("SELECT 1 FROM pages WHERE slug=$1 AND id<>$2 LIMIT 1", [value.slug, id]);
    if (duplicate.rows.length) return bad(res, "Another page already uses that address.", 409);
    await pool.query(`UPDATE pages SET slug=$1,title=$2,layout=$3,blocks_json=$4,nav_location=$5,nav_label=$6,nav_order=$7,updated_at=$8
      WHERE id=$9`,
    [value.slug, value.title, value.layout, JSON.stringify(value.blocks), value.navLocation, value.navLabel, value.navOrder, now(), id]);
    res.json({ page: await getPage(id), message: current.status === "published" ? "Saved. The public website has been updated." : "Draft saved." });
  }));

  router.post("/pages/:id/publish", asyncRoute(async (req, res) => {
    const id = idOf(req);
    if (!(await getPage(id))) return bad(res, "Page not found.", 404);
    const stamp = now();
    await pool.query("UPDATE pages SET status='published',published_at=COALESCE(published_at,$1),updated_at=$2 WHERE id=$3", [stamp, stamp, id]);
    res.json({ page: await getPage(id), message: "Published. The page is now live." });
  }));

  router.post("/pages/:id/unpublish", asyncRoute(async (req, res) => {
    const id = idOf(req);
    if (!(await getPage(id))) return bad(res, "Page not found.", 404);
    await pool.query("UPDATE pages SET status='draft',updated_at=$1 WHERE id=$2", [now(), id]);
    res.json({ page: await getPage(id), message: "Unpublished. The page is now private." });
  }));

  router.post("/pages/:id/duplicate", asyncRoute(async (req, res) => {
    const page = await getPage(idOf(req));
    if (!page) return bad(res, "Page not found.", 404);
    const title = `${page.title} (copy)`.slice(0, 120);
    const slug = await uniqueSlug("pages", C.slugify(title));
    const result = await pool.query(`INSERT INTO pages (slug,title,layout,blocks_json,status,nav_location,nav_label,nav_order)
      VALUES ($1,$2,$3,$4,'draft','none',$5,$6) RETURNING id`,
    [slug, title, page.layout, JSON.stringify(page.blocks), page.navLabel, page.navOrder]);
    res.status(201).json({ page: await getPage(result.rows[0].id), message: "Duplicated as a private draft." });
  }));

  router.post("/pages/:id/archive", asyncRoute(async (req, res) => {
    const id = idOf(req);
    if (!(await getPage(id))) return bad(res, "Page not found.", 404);
    await pool.query("UPDATE pages SET is_archived=1,updated_at=$1 WHERE id=$2", [now(), id]);
    res.json({ message: "Page archived. Its content is safe and can be restored." });
  }));

  router.post("/pages/:id/restore", asyncRoute(async (req, res) => {
    const id = idOf(req);
    if (!(await getPage(id))) return bad(res, "Page not found.", 404);
    await pool.query("UPDATE pages SET is_archived=0,updated_at=$1 WHERE id=$2", [now(), id]);
    res.json({ message: "Page restored." });
  }));

  router.delete("/pages/:id", asyncRoute(async (req, res) => {
    const id = idOf(req);
    if (!(await getPage(id))) return bad(res, "Page not found.", 404);
    await pool.query("UPDATE pages SET is_archived=1,updated_at=$1 WHERE id=$2", [now(), id]);
    res.json({ message: "Page archived. Its content has not been deleted." });
  }));

  return router;
}

module.exports = { createPostgresAdminContentRoutes, BUILTIN_PAGES };
