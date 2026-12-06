"use strict";

// PostgreSQL version of the public API. Kept separate until the admin and
// checkout modules have also moved, so the running app never mixes user stores.
const express = require("express");
const rateLimit = require("express-rate-limit");
const C = require("./content");
const { asyncRoute, cleanText, validEmail } = require("./postgres-auth");

const SETTING_DEFAULTS = Object.freeze({
  slogan: "So smooth you can see the starz",
  hero_text: "We’re developing a vision for rugged, reliable and customisable 4x4 vehicles — shaped around the demands of Australian work, travel and adventure.",
  footer_blurb: "An Australian automotive venture exploring rugged, reliable and configurable 4x4 vehicles.",
  contact_email: "",
  contact_phone: "",
  announcement: ""
});

function darzWearRetailPrice(size, fallback) {
  const raw = String(size || "").trim().toUpperCase();
  const match = raw.match(/^(3XL|XXXL|2XL|XXL|XL|LARGE|L|MEDIUM|M|SMALL|S)(?:\b|$)/);
  const token = match?.[1] || raw.replace(/[^A-Z0-9]/g, "");
  const prices = {
    S: 39.89, SMALL: 39.89, M: 39.89, MEDIUM: 39.89,
    L: 39.89, LARGE: 39.89, XL: 39.89,
    "2XL": 42.89, XXL: 42.89, "3XL": 45.89, XXXL: 45.89
  };
  return Object.prototype.hasOwnProperty.call(prices, token) ? prices[token] : fallback;
}

function mapPublicProduct(row) {
  const product = C.productFromRow(row);
  if (!row.printful_variants_json) return product;
  let raw = [];
  try { raw = JSON.parse(row.printful_variants_json || "[]"); } catch { raw = []; }
  product.printfulVariants = raw.filter(v => v && v.id != null).map(v => ({
    syncVariantId: Number(v.id),
    catalogVariantId: Number(v.variant_id || 0) || null,
    size: String(v.size || "").slice(0, 40),
    colour: String(v.color || v.color_name || "").slice(0, 60),
    name: String(v.name || "").slice(0, 120),
    image: /^https:\/\/files\.cdn\.printful\.com\//i.test(String(v.product?.image || "")) ? String(v.product.image).slice(0, 1000) : "",
    retailPrice: darzWearRetailPrice(v.size, v.retail_price == null ? null : Number(v.retail_price)),
    currency: String(v.currency || "AUD").toUpperCase(),
    synced: v.synced !== false
  })).filter(v => Number.isSafeInteger(v.syncVariantId) && v.syncVariantId > 0);
  const pricedVariants = product.printfulVariants.filter(v =>
    v.synced && v.catalogVariantId && v.currency === "AUD" &&
    Number.isFinite(v.retailPrice) && v.retailPrice >= 0
  );
  if (pricedVariants.length) {
    product.priceAud = Math.min(...pricedVariants.map(v => v.retailPrice));
    product.priceMode = "price";
  }
  return product;
}

