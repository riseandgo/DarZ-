// DarZ checkout: server-authoritative prices, Printful shipping selection,
// free customer shipping, Stripe Checkout sessions and Printful draft handoff.
const express = require("express");
const crypto = require("node:crypto");
const { db } = require("./db");
const { cleanText, validEmail, requireAuth, requireOwner } = require("./auth");
const rateLimit = require("express-rate-limit");

const router = express.Router();
const AU_STATES = new Set(["NSW","VIC","QLD","SA","WA","TAS","NT","ACT"]);
const quoteLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: "draft-8", legacyHeaders: false });
const checkoutLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false });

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
  throw new Error("This shirt size does not have a DarZ price yet. Please choose another size.");
}

db.exec(`
CREATE TABLE IF NOT EXISTS checkout_quotes (
  id TEXT PRIMARY KEY, email TEXT NOT NULL, customer_name TEXT NOT NULL,
  shipping_json TEXT NOT NULL, items_json TEXT NOT NULL, rates_json TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, status TEXT NOT NULL, customer_name TEXT NOT NULL,
  email TEXT NOT NULL, shipping_json TEXT NOT NULL, items_json TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL, shipping_method TEXT NOT NULL,
  stripe_session_id TEXT, printful_order_id TEXT, error TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  shipments_json TEXT NOT NULL DEFAULT '[]'
);
const orderColumns = db.prepare("PRAGMA table_info(orders)").all().map(column => column.name);
if (!orderColumns.includes("shipments_json")) db.exec("ALTER TABLE orders ADD COLUMN shipments_json TEXT NOT NULL DEFAULT '[]'");
`);
const quoteColumns = db.prepare("PRAGMA table_info(checkout_quotes)").all().map(column => column.name);
if (!quoteColumns.includes("test_only")) db.exec("ALTER TABLE checkout_quotes ADD COLUMN test_only INTEGER NOT NULL DEFAULT 0");

