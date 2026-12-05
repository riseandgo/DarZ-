// End-to-end test: starts the real server on a temporary database and exercises every major feature.
// Run with:  npm test
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "darz-test-"));
const env = { ...process.env, PORT: String(PORT), DB_PATH: path.join(TMP, "test.sqlite"), NODE_ENV: "development", OWNER_EMAIL: "", OWNER_PASSWORD: "", PRINTFUL_WEBHOOK_SECRET: "test-printful-webhook-secret-0123456789", PRINTFUL_STORE_ID: "19178167" };
let proc, passed = 0, failed = 0;

const start = () => new Promise((res, rej) => {
  proc = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; const t = setTimeout(() => rej(new Error("server did not start: " + out)), 15000);
  proc.stdout.on("data", d => { out += d; if (out.includes("running at")) { clearTimeout(t); res(); } });
  proc.stderr.on("data", d => { out += d; });
});
const stop = () => new Promise(r => { proc.once("exit", r); proc.kill(); });

class Client {
  constructor() { this.cookie = ""; this.csrf = null; }
  async req(method, url, body, opts = {}) {
    if (!this.csrf && !opts.noCsrf && url.startsWith("/api")) await this.getCsrf();
    const headers = { Cookie: this.cookie, ...(opts.headers || {}) };
    if (!opts.noCsrf && this.csrf) headers["X-CSRF-Token"] = this.csrf;
    let payload;
    if (opts.raw) { payload = opts.raw; headers["Content-Type"] = "application/octet-stream"; }
    else if (body !== undefined) { payload = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
    const r = await fetch(BASE + url, { method, headers, body: payload, redirect: "manual" });
    const sc = r.headers.getSetCookie?.() || [];
    for (const c of sc) { const [kv] = c.split(";"); const [k] = kv.split("="); this.cookie = this.cookie.split("; ").filter(x => x && !x.startsWith(k + "=")).concat(kv).join("; "); }
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, json, text, headers: r.headers };
  }
  async getCsrf() { const r = await this.req("GET", "/api/csrf", undefined, { noCsrf: true }); this.csrf = r.json.token; }
  get(u) { return this.req("GET", u); } post(u, b) { return this.req("POST", u, b ?? {}); }
  put(u, b) { return this.req("PUT", u, b); } patch(u, b) { return this.req("PATCH", u, b); } del(u) { return this.req("DELETE", u); }
}
function check(name, cond, extra) {
  if (cond) { passed++; console.log("  ✓ " + name); } else { failed++; console.log("  ✗ " + name + (extra ? "  → " + extra : "")); }
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const section = t => console.log("\n" + t);

(async () => {
  await start();
  const anon = new Client(), cust = new Client(), owner = new Client();
  const PW = "a-long-test-password-123";

  section("Server basics");
  let r = await anon.get("/api/health"); check("health endpoint responds", r.json?.ok === true);
  r = await anon.get("/"); check("home page served", r.status === 200 && r.text.includes("DarZ"));
  r = await anon.get("/products/some-slug"); check("clean product URLs fall back to the site shell", r.status === 200 && r.text.includes('id="app"'));
  r = await anon.get("/api/nope"); check("unknown API route returns JSON 404", r.status === 404 && r.json?.error);
  r = await anon.get("/api/customer/orders"); check("customer order history requires sign-in", r.status === 401);
  r = await anon.req("POST", "/api/auth/login", { email: "a@b.co", password: "x" }, { noCsrf: true }); check("state-changing request without CSRF token is refused", r.status === 403);
  const securityHeaders = (await anon.get("/")).headers;
  check("security headers present (CSP, nosniff)", !!securityHeaders.get("content-security-policy") && securityHeaders.get("x-content-type-options") === "nosniff");
  check("CSP permits only DarZ and Printful image hosts", /img-src[^;]*https:\/\/files\.cdn\.printful\.com/.test(securityHeaders.get("content-security-policy") || ""));

  section("1. Customer accounts");
  r = await cust.post("/api/auth/register", { name: "Cara Customer", email: "cara@example.com", password: "short" });
  check("short password gives a clear message", r.status === 400 && /12 characters/.test(r.json.error), r.text);
  r = await cust.post("/api/auth/register", { name: "", email: "cara@example.com", password: PW });
  check("missing name gives a clear message", r.status === 400 && /name/i.test(r.json.error));
  r = await cust.post("/api/auth/register", { name: "Cara Customer", email: "not-an-email", password: PW });
  check("bad email gives a clear message", r.status === 400 && /email/i.test(r.json.error));
  await cust.getCsrf();
  r = await cust.post("/api/auth/register", { name: "Cara Customer", email: "cara@example.com", password: PW, role: "owner" });
  check("customer registration works", r.status === 200 && r.json.user?.email === "cara@example.com", r.text);
  check("registering with role:'owner' still creates a customer", r.json.user?.role === "customer");
  r = await cust.get("/api/customer/orders"); check("signed-in customer can open an empty order history", r.status === 200 && Array.isArray(r.json?.orders) && r.json.orders.length === 0);
  const orderDb = require("better-sqlite3")(env.DB_PATH);
  const fixtureOrderId = "12345678-1234-4234-8234-123456789abc";
  orderDb.prepare("INSERT INTO orders (id,status,customer_name,email,shipping_json,items_json,subtotal_cents,shipping_cents,total_cents,shipping_method,printful_order_id) VALUES (? ,'printful_draft','Cara Customer','cara@example.com','{}','[]',3989,0,3989,'STANDARD','987654321')").run(fixtureOrderId);
  orderDb.close();
  const shipmentEvent = { type: "package_shipped", created: 1700000000, store: 19178167, data: {
    shipment: { id: 765, carrier: "AUSTRALIA_POST", service: "Parcel Post", tracking_number: "ABC123456", tracking_url: "https://auspost.com.au/mypost/track/#/details/ABC123456", shipped_at: 1700000000 },
    order: { id: 987654321, external_id: fixtureOrderId.replace(/-/g, ""), store: 19178167 }
  }};
  r = await anon.post("/webhooks/printful/wrong-secret", shipmentEvent);
  check("Printful webhook rejects an incorrect secret", r.status === 404);
  r = await anon.post("/webhooks/printful/" + env.PRINTFUL_WEBHOOK_SECRET, shipmentEvent);
  check("Printful shipment webhook accepts a matching store and order", r.status === 200 && r.json.received === true, r.text);
  r = await cust.get("/api/customer/orders");
  const shippedOrder = r.json?.orders?.find(order => order.reference === "56789ABC");
  check("customer order history now includes shipped status and tracking link", shippedOrder?.status === "shipped" && shippedOrder.shipments?.[0]?.trackingNumber === "ABC123456" && shippedOrder.shipments?.[0]?.trackingUrl.startsWith("https://auspost.com.au/"));
  await cust.getCsrf();
  r = await cust.get("/api/auth/me"); check("session persists after registration", r.json.user?.email === "cara@example.com");
  r = await cust.post("/api/auth/logout"); check("sign-out works", r.status === 200);
  await cust.getCsrf();
  r = await cust.get("/api/auth/me"); check("signed out: no user", r.json.user === null);
  r = await cust.post("/api/auth/register", { name: "Dup", email: "CARA@example.com", password: PW }); check("duplicate email rejected with clear message", r.status === 409 && /already exists/.test(r.json.error));
  r = await cust.post("/api/auth/login", { email: "cara@example.com", password: "wrong-password-here" }); check("wrong password rejected", r.status === 401 && /incorrect/.test(r.json.error));
  r = await cust.post("/api/auth/login", { email: "cara@example.com", password: PW }); check("customer sign-in works", r.status === 200 && r.json.user.role === "customer");
  await cust.getCsrf();
  r = await cust.get("/api/auth/me"); check("signed in as customer", r.json.user?.role === "customer");
  const db = require("better-sqlite3")(env.DB_PATH, { readonly: true });
  const row = db.prepare("SELECT password_hash FROM users WHERE email='cara@example.com'").get(); db.close();
  check("password is stored hashed (not plain text)", row && !row.password_hash.includes(PW) && /^[0-9a-f]{32}:[0-9a-f]{128}$/.test(row.password_hash));

  section("2. Owner setup and role-based access control");
  r = await anon.req("GET", "/api/setup/status", undefined, { headers: { "X-Forwarded-For": "8.8.8.8" } }); check("remote-looking setup request is not allowed", r.json.needsOwner === true && r.json.allowed === false);
  r = await anon.get("/api/setup/status"); check("local setup is allowed when no owner exists", r.json.allowed === true);
  const c2 = new Client(); await c2.getCsrf();
  r = await c2.post("/api/setup/owner", { name: "DarZ Owner", email: "owner@darz.test", password: PW }); check("first-run owner creation works", r.status === 200 && r.json.user.role === "owner", r.text);
  r = await new Client().post("/api/setup/owner", { name: "X", email: "x@darz.test", password: PW }); check("a second owner cannot be created through setup", r.status === 403);
  r = await owner.post("/api/auth/login", { email: "owner@darz.test", password: PW }); check("owner sign-in works", r.status === 200 && r.json.user.role === "owner");
  await owner.getCsrf();
  // customer restrictions
  await cust.getCsrf(); await cust.post("/api/auth/login", { email: "cara@example.com", password: PW }); await cust.getCsrf();
  r = await cust.get("/api/auth/me"); check("customer is signed in for the access tests", r.json.user?.role === "customer");
  const adminEndpoints = [["GET", "/api/owner/summary"], ["GET", "/api/owner/products"], ["GET", "/api/owner/users"], ["GET", "/api/owner/enquiries"], ["GET", "/api/owner/media"], ["GET", "/api/owner/settings"], ["GET", "/api/owner/checkout/orders"], ["POST", "/api/owner/checkout/orders/not-a-real-order/retry", {}], ["POST", "/api/owner/products", { name: "Hack" }], ["POST", "/api/owner/pages", { title: "Hack" }], ["PUT", "/api/owner/products/1", { name: "Hack" }], ["DELETE", "/api/owner/products/1"], ["DELETE", "/api/owner/users/1"], ["PUT", "/api/owner/settings", { slogan: "hacked" }]];
  let allBlocked = true, detail = "";
  for (const [m, u, b] of adminEndpoints) { const x = await cust.req(m, u, b); if (x.status !== 403) { allBlocked = false; detail += `${m} ${u}=${x.status} `; } }
  check("customer is blocked (403) from every owner API endpoint", allBlocked, detail);
  allBlocked = true; detail = "";
  for (const [m, u, b] of adminEndpoints) { const x = await anon.req(m, u, b); if (x.status !== 401) { allBlocked = false; detail += `${m} ${u}=${x.status} `; } }
  check("signed-out visitor is blocked (401) from every owner API endpoint", allBlocked, detail);
  r = await cust.get("/admin/"); check("customer cannot load the owner panel page", r.status === 403 && !r.text.includes("Management system"));
  r = await cust.get("/admin/admin.js"); check("customer cannot load owner panel scripts", r.status === 403 && !r.text.includes("OWN"));
  r = await cust.get("/admin/preview.html"); check("customer cannot load the preview page", r.status === 403);
  r = await anon.get("/admin/"); check("signed-out visitor is redirected away from the owner panel", r.status === 302 && /\/account/.test(r.headers.get("location")));
  r = await cust.put("/api/auth/me", { role: "owner" }); check("no endpoint lets a customer change their own role", r.status === 404 || r.status === 405 || r.status === 403);
  { const d = require("better-sqlite3")(env.DB_PATH, { readonly: true }); const u = d.prepare("SELECT role FROM users WHERE email='cara@example.com'").get(); d.close(); check("customer is still a customer in the database", u.role === "customer"); }
  r = await owner.get("/admin/"); check("owner can load the owner panel", r.status === 200 && r.text.includes("Management system"));
  r = await owner.get("/api/owner/summary"); check("owner can call owner API", r.status === 200 && r.json.counts);

  section("Media upload security");
  r = await owner.req("POST", "/api/owner/media", undefined, { raw: Buffer.from("<svg onload=alert(1)></svg>"), headers: { "X-Filename": "x.png" } }); check("fake image / SVG is rejected", r.status === 400);
  r = await owner.req("POST", "/api/owner/media", undefined, { raw: Buffer.from("#!/bin/sh\necho hi"), headers: { "X-Filename": "evil.png" } }); check("script renamed to .png is rejected", r.status === 400);
  r = await owner.req("POST", "/api/owner/media", undefined, { raw: PNG, headers: { "X-Filename": "../../etc/passwd.png" } }); check("real PNG uploads", r.status === 201 && /^\/uploads\/[a-f0-9]{32}\.png$/.test(r.json.media.url), r.text);
  const img = r.json?.media?.url;
  r = await cust.req("POST", "/api/owner/media", undefined, { raw: PNG }); check("customer cannot upload", r.status === 403);
  r = await anon.get(img); check("uploaded image is served with nosniff", r.status === 200 && r.headers.get("x-content-type-options") === "nosniff" && r.headers.get("content-type") === "image/png");
  r = await anon.get("/uploads/../data/test.sqlite"); check("path traversal cannot reach the database", !r.text.startsWith("SQLite"));

  section("3 & 4. Design Studio → publish to website");
  const vehicle = { name: "DarZ Ranger X", category: "Utes", model: "Ranger X 4x4", summary: "Dual-cab built for the long way round.", description: "Para one.\n\nPara two <script>alert(1)</script>",
    priceMode: "price", priceAud: 62990, colour: "#a9b18c", images: [img],
    materials: [{ name: "High-strength steel", description: "Chassis rails", usedIn: "Chassis" }, { name: "Aluminium", description: "", usedIn: "Bonnet, wheels" }, { name: "", description: "dropped" }],
    specs: [{ group: "Engine", label: "Engine", value: "3.0L turbo diesel" }, { group: "Capability", label: "Towing capacity", value: "3,500 kg" }],
    components: [{ name: "Bull bar", description: "Front protection", optional: true }] };
  r = await owner.post("/api/owner/products", { name: "" }); check("design without a name is rejected clearly", r.status === 400 && /name/i.test(r.json.error));
  r = await owner.post("/api/owner/products", { ...vehicle, images: ["/uploads/" + "0".repeat(32) + ".png"] }); check("image that is not in the library is rejected", r.status === 400);
  r = await owner.post("/api/owner/products", { ...vehicle, images: ["https://evil.example/x.png"] }); check("external image URL is not accepted", r.status === 201 && r.json.product.images.length === 0 || r.status === 400);
  if (r.status === 201) await owner.del("/api/owner/products/" + r.json.product.id);
  r = await owner.post("/api/owner/products", vehicle); check("create a vehicle design (saved as draft)", r.status === 201 && r.json.product.status === "draft", r.text);
  const P = r.json.product;
  check("materials saved (blank one dropped)", P.materials.length === 2 && P.materials[0].name === "High-strength steel");
  check("price saved in AUD", P.priceAud === 62990);
  check("slug auto-created from name", P.slug === "darz-ranger-x", P.slug);
  r = await anon.get("/api/products"); check("draft is NOT in the public product list", r.json.products.length === 0);
  r = await anon.get("/api/products/" + P.slug); check("draft product page is NOT public (404)", r.status === 404);
  r = await owner.get("/api/owner/products/" + P.id); check("owner can reopen the draft", r.json.product.name === "DarZ Ranger X");
  r = await owner.put("/api/owner/products/" + P.id, { ...vehicle, summary: "Edited summary" }); check("saving a draft works", r.status === 200 && r.json.product.summary === "Edited summary");
  r = await owner.post(`/api/owner/products/${P.id}/publish`); check("publish works", r.status === 200 && r.json.product.status === "published");
  r = await anon.get("/api/products/" + P.slug);
  check("published product page is public with name, description, images, materials, specs, price", r.status === 200 && r.json.product.name && r.json.product.description && r.json.product.images[0] === img && r.json.product.materials.length === 2 && r.json.product.specs.length === 2 && r.json.product.priceAud === 62990);
  r = await anon.get("/api/products"); check("it appears in the public product list", r.json.products.some(p => p.slug === P.slug));
  r = await anon.get("/api/products?category=utes"); check("it appears under its category", r.json.products.length === 1);
  r = await anon.get("/api/site"); check("category appears in website navigation data", r.json.categories.some(c => c.slug === "utes" && c.count === 1));
  r = await owner.put("/api/owner/products/" + P.id, { ...vehicle, priceAud: 64990, name: "DarZ Ranger X Edition" }); check("editing a published product saves", r.status === 200 && /public website/.test(r.json.message));
  r = await anon.get("/api/products/" + P.slug); check("edit shows on the public website immediately", r.json.product.priceAud === 64990 && r.json.product.name === "DarZ Ranger X Edition");
  r = await owner.patch(`/api/owner/products/${P.id}/price`, { priceMode: "poa" }); check("price can be changed to Price on application", r.status === 200 && r.json.product.priceMode === "poa");
  r = await owner.patch(`/api/owner/products/${P.id}/price`, { priceMode: "coming_soon" }); check("price can be changed to Coming soon", r.json.product.priceMode === "coming_soon");
  r = await owner.patch(`/api/owner/products/${P.id}/price`, { priceMode: "price", priceAud: -5 }); check("negative price rejected", r.status === 400);
  r = await owner.patch(`/api/owner/products/${P.id}/price`, { priceMode: "price", priceAud: 61000.5 }); check("price can be edited again", r.json.product.priceAud === 61000.5);
  r = await owner.post(`/api/owner/products/${P.id}/duplicate`); check("duplicate creates a private draft copy", r.status === 201 && r.json.product.status === "draft" && r.json.product.name.endsWith("(copy)") && r.json.product.slug !== P.slug);
  const dupId = r.json.product.id;
  r = await owner.post("/api/owner/products", { name: "Bull Bar", category: "Bull bars", priceMode: "price" }); const bb = r.json.product;
  r = await owner.post(`/api/owner/products/${bb.id}/publish`); check("cannot publish a product that needs a price", r.status === 400 && /price/i.test(r.json.error));
  r = await owner.post("/api/owner/products", { name: "Engine X", category: "Engines", priceMode: "poa", specs: [{ label: "Displacement", value: "3.0L" }] }); check("non-vehicle product with its own specs saves", r.status === 201 && r.json.product.specs[0].label === "Displacement");
  r = await owner.post("/api/owner/products", { name: "Bad Slug", slug: "Bad Slug!" }); check("invalid web address rejected", r.status === 400);
  r = await owner.post("/api/owner/products", { name: "Other", slug: P.slug }); check("duplicate web address rejected", r.status === 409);
  r = await owner.post(`/api/owner/products/${P.id}/unpublish`); check("unpublish works", r.status === 200 && r.json.product.status === "draft");
  r = await anon.get("/api/products/" + P.slug); check("unpublished product is private again", r.status === 404);
  r = await owner.del("/api/owner/media/" + (await owner.get("/api/owner/media")).json.media[0].id); check("image in use cannot be deleted", r.status === 409);
  r = await owner.post(`/api/owner/products/${P.id}/publish`); check("re-publish works", r.status === 200);
  r = await owner.del("/api/owner/products/" + dupId); check("delete a design", r.status === 200);
  r = await owner.get("/api/owner/products/" + dupId); check("deleted design is gone", r.status === 404);

  section("5. Page Manager");
  r = await owner.post("/api/owner/pages", { title: "Hacky", slug: "admin" }); check("reserved address (admin) rejected", r.status === 400);
  r = await owner.post("/api/owner/pages", { title: "Hacky", blocks: [{ type: "button", label: "x", href: "javascript:alert(1)" }] }); check("javascript: link rejected", r.status === 400);
  const pageBody = { title: "Dealer Network", layout: "wide", navLocation: "main", navLabel: "Dealers", navOrder: 5, blocks: [{ type: "heading", text: "Find a DarZ dealer", level: 1 }, { type: "paragraph", text: "We are growing." }, { type: "image", src: img, alt: "x" }, { type: "button", label: "Contact", href: "/contact" }, { type: "products", title: "Our utes", category: "Utes", ids: [], limit: 6 }, { type: "specs", title: "Facts", rows: [{ label: "Founded", value: "2026" }] }, { type: "divider" }, { type: "script", text: "x" }] };
  r = await owner.post("/api/owner/pages", pageBody); check("create a page", r.status === 201 && r.json.page.slug === "dealer-network" && r.json.page.blocks.length === 7, r.text);
  const PG = r.json.page;
  r = await anon.get("/api/pages/" + PG.slug); check("draft page is NOT public", r.status === 404);
  r = await owner.post(`/api/owner/pages/${PG.id}/publish`); check("publish a page", r.status === 200);
  r = await anon.get("/api/pages/" + PG.slug); check("published page is public with its content and products", r.status === 200 && r.json.page.blocks.length === 7 && Array.isArray(r.json.products));
  r = await anon.get("/api/site"); check("page appears in main navigation, not footer", r.json.nav.main.some(l => l.href === "/dealer-network" && l.label === "Dealers") && !r.json.nav.footer.length);
  r = await owner.put("/api/owner/pages/" + PG.id, { ...pageBody, navLocation: "both", title: "Dealer Network 2", blocks: pageBody.blocks.slice(0, 2) }); check("edit a page", r.status === 200 && r.json.page.title === "Dealer Network 2");
  r = await anon.get("/api/site"); check("navigation placement updated (main + footer)", r.json.nav.footer.length === 1 && r.json.nav.main.length === 1);
  r = await anon.get("/api/pages/" + PG.slug); check("edit visible on public page", r.json.page.blocks.length === 2);
  r = await owner.post(`/api/owner/pages/${PG.id}/duplicate`); check("duplicate a page (private, not in menus)", r.status === 201 && r.json.page.status === "draft" && r.json.page.navLocation === "none");
  const pdup = r.json.page.id;
  r = await owner.post(`/api/owner/pages/${PG.id}/unpublish`); r = await anon.get("/api/pages/" + PG.slug); check("unpublish a page", r.status === 404);
  await owner.post(`/api/owner/pages/${PG.id}/publish`);
  r = await owner.post("/api/owner/pages", { title: "Keep Me", blocks: [{ type: "paragraph", text: "persist" }] }); const keep = r.json.page; await owner.post(`/api/owner/pages/${keep.id}/publish`);
  r = await owner.del("/api/owner/pages/" + pdup); check("delete a page", r.status === 200);
  r = await owner.del("/api/owner/pages/" + PG.id); check("delete the published page", r.status === 200);
  r = await anon.get("/api/pages/" + PG.slug); check("deleted page is gone from the public site", r.status === 404);

  section("Enquiries, customers, settings");
  r = await anon.post("/api/enquiries", { name: "Pat", email: "pat@example.com", topic: "Product enquiry", message: "Hello" }); check("public can send an enquiry", r.status === 200);
  r = await owner.get("/api/owner/enquiries"); check("owner sees the enquiry", r.json.enquiries.length === 1 && r.json.enquiries[0].status === "new");
  const eid = r.json.enquiries[0].id;
  r = await owner.patch("/api/owner/enquiries/" + eid, { status: "handled" }); check("mark handled", r.status === 200);
  r = await owner.get("/api/owner/users"); check("owner sees customer accounts (no password data)", r.json.users.some(u => u.email === "cara@example.com") && !JSON.stringify(r.json).includes("password"));
  const ownerId = r.json.users.find(u => u.role === "owner").id, caraId = r.json.users.find(u => u.email === "cara@example.com").id;
  r = await owner.del("/api/owner/users/" + ownerId); check("owner account cannot be deleted", r.status === 403);
  r = await owner.put("/api/owner/settings", { slogan: "So smooth you can see the starz", announcement: "New ute live", contact_email: "hi@darz.test" }); check("settings save", r.status === 200);
  r = await anon.get("/api/site"); check("settings show on the public site data", r.json.settings.announcement === "New ute live" && r.json.settings.contactEmail === "hi@darz.test");
  r = await anon.post("/api/configurations", { configuration: { a: 1 } }); check("saving a configuration requires sign-in", r.status === 401);

  section("9. Persistence after restarting the server");
  const ownerCookie = owner.cookie;
  await stop(); await start();
  const o2 = new Client(); o2.cookie = ownerCookie;
  r = await o2.get("/api/auth/me"); check("owner session survives a restart", r.json.user?.role === "owner");
  r = await anon.get("/api/products/" + P.slug); check("published product still public after restart", r.status === 200 && r.json.product.materials.length === 2 && r.json.product.priceAud === 61000.5);
  r = await anon.get("/api/pages/" + keep.slug); check("published page still public after restart", r.status === 200);
  r = await anon.get(img); check("uploaded image still served after restart", r.status === 200);
  const c3 = new Client(); r = await c3.post("/api/auth/login", { email: "cara@example.com", password: PW }); check("customer account still works after restart", r.status === 200);
  const o3 = new Client(); r = await o3.post("/api/auth/login", { email: "owner@darz.test", password: PW }); check("owner can sign in again after restart", r.status === 200);
  r = await o3.get("/api/owner/settings"); check("settings persisted", r.json.settings.announcement === "New ute live");
  await o3.getCsrf(); r = await o3.del("/api/owner/users/" + caraId); check("owner can delete a customer account", r.status === 200);

  await stop();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error("TEST CRASH:", e); try { await stop(); } catch { /* ignore */ } process.exit(1); });
