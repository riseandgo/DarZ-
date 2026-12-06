"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createPostgresCheckout, darzWearRetailPrice, verifyStripe } = require("../src/postgres-checkout");

function fakePool() {
  const calls = [];
  const clientCalls = [];
  return {
    calls, clientCalls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT id,status,items_json,total_cents")) return { rows: [{
        id: "00000000-0000-0000-0000-000012345678", status: "shipped",
        items_json: '[{"name":"DarZ Tee","quantity":1,"size":"M","colour":"Black"}]',
        total_cents: "3989", created_at: "2026-12-01", updated_at: "2026-12-02",
        shipments_json: '[{"id":"ship1","carrier":"Australia Post","trackingNumber":"ABC123","trackingUrl":"https://auspost.com.au/track","shippedAt":1700000000}]'
      }] };
      if (sql.startsWith("SELECT * FROM checkout_quotes")) return { rows: [{ id: values[0], expires_at: Date.now() - 1000, test_only: 0 }] };
      if (sql.startsWith("SELECT id,status,email,total_cents")) return { rows: [{ id: "order-1", status: "shipped", email: "buyer@example.com", total_cents: "3989" }] };
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          clientCalls.push({ sql, values });
          if (sql.startsWith("SELECT * FROM orders WHERE id=$1 FOR UPDATE")) return { rows: [] };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
}

function handler(router, method, routePath) {
  const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods[method]);
  assert.ok(layer, `Missing route ${method.toUpperCase()} ${routePath}`);
  return layer.route.stack.at(-1).handle;
}

(async () => {
  assert.equal(darzWearRetailPrice("S"), 39.89);
  assert.equal(darzWearRetailPrice("2XL"), 42.89);
  assert.equal(darzWearRetailPrice("3XL"), 45.89);
  assert.throws(() => darzWearRetailPrice("4XL"), /does not have a DarZ price/);

  const raw = Buffer.from('{"type":"test"}');
  const timestamp = Math.floor(Date.now() / 1000);
  const secret = "whsec_test_secret";
  const digest = crypto.createHmac("sha256", secret).update(String(timestamp) + ".").update(raw).digest("hex");
  assert.equal(verifyStripe(raw, `t=${timestamp},v1=${digest}`, secret), true);
  assert.equal(verifyStripe(raw, "t=1,v1=bad", secret), false);

  const previousWebhookSecret = process.env.PRINTFUL_WEBHOOK_SECRET;
  process.env.PRINTFUL_WEBHOOK_SECRET = "a".repeat(40);
  try {
    const pool = fakePool();
    const auth = {
      requireAuth(req, res, next) { req.user = { id: 4, email: "buyer@example.com", role: "customer" }; next(); },
      requireOwner(req, res, next) { req.user = { id: 1, email: "owner@example.com", role: "owner" }; next(); }
    };
    const checkout = createPostgresCheckout({ pool, auth });
    let response, status = 0;

    const customerOrders = handler(checkout.router, "get", "/customer/orders");
    await customerOrders({ user: { email: "buyer@example.com" } }, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.orders[0].totalCents, 3989);
    assert.equal(response.orders[0].shipments[0].trackingNumber, "ABC123");
    assert.equal(JSON.stringify(response).includes("shipping_json"), false);

    const ownerOrders = handler(checkout.router, "get", "/owner/checkout/orders");
    await ownerOrders({}, { json(body) { response = body; return this; } }, error => { if (error) throw error; });
    assert.equal(response.orders[0].status, "shipped");

    const create = handler(checkout.router, "post", "/checkout/create");
    await create(
      { body: { quoteId: "expired", rateId: "standard" } },
      { status(code) { status = code; return this; }, json(body) { response = body; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(status, 400);
    assert.match(response.error, /quote expired/);

    const retry = handler(checkout.router, "post", "/owner/checkout/orders/:id/retry");
    status = 0;
    await retry(
      { params: { id: "missing" } },
      { status(code) { status = code; return this; }, json(body) { response = body; return this; } },
      error => { if (error) throw error; }
    );
    assert.equal(status, 404);

    let webhookStatus = 0;
    await checkout.handleStripeWebhook(
      { body: raw, get() { return "invalid"; } },
      { status(code) { webhookStatus = code; return this; }, send() { return this; } }
    );
    assert.equal(webhookStatus, 400);

    let printfulStatus = 0;
    await checkout.handlePrintfulWebhook(
      { params: { secret: "wrong" }, body: {} },
      { status(code) { printfulStatus = code; return this; }, send() { return this; } }
    );
    assert.equal(printfulStatus, 404);

    console.log("PostgreSQL checkout route tests: 19 assertions passed, 0 failed");
  } finally {
    if (previousWebhookSecret === undefined) delete process.env.PRINTFUL_WEBHOOK_SECRET;
    else process.env.PRINTFUL_WEBHOOK_SECRET = previousWebhookSecret;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
