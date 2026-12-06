"use strict";

// PostgreSQL owner operational routes: dashboard, media, visual edits, customers,
// enquiries, and settings. Files remain on the app's persistent upload volume.
const express = require("express");
const crypto = require("node:crypto");
const path = require("node:path");
const sanitizeHtml = require("sanitize-html");
const { asyncRoute } = require("./postgres-auth");

const SETTING_DEFAULTS = Object.freeze({
  slogan: "So smooth you can see the starz",
  hero_text: "We’re developing a vision for rugged, reliable and customisable 4x4 vehicles — shaped around the demands of Australian work, travel and adventure.",
  footer_blurb: "An Australian automotive venture exploring rugged, reliable and configurable 4x4 vehicles.",
  contact_email: "", contact_phone: "", announcement: ""
});
const LIMITS = { slogan: 120, hero_text: 600, footer_blurb: 300, contact_email: 254, contact_phone: 40, announcement: 200 };
const validVisualKey = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
const now = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const bad = (res, message, status = 400) => res.status(status).json({ error: message });
const idOf = req => {
  const id = Number(req.params.id);
  return Number.isSafeInteger(id) && id > 0 ? id : -1;
};

function detectImage(buffer) {
  if (buffer.length > 12 && buffer[0] === 0x89 && buffer.toString("ascii", 1, 4) === "PNG") return { ext: "png", mime: "image/png" };
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (buffer.length > 6 && buffer.toString("ascii", 0, 4) === "GIF8") return { ext: "gif", mime: "image/gif" };
  if (buffer.length > 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

function cleanVisualContent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (input.deleted === true) return { deleted: true };
  if (typeof input.html !== "string" || input.html.length > 12000) return null;
  const html = sanitizeHtml(input.html, {
    allowedTags: [
      "a","article","aside","b","blockquote","br","caption","cite","code","dd","del","details","div","dl","dt","em",
      "figcaption","figure","h1","h2","h3","h4","h5","h6","hr","i","img","li","main","ol","p","pre","q","s",
      "section","small","span","strong","sub","summary","sup","table","tbody","td","tfoot","th","thead","tr","u","ul"
    ],
    allowedAttributes: {
      "*": ["class","id","title","role","style","aria-label","aria-hidden","aria-describedby","aria-labelledby"],
      a: ["href","target","rel"], img: ["src","alt","width","height","loading"]
    },
    allowedStyles: {
      "*": {
        color: [/^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([0-9.,%\s]+\))$/i],
        "background-color": [/^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([0-9.,%\s]+\))$/i],
        "font-size": [/^[0-9.]+(px|rem|em|%)$/i],
        "font-weight": [/^(normal|bold|[1-9]00)$/i],
        "text-align": [/^(left|right|center|justify)$/i],
        margin: [/^[0-9a-z.%\s-]+$/i], padding: [/^[0-9a-z.%\s-]+$/i],
        "border-radius": [/^[0-9a-z.%\s-]+$/i], display: [/^(block|inline|inline-block|flex|grid|none)$/i]
      }
    },
    allowedSchemes: ["http","https","mailto","tel"], allowProtocolRelative: false
  });
  return html.trim() ? { html } : null;
}

