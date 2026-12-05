// Owner-only API. Every route sits behind requireOwner, which re-checks the role in the database.
const express = require("express");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { db, UPLOAD_DIR, DATA_DIR, SETTING_DEFAULTS, getSettings } = require("./db");
const { requireOwner } = require("./auth");
const C = require("./content");
const sanitizeHtml = require("sanitize-html");

const router = express.Router();
router.use(requireOwner);
const now = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const idOf = req => { const n = Number(req.params.id); return Number.isInteger(n) ? n : -1; };

function uniqueSlug(table, base, excludeId = 0) {
  const root = base || "item";
  let slug = root, n = 2;
  const taken = s => db.prepare(`SELECT id FROM ${table} WHERE slug = ? AND id != ?`).get(s, excludeId);
  while (taken(slug) || (table === "pages" && C.RESERVED_SLUGS.has(slug))) slug = `${root.slice(0, 55)}-${n++}`;
  return slug;
}
const missingImages = images => images.filter(i => !db.prepare("SELECT 1 FROM media WHERE filename = ?").get(i.replace("/uploads/", "")));

// ---------- Printful integration (owner-only; token never leaves the server) ----------
const PRINTFUL_STORE_ID = process.env.PRINTFUL_STORE_ID || "19178167";
async function printfulRequest(endpoint) {
  const token = process.env.PRINTFUL_API_TOKEN;
  if (!token) {
    const error = new Error("Printful isn't connected yet. Add PRINTFUL_API_TOKEN to the server environment.");
    error.status = 503;
    throw error;
  }
  const response = await fetch("https://api.printful.com" + endpoint, {
    headers: { Authorization: `Bearer ${token}`, "X-PF-Store-Id": PRINTFUL_STORE_ID },
    signal: AbortSignal.timeout(15000)
  });
  let data = {};
  try { data = await response.json(); } catch { /* handled below */ }
  if (!response.ok) {
    const message = typeof data.result === "string" ? data.result : data.error?.message;
    const error = new Error(message || `Printful returned HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}
const printfulFail = (res, error) => {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 502;
  res.status(status).json({ error: error.name === "TimeoutError" ? "Printful took too long to respond. Try again." : error.message || "Couldn't reach Printful." });
};

async function savePrintfulThumbnail(rawUrl) {
  let url;
  try { url = new URL(String(rawUrl || "")); } catch { return ""; }
  if (url.protocol !== "https:" || url.hostname !== "files.cdn.printful.com") return "";
  const response = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: "error" });
  if (!response.ok) return "";
  const type = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[type];
  if (!ext) return "";
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > 8 * 1024 * 1024) return "";
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return "";
  const filename = crypto.randomBytes(16).toString("hex") + "." + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), bytes, { flag: "wx" });
  db.prepare("INSERT INTO media (filename,original_name,mime,size) VALUES (?,?,?,?)")
    .run(filename, "Printful product image", type, bytes.length);
  return "/uploads/" + filename;
}

async function printfulPost(endpoint, body) {
  const token = process.env.PRINTFUL_API_TOKEN;
  if (!token) {
    const error = new Error("Printful isn't connected yet. Add PRINTFUL_API_TOKEN to the server environment.");
    error.status = 503;
    throw error;
  }
  const response = await fetch("https://api.printful.com" + endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "X-PF-Store-Id": PRINTFUL_STORE_ID,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const message = typeof data.result === "string" ? data.result : data.error?.message;
    const error = new Error(message || `Printful returned HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

async function savePrintfulMockup(rawUrl, label) {
  let url;
  try { url = new URL(String(rawUrl || "")); } catch { return ""; }
  if (url.protocol !== "https:" || url.hostname !== "printful-upload.s3-accelerate.amazonaws.com") return "";
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "error" });
  if (!response.ok) return "";
  const type = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" })[type];
  if (!ext) return "";
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > 8 * 1024 * 1024) return "";
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return "";
  const filename = crypto.randomBytes(16).toString("hex") + "." + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), bytes, { flag: "wx" });
  db.prepare("INSERT INTO media (filename,original_name,mime,size) VALUES (?,?,?,?)")
    .run(filename, `DarZ Printful mockup — ${String(label || "view").slice(0, 80)}`, type, bytes.length);
  return "/uploads/" + filename;
}

router.get("/printful/status", async (req, res) => {
  if (!process.env.PRINTFUL_API_TOKEN) return res.json({ connected: false, storeId: PRINTFUL_STORE_ID, message: "Private token is not configured on this server." });
  try {
    const [stores, products] = await Promise.all([
      printfulRequest("/stores"),
      printfulRequest("/store/products")
    ]);
    const store = (stores.result || []).find(s => String(s.id) === String(PRINTFUL_STORE_ID));
    if (!store) return res.status(409).json({ connected: false, storeId: PRINTFUL_STORE_ID, message: "The token works, but the configured DarZ Wear store wasn't found." });
    res.json({ connected: true, store: { id: store.id, name: store.name, type: store.type }, productCount: (products.result || []).length });
  } catch (error) { printfulFail(res, error); }
});

router.get("/printful/synced", async (req, res) => {
  try {
    const data = await printfulRequest("/store/products");
    const imported = new Map(db.prepare("SELECT printful_product_id, local_product_id FROM printful_product_links").all().map(r => [String(r.printful_product_id), Number(r.local_product_id)]));
    res.json({ products: (data.result || []).map(p => ({ id: p.id, name: p.name, variants: p.variants || 0, synced: p.synced || 0, thumbnail: p.thumbnail_url || p.thumbnail || "", importedProductId: imported.get(String(p.id)) || null })) });
  } catch (error) { printfulFail(res, error); }
});