function createPostgresPublicRoutes({ pool, auth }) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (!auth || typeof auth.currentUser !== "function" || typeof auth.requireAuth !== "function") {
    throw new TypeError("PostgreSQL authentication middleware is required.");
  }

  const router = express.Router();
  const productSelect = `SELECT p.*, l.variants_json AS printful_variants_json
    FROM products p LEFT JOIN printful_product_links l ON l.local_product_id = p.id`;
  const getPublishedProducts = async () => {
    const result = await pool.query(productSelect + " WHERE p.status='published' ORDER BY p.published_at DESC, p.id DESC");
    return result.rows.map(mapPublicProduct);
  };
  const getSettings = async () => {
    const result = await pool.query("SELECT key, value FROM settings");
    return { ...SETTING_DEFAULTS, ...Object.fromEntries(result.rows.map(row => [row.key, row.value])) };
  };

  router.get("/site", asyncRoute(async (req, res) => {
    const [pagesResult, archivedResult, products, settings] = await Promise.all([
      pool.query("SELECT slug,title,nav_location,nav_label FROM pages WHERE status='published' AND is_archived=0 ORDER BY nav_order, title"),
      pool.query("SELECT slug FROM archived_builtin_pages"),
      getPublishedProducts(),
      getSettings()
    ]);
    const pages = pagesResult.rows;
    const archivedBuiltins = archivedResult.rows.map(row => row.slug);
    const link = page => ({ label: page.nav_label || page.title, href: `/${page.slug}` });
    const categories = new Map();
    for (const product of products) {
      const slug = C.slugify(product.category);
      categories.set(slug, { name: product.category, slug, count: (categories.get(slug)?.count || 0) + 1 });
    }
    res.json({
      settings: {
        slogan: settings.slogan, heroText: settings.hero_text, footerBlurb: settings.footer_blurb,
        contactEmail: settings.contact_email, contactPhone: settings.contact_phone, announcement: settings.announcement
      },
      nav: {
        main: pages.filter(page => ["main", "both"].includes(page.nav_location)).map(link),
        footer: pages.filter(page => ["footer", "both"].includes(page.nav_location)).map(link)
      },
      archivedBuiltins,
      categories: [...categories.values()].sort((a, b) => a.name.localeCompare(b.name))
    });
  }));

  router.get("/visual-edits/:pageKey", asyncRoute(async (req, res) => {
    const pageKey = String(req.params.pageKey || "");
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(pageKey)) return res.status(400).json({ error: "Invalid page key." });
    const result = await pool.query(
      "SELECT element_key, published_json FROM visual_edits WHERE page_key = $1 AND published_json IS NOT NULL",
      [pageKey]
    );
    const edits = {};
    for (const row of result.rows) {
      try { edits[row.element_key] = JSON.parse(row.published_json); } catch { /* Ignore invalid saved data. */ }
    }
    res.json({ edits });
  }));

  router.get("/products", asyncRoute(async (req, res) => {
    let products = await getPublishedProducts();
    if (req.query.category) products = products.filter(product => C.slugify(product.category) === String(req.query.category));
    res.json({ products });
  }));

  router.get("/products/:slug", asyncRoute(async (req, res) => {
    const result = await pool.query(
      productSelect + " WHERE p.slug = $1 AND p.status='published' LIMIT 1",
      [req.params.slug]
    );
    result.rows[0]
      ? res.json({ product: mapPublicProduct(result.rows[0]) })
      : res.status(404).json({ error: "Product not found." });
  }));

  router.get("/pages/:slug", asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT * FROM pages WHERE slug = $1 AND status='published' AND is_archived=0 LIMIT 1",
      [req.params.slug]
    );
    if (!result.rows[0]) return res.status(404).json({ error: "Page not found." });
    res.json({ page: C.pageFromRow(result.rows[0]), products: await getPublishedProducts() });
  }));

  const enquiryLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false,
    message: { error: "Too many enquiries from this connection. Please try again later." }
  });
  router.post("/enquiries", enquiryLimiter, asyncRoute(async (req, res) => {
    const name = cleanText(req.body.name, 100);
    const email = cleanText(req.body.email, 254).toLowerCase();
    const topic = cleanText(req.body.topic, 100);
    const message = cleanText(req.body.message, 5000);
    if (!name || !validEmail(email) || !message) {
      return res.status(400).json({ error: "Please provide your name, a valid email and a message." });
    }
    const user = await auth.currentUser(req);
    await pool.query(
      "INSERT INTO enquiries (user_id,name,email,topic,message) VALUES ($1,$2,$3,$4,$5)",
      [user?.id || null, name, email, topic || "General enquiry", message]
    );
    res.json({ message: "Thanks — your enquiry has been received." });
  }));

  router.post("/configurations", auth.requireAuth, asyncRoute(async (req, res) => {
    const config = req.body.configuration;
    if (!config || typeof config !== "object" || JSON.stringify(config).length > 12000) {
      return res.status(400).json({ error: "Invalid configuration." });
    }
    await pool.query(
      "INSERT INTO configurations (user_id,config_json) VALUES ($1,$2)",
      [req.user.id, JSON.stringify(config)]
    );
    res.json({ message: "Configuration saved to your customer account." });
  }));

  return router;
}

module.exports = { createPostgresPublicRoutes, mapPublicProduct, darzWearRetailPrice };