function createPostgresAdminOpsRoutes({ pool, auth, protect = true }) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (!auth || typeof auth.requireOwner !== "function") throw new TypeError("PostgreSQL owner middleware is required.");

  const router = express.Router();
  if (protect) router.use(auth.requireOwner);

  async function getSettings() {
    const result = await pool.query("SELECT key,value FROM settings");
    return { ...SETTING_DEFAULTS, ...Object.fromEntries(result.rows.map(row => [row.key, row.value])) };
  }

  async function imageUsageMap() {
    const [products, pages, visualEdits, codeFiles] = await Promise.all([
      pool.query("SELECT name,images_json FROM products"),
      pool.query("SELECT title,blocks_json FROM pages"),
      pool.query("SELECT page_key,element_key,draft_json,published_json FROM visual_edits"),
      pool.query("SELECT path,content FROM code_studio_files")
    ]);
    const references = [
      ...products.rows.map(row => ({ label: "Product: " + row.name, content: String(row.images_json || "") })),
      ...pages.rows.map(row => ({ label: "Page: " + row.title, content: String(row.blocks_json || "") })),
      ...visualEdits.rows.map(row => ({
        label: "Visual edit: " + row.page_key + "/" + row.element_key,
        content: String(row.draft_json || "") + " " + String(row.published_json || "")
      })),
      ...codeFiles.rows.map(row => ({ label: "Code file: " + row.path, content: String(row.content || "") }))
    ];
    return filename => references.filter(reference => reference.content.includes(filename)).map(reference => reference.label);
  }

  router.get("/summary", asyncRoute(async (req, res) => {
    const queries = [
      ["productsPublished", "SELECT COUNT(*)::int AS c FROM products WHERE status='published'"],
      ["productsDraft", "SELECT COUNT(*)::int AS c FROM products WHERE status='draft'"],
      ["pagesPublished", "SELECT COUNT(*)::int AS c FROM pages WHERE status='published'"],
      ["pagesDraft", "SELECT COUNT(*)::int AS c FROM pages WHERE status='draft'"],
      ["customers", "SELECT COUNT(*)::int AS c FROM users WHERE role='customer'"],
      ["enquiriesNew", "SELECT COUNT(*)::int AS c FROM enquiries WHERE status='new'"],
      ["enquiriesTotal", "SELECT COUNT(*)::int AS c FROM enquiries"],
      ["media", "SELECT COUNT(*)::int AS c FROM media"]
    ];
    const results = await Promise.all(queries.map(([, sql]) => pool.query(sql)));
    const counts = Object.fromEntries(queries.map(([key], index) => [key, results[index].rows[0].c]));
    const [recentEnquiries, recentProducts] = await Promise.all([
      pool.query("SELECT id,name,email,topic,message,status,created_at FROM enquiries ORDER BY id DESC LIMIT 5"),
      pool.query("SELECT id,name,category,status,updated_at FROM products ORDER BY updated_at DESC,id DESC LIMIT 5")
    ]);
    res.json({ counts, recentEnquiries: recentEnquiries.rows, recentProducts: recentProducts.rows });
  }));

  // ---------- Media library ----------
  router.get("/media", asyncRoute(async (req, res) => {
    const [result, usedBy] = await Promise.all([
      pool.query("SELECT id,filename,original_name,mime,size,created_at FROM media ORDER BY id DESC"), imageUsageMap()
    ]);
    const media = result.rows.map(item => ({
      id: item.id, url: `/uploads/${item.filename}`, name: item.original_name, size: item.size,
      createdAt: item.created_at, usedBy: usedBy(item.filename)
    }));
    res.json({ media });
  }));

  router.post("/media", express.raw({ type: () => true, limit: "8mb" }), asyncRoute(async (req, res) => {
    const buffer = req.body;
    if (!Buffer.isBuffer(buffer) || !buffer.length) return bad(res, "No file received.");
    const kind = detectImage(buffer);
    if (!kind) return bad(res, "Only PNG, JPG, GIF or WebP images can be uploaded.");
    let original = "image";
    try { original = decodeURIComponent(req.get("X-Filename") || "image"); } catch {}
    original = path.basename(original).replace(/[^\w.\- ]+/g, "_").slice(0, 100) || "image";
    const usedResult = await pool.query("SELECT COALESCE(SUM(size),0)::bigint AS used FROM media WHERE content IS NOT NULL");
    const usedBytes = Number(usedResult.rows[0]?.used || 0);
    if (usedBytes + buffer.length > 256 * 1024 * 1024) {
      return bad(res, "DarZ's included media storage is full. Remove unused images before uploading more.", 507);
    }
    const filename = `${crypto.randomBytes(16).toString("hex")}.${kind.ext}`;
    const result = await pool.query(
      "INSERT INTO media (filename,original_name,mime,size,content) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [filename, original, kind.mime, buffer.length, buffer]
    );
    res.status(201).json({
      media: { id: result.rows[0].id, url: `/uploads/${filename}`, name: original, size: buffer.length, usedBy: [] },
      message: "Uploaded."
    });
  }));

  router.delete("/media/:id", asyncRoute(async (req, res) => {
    const result = await pool.query("SELECT id,filename FROM media WHERE id=$1", [idOf(req)]);
    const item = result.rows[0];
    if (!item) return bad(res, "File not found.", 404);
    if (!/^[a-f0-9]{32}\.(png|jpg|gif|webp)$/i.test(item.filename)) return bad(res, "This media record has an invalid file name.", 500);
    const usedBy = await imageUsageMap();
    const references = usedBy(item.filename);
    if (references.length) return bad(res, `This image is still used by: ${references.join(", ")}. Remove it from there first.`, 409);
    await pool.query("DELETE FROM media WHERE id=$1", [item.id]);
    res.json({ message: "Image deleted." });
  }));

  // ---------- Visual Editor ----------
  router.get("/visual-edits/:pageKey", asyncRoute(async (req, res) => {
    if (!validVisualKey(req.params.pageKey)) return bad(res, "Invalid page key.");
    const result = await pool.query(
      "SELECT element_key,draft_json,published_json,updated_at,published_at FROM visual_edits WHERE page_key=$1",
      [req.params.pageKey]
    );
    res.json({ edits: result.rows.map(row => ({
      elementKey: row.element_key, draft: JSON.parse(row.draft_json),
      published: row.published_json ? JSON.parse(row.published_json) : null,
      updatedAt: row.updated_at, publishedAt: row.published_at
    })) });
  }));

  router.put("/visual-edits", asyncRoute(async (req, res) => {
    const { pageKey, elementKey } = req.body || {};
    const content = cleanVisualContent(req.body?.content);
    if (!validVisualKey(pageKey) || !validVisualKey(elementKey) || !content) {
      return bad(res, "Invalid page, element or content. Check the supported fields and try again.");
    }
    const json = JSON.stringify(content);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const old = await client.query("SELECT draft_json FROM visual_edits WHERE page_key=$1 AND element_key=$2", [pageKey, elementKey]);
      if (old.rows[0]) {
        await client.query(
          "INSERT INTO visual_edit_revisions (page_key,element_key,content_json,revision_type) VALUES ($1,$2,$3,'draft')",
          [pageKey, elementKey, old.rows[0].draft_json]
        );
      }
      await client.query(`INSERT INTO visual_edits (page_key,element_key,draft_json) VALUES ($1,$2,$3)
        ON CONFLICT(page_key,element_key) DO UPDATE SET draft_json=EXCLUDED.draft_json,updated_at=CURRENT_TIMESTAMP`,
      [pageKey, elementKey, json]);
      await client.query("COMMIT");
      res.json({ message: "Draft saved.", content });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }));

  router.post("/visual-edits/:pageKey/:elementKey/publish", asyncRoute(async (req, res) => {
    const { pageKey, elementKey } = req.params;
    if (!validVisualKey(pageKey) || !validVisualKey(elementKey)) return bad(res, "Invalid page or element.");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT draft_json,published_json FROM visual_edits WHERE page_key=$1 AND element_key=$2 FOR UPDATE",
        [pageKey, elementKey]
      );
      const row = result.rows[0];
      if (!row) {
        await client.query("ROLLBACK");
        return bad(res, "No saved draft exists for this element.", 404);
      }
      if (row.published_json) {
        await client.query(
          "INSERT INTO visual_edit_revisions (page_key,element_key,content_json,revision_type) VALUES ($1,$2,$3,'published')",
          [pageKey, elementKey, row.published_json]
        );
      }
      await client.query(
        "UPDATE visual_edits SET published_json=draft_json,published_at=CURRENT_TIMESTAMP WHERE page_key=$1 AND element_key=$2",
        [pageKey, elementKey]
      );
      await client.query("COMMIT");
      res.json({ message: "Edit published." });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }));

  router.get("/visual-edits/:pageKey/:elementKey/history", asyncRoute(async (req, res) => {
    const { pageKey, elementKey } = req.params;
    if (!validVisualKey(pageKey) || !validVisualKey(elementKey)) return bad(res, "Invalid page or element.");
    const result = await pool.query(
      "SELECT id,content_json,revision_type,created_at FROM visual_edit_revisions WHERE page_key=$1 AND element_key=$2 ORDER BY id DESC LIMIT 50",
      [pageKey, elementKey]
    );
    res.json({ revisions: result.rows.map(row => ({
      id: row.id, content: JSON.parse(row.content_json), type: row.revision_type, createdAt: row.created_at
    })) });
  }));

  // ---------- Customers, enquiries, and settings ----------
  router.get("/users", asyncRoute(async (req, res) => {
    const result = await pool.query(`SELECT u.id,u.name,u.email,u.role,u.created_at,
      (SELECT COUNT(*)::int FROM enquiries e WHERE e.user_id=u.id) AS enquiries,
      (SELECT COUNT(*)::int FROM configurations c WHERE c.user_id=u.id) AS configurations
      FROM users u ORDER BY (u.role='owner') DESC,u.id DESC`);
    res.json({ users: result.rows });
  }));

  router.delete("/users/:id", asyncRoute(async (req, res) => {
    const result = await pool.query("SELECT id,role FROM users WHERE id=$1", [idOf(req)]);
    const user = result.rows[0];
    if (!user) return bad(res, "Account not found.", 404);
    if (user.role !== "customer") return bad(res, "Owner accounts cannot be deleted here.", 403);
    await pool.query("DELETE FROM users WHERE id=$1", [user.id]);
    res.json({ message: "Customer account deleted." });
  }));

  router.get("/enquiries", asyncRoute(async (req, res) => {
    const result = await pool.query("SELECT * FROM enquiries ORDER BY id DESC LIMIT 500");
    res.json({ enquiries: result.rows });
  }));

  router.patch("/enquiries/:id", asyncRoute(async (req, res) => {
    const status = req.body.status === "handled" ? "handled" : "new";
    const result = await pool.query("UPDATE enquiries SET status=$1 WHERE id=$2", [status, idOf(req)]);
    result.rowCount ? res.json({ message: status === "handled" ? "Marked as handled." : "Marked as new." }) : bad(res, "Enquiry not found.", 404);
  }));

  router.delete("/enquiries/:id", asyncRoute(async (req, res) => {
    const result = await pool.query("DELETE FROM enquiries WHERE id=$1", [idOf(req)]);
    result.rowCount ? res.json({ message: "Enquiry deleted." }) : bad(res, "Enquiry not found.", 404);
  }));

  router.get("/settings", asyncRoute(async (req, res) => res.json({ settings: await getSettings() })));

  router.put("/settings", asyncRoute(async (req, res) => {
    const body = req.body || {};
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const key of Object.keys(SETTING_DEFAULTS)) {
        if (key in body) {
          const value = String(body[key] ?? "").trim().slice(0, LIMITS[key]);
          await client.query(
            "INSERT INTO settings (key,value) VALUES ($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
            [key, value]
          );
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
    res.json({ settings: await getSettings(), message: "Settings saved." });
  }));

  return router;
}

module.exports = { createPostgresAdminOpsRoutes, detectImage, cleanVisualContent, SETTING_DEFAULTS };