router.post("/printful/import/:id", async (req, res) => {
  const printfulId = String(req.params.id || "");
  if (!/^\d{1,12}$/.test(printfulId)) return bad(res, "Invalid Printful product ID.");
  const existing = db.prepare("SELECT local_product_id FROM printful_product_links WHERE printful_product_id = ?").get(printfulId);
  if (existing) return res.json({ product: getProduct(existing.local_product_id), alreadyImported: true, message: "This Printful product is already in DarZ." });
  try {
    const data = await printfulRequest("/store/products/" + encodeURIComponent(printfulId));
    const detail = data.result || {};
    const syncProduct = detail.sync_product || detail;
    const variants = Array.isArray(detail.sync_variants) ? detail.sync_variants : [];
    if (!syncProduct.id || !syncProduct.name) return bad(res, "Printful returned incomplete product details. Refresh the list and try again.", 502);
    if (!variants.length) return bad(res, "This Printful product has no synced variants yet. Finish syncing it in Printful, then try again.");
    const name = String(syncProduct.name).trim().slice(0, 120) || "DarZ Wear product";
    const slug = uniqueSlug("products", C.slugify(name));
    const sizes = [...new Set(variants.map(v => v.size || v.name).filter(Boolean))];
    const colours = [...new Set(variants.map(v => v.color || v.color_name).filter(Boolean))];
    const thumbnailUrl = String(syncProduct.thumbnail_url || syncProduct.thumbnail || "");
    let localImage = "";
    try { localImage = await savePrintfulThumbnail(thumbnailUrl); } catch { /* image is optional; variant data is still imported */ }
    const specs = [
      ...(sizes.length ? [{label:"Available sizes",value:sizes.join(", "),group:"Fit & sizing"}] : []),
      ...(colours.length ? [{label:"Available colours",value:colours.join(", "),group:"Product details"}] : []),
      {label:"Printful variants",value:String(variants.length),group:"Printful fulfilment"}
    ];
    const stamp = now();
    const create = db.transaction(() => {
      const result = db.prepare("INSERT INTO products (slug,name,category,model,summary,description,status,price_mode,price_aud,colour,images_json,materials_json,specs_json,components_json,created_at,updated_at) VALUES (?,?,?,?,?, ?,'draft','coming_soon',NULL,'#aeb6c0',?,?,?, ?, ?, ?)")
        .run(slug,name,"DarZ Wear","Gildan 5000","Imported from your connected Printful store. Check the product details and confirm retail pricing before publishing.","This product is connected to Printful for fulfilment. Its Printful image and variant identifiers have been imported; confirm the retail price before publishing.",JSON.stringify(localImage ? [localImage] : []),JSON.stringify([{name:"Cotton",description:"Check the garment composition for the selected colour.",usedIn:"Main shirt body"}]),JSON.stringify(specs),JSON.stringify([{name:"Printful fulfilment",description:"Printful sync variant IDs are stored for future order submission.",optional:false}]),stamp,stamp);
      db.prepare("INSERT INTO printful_product_links (printful_product_id,local_product_id,thumbnail_url,variants_json) VALUES (?,?,?,?)").run(String(syncProduct.id),Number(result.lastInsertRowid),thumbnailUrl,JSON.stringify(variants));
      return Number(result.lastInsertRowid);
    });
    const localId = create();
    res.status(201).json({ product:getProduct(localId), message:localImage ? "Imported as a private draft with its Printful image and variant data." : "Imported as a private draft with variant data. The Printful image could not be copied automatically." });
  } catch (error) { printfulFail(res, error); }
});

router.post("/printful/refresh/:id", async (req, res) => {
  const printfulId = String(req.params.id || "");
  if (!/^\d{1,12}$/.test(printfulId)) return bad(res, "Invalid Printful product ID.");
  const link = db.prepare("SELECT * FROM printful_product_links WHERE printful_product_id=?").get(printfulId);
  if (!link) return bad(res, "This Printful product has not been imported into DarZ.", 404);
  try {
    const data = await printfulRequest("/store/products/" + encodeURIComponent(printfulId));
    const detail = data.result || {};
    const syncProduct = detail.sync_product || detail;
    const variants = Array.isArray(detail.sync_variants) ? detail.sync_variants : [];
    if (!variants.length) return bad(res, "Printful did not return any synced variants. No DarZ data was changed.", 502);
    const sizes = [...new Set(variants.map(v => v.size || v.name).filter(Boolean))];
    const colours = [...new Set(variants.map(v => v.color || v.color_name).filter(Boolean))];
    const thumbnailUrl = String(syncProduct.thumbnail_url || syncProduct.thumbnail || link.thumbnail_url || "");
    const local = db.prepare("SELECT * FROM products WHERE id=?").get(link.local_product_id);
    if (!local) return bad(res, "The linked DarZ product no longer exists.", 404);
    let images = [];
    try { images = JSON.parse(local.images_json || "[]"); } catch {}
    if (!images.length && thumbnailUrl) {
      try {
        const localImage = await savePrintfulThumbnail(thumbnailUrl);
        if (localImage) images = [localImage];
      } catch { /* keep existing image list empty; variants still refresh */ }
    }
    let specs = [];
    try { specs = JSON.parse(local.specs_json || "[]"); } catch {}
    specs = specs.filter(s => !["Available sizes","Available colours","Printful variants"].includes(s.label));
    if (sizes.length) specs.push({label:"Available sizes",value:sizes.join(", "),group:"Fit & sizing"});
    if (colours.length) specs.push({label:"Available colours",value:colours.join(", "),group:"Product details"});
    specs.push({label:"Printful variants",value:String(variants.length),group:"Printful fulfilment"});
    db.transaction(() => {
      db.prepare("UPDATE products SET images_json=?,specs_json=?,updated_at=? WHERE id=?")
        .run(JSON.stringify(images),JSON.stringify(specs),now(),link.local_product_id);
      db.prepare("UPDATE printful_product_links SET thumbnail_url=?,variants_json=? WHERE printful_product_id=?")
        .run(thumbnailUrl,JSON.stringify(variants),printfulId);
    })();
    res.json({product:getProduct(link.local_product_id),variantCount:variants.length,imageImported:images.length>0,message:"DarZ product details refreshed from Printful."});
  } catch (error) { printfulFail(res, error); }
});

