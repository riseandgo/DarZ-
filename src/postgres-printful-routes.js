"use strict";

// PostgreSQL-backed Printful integration routes. Printful credentials remain
// server-side; imported variants and local media metadata are stored in PG.
const express = require("express");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { asyncRoute } = require("./postgres-auth");
const C = require("./content");

function createPostgresPrintfulRoutes({ pool, auth, uploadDir, protect = true }) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (!auth || typeof auth.requireOwner !== "function") throw new TypeError("PostgreSQL owner middleware is required.");
  if (!uploadDir) throw new TypeError("An upload directory is required.");
  fs.mkdirSync(uploadDir, { recursive: true });

  const router = express.Router();
  if (protect) router.use(auth.requireOwner);
  const storeId = process.env.PRINTFUL_STORE_ID || "19178167";
  const now = () => new Date().toISOString().replace("T", " ").slice(0, 19);
  const bad = (res, message, status = 400) => res.status(status).json({ error: message });
  const fail = (res, error) => {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 502;
    res.status(status).json({ error: error.name === "TimeoutError" ? "Printful took too long to respond. Try again." : error.message || "Couldn't reach Printful." });
  };
  const getProduct = async id => {
    const result = await pool.query("SELECT * FROM products WHERE id=$1", [id]);
    return C.productFromRow(result.rows[0]);
  };
  const uniqueSlug = async base => {
    const root = base || "item";
    let slug = root, suffix = 2;
    while (true) {
      const result = await pool.query("SELECT id FROM products WHERE slug=$1 LIMIT 1", [slug]);
      if (!result.rows.length) return slug;
      slug = `${root.slice(0, 55)}-${suffix++}`;
    }
  };

  async function printfulRequest(endpoint) {
    const token = process.env.PRINTFUL_API_TOKEN;
    if (!token) {
      const error = new Error("Printful isn't connected yet. Add PRINTFUL_API_TOKEN to the server environment.");
      error.status = 503; throw error;
    }
    const response = await fetch("https://api.printful.com" + endpoint, {
      headers: { Authorization: `Bearer ${token}`, "X-PF-Store-Id": storeId },
      signal: AbortSignal.timeout(15000)
    });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) {
      const message = typeof data.result === "string" ? data.result : data.error?.message;
      const error = new Error(message || `Printful returned HTTP ${response.status}.`);
      error.status = response.status; throw error;
    }
    return data;
  }

  async function printfulPost(endpoint, body) {
    const token = process.env.PRINTFUL_API_TOKEN;
    if (!token) {
      const error = new Error("Printful isn't connected yet. Add PRINTFUL_API_TOKEN to the server environment.");
      error.status = 503; throw error;
    }
    const response = await fetch("https://api.printful.com" + endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "X-PF-Store-Id": storeId, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000)
    });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) {
      const message = typeof data.result === "string" ? data.result : data.error?.message;
      const error = new Error(message || `Printful returned HTTP ${response.status}.`);
      error.status = response.status; throw error;
    }
    return data;
  }

  async function saveRemoteImage(rawUrl, kind, label) {
    let url;
    try { url = new URL(String(rawUrl || "")); } catch { return ""; }
    const allowedHost = kind === "mockup" ? "printful-upload.s3-accelerate.amazonaws.com" : "files.cdn.printful.com";
    if (url.protocol !== "https:" || url.hostname !== allowedHost) return "";
    const response = await fetch(url, { signal: AbortSignal.timeout(kind === "mockup" ? 15000 : 10000), redirect: "error" });
    if (!response.ok) return "";
    const type = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
    const ext = (kind === "mockup"
      ? { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }
      : { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[type];
    if (!ext) return "";
    if (Number(response.headers.get("content-length") || 0) > 8 * 1024 * 1024) return "";
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 8 * 1024 * 1024) return "";
    const filename = crypto.randomBytes(16).toString("hex") + "." + ext;
    const absolute = path.join(uploadDir, filename);
    fs.writeFileSync(absolute, bytes, { flag: "wx", mode: 0o600 });
    try {
      await pool.query(
        "INSERT INTO media (filename,original_name,mime,size) VALUES ($1,$2,$3,$4)",
        [filename, String(label || (kind === "mockup" ? "DarZ Printful mockup" : "Printful product image")).slice(0, 100), type, bytes.length]
      );
    } catch (error) {
      try { fs.unlinkSync(absolute); } catch {}
      throw error;
    }
    return "/uploads/" + filename;
  }

  router.get("/printful/status", asyncRoute(async (req, res) => {
    if (!process.env.PRINTFUL_API_TOKEN) return res.json({ connected: false, storeId, message: "Private token is not configured on this server." });
    try {
      const [stores, products] = await Promise.all([printfulRequest("/stores"), printfulRequest("/store/products")]);
      const store = (stores.result || []).find(item => String(item.id) === String(storeId));
      if (!store) return res.status(409).json({ connected: false, storeId, message: "The token works, but the configured DarZ Wear store wasn't found." });
      res.json({ connected: true, store: { id: store.id, name: store.name, type: store.type }, productCount: (products.result || []).length });
    } catch (error) { fail(res, error); }
  }));

  router.get("/printful/synced", asyncRoute(async (req, res) => {
    try {
      const [data, importedResult] = await Promise.all([
        printfulRequest("/store/products"),
        pool.query("SELECT printful_product_id,local_product_id FROM printful_product_links")
      ]);
      const imported = new Map(importedResult.rows.map(row => [String(row.printful_product_id), Number(row.local_product_id)]));
      res.json({ products: (data.result || []).map(product => ({
        id: product.id, name: product.name, variants: product.variants || 0, synced: product.synced || 0,
        thumbnail: product.thumbnail_url || product.thumbnail || "", importedProductId: imported.get(String(product.id)) || null
      })) });
    } catch (error) { fail(res, error); }
  }));

  router.post("/printful/import/:id", asyncRoute(async (req, res) => {
    const printfulId = String(req.params.id || "");
    if (!/^\d{1,12}$/.test(printfulId)) return bad(res, "Invalid Printful product ID.");
    const existing = await pool.query("SELECT local_product_id FROM printful_product_links WHERE printful_product_id=$1", [printfulId]);
    if (existing.rows[0]) return res.json({ product: await getProduct(existing.rows[0].local_product_id), alreadyImported: true, message: "This Printful product is already in DarZ." });
    try {
      const data = await printfulRequest("/store/products/" + encodeURIComponent(printfulId));
      const detail = data.result || {};
      const syncProduct = detail.sync_product || detail;
      const variants = Array.isArray(detail.sync_variants) ? detail.sync_variants : [];
      if (!syncProduct.id || !syncProduct.name) return bad(res, "Printful returned incomplete product details. Refresh the list and try again.", 502);
      if (!variants.length) return bad(res, "This Printful product has no synced variants yet. Finish syncing it in Printful, then try again.");
      const name = String(syncProduct.name).trim().slice(0, 120) || "DarZ Wear product";
      const slug = await uniqueSlug(C.slugify(name));
      const sizes = [...new Set(variants.map(variant => variant.size || variant.name).filter(Boolean))];
      const colours = [...new Set(variants.map(variant => variant.color || variant.color_name).filter(Boolean))];
      const thumbnailUrl = String(syncProduct.thumbnail_url || syncProduct.thumbnail || "");
      let localImage = "";
      try { localImage = await saveRemoteImage(thumbnailUrl, "thumbnail", "Printful product image"); } catch { /* The product can still be imported without an image. */ }
      const specs = [
        ...(sizes.length ? [{ label: "Available sizes", value: sizes.join(", "), group: "Fit & sizing" }] : []),
        ...(colours.length ? [{ label: "Available colours", value: colours.join(", "), group: "Product details" }] : []),
        { label: "Printful variants", value: String(variants.length), group: "Printful fulfilment" }
      ];
      const client = await pool.connect();
      let productId;
      try {
        await client.query("BEGIN");
        const inserted = await client.query(`INSERT INTO products
          (slug,name,category,model,summary,description,status,price_mode,price_aud,colour,images_json,materials_json,specs_json,components_json)
          VALUES ($1,$2,'DarZ Wear',$3,$4,$5,'draft','coming_soon',NULL,'#aeb6c0',$6,$7,$8,$9) RETURNING id`,
        [slug, name, String(variants[0]?.product?.name || "Printful product").slice(0, 80),
          "Imported from your connected Printful store. Check the product details and confirm retail pricing before publishing.",
          "This product is connected to Printful for fulfilment. Its Printful image and variant identifiers have been imported; confirm the retail price before publishing.",
          JSON.stringify(localImage ? [localImage] : []),
          JSON.stringify([{ name: "Cotton", description: "Check the garment composition for the selected colour.", usedIn: "Main shirt body" }]),
          JSON.stringify(specs),
          JSON.stringify([{ name: "Printful fulfilment", description: "Printful sync variant IDs are stored for future order submission.", optional: false }])]);
        productId = inserted.rows[0].id;
        await client.query(
          "INSERT INTO printful_product_links (printful_product_id,local_product_id,thumbnail_url,variants_json) VALUES ($1,$2,$3,$4)",
          [String(syncProduct.id), productId, thumbnailUrl, JSON.stringify(variants)]
        );
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        if (error.code === "23505") return bad(res, "This Printful product or web address has already been imported. Refresh the list.", 409);
        throw error;
      } finally { client.release(); }
      res.status(201).json({
        product: await getProduct(productId),
        message: localImage ? "Imported as a private draft with its Printful image and variant data." : "Imported as a private draft with variant data. The Printful image could not be copied automatically."
      });
    } catch (error) { fail(res, error); }
  }));

  router.post("/printful/refresh/:id", asyncRoute(async (req, res) => {
    const printfulId = String(req.params.id || "");
    if (!/^\d{1,12}$/.test(printfulId)) return bad(res, "Invalid Printful product ID.");
    const linkResult = await pool.query("SELECT * FROM printful_product_links WHERE printful_product_id=$1", [printfulId]);
    const link = linkResult.rows[0];
    if (!link) return bad(res, "This Printful product has not been imported into DarZ.", 404);
    try {
      const data = await printfulRequest("/store/products/" + encodeURIComponent(printfulId));
      const detail = data.result || {};
      const syncProduct = detail.sync_product || detail;
      const variants = Array.isArray(detail.sync_variants) ? detail.sync_variants : [];
      if (!variants.length) return bad(res, "Printful did not return any synced variants. No DarZ data was changed.", 502);
      const sizes = [...new Set(variants.map(variant => variant.size || variant.name).filter(Boolean))];
      const colours = [...new Set(variants.map(variant => variant.color || variant.color_name).filter(Boolean))];
      const thumbnailUrl = String(syncProduct.thumbnail_url || syncProduct.thumbnail || link.thumbnail_url || "");
      const local = await getProduct(link.local_product_id);
      if (!local) return bad(res, "The linked DarZ product no longer exists.", 404);
      let images = Array.isArray(local.images) ? local.images : [];
      if (!images.length && thumbnailUrl) {
        try {
          const localImage = await saveRemoteImage(thumbnailUrl, "thumbnail", "Printful product image");
          if (localImage) images = [localImage];
        } catch { /* Keep the variant refresh even if image retrieval fails. */ }
      }
      let specs = Array.isArray(local.specs) ? local.specs : [];
      specs = specs.filter(spec => !["Available sizes", "Available colours", "Printful variants"].includes(spec.label));
      if (sizes.length) specs.push({ label: "Available sizes", value: sizes.join(", "), group: "Fit & sizing" });
      if (colours.length) specs.push({ label: "Available colours", value: colours.join(", "), group: "Product details" });
      specs.push({ label: "Printful variants", value: String(variants.length), group: "Printful fulfilment" });
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE products SET images_json=$1,specs_json=$2,updated_at=$3 WHERE id=$4",
          [JSON.stringify(images), JSON.stringify(specs), now(), link.local_product_id]);
        await client.query("UPDATE printful_product_links SET thumbnail_url=$1,variants_json=$2 WHERE printful_product_id=$3",
          [thumbnailUrl, JSON.stringify(variants), printfulId]);
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally { client.release(); }
      res.json({
        product: await getProduct(link.local_product_id), variantCount: variants.length, imageImported: images.length > 0,
        message: "DarZ product details refreshed from Printful."
      });
    } catch (error) { fail(res, error); }
  }));

  router.post("/printful/mockups/:id", asyncRoute(async (req, res) => {
    const printfulId = String(req.params.id || "");
    if (!/^\d{1,12}$/.test(printfulId)) return bad(res, "Invalid Printful product ID.");
    const linkResult = await pool.query("SELECT * FROM printful_product_links WHERE printful_product_id=$1", [printfulId]);
    const link = linkResult.rows[0];
    if (!link) return bad(res, "Import this Printful product into DarZ before generating mockups.", 404);
    try {
      const detailResponse = await printfulRequest("/store/products/" + encodeURIComponent(printfulId));
      const variants = detailResponse.result?.sync_variants || [];
      if (!variants.length) return bad(res, "Printful returned no synced variants.", 502);
      const productId = Number(variants.find(variant => Number(variant.product?.product_id) > 0)?.product?.product_id || 0);
      if (!productId) return bad(res, "Printful did not provide a catalogue product ID for these variants.", 502);
      const colours = new Map();
      for (const variant of variants) {
        const colour = String(variant.color || variant.color_name || "").trim();
        const catalogVariantId = Number(variant.variant_id || 0);
        if (!colour || !Number.isSafeInteger(catalogVariantId) || catalogVariantId <= 0 || colours.has(colour)) continue;
        const front = variant.files?.find(file => file.type === "default")?.preview_url;
        const back = variant.files?.find(file => file.type === "back")?.preview_url;
        if (front && back) colours.set(colour, { variantId: catalogVariantId, front, back });
      }
      const selected = [...colours.entries()];
      if (!selected.length) return bad(res, "No colour variants had both front and back print files available.", 502);
      const position = { area_width: 1800, area_height: 2400, width: 1800, height: 2400, top: 0, left: 0 };
      const taskResponse = await printfulPost(`/mockup-generator/create-task/${productId}`, {
        variant_ids: selected.map(([, variant]) => variant.variantId),
        format: "jpg", width: 1200, option_groups: ["Men's 2"], options: ["Front", "Back"],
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
      const mockups = [];
      const addMockup = (url, fallbackLabel) => {
        if (!url || mockups.some(item => item.url === url)) return;
        const filename = String(url).split("?")[0].split("/").pop() || "";
        const detected = filename.match(/-(front|back)-/i)?.[1]?.toLowerCase();
        mockups.push({ url, label: detected || String(fallbackLabel || "view").toLowerCase() });
      };
      for (const mockup of task.mockups || []) {
        addMockup(mockup.mockup_url, mockup.placement);
        for (const extra of mockup.extra || []) addMockup(extra.url, extra.title || extra.option || "view");
      }
      if (!mockups.length) return bad(res, "Printful completed the task but returned no mockup images.", 502);
      const local = await getProduct(link.local_product_id);
      if (!local) return bad(res, "The linked DarZ product no longer exists.", 404);
      const saved = [];
      for (const mockup of mockups) {
        const url = await saveRemoteImage(mockup.url, "mockup", `DarZ Printful mockup — ${mockup.label}`);
        if (url) saved.push(url);
      }
      if (!saved.length) return bad(res, "Printful generated the mockups, but DarZ could not download them. Try again.", 502);
      const images = [...new Set([...(Array.isArray(local.images) ? local.images : []), ...saved])];
      await pool.query("UPDATE products SET images_json=$1,updated_at=$2 WHERE id=$3", [JSON.stringify(images), now(), link.local_product_id]);
      res.json({
        productId: link.local_product_id, colourCount: selected.length, mockupCount: saved.length, images: saved,
        message: `Saved ${saved.length} Printful mockup images across ${selected.length} colours to the DarZ Media Library and product gallery.`
      });
    } catch (error) { fail(res, error); }
  }));

  router.get("/printful/catalog", asyncRoute(async (req, res) => {
    const query = String(req.query.q || "").trim().toLowerCase().slice(0, 100);
    if (query.length < 2) return bad(res, "Enter at least 2 characters to search the Printful catalogue.");
    try {
      const data = await printfulRequest("/products");
      const products = (data.result || []).filter(product =>
        [product.title, product.brand, product.model, product.type_name].some(value => String(value || "").toLowerCase().includes(query))
      ).slice(0, 30).map(product => ({
        id: product.id, title: product.title, brand: product.brand, model: product.model,
        typeName: product.type_name, image: product.image, variantCount: product.variant_count
      }));
      res.json({ products });
    } catch (error) { fail(res, error); }
  }));

  router.get("/printful/catalog/:id", asyncRoute(async (req, res) => {
    const id = String(req.params.id || "");
    if (!/^\d{1,10}$/.test(id)) return bad(res, "Invalid Printful catalogue product ID.");
    try {
      const data = await printfulRequest(`/products/${id}`);
      const product = data.result?.product || data.result;
      const variants = data.result?.variants || [];
      res.json({ product: {
        id: product.id, title: product.title, brand: product.brand, model: product.model, image: product.image,
        files: product.files || [],
        variants: variants.map(variant => ({
          id: variant.id, name: variant.name, size: variant.size, color: variant.color,
          colorCode: variant.color_code, price: variant.price, inStock: variant.in_stock
        }))
      } });
    } catch (error) { fail(res, error); }
  }));

  return router;
}

module.exports = { createPostgresPrintfulRoutes };
