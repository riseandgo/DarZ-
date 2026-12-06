"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createPostgresCheckout } = require("../src/postgres-checkout");

(async () => {
  const previous = {
    stripe: process.env.STRIPE_WEBHOOK_SECRET,
    printful: process.env.PRINTFUL_API_TOKEN,
    store: process.env.PRINTFUL_STORE_ID
  };
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_darz_checkout_test";
  process.env.PRINTFUL_API_TOKEN = "pf_test_token";
  process.env.PRINTFUL_STORE_ID = "19178167";

  const order = {
    id: "12345678-1234-4234-8234-123456789abc",
    status: "checkout_created",
    customer_name: "DarZ Customer",
    email: "customer@example.com",
    shipping_method: "STANDARD",
    shipping_json: JSON.stringify({ name: "DarZ Customer", email: "customer@example.com", address1: "1 Test Street", city: "Brisbane", state_code: "QLD", country_code: "AU", zip: "4000" }),
    items_json: JSON.stringify([{ syncVariantId: 501, quantity: 1, unitCents: 3989, name: "DarZ Tee" }]),
    stripe_session_id: "cs_test_darz_123",
    printful_order_id: null
  };

  let locked = false;
  const waiters = [];
  const state = { ...order };
  const pool = {
    async query(sql, values = []) {
      if (sql.startsWith("UPDATE orders SET status='printful_draft'")) {
        state.status = "printful_draft";
        state.printful_order_id = values[0];
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE orders SET status='fulfilment_error'")) {
        state.status = "fulfilment_error";
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      let hasLock = false;
      return {
        async query(sql, values = []) {
          if (sql === "BEGIN") {
            if (locked) await new Promise(resolve => waiters.push(resolve));
            locked = true; hasLock = true;
            return { rows: [] };
          }
          if (sql.startsWith("SELECT * FROM orders WHERE id=$1 FOR UPDATE")) return { rows: [{ ...state }] };
          if (sql.startsWith("UPDATE orders SET status='fulfilment_processing'")) {
            if (!["checkout_created", "paid", "fulfilment_error"].includes(state.status)) return { rows: [] };
            state.status = "fulfilment_processing";
            return { rows: [{ id: state.id }] };
          }
          if (sql === "COMMIT" || sql === "ROLLBACK") {
            if (hasLock) {
              hasLock = false; locked = false;
              const next = waiters.shift();
              if (next) next();
            }
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {}
      };
    }
  };

  let printfulCreates = 0;
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    if (String(url).includes("/orders/@")) {
      return { status: 404, ok: false, async json() { return { code: 404 }; } };
    }
    if (String(url).includes("/orders?update_existing=true")) {
      printfulCreates++;
      return { status: 200, ok: true, async json() { return { code: 200, result: { id: 987654 } }; } };
    }
    throw new Error("Unexpected network request in idempotency test: " + url);
  };

  try {
    const auth = { requireAuth() {}, requireOwner() {} };
    const checkout = createPostgresCheckout({ pool, auth });
    const event = Buffer.from(JSON.stringify({
      type: "checkout.session.completed",
      data: { object: { id: order.stripe_session_id, payment_status: "paid", metadata: { order_id: order.id } } }
    }));
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto.createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET)
      .update(String(timestamp) + ".").update(event).digest("hex");
    const req = { body: event, get() { return `t=${timestamp},v1=${signature}`; } };
    const makeRes = () => ({ body: null, json(value) { this.body = value; return this; }, status(code) { this.code = code; return this; } });

    const first = makeRes(), second = makeRes();
    await Promise.all([
      checkout.handleStripeWebhook(req, first),
      checkout.handleStripeWebhook(req, second)
    ]);

    assert.equal(first.body.received, true);
    assert.equal(second.body.received, true);
    assert.equal(printfulCreates, 1);
    assert.equal(state.status, "printful_draft");
    assert.equal(state.printful_order_id, "987654");
    console.log("PostgreSQL checkout idempotency tests: 5 assertions passed, 0 failed");
  } finally {
    global.fetch = originalFetch;
    if (previous.stripe === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = previous.stripe;
    if (previous.printful === undefined) delete process.env.PRINTFUL_API_TOKEN; else process.env.PRINTFUL_API_TOKEN = previous.printful;
    if (previous.store === undefined) delete process.env.PRINTFUL_STORE_ID; else process.env.PRINTFUL_STORE_ID = previous.store;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