router.post("/printful/mockups/:id", async (req, res) => {
  const printfulId = String(req.params.id || "");
  if (!/^\d{1,12}$/.test(printfulId)) return bad(res, "Invalid Printful product ID.");
  const link = db.prepare("SELECT * FROM printful_product_links WHERE printful_product_id=?").get(printfulId);
  if (!link) return bad(res, "Import this Printful product into DarZ before generating mockups.", 404);
  try {
    const detailResponse = await printfulRequest("/store/products/" + encodeURIComponent(printfulId));
    const variants = detailResponse.result?.sync_variants || [];
    if (!variants.length) return bad(res, "Printful returned no synced variants.", 502);
    const productId = Number(variants.find(v => Number(v.product?.product_id) > 0)?.product?.product_id || 0);
    if (!productId) return bad(res, "Printful did not provide a catalogue product ID for these variants.", 502);

    const colours = new Map();
    for (const v of variants) {
      const colour = String(v.color || v.color_name || "").trim();
      const catalogVariantId = Number(v.variant_id || 0);
      if (!colour || !Number.isSafeInteger(catalogVariantId) || catalogVariantId <= 0 || colours.has(colour)) continue;
      const front = v.files?.find(f => f.type === "default")?.preview_url;
      const back = v.files?.find(f => f.type === "back")?.preview_url;
      if (front && back) colours.set(colour, { variantId: catalogVariantId, front, back });
    }
    const selected = [...colours.entries()];
    if (!selected.length) return bad(res, "No colour variants had both front and back print files available.", 502);

    const position = { area_width: 1800, area_height: 2400, width: 1800, height: 2400, top: 0, left: 0 };
    const taskResponse = await printfulPost(`/mockup-generator/create-task/${productId}`, {
      variant_ids: selected.map(([, v]) => v.variantId),
      format: "jpg",
      width: 1200,
      option_groups: ["Men's 2"],
      options: ["Front", "Back"],
      files: [
        { placement: "front", image_url: selected[0][1].front, position },
        { placement: "back", image_url: selected[0][1].back, position }
      ]
    });
    const taskKey = taskResponse.result?.task_key;
    if (!taskKey) return bad(res, "Printful did not return a mockup task key.", 502);

    let task = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      const check = await printfulRequest("/mockup-generator/task?task_key=" + encodeURIComponent(taskKey));
      task = check.result || null;
      if (task?.status === "completed" || task?.status === "failed") break;
    }
    if (task?.status !== "completed") {
      return res.status(502).json({ error: task?.status === "failed" ? "Printful could not generate these mockups." : "Printful is still generating mockups. Try again in a moment.", taskKey, status: task?.status || "pending" });
    }

    const images = [];
    const addMockup = (rawUrl, fallbackLabel) => {
      if (!rawUrl || images.some(x => x.rawUrl === rawUrl)) return;
      const filename = String(rawUrl).split("?")[0].split("/").pop() || "";
      const detected = filename.match(/-(front|back)-/i)?.[1]?.toLowerCase();
      images.push({ rawUrl, label: detected || String(fallbackLabel || "view").toLowerCase() });
    };
    for (const mockup of task.mockups || []) {
      addMockup(mockup.mockup_url, mockup.placement);
      for (const extra of mockup.extra || []) addMockup(extra.url, extra.title || extra.option || "view");
    }
    if (!images.length) return bad(res, "Printful completed the task but returned no mockup images.", 502);

    const local = db.prepare("SELECT * FROM products WHERE id=?").get(link.local_product_id);
    if (!local) return bad(res, "The linked DarZ product no longer exists.", 404);
    let saved = [];
    for (const image of images) {
      const localUrl = await savePrintfulMockup(image.rawUrl, image.label);
      if (localUrl) saved.push(localUrl);
    }
    if (!saved.length) return bad(res, "Printful generated the mockups, but DarZ could not download them. Try again.", 502);
    let existing = [];
    try { existing = JSON.parse(local.images_json || "[]"); } catch {}
    const merged = [...new Set([...(Array.isArray(existing) ? existing : []), ...saved])];
    db.prepare("UPDATE products SET images_json=?,updated_at=? WHERE id=?")
      .run(JSON.stringify(merged), now(), link.local_product_id);
    res.json({
      productId: link.local_product_id,
      colourCount: selected.length,
      mockupCount: saved.length,
      images: saved,
      message: `Saved ${saved.length} Printful mockup images across ${selected.length} colours to the DarZ Media Library and product gallery.`
    });
  } catch (error) { printfulFail(res, error); }
});

router.get("/printful/catalog", async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase().slice(0, 100);
  if (q.length < 2) return bad(res, "Enter at least 2 characters to search the Printful catalogue.");
  try {
    const data = await printfulRequest("/products");
    const products = (data.result || []).filter(p =>
      [p.title, p.brand, p.model, p.type_name].some(v => String(v || "").toLowerCase().includes(q))
    ).slice(0, 30).map(p => ({ id: p.id, title: p.title, brand: p.brand, model: p.model, typeName: p.type_name, image: p.image, variantCount: p.variant_count }));
    res.json({ products });
  } catch (error) { printfulFail(res, error); }
});

router.get("/printful/catalog/:id", async (req, res) => {
  const id = String(req.params.id || "");
  if (!/^\d{1,10}$/.test(id)) return bad(res, "Invalid Printful catalogue product ID.");
  try {
    const data = await printfulRequest(`/products/${id}`);
    const p = data.result?.product || data.result;
    const variants = data.result?.variants || [];
    res.json({ product: { id: p.id, title: p.title, brand: p.brand, model: p.model, image: p.image, files: p.files || [], variants: variants.map(v => ({ id: v.id, name: v.name, size: v.size, color: v.color, colorCode: v.color_code, price: v.price, inStock: v.in_stock })) } });
  } catch (error) { printfulFail(res, error); }
});

// ---------- Overview ----------
router.get("/summary", (req, res) => {
  const c = sql => db.prepare(sql).get().c;
  res.json({
    counts: {
      productsPublished: c("SELECT COUNT(*) c FROM products WHERE status='published'"),
      productsDraft: c("SELECT COUNT(*) c FROM products WHERE status='draft'"),
      pagesPublished: c("SELECT COUNT(*) c FROM pages WHERE status='published'"),
      pagesDraft: c("SELECT COUNT(*) c FROM pages WHERE status='draft'"),
      customers: c("SELECT COUNT(*) c FROM users WHERE role='customer'"),
      enquiriesNew: c("SELECT COUNT(*) c FROM enquiries WHERE status='new'"),
      enquiriesTotal: c("SELECT COUNT(*) c FROM enquiries"),
      media: c("SELECT COUNT(*) c FROM media")
    },
    recentEnquiries: db.prepare("SELECT id,name,email,topic,message,status,created_at FROM enquiries ORDER BY id DESC LIMIT 5").all(),
    recentProducts: db.prepare("SELECT id,name,category,status,updated_at FROM products ORDER BY updated_at DESC, id DESC LIMIT 5").all()
  });
});

