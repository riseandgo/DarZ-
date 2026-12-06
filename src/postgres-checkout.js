"use strict";

// PostgreSQL checkout, Stripe webhook, Printful fulfilment and customer order APIs.
// No startup DDL: migrations own the schema, and order claims are transactional.
const express = require("express");
const crypto = require("node:crypto");
const rateLimit = require("express-rate-limit");
const { asyncRoute, cleanText, validEmail } = require("./postgres-auth");

const AU_STATES = new Set(["NSW","VIC","QLD","SA","WA","TAS","NT","ACT"]);
const quoteLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: "draft-8", legacyHeaders: false });
const checkoutLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false });

function darzWearRetailPrice(size) {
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

function verifyStripe(raw, signature, secret) {
  if (!Buffer.isBuffer(raw) || !signature || !secret) return false;
  const parts = Object.fromEntries(signature.split(",").map(part => part.split("=", 2)));
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !parts.v1) return false;
  const expected = crypto.createHmac("sha256", secret).update(parts.t + ".").update(raw).digest("hex");
  const a = Buffer.from(expected, "hex"), b = Buffer.from(parts.v1, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createPostgresCheckout({ pool, auth }) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (!auth || typeof auth.requireAuth !== "function" || typeof auth.requireOwner !== "function") {
    throw new TypeError("PostgreSQL authentication middleware is required.");
  }

  const router = express.Router();
  const bad = (res, message, status = 400) => res.status(status).json({ error: message });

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
      method: "POST", headers: printfulHeaders(), body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.code >= 400) throw printfulError(data, "Printful request failed (" + response.status + ").");
    return data.result;
  }
  async function findPrintfulOrder(externalId) {
    const response = await fetch("https://api.printful.com/orders/@" + encodeURIComponent(externalId), {
      method: "GET", headers: printfulHeaders(), signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 404 || data.code === 404) return null;
    if (!response.ok || data.code >= 400) throw printfulError(data, "Could not check the existing Printful order.");
    return data.result || null;
  }
  async function sendOrderToPrintful(order) {
    const externalId = order.id.replace(/-/g, "");
    const existing = await findPrintfulOrder(externalId);
    if (existing?.id) return String(existing.id);
    const shipping = JSON.parse(order.shipping_json);
    const items = JSON.parse(order.items_json);
    const draft = await printful("/orders?update_existing=true", {
      external_id: externalId, shipping: order.shipping_method,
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
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > 100000) throw new Error("A product has an invalid price.");
    return Math.round(number * 100);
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
    const readableCity = /[aeiou]/i.test(city) && /^[A-Za-z][A-Za-z .'-]{1,98}$/.test(city);
    if (!name || !validEmail(email) || !street.test(address1) || !readableCity ||
        !AU_STATES.has(state) || !/^\d{4}$/.test(zip) || !postcodeState[state].test(zip)) {
      throw new Error("Enter a valid Australian street address, suburb, matching state and postcode.");
    }
    const apiKey = String(process.env.GEOSCAPE_API_KEY || "").trim();
    if (!apiKey) throw new Error("Australian address verification is not configured yet. Please contact DarZ support.");
    let response;
    try {
      response = await fetch("https://api.geoscape.com.au/v1/verify/address/validate/AU", {
        method: "POST",
        headers: { Authorization: apiKey, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query: [address1, address2, city, state, zip].filter(Boolean).join(", ") }),
        signal: AbortSignal.timeout(8000)
      });
    } catch {
      throw new Error("We couldn't verify that address right now. Please try again in a moment.");
    }
    if (!response.ok) throw new Error("Address verification is temporarily unavailable. Please try again later.");
    const verification = await response.json().catch(() => null);
    if (verification?.nextAction !== "ACCEPT") {
      throw new Error(verification?.nextAction === "ACCEPT_WITH_CHANGES"
        ? "We found a similar address, but it doesn't exactly match what you entered. Please check the street, suburb, state and postcode."
        : "We couldn't find that exact Australian street address and suburb. Please check your details.");
    }
    return { name, email, address1, address2, city, state_code: state, country_code: "AU", zip };
  }

  async function loadCart(input, allowDraft = false) {
    if (!Array.isArray(input) || input.length < 1 || input.length > 10) throw new Error("Your bag is invalid. Please refresh it.");
    const items = [];
    for (const line of input) {
      const slug = cleanText(line.slug, 100);
      const quantity = Number(line.quantity);
      const variantId = Number(line.syncVariantId);
      if (!slug || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10 ||
          !Number.isSafeInteger(variantId) || variantId < 1) {
        throw new Error("A product option or quantity is invalid.");
      }
      const statusClause = allowDraft ? "IN ('draft','published')" : "= 'published'";
      const result = await pool.query(`SELECT p.*,l.variants_json FROM products p
        LEFT JOIN printful_product_links l ON l.local_product_id=p.id
        WHERE p.slug=$1 AND p.status ${statusClause} LIMIT 1`, [slug]);
      const row = result.rows[0];
      if (!row) throw new Error("A product in your bag is no longer available.");
      let variants = [];
      try { variants = JSON.parse(row.variants_json || "[]"); } catch {}
      const variant = variants.find(item => Number(item.id) === variantId && item.synced !== false && Number(item.variant_id) > 0);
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
        slug, name: String(row.name).slice(0, 120), quantity, unitCents,
        syncVariantId: variantId, catalogVariantId: Number(variant.variant_id),
        size: String(variant.size || "").slice(0, 40),
        colour: String(variant.color || variant.color_name || "").slice(0, 60)
      });
    }
    return items;
  }

  async function createQuote(req, res, allowDraft = false) {
    try {
      const shipping = await addressFrom(req.body || {});
      const items = await loadCart(req.body?.items, allowDraft);
      const subtotal = items.reduce((sum, item) => sum + item.unitCents * item.quantity, 0);
      const result = await printful("/shipping/rates", {
        recipient: shipping,
        items: items.map(item => ({
          variant_id: item.catalogVariantId, quantity: item.quantity, value: (item.unitCents / 100).toFixed(2)
        })),
        currency: "AUD"
      });
      const rates = (Array.isArray(result) ? result : []).filter(rate =>
        rate && rate.id && String(rate.currency).toUpperCase() === "AUD" &&
        Number.isFinite(Number(rate.rate)) && Number(rate.rate) >= 0
      ).map(rate => ({
        id: String(rate.id).slice(0, 80), name: String(rate.name || rate.id).slice(0, 100),
        cents: 0, currency: "AUD",
        minDays: Number.isFinite(Number(rate.minDeliveryDays)) ? Number(rate.minDeliveryDays) : null,
        maxDays: Number.isFinite(Number(rate.maxDeliveryDays)) ? Number(rate.maxDeliveryDays) : null
      }));
      if (!rates.length) return res.status(422).json({ error: "Printful did not return an Australian shipping option for this bag." });
      const id = crypto.randomUUID();
      await pool.query(`INSERT INTO checkout_quotes
        (id,email,customer_name,shipping_json,items_json,rates_json,subtotal_cents,expires_at,test_only)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, shipping.email, shipping.name, JSON.stringify(shipping), JSON.stringify(items), JSON.stringify(rates),
        subtotal, Date.now() + 15 * 60 * 1000, allowDraft ? 1 : 0]);
      res.json({ quoteId: id, expiresInSeconds: 900, subtotalCents: subtotal, rates });
    } catch (error) {
      res.status(400).json({ error: error.message || "Could not calculate shipping." });
    }
  }

  router.post("/checkout/quote", quoteLimiter, asyncRoute((req, res) => createQuote(req, res, false)));
  router.post("/owner/checkout/test/quote", auth.requireOwner, quoteLimiter, asyncRoute((req, res) => createQuote(req, res, true)));

  router.get("/owner/checkout/test/products", auth.requireOwner, asyncRoute(async (req, res) => {
    const result = await pool.query(`SELECT p.slug,p.name,p.status,p.price_aud,l.variants_json FROM products p
      JOIN printful_product_links l ON l.local_product_id=p.id
      WHERE p.status IN ('draft','published') ORDER BY p.name`);
    const products = result.rows.map(row => {
      let variants = [];
      try { variants = JSON.parse(row.variants_json || "[]"); } catch {}
      return {
        slug: row.slug, name: row.name, status: row.status, priceAud: row.price_aud,
        variants: variants.filter(item => item && item.synced !== false && Number(item.id) > 0 && Number(item.variant_id) > 0)
          .map(item => ({ id: Number(item.id), size: String(item.size || ""), colour: String(item.color || item.color_name || "") }))
      };
    }).filter(product => product.variants.length);
    res.json({ products });
  }));

  const createCheckout = asyncRoute(async (req, res) => {
    let orderId = null;
    try {
      const quoteId = cleanText(req.body?.quoteId, 80);
      const rateId = cleanText(req.body?.rateId, 80);
      const quoteResult = await pool.query("SELECT * FROM checkout_quotes WHERE id=$1", [quoteId]);
      const quote = quoteResult.rows[0];
      if (!quote || Number(quote.expires_at) < Date.now()) return bad(res, "Your shipping quote expired. Please calculate shipping again.");
      if (Number(quote.test_only) && req.user?.role !== "owner") return bad(res, "Owner access is required for this private product test.", 403);
      const rates = JSON.parse(quote.rates_json);
      const rate = rates.find(item => item.id === rateId);
      if (!rate) return bad(res, "Choose one of the shipping options shown.");
      const items = JSON.parse(quote.items_json);
      const subtotal = Number(quote.subtotal_cents);
      const total = subtotal + Number(rate.cents);
      orderId = crypto.randomUUID();
      await pool.query(`INSERT INTO orders
        (id,status,customer_name,email,shipping_json,items_json,subtotal_cents,shipping_cents,total_cents,shipping_method)
        VALUES ($1,'pending',$2,$3,$4,$5,$6,$7,$8,$9)`,
      [orderId, quote.customer_name, quote.email, quote.shipping_json, quote.items_json, subtotal, Number(rate.cents), total, rate.id]);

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
      params.set("payment_intent_data[receipt_email]", quote.email);
      let index = 0;
      for (const item of items) {
        params.set(`line_items[${index}][price_data][currency]`, "aud");
        params.set(`line_items[${index}][price_data][unit_amount]`, String(item.unitCents));
        params.set(`line_items[${index}][price_data][product_data][name]`, item.name + (item.size ? " — " + item.size : "") + (item.colour ? " / " + item.colour : ""));
        params.set(`line_items[${index}][quantity]`, String(item.quantity));
        index++;
      }
      if (Number(rate.cents) > 0) {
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
        body: params, signal: AbortSignal.timeout(20000)
      });
      const session = await response.json().catch(() => ({}));
      if (!response.ok || !session.url) throw new Error(session.error?.message || "Stripe could not start checkout.");
      await pool.query("UPDATE orders SET status='checkout_created',stripe_session_id=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2", [session.id, orderId]);
      await pool.query("DELETE FROM checkout_quotes WHERE id=$1", [quoteId]);
      res.json({ checkoutUrl: session.url });
    } catch (error) {
      if (orderId) {
        await pool.query("UPDATE orders SET status='checkout_error',error=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2",
          [String(error.message).slice(0, 500), orderId]).catch(() => {});
      }
      res.status(400).json({ error: error.message || "Could not start checkout." });
    }
  });

  router.post("/checkout/create", checkoutLimiter, createCheckout);
  router.post("/owner/checkout/test/create", auth.requireOwner, checkoutLimiter, createCheckout);

  async function handleStripeWebhook(req, res) {
    if (!verifyStripe(req.body, req.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET)) {
      return res.status(400).send("Invalid Stripe signature.");
    }
    let event;
    try { event = JSON.parse(req.body.toString("utf8")); } catch { return res.status(400).send("Invalid event."); }
    if (!["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) return res.json({ received: true });
    const stripeSession = event.data?.object;
    if (!stripeSession || stripeSession.payment_status !== "paid" || !stripeSession.metadata?.order_id) return res.json({ received: true });

    let order;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [stripeSession.metadata.order_id]);
      order = result.rows[0];
      if (!order || order.stripe_session_id !== stripeSession.id || order.printful_order_id ||
          !["checkout_created", "paid", "fulfilment_error"].includes(order.status)) {
        await client.query("ROLLBACK");
        return res.json({ received: true });
      }
      const claim = await client.query(
        "UPDATE orders SET status='fulfilment_processing',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status IN ('checkout_created','paid','fulfilment_error') RETURNING id",
        [order.id]
      );
      if (!claim.rows.length) {
        await client.query("ROLLBACK");
        return res.json({ received: true });
      }
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }

    try {
      const printfulOrderId = await sendOrderToPrintful(order);
      await pool.query("UPDATE orders SET status='printful_draft',printful_order_id=$1,error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND status='fulfilment_processing'",
        [printfulOrderId, order.id]);
    } catch (error) {
      await pool.query("UPDATE orders SET status='fulfilment_error',error=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND status='fulfilment_processing'",
        [String(error.message).slice(0, 500), order.id]);
    }
    res.json({ received: true });
  }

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

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT id,printful_order_id,shipments_json FROM orders WHERE replace(id,'-','')=$1 FOR UPDATE",
        [externalId]
      );
      const order = result.rows[0];
      if (!order || String(order.printful_order_id || "") !== printfulOrderId) {
        await client.query("COMMIT");
        return res.json({ received: true });
      }
      let trackingUrl = "";
      try { const parsed = new URL(String(shipment.tracking_url || "")); if (parsed.protocol === "https:") trackingUrl = parsed.toString().slice(0, 1000); } catch {}
      const trackingNumber = String(shipment.tracking_number ?? "").slice(0, 100);
      const shipmentId = String(shipment.id ?? (trackingNumber + "|" + trackingUrl)).slice(0, 120);
      const record = {
        id: shipmentId, carrier: String(shipment.carrier || "").slice(0, 80),
        service: String(shipment.service || "").slice(0, 100), trackingNumber, trackingUrl,
        shippedAt: Number(shipment.shipped_at || shipment.created || event.created || 0)
      };
      let shipments = [];
      try { shipments = JSON.parse(order.shipments_json || "[]"); } catch {}
      const existing = shipments.findIndex(item => String(item.id) === shipmentId);
      if (existing >= 0) shipments[existing] = record; else shipments.push(record);
      await client.query(
        "UPDATE orders SET status='shipped',shipments_json=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2",
        [JSON.stringify(shipments.slice(-20)), order.id]
      );
      await client.query("COMMIT");
      return res.json({ received: true });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  router.get("/customer/orders", auth.requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(`SELECT id,status,items_json,total_cents,created_at,updated_at,shipments_json
      FROM orders WHERE LOWER(email)=LOWER($1) ORDER BY created_at DESC LIMIT 50`, [req.user.email]);
    const orders = result.rows.map(order => {
      let items = [], shipments = [];
      try { items = JSON.parse(order.items_json || "[]"); } catch {}
      try { shipments = JSON.parse(order.shipments_json || "[]"); } catch {}
      return {
        reference: order.id.slice(-8).toUpperCase(), status: order.status, totalCents: Number(order.total_cents),
        createdAt: order.created_at, updatedAt: order.updated_at,
        shipments: shipments.slice(0, 20).map(shipment => ({
          carrier: String(shipment.carrier || "").slice(0, 80), service: String(shipment.service || "").slice(0, 100),
          trackingNumber: String(shipment.trackingNumber || "").slice(0, 100),
          trackingUrl: /^https:\/\//i.test(String(shipment.trackingUrl || "")) ? String(shipment.trackingUrl).slice(0, 1000) : "",
          shippedAt: Number(shipment.shippedAt) > 0 ? Number(shipment.shippedAt) : null
        })),
        items: items.map(item => ({
          name: String(item.name || "DarZ item").slice(0, 120),
          quantity: Math.max(1, Math.min(10, Number(item.quantity) || 1)),
          size: String(item.size || "").slice(0, 40), colour: String(item.colour || "").slice(0, 60)
        }))
      };
    });
    res.json({ orders });
  }));

  router.get("/owner/checkout/orders", auth.requireOwner, asyncRoute(async (req, res) => {
    const result = await pool.query(`SELECT id,status,email,total_cents,shipping_method,printful_order_id,error,created_at
      FROM orders ORDER BY created_at DESC LIMIT 100`);
    res.json({ orders: result.rows });
  }));

  router.post("/owner/checkout/orders/:id/retry", auth.requireOwner, asyncRoute(async (req, res) => {
    const id = cleanText(req.params.id, 80);
    let order;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [id]);
      order = result.rows[0];
      if (!order) {
        await client.query("ROLLBACK");
        return bad(res, "Order not found.", 404);
      }
      if (order.printful_order_id) {
        await client.query("ROLLBACK");
        return bad(res, "This order already has a Printful order.", 409);
      }
      if (order.status !== "fulfilment_error") {
        await client.query("ROLLBACK");
        return bad(res, "Only paid orders with a Printful fulfilment error can be retried.", 409);
      }
      await client.query("UPDATE orders SET status='fulfilment_processing',error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [id]);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
    try {
      const printfulOrderId = await sendOrderToPrintful(order);
      await pool.query("UPDATE orders SET status='printful_draft',printful_order_id=$1,error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND status='fulfilment_processing'",
        [printfulOrderId, id]);
      return res.json({ success: true, status: "printful_draft", printfulOrderId });
    } catch (error) {
      await pool.query("UPDATE orders SET status='fulfilment_error',error=$1,updated_at=CURRENT_TIMESTAMP WHERE id=$2 AND status='fulfilment_processing'",
        [String(error.message).slice(0, 500), id]);
      return res.status(502).json({ error: error.message || "Printful order retry failed." });
    }
  }));

  return { router, handleStripeWebhook, handlePrintfulWebhook };
}

module.exports = { createPostgresCheckout, darzWearRetailPrice, verifyStripe };
