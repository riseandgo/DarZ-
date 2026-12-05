// Public (no sign-in) API. Only PUBLISHED products and pages are ever returned.
const express = require("express");
const { db, getSettings } = require("./db");
const { cleanText, validEmail, currentUser, requireAuth } = require("./auth");
const rateLimit = require("express-rate-limit");
const C = require("./content");

const router = express.Router();

 // DarZ Wear retail prices are fixed by size and already include customer delivery.
function darzWearRetailPrice(size, fallback) {
  const raw = String(size || "").trim().toUpperCase();
  const match = raw.match(/^(3XL|XXXL|2XL|XXL|XL|LARGE|L|MEDIUM|M|SMALL|S)(?:\b|$)/);
  const token = match?.[1] || raw.replace(/[^A-Z0-9]/g, "");
  const prices = {
    S: 39.89, SMALL: 39.89, M: 39.89, MEDIUM: 39.89,
    L: 39.89, LARGE: 39.89, XL: 39.89,
    "2XL": 42.89, XXL: 42.89, "3XL": 45.89, XXXL: 45.89
  };
  if (Object.prototype.hasOwnProperty.call(prices, token)) return prices[token];
  return fallback;
}
const publicProduct = row => {
  const product = C.productFromRow(row);
  const link = db.prepare("SELECT variants_json FROM printful_product_links WHERE local_product_id=?").get(row.id);
  if (!link) return product;
  let raw = [];
  try { raw = JSON.parse(link.variants_json || "[]"); } catch { raw = []; }
  // Expose only the option data needed by the public selector and its displayed prices.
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
};
const pubProducts = () => db.prepare("SELECT * FROM products WHERE status='published' ORDER BY published_at DESC, id DESC").all().map(publicProduct);
const catSlug = c => C.slugify(c);

router.get("/site", (req, res) => {
  const pages = db.prepare("SELECT slug,title,nav_location,nav_label FROM pages WHERE status='published' AND is_archived=0 ORDER BY nav_order, title").all();
  const archivedBuiltins = db.prepare("SELECT slug FROM archived_builtin_pages").all().map(r => r.slug);
  const link = p => ({ label: p.nav_label || p.title, href: `/${p.slug}` });
  const cats = new Map();
  for (const p of pubProducts()) { const s = catSlug(p.category); cats.set(s, { name: p.category, slug: s, count: (cats.get(s)?.count || 0) + 1 }); }
  const s = getSettings();
  res.json({
    settings: { slogan: s.slogan, heroText: s.hero_text, footerBlurb: s.footer_blurb, contactEmail: s.contact_email, contactPhone: s.contact_phone, announcement: s.announcement },
    nav: { main: pages.filter(p => ["main", "both"].includes(p.nav_location)).map(link), footer: pages.filter(p => ["footer", "both"].includes(p.nav_location)).map(link) },
    archivedBuiltins,
    categories: [...cats.values()].sort((a, b) => a.name.localeCompare(b.name))
  });
});

router.get("/visual-edits/:pageKey", (req, res) => {
  const pageKey = String(req.params.pageKey || "");
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(pageKey)) {
    return res.status(400).json({ error: "Invalid page key." });
  }

  const rows = db.prepare(
    "SELECT element_key, published_json FROM visual_edits WHERE page_key = ? AND published_json IS NOT NULL"
  ).all(pageKey);

  const edits = {};
  for (const row of rows) {
    try {
      edits[row.element_key] = JSON.parse(row.published_json);
    } catch {
      // Ignore invalid saved data.
    }
  }

  res.json({ edits });
});

router.get("/products", (req, res) => {
  let list = pubProducts();
  if (req.query.category) list = list.filter(p => catSlug(p.category) === String(req.query.category));
  res.json({ products: list });
});
router.get("/products/:slug", (req, res) => {
  const row = db.prepare("SELECT * FROM products WHERE slug = ? AND status='published'").get(req.params.slug);
  row ? res.json({ product: publicProduct(row) }) : res.status(404).json({ error: "Product not found." });
});
router.get("/pages/:slug", (req, res) => {
  const row = db.prepare("SELECT * FROM pages WHERE slug = ? AND status='published' AND is_archived=0").get(req.params.slug);
  row ? res.json({ page: C.pageFromRow(row), products: pubProducts() }) : res.status(404).json({ error: "Page not found." });
});

const enquiryLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many enquiries from this connection. Please try again later." } });
router.post("/enquiries", enquiryLimiter, (req, res) => {
  const name = cleanText(req.body.name, 100), email = cleanText(req.body.email, 254).toLowerCase();
  const topic = cleanText(req.body.topic, 100), message = cleanText(req.body.message, 5000);
  if (!name || !validEmail(email) || !message) return res.status(400).json({ error: "Please provide your name, a valid email and a message." });
  db.prepare("INSERT INTO enquiries (user_id,name,email,topic,message) VALUES (?,?,?,?,?)").run(currentUser(req)?.id || null, name, email, topic || "General enquiry", message);
  res.json({ message: "Thanks — your enquiry has been received." });
});

router.post("/configurations", requireAuth, (req, res) => {
  const config = req.body.configuration;
  if (!config || typeof config !== "object" || JSON.stringify(config).length > 12000) return res.status(400).json({ error: "Invalid configuration." });
  db.prepare("INSERT INTO configurations (user_id,config_json) VALUES (?,?)").run(req.user.id, JSON.stringify(config));
  res.json({ message: "Configuration saved to your customer account." });
});

module.exports = router;