// ---------- Products / designs ----------
const getProduct = id => C.productFromRow(db.prepare("SELECT * FROM products WHERE id = ?").get(id));
const withPrintfulCount = p => {
  const row = db.prepare("SELECT variants_json FROM printful_product_links WHERE local_product_id=?").get(p.id);
  let variants = [];
  try { variants = JSON.parse(row?.variants_json || "[]"); } catch { variants = []; }
  return { ...p, printfulVariantCount: variants.filter(v => v && v.id != null).length };
};
router.get("/products", (req, res) => res.json({ products: db.prepare("SELECT * FROM products ORDER BY updated_at DESC, id DESC").all().map(C.productFromRow).map(withPrintfulCount) }));
router.get("/products/:id", (req, res) => { const p = getProduct(idOf(req)); p ? res.json({ product: withPrintfulCount(p) }) : bad(res, "Design not found.", 404); });
router.get("/products/:id/printful-preview", (req, res) => {
  const id = idOf(req);
  const p = db.prepare("SELECT id,name,status FROM products WHERE id=?").get(id);
  if (!p) return bad(res, "Design not found.", 404);
  const link = db.prepare("SELECT printful_product_id,variants_json FROM printful_product_links WHERE local_product_id=?").get(id);
  if (!link) return bad(res, "This product is not linked to Printful.", 404);
  let raw = [];
  try { raw = JSON.parse(link.variants_json || "[]"); } catch { return bad(res, "Saved Printful variants could not be read.", 500); }
  const variants = raw.filter(v => v && v.id != null).map(v => ({
    syncVariantId: Number(v.id),
    size: String(v.size || "").slice(0,40),
    colour: String(v.color || v.color_name || "").slice(0,60),
    name: String(v.name || "").slice(0,120),
    synced: v.synced !== false
  })).filter(v => Number.isSafeInteger(v.syncVariantId) && v.syncVariantId > 0);
  res.json({ product: { id:p.id, name:p.name, status:p.status }, printfulProductId:link.printful_product_id, variants });
});

router.post("/products", (req, res) => {
  const { value: v, error } = C.cleanProduct(req.body);
  if (error) return bad(res, error);
  if (missingImages(v.images).length) return bad(res, "One of the images is not in the Media Library.");
  if (v.slug && db.prepare("SELECT 1 FROM products WHERE slug = ?").get(v.slug)) return bad(res, "That web address is already used by another product.", 409);
  const slug = v.slug || uniqueSlug("products", C.slugify(v.name));
  const r = db.prepare(`INSERT INTO products (slug,name,category,model,summary,description,status,price_mode,price_aud,colour,images_json,materials_json,specs_json,components_json)
    VALUES (?,?,?,?,?,?,'draft',?,?,?,?,?,?,?)`).run(slug, v.name, v.category, v.model, v.summary, v.description, v.priceMode, v.priceAud, v.colour,
    JSON.stringify(v.images), JSON.stringify(v.materials), JSON.stringify(v.specs), JSON.stringify(v.components));
  res.status(201).json({ product: getProduct(r.lastInsertRowid), message: "Draft saved." });
});

router.put("/products/:id", (req, res) => {
  const id = idOf(req), cur = getProduct(id);
  if (!cur) return bad(res, "Design not found.", 404);
  const { value: v, error } = C.cleanProduct(req.body);
  if (error) return bad(res, error);
  if (missingImages(v.images).length) return bad(res, "One of the images is not in the Media Library.");
  let slug = v.slug || cur.slug;
  if (db.prepare("SELECT 1 FROM products WHERE slug = ? AND id != ?").get(slug, id)) return bad(res, "That web address is already used by another product.", 409);
  if (cur.status === "published") {
    const problems = C.productPublishProblems({ name: v.name, category: v.category, price_mode: v.priceMode, price_aud: v.priceAud });
    if (problems.length) return bad(res, `A published product needs ${problems.join(" and ")}. Unpublish it first if it is not ready.`);
  }
  db.prepare(`UPDATE products SET slug=?,name=?,category=?,model=?,summary=?,description=?,price_mode=?,price_aud=?,colour=?,images_json=?,materials_json=?,specs_json=?,components_json=?,updated_at=? WHERE id=?`)
    .run(slug, v.name, v.category, v.model, v.summary, v.description, v.priceMode, v.priceAud, v.colour,
      JSON.stringify(v.images), JSON.stringify(v.materials), JSON.stringify(v.specs), JSON.stringify(v.components), now(), id);
  res.json({ product: getProduct(id), message: cur.status === "published" ? "Saved. The public website has been updated." : "Draft saved." });
});

router.patch("/products/:id/price", (req, res) => {
  const id = idOf(req), cur = getProduct(id);
  if (!cur) return bad(res, "Design not found.", 404);
  const { value: v, error } = C.cleanProduct({ ...cur, priceMode: req.body.priceMode, priceAud: req.body.priceAud });
  if (error) return bad(res, error);
  if (cur.status === "published" && C.productPublishProblems({ name: v.name, category: v.category, price_mode: v.priceMode, price_aud: v.priceAud }).length) return bad(res, "Enter a price, or choose Coming soon / Price on application.");
  db.prepare("UPDATE products SET price_mode=?, price_aud=?, updated_at=? WHERE id=?").run(v.priceMode, v.priceAud, now(), id);
  res.json({ product: getProduct(id), message: "Price updated." });
});