function printfulHeaders() {
  if (!process.env.PRINTFUL_API_TOKEN) throw new Error("Printful connection is not configured.");
  return {
    Authorization: "Bearer " + process.env.PRINTFUL_API_TOKEN,
    "X-PF-Store-Id": String(process.env.PRINTFUL_STORE_ID || "19178167"),
    "Content-Type": "application/json"
  };
}
function printfulError(data, fallback) {
  const detail = data?.result?.message || data?.error?.message ||
    (typeof data?.result === "string" ? data.result : "") ||
    (typeof data?.error === "string" ? data.error : "");
  return new Error(detail || fallback || "Printful request failed.");
}
async function printful(path, body) {
  const response = await fetch("https://api.printful.com" + path, {
    method: "POST", headers: printfulHeaders(), body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.code >= 400) throw printfulError(data, "Printful request failed (" + response.status + ").");
  return data.result;
}
async function findPrintfulOrder(externalId) {
  const response = await fetch("https://api.printful.com/orders/@" + encodeURIComponent(externalId), {
    method: "GET", headers: printfulHeaders()
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 404 || data.code === 404) return null;
  if (!response.ok || data.code >= 400) throw printfulError(data, "Could not check the existing Printful order.");
  return data.result || null;
}
async function sendOrderToPrintful(order) {
  // Printful allows at most 32 characters for an order External ID.
  // Reuse the same deterministic ID and check Printful before creating anything.
  const externalId = order.id.replace(/-/g, "");
  const existing = await findPrintfulOrder(externalId);
  if (existing?.id) return String(existing.id);

  const shipping = JSON.parse(order.shipping_json);
  const items = JSON.parse(order.items_json);
  const draft = await printful("/orders?update_existing=true", {
    external_id: externalId,
    shipping: order.shipping_method,
    recipient: {
      name: shipping.name, email: shipping.email, address1: shipping.address1,
      address2: shipping.address2, city: shipping.city, state_code: shipping.state_code,
      country_code: shipping.country_code, zip: shipping.zip
    },
    items: items.map(item => ({
      sync_variant_id: item.syncVariantId, quantity: item.quantity,
      retail_price: (item.unitCents / 100).toFixed(2), name: item.name
    }))
  });
  if (!draft?.id) throw new Error("Printful did not return an order ID.");
  return String(draft.id);
}
function cents(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new Error("A product has an invalid price.");
  return Math.round(n * 100);
}
async function addressFrom(body) {
  const name = cleanText(body.name, 100);
  const email = cleanText(body.email, 254).toLowerCase();
  const address1 = cleanText(body.address1, 200);
  const address2 = cleanText(body.address2, 200);
  const city = cleanText(body.city, 100);
  const state = cleanText(body.state, 3).toUpperCase();
  const zip = cleanText(body.postcode, 12);
  const postcodeState = {
    QLD: /^[4]\d{3}$/, NSW: /^(1\d{3}|2\d{3})$/, VIC: /^[3-8]\d{3}$/,
    SA: /^5\d{3}$/, WA: /^6\d{3}$/, TAS: /^7\d{3}$/, NT: /^0[89]\d{2}$/, ACT: /^02\d{2}$/
  };
  const street = /^(?:P\.?\s*O\.?\s*Box\s+\d+|(?:Unit|Apt|Apartment|Shop|Level)\s+[\w/-]+[, ]+)?\d+[A-Za-z]?\s+[A-Za-z][A-Za-z' -]*(?:\s+(?:Street|St|Road|Rd|Drive|Dr|Avenue|Ave|Crescent|Cres|Court|Ct|Close|Cl|Lane|Ln|Way|Parade|Pde|Place|Pl|Terrace|Tce|Circuit|Cct|Boulevard|Bvd|Highway|Hwy))\.?$/i;
  const hasReadableLocality = /[aeiou]/i.test(city) && /^[A-Za-z][A-Za-z .'-]{1,98}$/.test(city);
  if (!name || !validEmail(email) || !street.test(address1) || !hasReadableLocality ||
      !AU_STATES.has(state) || !/^\d{4}$/.test(zip) || !postcodeState[state].test(zip)) {
    throw new Error("Enter a valid Australian street address, suburb, matching state and postcode.");
  }

  // Verify the complete address against Geoscape's authoritative Australian address data.
  // Fail closed: never accept an address if verification is unavailable or not an exact match.
  const apiKey = String(process.env.GEOSCAPE_API_KEY || "").trim();
  if (!apiKey) throw new Error("Australian address verification is not configured yet. Please contact DarZ support.");
  let verificationResponse;
  try {
    verificationResponse = await fetch("https://api.geoscape.com.au/v1/verify/address/validate/AU", {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ query: [address1, address2, city, state, zip].filter(Boolean).join(", ") }),
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    throw new Error("We couldn't verify that address right now. Please try again in a moment.");
  }
  if (!verificationResponse.ok) {
    throw new Error("Address verification is temporarily unavailable. Please try again later.");
  }
  const verification = await verificationResponse.json().catch(() => null);
  if (verification?.nextAction !== "ACCEPT") {
    throw new Error(verification?.nextAction === "ACCEPT_WITH_CHANGES"
      ? "We found a similar address, but it doesn't exactly match what you entered. Please check the street, suburb, state and postcode."
      : "We couldn't find that exact Australian street address and suburb. Please check your details.");
  }

  return { name, email, address1, address2, city, state_code: state, country_code: "AU", zip };
}
function loadCart(input, allowDraft = false) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 10) throw new Error("Your bag is invalid. Please refresh it.");
  const items = [];
  for (const line of input) {
    const slug = cleanText(line.slug, 100);
    const qty = Number(line.quantity);
    const variantId = Number(line.syncVariantId);
    if (!slug || !Number.isSafeInteger(qty) || qty < 1 || qty > 10 || !Number.isSafeInteger(variantId) || variantId < 1) {
      throw new Error("A product option or quantity is invalid.");
    }
    const row = allowDraft
      ? db.prepare("SELECT * FROM products WHERE slug=? AND status IN ('draft','published')").get(slug)
      : db.prepare("SELECT * FROM products WHERE slug=? AND status='published'").get(slug);
    if (!row) throw new Error("A product in your bag is no longer available.");
    const link = db.prepare("SELECT variants_json FROM printful_product_links WHERE local_product_id=?").get(row.id);
    let variants = [];
    try { variants = JSON.parse(link?.variants_json || "[]"); } catch {}
    const variant = variants.find(v => Number(v.id) === variantId && v.synced !== false && Number(v.variant_id) > 0);
    if (!variant) throw new Error("A selected size or colour is no longer available. Please update your bag.");
    let unitPrice;
    if (variant.retail_price != null) {
      const currency = String(variant.currency || "AUD").toUpperCase();
      unitPrice = darzWearRetailPrice(variant.size);
      if (currency !== "AUD" || !Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new Error("The selected Printful option does not have a valid Australian retail price. Refresh the product from Printful.");
      }
    } else {
      if (row.price_mode !== "price" || row.price_aud == null) {
        throw new Error("The selected option has no saved Printful retail price. Refresh the product from Printful.");
      }
      unitPrice = Number(row.price_aud);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error("The product price is invalid.");
    }
    const unitCents = cents(unitPrice);
    items.push({
      slug, name: String(row.name).slice(0, 120), quantity: qty,
      unitCents, syncVariantId: variantId, catalogVariantId: Number(variant.variant_id),
      size: String(variant.size || "").slice(0, 40),
      colour: String(variant.color || variant.color_name || "").slice(0, 60)
    });
  }
  return items;
}

async function createQuote(req, res, allowDraft = false) {
  try {
    const shipping = await addressFrom(req.body || {});
    const items = loadCart(req.body?.items, allowDraft);
    const subtotal = items.reduce((sum, item) => sum + item.unitCents * item.quantity, 0);
    const result = await printful("/shipping/rates", {
      recipient: shipping,
      items: items.map(item => ({
        variant_id: item.catalogVariantId, quantity: item.quantity,
        value: (item.unitCents / 100).toFixed(2)
      })),
      currency: "AUD"
    });
    const rates = (Array.isArray(result) ? result : []).filter(rate =>
      rate && rate.id && String(rate.currency).toUpperCase() === "AUD" &&
      Number.isFinite(Number(rate.rate)) && Number(rate.rate) >= 0
    ).map(rate => ({
      id: String(rate.id).slice(0, 80), name: String(rate.name || rate.id).slice(0, 100),
      // DarZ product prices already include customer shipping; retain the
      // Printful rate ID for fulfilment, but never charge shipping again.
      cents: 0, currency: "AUD",
      minDays: Number.isFinite(Number(rate.minDeliveryDays)) ? Number(rate.minDeliveryDays) : null,
      maxDays: Number.isFinite(Number(rate.maxDeliveryDays)) ? Number(rate.maxDeliveryDays) : null
    }));
    if (!rates.length) return res.status(422).json({ error: "Printful did not return an Australian shipping option for this bag." });
    const id = crypto.randomUUID();
    db.prepare(`INSERT INTO checkout_quotes
      (id,email,customer_name,shipping_json,items_json,rates_json,subtotal_cents,expires_at,test_only)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, shipping.email, shipping.name, JSON.stringify(shipping),
      JSON.stringify(items), JSON.stringify(rates), subtotal, Date.now() + 15 * 60 * 1000, allowDraft ? 1 : 0);
    res.json({ quoteId: id, expiresInSeconds: 900, subtotalCents: subtotal, rates });
  } catch (error) {
    res.status(400).json({ error: error.message || "Could not calculate shipping." });
  }
}
router.post("/checkout/quote", quoteLimiter, (req, res) => createQuote(req, res, false));
router.post("/owner/checkout/test/quote", requireOwner, quoteLimiter, (req, res) => createQuote(req, res, true));
router.get("/owner/checkout/test/products", requireOwner, (req, res) => {
  const rows = db.prepare("SELECT p.slug,p.name,p.status,p.price_aud,l.variants_json FROM products p JOIN printful_product_links l ON l.local_product_id=p.id WHERE p.status IN ('draft','published') ORDER BY p.name").all();
  const products = rows.map(row => {
    let variants = [];
    try { variants = JSON.parse(row.variants_json || "[]"); } catch {}
    return { slug: row.slug, name: row.name, status: row.status, priceAud: row.price_aud,
      variants: variants.filter(v => v && v.synced !== false && Number(v.id) > 0 && Number(v.variant_id) > 0)
        .map(v => ({ id: Number(v.id), size: String(v.size || ""), colour: String(v.color || v.color_name || "") })) };
  }).filter(product => product.variants.length);
  res.json({ products });
});

async function createCheckout(req, res) {
  let orderId = null;
  try {
    const quoteId = cleanText(req.body?.quoteId, 80);
    const rateId = cleanText(req.body?.rateId, 80);
    const quote = db.prepare("SELECT * FROM checkout_quotes WHERE id=?").get(quoteId);
    if (!quote || quote.expires_at < Date.now()) return res.status(400).json({ error: "Your shipping quote expired. Please calculate shipping again." });
    if (quote.test_only && req.user?.role !== "owner") return res.status(403).json({ error: "Owner access is required for this private product test." });
    const rates = JSON.parse(quote.rates_json);
    const rate = rates.find(item => item.id === rateId);
    if (!rate) return res.status(400).json({ error: "Choose one of the shipping options shown." });
    const items = JSON.parse(quote.items_json);
    const shipping = JSON.parse(quote.shipping_json);
    const subtotal = quote.subtotal_cents;
    const total = subtotal + rate.cents;
    orderId = crypto.randomUUID();
    db.prepare(`INSERT INTO orders
      (id,status,customer_name,email,shipping_json,items_json,subtotal_cents,shipping_cents,total_cents,shipping_method)
      VALUES (?,'pending',?,?,?,?,?,?,?,?)`).run(orderId, quote.customer_name, quote.email,
      quote.shipping_json, quote.items_json, subtotal, rate.cents, total, rate.id);

    const key = process.env.STRIPE_SECRET_KEY;
    if (!key || !key.startsWith("sk_test_")) throw new Error("Stripe test mode is not configured.");
    const base = process.env.DARZ_BASE_URL || (req.get("host")?.endsWith(".app.github.dev") ? "https://" + req.get("host") : null);
    if (!base || !/^https?:\/\//.test(base)) throw new Error("Set DARZ_BASE_URL to the public DarZ website address.");
    const params = new URLSearchParams();
    params.set("mode", "payment");
    params.set("customer_email", quote.email);
    params.set("success_url", base + "/wear/order-success?session_id={CHECKOUT_SESSION_ID}");
    params.set("cancel_url", base + "/wear/bag?checkout=cancelled");
    params.set("metadata[order_id]", orderId);
    // Ask Stripe to email the payment receipt to the checkout customer.
    params.set("payment_intent_data[receipt_email]", quote.email);
    let index = 0;
    for (const item of items) {
      params.set(`line_items[${index}][price_data][currency]`, "aud");
      params.set(`line_items[${index}][price_data][unit_amount]`, String(item.unitCents));
      params.set(`line_items[${index}][price_data][product_data][name]`, item.name + (item.size ? " — " + item.size : "") + (item.colour ? " / " + item.colour : ""));
      params.set(`line_items[${index}][quantity]`, String(item.quantity));
      index++;
    }
    if (rate.cents > 0) {
      params.set(`line_items[${index}][price_data][currency]`, "aud");
      params.set(`line_items[${index}][price_data][unit_amount]`, String(rate.cents));
      params.set(`line_items[${index}][price_data][product_data][name]`, "Shipping — " + rate.name);
      params.set(`line_items[${index}][quantity]`, "1");
    }
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(key + ":").toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": "darz-order-" + orderId
      },
      body: params
    });
    const session = await response.json().catch(() => ({}));
    if (!response.ok || !session.url) throw new Error(session.error?.message || "Stripe could not start checkout.");
    db.prepare("UPDATE orders SET status='checkout_created',stripe_session_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(session.id, orderId);
    db.prepare("DELETE FROM checkout_quotes WHERE id=?").run(quoteId);
    res.json({ checkoutUrl: session.url });
  } catch (error) {
    if (orderId) db.prepare("UPDATE orders SET status='checkout_error',error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(String(error.message).slice(0, 500), orderId);
    res.status(400).json({ error: error.message || "Could not start checkout." });
  }
}
router.post("/checkout/create", checkoutLimiter, createCheckout);
router.post("/owner/checkout/test/create", requireOwner, checkoutLimiter, createCheckout);

function verifyStripe(raw, signature, secret) {
  if (!Buffer.isBuffer(raw) || !signature || !secret) return false;
  const parts = Object.fromEntries(signature.split(",").map(part => part.split("=", 2)));
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !parts.v1) return false;
  const expected = crypto.createHmac("sha256", secret).update(parts.t + ".").update(raw).digest("hex");
  const a = Buffer.from(expected, "hex"), b = Buffer.from(parts.v1, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handleStripeWebhook(req, res) {
  if (!verifyStripe(req.body, req.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET)) {
    return res.status(400).send("Invalid Stripe signature.");
  }
  let event;
  try { event = JSON.parse(req.body.toString("utf8")); } catch { return res.status(400).send("Invalid event."); }
  if (!["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) return res.json({ received: true });
  const session = event.data?.object;
  if (!session || session.payment_status !== "paid" || !session.metadata?.order_id) return res.json({ received: true });
  const order = db.prepare("SELECT * FROM orders WHERE id=?").get(session.metadata.order_id);
  if (!order || order.stripe_session_id !== session.id || order.printful_order_id) return res.json({ received: true });
  // Atomically claim fulfilment so Stripe webhook retries cannot create duplicate Printful orders.
  const claim = db.prepare("UPDATE orders SET status='fulfilment_processing',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('checkout_created','paid','fulfilment_error')").run(order.id);
  if (!claim.changes) return res.json({ received: true });
  try {
    const printfulOrderId = await sendOrderToPrintful(order);
    db.prepare("UPDATE orders SET status='printful_draft',printful_order_id=?,error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(printfulOrderId, order.id);
  } catch (error) {
    db.prepare("UPDATE orders SET status='fulfilment_error',error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(String(error.message).slice(0, 500), order.id);
  }
  res.json({ received: true });
}


// Printful v1 webhooks are unsigned. Protect the receiver with a long random URL secret.
async function handlePrintfulWebhook(req, res) {
  const configuredSecret = String(process.env.PRINTFUL_WEBHOOK_SECRET || "");
  const suppliedSecret = String(req.params.secret || "");
  if (configuredSecret.length < 32 || suppliedSecret.length !== configuredSecret.length ||
      !crypto.timingSafeEqual(Buffer.from(suppliedSecret), Buffer.from(configuredSecret))) return res.status(404).send("Not found.");
  const event = req.body || {};
  if (event.type !== "package_shipped") return res.json({ received: true });
  if (Number(event.store) !== Number(process.env.PRINTFUL_STORE_ID || "19178167")) return res.status(400).send("Unexpected Printful store.");
  const printfulOrder = event.data?.order, shipment = event.data?.shipment;
  const externalId = String(printfulOrder?.external_id || ""), printfulOrderId = String(printfulOrder?.id || "");
  if (!/^[a-f0-9]{32}$/i.test(externalId) || !/^\d+$/.test(printfulOrderId) || !shipment) return res.status(400).send("Invalid shipment event.");
  const order = db.prepare("SELECT id,printful_order_id,shipments_json FROM orders WHERE replace(id,'-','')=?").get(externalId);
  if (!order || String(order.printful_order_id || "") !== printfulOrderId) return res.json({ received: true });
  let trackingUrl = "";
  try { const parsed = new URL(String(shipment.tracking_url || "")); if (parsed.protocol === "https:") trackingUrl = parsed.toString().slice(0, 1000); } catch {}
  const trackingNumber = String(shipment.tracking_number ?? "").slice(0, 100);
  const shipmentId = String(shipment.id ?? (trackingNumber + "|" + trackingUrl)).slice(0, 120);
  const record = { id: shipmentId, carrier: String(shipment.carrier || "").slice(0, 80),
    service: String(shipment.service || "").slice(0, 100), trackingNumber, trackingUrl,
    shippedAt: Number(shipment.shipped_at || shipment.created || event.created || 0) };
  let shipments = [];
  try { shipments = JSON.parse(order.shipments_json || "[]"); } catch {}
  const existing = shipments.findIndex(item => String(item.id) === shipmentId);
  if (existing >= 0) shipments[existing] = record; else shipments.push(record);
  db.prepare("UPDATE orders SET status='shipped',shipments_json=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
    .run(JSON.stringify(shipments.slice(-20)), order.id);
  return res.json({ received: true });
}

// Customer order history. Only orders matching the signed-in account email are returned;
// addresses, Stripe IDs and internal Printful errors are never exposed.
router.get("/customer/orders", requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT id,status,items_json,total_cents,created_at,updated_at,shipments_json
    FROM orders WHERE lower(email)=lower(?) ORDER BY created_at DESC LIMIT 50`).all(req.user.email);
  const orders = rows.map(order => {
    let items = [], shipments = [];
    try { items = JSON.parse(order.items_json || "[]"); } catch {}
    try { shipments = JSON.parse(order.shipments_json || "[]"); } catch {}
    return {
      reference: order.id.slice(-8).toUpperCase(),
      status: order.status,
      totalCents: order.total_cents,
      createdAt: order.created_at,
      updatedAt: order.updated_at,
      shipments: shipments.slice(0, 20).map(shipment => ({
        carrier: String(shipment.carrier || "").slice(0, 80),
        service: String(shipment.service || "").slice(0, 100),
        trackingNumber: String(shipment.trackingNumber || "").slice(0, 100),
        trackingUrl: /^https:\/\//i.test(String(shipment.trackingUrl || "")) ? String(shipment.trackingUrl).slice(0, 1000) : "",
        shippedAt: Number(shipment.shippedAt) > 0 ? Number(shipment.shippedAt) : null
      })),
      items: items.map(item => ({
        name: String(item.name || "DarZ item").slice(0, 120),
        quantity: Math.max(1, Math.min(10, Number(item.quantity) || 1)),
        size: String(item.size || "").slice(0, 40),
        colour: String(item.colour || "").slice(0, 60)
      }))
    };
  });
  res.json({ orders });
});

// Owner-only order list for monitoring payments and Printful handoff.
router.get("/owner/checkout/orders", requireOwner, (req, res) => {
  const orders = db.prepare(`SELECT id,status,email,total_cents,shipping_method,printful_order_id,error,created_at
    FROM orders ORDER BY created_at DESC LIMIT 100`).all();
  res.json({ orders });
});

// Owner-only recovery for orders Stripe has already confirmed as paid but Printful rejected.
router.post("/owner/checkout/orders/:id/retry", requireOwner, async (req, res) => {
  const id = cleanText(req.params.id, 80);
  const order = db.prepare("SELECT * FROM orders WHERE id=?").get(id);
  if (!order) return res.status(404).json({ error: "Order not found." });
  if (order.printful_order_id) return res.status(409).json({ error: "This order already has a Printful order." });
  if (order.status !== "fulfilment_error") {
    return res.status(409).json({ error: "Only paid orders with a Printful fulfilment error can be retried." });
  }
  const claim = db.prepare("UPDATE orders SET status='fulfilment_processing',error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='fulfilment_error' AND printful_order_id IS NULL").run(id);
  if (!claim.changes) return res.status(409).json({ error: "This order is already being processed." });
  try {
    const printfulOrderId = await sendOrderToPrintful(order);
    db.prepare("UPDATE orders SET status='printful_draft',printful_order_id=?,error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(printfulOrderId, id);
    return res.json({ success: true, status: "printful_draft", printfulOrderId });
  } catch (error) {
    db.prepare("UPDATE orders SET status='fulfilment_error',error=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(String(error.message).slice(0, 500), id);
    return res.status(502).json({ error: error.message || "Printful order retry failed." });
  }
});

module.exports = { router, handleStripeWebhook, handlePrintfulWebhook };