router.post("/products/:id/publish", (req, res) => {
  const id = idOf(req), p = db.prepare("SELECT * FROM products WHERE id = ?").get(id);
  if (!p) return bad(res, "Design not found.", 404);
  const problems = C.productPublishProblems(p);
  if (problems.length) return bad(res, `Before publishing, add ${problems.join(" and ")}.`);
  db.prepare("UPDATE products SET status='published', published_at=COALESCE(published_at,?), updated_at=? WHERE id=?").run(now(), now(), id);
  res.json({ product: getProduct(id), message: "Published. It is now live on the website." });
});
router.post("/products/:id/unpublish", (req, res) => {
  const id = idOf(req);
  if (!getProduct(id)) return bad(res, "Design not found.", 404);
  db.prepare("UPDATE products SET status='draft', updated_at=? WHERE id=?").run(now(), id);
  res.json({ product: getProduct(id), message: "Unpublished. It is now private." });
});
router.post("/products/:id/duplicate", (req, res) => {
  const p = getProduct(idOf(req));
  if (!p) return bad(res, "Design not found.", 404);
  const name = `${p.name} (copy)`.slice(0, 120);
  const r = db.prepare(`INSERT INTO products (slug,name,category,model,summary,description,status,price_mode,price_aud,colour,images_json,materials_json,specs_json,components_json)
    VALUES (?,?,?,?,?,?,'draft',?,?,?,?,?,?,?)`).run(uniqueSlug("products", C.slugify(name)), name, p.category, p.model, p.summary, p.description, p.priceMode, p.priceAud, p.colour,
    JSON.stringify(p.images), JSON.stringify(p.materials), JSON.stringify(p.specs), JSON.stringify(p.components));
  res.status(201).json({ product: getProduct(r.lastInsertRowid), message: "Duplicated as a private draft." });
});
router.delete("/products/:id", (req, res) => {
  const r = db.prepare("DELETE FROM products WHERE id = ?").run(idOf(req));
  r.changes ? res.json({ message: "Design deleted." }) : bad(res, "Design not found.", 404);
});

// ---------- Pages ----------
const getPage = id => C.pageFromRow(db.prepare("SELECT * FROM pages WHERE id = ?").get(id));

const BUILTIN_PAGES = [
  ["home", "Home"], ["vehicles", "Vehicles"], ["wear", "DarZ Wear"],
  ["scents", "DarZ Scents"], ["mini", "DarZ Mini"], ["gear", "DarZ Gear"],
  ["mech", "DarZ Mech"], ["carz", "DarZ CarZ"], ["studio", "Design Studio"],
  ["configure", "Configure"], ["about", "About"], ["contact", "Contact"],
  ["support", "Support"], ["products", "Products"]
];

router.get("/pages", (req, res) => {
  const archived = new Set(db.prepare("SELECT slug FROM archived_builtin_pages").all().map(r => r.slug));
  const custom = db.prepare("SELECT * FROM pages ORDER BY updated_at DESC, id DESC").all()
    .map(r => ({ ...C.pageFromRow(r), type: "custom" }));
  const builtins = BUILTIN_PAGES.map(([slug, title]) => ({
    id: `builtin:${slug}`, slug: slug === "home" ? "" : slug, builtinSlug: slug,
    title, type: "builtin", status: "published", navLocation: "none",
    navLabel: "", navOrder: 0, isArchived: archived.has(slug)
  }));
  res.json({ pages: [...custom, ...builtins] });
});

router.post("/builtin-pages/:slug/archive", (req, res) => {
  const slug = req.params.slug;
  if (!BUILTIN_PAGES.some(p => p[0] === slug)) return bad(res, "Built-in page not found.", 404);
  db.prepare("INSERT OR IGNORE INTO archived_builtin_pages (slug) VALUES (?)").run(slug);
  res.json({ message: "Built-in page archived. You can restore it at any time." });
});

router.post("/builtin-pages/:slug/restore", (req, res) => {
  const slug = req.params.slug;
  if (!BUILTIN_PAGES.some(p => p[0] === slug)) return bad(res, "Built-in page not found.", 404);
  db.prepare("DELETE FROM archived_builtin_pages WHERE slug = ?").run(slug);
  res.json({ message: "Built-in page restored." });
});

router.get("/pages/:id", (req, res) => {
  const p = getPage(idOf(req));
  p ? res.json({ page: p }) : bad(res, "Page not found.", 404);
});

router.post("/pages", (req, res) => {
  const body = { ...req.body };
  if (!String(body.slug || "").trim()) body.slug = uniqueSlug("pages", C.slugify(body.title));
  const { value: v, error } = C.cleanPage(body);
  if (error) return bad(res, error);
  if (db.prepare("SELECT 1 FROM pages WHERE slug = ?").get(v.slug)) return bad(res, "Another page already uses that address.", 409);
  const r = db.prepare("INSERT INTO pages (slug,title,layout,blocks_json,status,nav_location,nav_label,nav_order) VALUES (?,?,?,?, 'draft',?,?,?)")
    .run(v.slug, v.title, v.layout, JSON.stringify(v.blocks), v.navLocation, v.navLabel, v.navOrder);
  res.status(201).json({ page: getPage(r.lastInsertRowid), message: "Draft saved." });
});

router.put("/pages/:id", (req, res) => {
  const id = idOf(req), cur = getPage(id);
  if (!cur) return bad(res, "Page not found.", 404);
  const { value: v, error } = C.cleanPage({ ...req.body, slug: req.body.slug || cur.slug });
  if (error) return bad(res, error);
  if (db.prepare("SELECT 1 FROM pages WHERE slug = ? AND id != ?").get(v.slug, id)) return bad(res, "Another page already uses that address.", 409);
  db.prepare("UPDATE pages SET slug=?,title=?,layout=?,blocks_json=?,nav_location=?,nav_label=?,nav_order=?,updated_at=? WHERE id=?")
    .run(v.slug, v.title, v.layout, JSON.stringify(v.blocks), v.navLocation, v.navLabel, v.navOrder, now(), id);
  res.json({ page: getPage(id), message: cur.status === "published" ? "Saved. The public website has been updated." : "Draft saved." });
});

router.post("/pages/:id/publish", (req, res) => {
  const id = idOf(req);
  if (!getPage(id)) return bad(res, "Page not found.", 404);
  db.prepare("UPDATE pages SET status='published', published_at=COALESCE(published_at,?), updated_at=? WHERE id=?").run(now(), now(), id);
  res.json({ page: getPage(id), message: "Published. The page is now live." });
});

router.post("/pages/:id/unpublish", (req, res) => {
  const id = idOf(req);
  if (!getPage(id)) return bad(res, "Page not found.", 404);
  db.prepare("UPDATE pages SET status='draft', updated_at=? WHERE id=?").run(now(), id);
  res.json({ page: getPage(id), message: "Unpublished. The page is now private." });
});

router.post("/pages/:id/duplicate", (req, res) => {
  const p = getPage(idOf(req));
  if (!p) return bad(res, "Page not found.", 404);
  const title = `${p.title} (copy)`.slice(0, 120);
  const r = db.prepare("INSERT INTO pages (slug,title,layout,blocks_json,status,nav_location,nav_label,nav_order) VALUES (?,?,?,?, 'draft','none',?,?)")
    .run(uniqueSlug("pages", C.slugify(title)), title, p.layout, JSON.stringify(p.blocks), p.navLabel, p.navOrder);
  res.status(201).json({ page: getPage(r.lastInsertRowid), message: "Duplicated as a private draft." });
});

router.post("/pages/:id/archive", (req, res) => {
  const id = idOf(req);
  if (!getPage(id)) return bad(res, "Page not found.", 404);
  db.prepare("UPDATE pages SET is_archived=1, updated_at=? WHERE id=?").run(now(), id);
  res.json({ message: "Page archived. Its content is safe and can be restored." });
});

router.post("/pages/:id/restore", (req, res) => {
  const id = idOf(req);
  if (!getPage(id)) return bad(res, "Page not found.", 404);
  db.prepare("UPDATE pages SET is_archived=0, updated_at=? WHERE id=?").run(now(), id);
  res.json({ message: "Page restored." });
});

// Keep old delete requests safe: archive instead of permanently deleting.
router.delete("/pages/:id", (req, res) => {
  const id = idOf(req);
  if (!getPage(id)) return bad(res, "Page not found.", 404);
  db.prepare("UPDATE pages SET is_archived=1, updated_at=? WHERE id=?").run(now(), id);
  res.json({ message: "Page archived. Its content has not been deleted." });
});

// ---------- Media library (images only; type is verified from the file's own bytes) ----------
const detectImage = b => {
  if (b.length > 12 && b[0] === 0x89 && b.toString("ascii", 1, 4) === "PNG") return { ext: "png", mime: "image/png" };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (b.length > 6 && b.toString("ascii", 0, 4) === "GIF8") return { ext: "gif", mime: "image/gif" };
  if (b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
};
const usageMap = () => {
  const texts = [...db.prepare("SELECT name, images_json j FROM products").all().map(r => ({ label: `Product: ${r.name}`, j: r.j })),
    ...db.prepare("SELECT title name, blocks_json j FROM pages").all().map(r => ({ label: `Page: ${r.name}`, j: r.j }))];
  return f => texts.filter(t => t.j.includes(f)).map(t => t.label);
};
router.get("/media", (req, res) => {
  const used = usageMap();
  res.json({ media: db.prepare("SELECT * FROM media ORDER BY id DESC").all().map(m => ({ id: m.id, url: `/uploads/${m.filename}`, name: m.original_name, size: m.size, createdAt: m.created_at, usedBy: used(m.filename) })) });
});
router.post("/media", express.raw({ type: () => true, limit: "8mb" }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) return bad(res, "No file received.");
  const kind = detectImage(buf);
  if (!kind) return bad(res, "Only PNG, JPG, GIF or WebP images can be uploaded.");
  let original = "image";
  try { original = decodeURIComponent(req.get("X-Filename") || "image"); } catch { /* keep default */ }
  original = path.basename(original).replace(/[^\w.\- ]+/g, "_").slice(0, 100) || "image";
  const filename = `${crypto.randomBytes(16).toString("hex")}.${kind.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf, { flag: "wx" });
  const r = db.prepare("INSERT INTO media (filename,original_name,mime,size) VALUES (?,?,?,?)").run(filename, original, kind.mime, buf.length);
  res.status(201).json({ media: { id: Number(r.lastInsertRowid), url: `/uploads/${filename}`, name: original, size: buf.length, usedBy: [] }, message: "Uploaded." });
});
router.delete("/media/:id", (req, res) => {
  const m = db.prepare("SELECT * FROM media WHERE id = ?").get(idOf(req));
  if (!m) return bad(res, "File not found.", 404);
  const used = usageMap()(m.filename);
  if (used.length) return bad(res, `This image is still used by: ${used.join(", ")}. Remove it from there first.`, 409);
  db.prepare("DELETE FROM media WHERE id = ?").run(m.id);
  try { fs.unlinkSync(path.join(UPLOAD_DIR, m.filename)); } catch { /* already gone */ }
  res.json({ message: "Image deleted." });
});


// ---------- Visual Editor (owner-only) ----------
const validVisualKey = v => typeof v === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(v);
const visualFields = new Set(["text", "label", "title", "alt", "href", "src", "styles"]);


function cleanVisualContent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (input.deleted === true) return { deleted: true };
  if (typeof input.html !== "string" || input.html.length > 12000) return null;

  const html = sanitizeHtml(input.html, {
    allowedTags: [
      "a","article","aside","b","blockquote","br","caption","cite","code",
      "dd","del","details","div","dl","dt","em","figcaption","figure",
      "h1","h2","h3","h4","h5","h6","hr","i","img","li","main","ol",
      "p","pre","q","s","section","small","span","strong","sub","summary",
      "sup","table","tbody","td","tfoot","th","thead","tr","u","ul"
    ],
    allowedAttributes: {
      "*": ["class","id","title","role","style","aria-label","aria-hidden",
            "aria-describedby","aria-labelledby"],
      "a": ["href","target","rel"],
      "img": ["src","alt","width","height","loading"]
    },
    allowedStyles: {
      "*": {
        "color": [/^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([0-9.,%\s]+\))$/i],
        "background-color": [/^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([0-9.,%\s]+\))$/i],
        "font-size": [/^[0-9.]+(px|rem|em|%)$/i],
        "font-weight": [/^(normal|bold|[1-9]00)$/i],
        "text-align": [/^(left|right|center|justify)$/i],
        "margin": [/^[0-9a-z.%\s-]+$/i],
        "padding": [/^[0-9a-z.%\s-]+$/i],
        "border-radius": [/^[0-9a-z.%\s-]+$/i],
        "display": [/^(block|inline|inline-block|flex|grid|none)$/i]
      }
    },
    allowedSchemes: ["http","https","mailto","tel"],
    allowProtocolRelative: false
  });

  if (!html.trim()) return null;
  return { html };
}

router.get("/visual-edits/:pageKey", (req, res) => {
  if (!validVisualKey(req.params.pageKey)) return bad(res, "Invalid page key.");
  const rows = db.prepare("SELECT element_key,draft_json,published_json,updated_at,published_at FROM visual_edits WHERE page_key=?")
    .all(req.params.pageKey);
  res.json({ edits: rows.map(r => ({
    elementKey: r.element_key,
    draft: JSON.parse(r.draft_json),
    published: r.published_json ? JSON.parse(r.published_json) : null,
    updatedAt: r.updated_at,
    publishedAt: r.published_at
  })) });
});

router.put("/visual-edits", (req, res) => {
  const { pageKey, elementKey } = req.body || {};
  const content = cleanVisualContent(req.body?.content);
  if (!validVisualKey(pageKey) || !validVisualKey(elementKey) || !content)
    return bad(res, "Invalid page, element or content. Check the supported fields and try again.");

  const json = JSON.stringify(content);
  const save = db.transaction(() => {
    const old = db.prepare("SELECT draft_json FROM visual_edits WHERE page_key=? AND element_key=?").get(pageKey, elementKey);
    if (old) db.prepare("INSERT INTO visual_edit_revisions (page_key,element_key,content_json,revision_type) VALUES (?,?,?,'draft')")
      .run(pageKey, elementKey, old.draft_json);
    db.prepare(`INSERT INTO visual_edits (page_key,element_key,draft_json) VALUES (?,?,?)
      ON CONFLICT(page_key,element_key) DO UPDATE SET draft_json=excluded.draft_json,updated_at=CURRENT_TIMESTAMP`)
      .run(pageKey, elementKey, json);
  });
  save();
  res.json({ message: "Draft saved.", content });
});

router.post("/visual-edits/:pageKey/:elementKey/publish", (req, res) => {
  const { pageKey, elementKey } = req.params;
  if (!validVisualKey(pageKey) || !validVisualKey(elementKey)) return bad(res, "Invalid page or element.");
  const row = db.prepare("SELECT draft_json,published_json FROM visual_edits WHERE page_key=? AND element_key=?").get(pageKey, elementKey);
  if (!row) return bad(res, "No saved draft exists for this element.", 404);
  const publish = db.transaction(() => {
    if (row.published_json) db.prepare("INSERT INTO visual_edit_revisions (page_key,element_key,content_json,revision_type) VALUES (?,?,?,'published')")
      .run(pageKey, elementKey, row.published_json);
    db.prepare("UPDATE visual_edits SET published_json=draft_json,published_at=CURRENT_TIMESTAMP WHERE page_key=? AND element_key=?")
      .run(pageKey, elementKey);
  });
  publish();
  res.json({ message: "Edit published." });
});

router.get("/visual-edits/:pageKey/:elementKey/history", (req, res) => {
  const { pageKey, elementKey } = req.params;
  if (!validVisualKey(pageKey) || !validVisualKey(elementKey)) return bad(res, "Invalid page or element.");
  const revisions = db.prepare("SELECT id,content_json,revision_type,created_at FROM visual_edit_revisions WHERE page_key=? AND element_key=? ORDER BY id DESC LIMIT 50")
    .all(pageKey, elementKey);
  res.json({ revisions: revisions.map(r => ({ id: r.id, content: JSON.parse(r.content_json), type: r.revision_type, createdAt: r.created_at })) });
});


// ---------- Code Studio (owner-only; public frontend files only) ----------
const CODE_ROOT = path.resolve(__dirname, "..", "public");
const CODE_BACKUPS = path.join(DATA_DIR, "code-studio-backups");
const CODE_EXTENSIONS = new Set([".html", ".css", ".js"]);
const CODE_MAX_BYTES = 180 * 1024;
const codeHash = value => crypto.createHash("sha256").update(value).digest("hex");

function cleanCodePath(value) {
  if (typeof value !== "string" || !value || value.length > 300 || value.includes("\\") || value.startsWith("/")) return null;
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith("."))) return null;
  const ext = path.extname(parts[parts.length - 1]).toLowerCase();
  if (!CODE_EXTENSIONS.has(ext)) return null;
  return parts.join("/");
}

function resolveCodeFile(relativePath) {
  const clean = cleanCodePath(relativePath);
  if (!clean) return null;
  let current = CODE_ROOT;
  for (const part of clean.split("/")) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); } catch { return null; }
    if (stat.isSymbolicLink()) return null;
  }
  try {
    const stat = fs.statSync(current);
    if (!stat.isFile() || stat.size > CODE_MAX_BYTES) return null;
    return { absolute: current, stat };
  } catch { return null; }
}

function listCodeFiles(dir = CODE_ROOT, prefix = "") {
  const out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listCodeFiles(full, rel));
    else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      try {
        const stat = fs.statSync(full);
        if (stat.size <= CODE_MAX_BYTES) out.push({ path: rel, size: stat.size, updatedAt: stat.mtime.toISOString() });
      } catch { /* ignore files that disappear during listing */ }
    }
  }
  return out;
}

function saveCodeBackup(relativePath, content) {
  fs.mkdirSync(CODE_BACKUPS, { recursive: true });
  const id = Date.now().toString(36) + "-" + crypto.randomBytes(5).toString("hex");
  const backupName = id + ".bak";
  fs.writeFileSync(path.join(CODE_BACKUPS, backupName), content, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(path.join(CODE_BACKUPS, id + ".json"), JSON.stringify({
    id, path: relativePath, size: Buffer.byteLength(content), createdAt: new Date().toISOString(), backupName
  }), { flag: "wx", mode: 0o600 });
}

router.get("/code/files", (req, res) => res.json({ files: listCodeFiles() }));

router.get("/code/file", (req, res) => {
  const relativePath = cleanCodePath(req.query.path);
  const file = relativePath && resolveCodeFile(relativePath);
  if (!file) return bad(res, "That website file could not be found or is not editable.", 404);
  const content = fs.readFileSync(file.absolute, "utf8");
  res.json({ path: relativePath, content, hash: codeHash(content), size: file.stat.size });
});

router.get("/code/search", (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 100);
  if (q.length < 2) return bad(res, "Enter at least 2 characters to search.");
  const needle = q.toLowerCase(), matches = [];
  for (const file of listCodeFiles()) {
    if (matches.length >= 250) break;
    const resolved = resolveCodeFile(file.path);
    if (!resolved) continue;
    let lines;
    try { lines = fs.readFileSync(resolved.absolute, "utf8").split(/\r?\n/); } catch { continue; }
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        matches.push({ path: file.path, line: i + 1, text: lines[i].trim().slice(0, 240) });
        if (matches.length >= 250) break;
      }
    }
  }
  res.json({ matches, limited: matches.length >= 250 });
});

router.put("/code/file", (req, res) => {
  const relativePath = cleanCodePath(req.body?.path);
  const content = req.body?.content;
  if (!relativePath || typeof content !== "string") return bad(res, "Choose a valid website file and enter its code.");
  if (Buffer.byteLength(content, "utf8") > CODE_MAX_BYTES) return bad(res, "Files must be 180 KB or smaller.");
  const file = resolveCodeFile(relativePath);
  if (!file) return bad(res, "That website file could not be found or is not editable.", 404);
  const current = fs.readFileSync(file.absolute, "utf8");
  if (typeof req.body.expectedHash !== "string" || codeHash(current) !== req.body.expectedHash)
    return bad(res, "This file changed after you opened it. Reload it before saving so you don't overwrite newer changes.", 409);
  try {
    saveCodeBackup(relativePath, current);
    const temp = file.absolute + ".darz-" + crypto.randomBytes(5).toString("hex") + ".tmp";
    fs.writeFileSync(temp, content, { flag: "wx", mode: file.stat.mode });
    fs.renameSync(temp, file.absolute);
    res.json({ message: "Saved. Your website has been updated.", hash: codeHash(content), size: Buffer.byteLength(content) });
  } catch (e) {
    return bad(res, "The file could not be saved. " + e.message, 500);
  }
});

router.get("/code/history", (req, res) => {
  const relativePath = cleanCodePath(req.query.path);
  if (!relativePath) return bad(res, "Choose a valid website file.");
  let entries = [];
  try {
    entries = fs.readdirSync(CODE_BACKUPS).filter(n => n.endsWith(".json")).map(n => {
      try { return JSON.parse(fs.readFileSync(path.join(CODE_BACKUPS, n), "utf8")); } catch { return null; }
    }).filter(x => x && x.path === relativePath).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
  } catch { /* no backups yet */ }
  res.json({ history: entries.map(({ id, size, createdAt }) => ({ id, size, createdAt })) });
});

router.post("/code/restore/:id", (req, res) => {
  const id = String(req.params.id || "");
  if (!/^[a-z0-9-]{8,60}$/.test(id)) return bad(res, "Invalid backup.");
  const metaPath = path.join(CODE_BACKUPS, id + ".json");
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, "utf8")); } catch { return bad(res, "Backup not found.", 404); }
  const file = resolveCodeFile(meta.path);
  if (!file || typeof meta.backupName !== "string" || path.basename(meta.backupName) !== meta.backupName) return bad(res, "The original website file is no longer available.", 404);
  let backup;
  try { backup = fs.readFileSync(path.join(CODE_BACKUPS, meta.backupName), "utf8"); } catch { return bad(res, "Backup file is missing.", 404); }
  const current = fs.readFileSync(file.absolute, "utf8");
  try {
    saveCodeBackup(meta.path, current);
    const temp = file.absolute + ".darz-" + crypto.randomBytes(5).toString("hex") + ".tmp";
    fs.writeFileSync(temp, backup, { flag: "wx", mode: file.stat.mode });
    fs.renameSync(temp, file.absolute);
    res.json({ message: "Backup restored. The website file has been updated.", hash: codeHash(backup), content: backup });
  } catch (e) { return bad(res, "The backup could not be restored. " + e.message, 500); }
});

// ---------- Customer accounts (read + delete customers only; roles can never be changed here) ----------
router.get("/users", (req, res) => res.json({ users: db.prepare(`SELECT u.id,u.name,u.email,u.role,u.created_at,
  (SELECT COUNT(*) FROM enquiries e WHERE e.user_id=u.id) enquiries, (SELECT COUNT(*) FROM configurations c WHERE c.user_id=u.id) configurations
  FROM users u ORDER BY u.role='owner' DESC, u.id DESC`).all() }));
router.delete("/users/:id", (req, res) => {
  const u = db.prepare("SELECT id,role FROM users WHERE id = ?").get(idOf(req));
  if (!u) return bad(res, "Account not found.", 404);
  if (u.role !== "customer") return bad(res, "Owner accounts cannot be deleted here.", 403);
  db.prepare("DELETE FROM users WHERE id = ?").run(u.id);
  res.json({ message: "Customer account deleted." });
});

// ---------- Enquiries ----------
router.get("/enquiries", (req, res) => res.json({ enquiries: db.prepare("SELECT * FROM enquiries ORDER BY id DESC LIMIT 500").all() }));
router.patch("/enquiries/:id", (req, res) => {
  const status = req.body.status === "handled" ? "handled" : "new";
  const r = db.prepare("UPDATE enquiries SET status=? WHERE id=?").run(status, idOf(req));
  r.changes ? res.json({ message: status === "handled" ? "Marked as handled." : "Marked as new." }) : bad(res, "Enquiry not found.", 404);
});
router.delete("/enquiries/:id", (req, res) => {
  const r = db.prepare("DELETE FROM enquiries WHERE id = ?").run(idOf(req));
  r.changes ? res.json({ message: "Enquiry deleted." }) : bad(res, "Enquiry not found.", 404);
});

// ---------- Website settings ----------
const LIMITS = { slogan: 120, hero_text: 600, footer_blurb: 300, contact_email: 254, contact_phone: 40, announcement: 200 };
router.get("/settings", (req, res) => res.json({ settings: getSettings() }));
router.put("/settings", (req, res) => {
  const up = db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  for (const k of Object.keys(SETTING_DEFAULTS)) if (k in (req.body || {})) up.run(k, C.str(req.body[k], LIMITS[k]));
  res.json({ settings: getSettings(), message: "Settings saved." });
});

module.exports = router;
