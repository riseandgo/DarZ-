"use strict";

// PostgreSQL-persisted Code Studio. Source files are read from the deployed
// application bundle; edits and revision history live in PostgreSQL so redeploys
// do not erase owner changes.
const express = require("express");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { asyncRoute } = require("./postgres-auth");

const CODE_EXTENSIONS = new Set([".html", ".css", ".js"]);
const CODE_MAX_BYTES = 180 * 1024;
const codeHash = value => crypto.createHash("sha256").update(value).digest("hex");

function cleanCodePath(value) {
  if (typeof value !== "string" || !value || value.length > 300 || value.includes("\\") || value.startsWith("/")) return null;
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith("."))) return null;
  const extension = path.extname(parts[parts.length - 1]).toLowerCase();
  if (!CODE_EXTENSIONS.has(extension)) return null;
  return parts.join("/");
}

function createPostgresAdminCodeRoutes({ auth, pool, publicDir, protect = true }) {
  if (!auth || typeof auth.requireOwner !== "function") throw new TypeError("PostgreSQL owner middleware is required.");
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (!publicDir) throw new TypeError("A public directory is required.");
  const codeRoot = path.resolve(publicDir);
  const router = express.Router();
  if (protect) router.use(auth.requireOwner);

  function resolveCodeFile(relativePath) {
    const clean = cleanCodePath(relativePath);
    if (!clean) return null;
    let current = codeRoot;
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

  function listDiskCodeFiles(directory = codeRoot, prefix = "") {
    const out = [];
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return out; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const relative = prefix ? prefix + "/" + entry.name : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) out.push(...listDiskCodeFiles(full, relative));
      else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        try {
          const stat = fs.statSync(full);
          if (stat.size <= CODE_MAX_BYTES) out.push({ path: relative, size: stat.size, updatedAt: stat.mtime.toISOString() });
        } catch { /* Ignore files that disappear during listing. */ }
      }
    }
    return out;
  }

  async function currentContent(relativePath) {
    const override = await pool.query("SELECT content,updated_at FROM code_studio_files WHERE path=$1", [relativePath]);
    if (override.rows[0]) return { content: override.rows[0].content, updatedAt: override.rows[0].updated_at };
    const file = resolveCodeFile(relativePath);
    if (!file) return null;
    return { content: fs.readFileSync(file.absolute, "utf8"), updatedAt: file.stat.mtime.toISOString() };
  }

  const bad = (res, message, status = 400) => res.status(status).json({ error: message });

  router.get("/code/files", asyncRoute(async (req, res) => {
    const files = listDiskCodeFiles();
    const overrides = await pool.query("SELECT path,octet_length(content)::int AS size,updated_at FROM code_studio_files");
    const merged = new Map(files.map(file => [file.path, file]));
    for (const row of overrides.rows) {
      const existing = merged.get(row.path);
      merged.set(row.path, {
        path: row.path, size: row.size,
        updatedAt: row.updated_at,
        ...(existing ? {} : {})
      });
    }
    res.json({ files: [...merged.values()].sort((a, b) => a.path.localeCompare(b.path)) });
  }));

  router.get("/code/file", asyncRoute(async (req, res) => {
    const relativePath = cleanCodePath(req.query.path);
    if (!relativePath || !resolveCodeFile(relativePath)) return bad(res, "That website file could not be found or is not editable.", 404);
    const current = await currentContent(relativePath);
    if (!current) return bad(res, "That website file could not be found or is not editable.", 404);
    res.json({
      path: relativePath, content: current.content, hash: codeHash(current.content),
      size: Buffer.byteLength(current.content), updatedAt: current.updatedAt
    });
  }));

  router.get("/code/search", asyncRoute(async (req, res) => {
    const query = String(req.query.q || "").trim().slice(0, 100);
    if (query.length < 2) return bad(res, "Enter at least 2 characters to search.");
    const needle = query.toLowerCase(), matches = [];
    const files = listDiskCodeFiles();
    const overrides = await pool.query("SELECT path,content FROM code_studio_files");
    const byPath = new Map(overrides.rows.map(row => [row.path, row.content]));
    for (const file of files) {
      if (matches.length >= 250) break;
      const current = byPath.has(file.path) ? byPath.get(file.path) : fs.readFileSync(resolveCodeFile(file.path).absolute, "utf8");
      const lines = current.split(/\r?\n/);
      for (let index = 0; index < lines.length; index++) {
        if (lines[index].toLowerCase().includes(needle)) {
          matches.push({ path: file.path, line: index + 1, text: lines[index].trim().slice(0, 240) });
          if (matches.length >= 250) break;
        }
      }
    }
    res.json({ matches, limited: matches.length >= 250 });
  }));

  router.put("/code/file", asyncRoute(async (req, res) => {
    const relativePath = cleanCodePath(req.body?.path);
    const content = req.body?.content;
    if (!relativePath || typeof content !== "string") return bad(res, "Choose a valid website file and enter its code.");
    if (Buffer.byteLength(content, "utf8") > CODE_MAX_BYTES) return bad(res, "Files must be 180 KB or smaller.");
    if (!resolveCodeFile(relativePath)) return bad(res, "That website file could not be found or is not editable.", 404);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["darz:code:" + relativePath]);
      const override = await client.query("SELECT content FROM code_studio_files WHERE path=$1 FOR UPDATE", [relativePath]);
      const file = resolveCodeFile(relativePath);
      const current = override.rows[0] ? override.rows[0].content : fs.readFileSync(file.absolute, "utf8");
      if (typeof req.body.expectedHash !== "string" || codeHash(current) !== req.body.expectedHash) {
        await client.query("ROLLBACK");
        return bad(res, "This file changed after you opened it. Reload it before saving so you don't overwrite newer changes.", 409);
      }
      await client.query("INSERT INTO code_studio_revisions (path,content) VALUES ($1,$2)", [relativePath, current]);
      await client.query("DELETE FROM code_studio_revisions WHERE path=$1 AND id NOT IN (SELECT id FROM code_studio_revisions WHERE path=$1 ORDER BY id DESC LIMIT 10)", [relativePath]);
      await client.query(`INSERT INTO code_studio_files (path,content,updated_at) VALUES ($1,$2,CURRENT_TIMESTAMP::text)
        ON CONFLICT(path) DO UPDATE SET content=EXCLUDED.content,updated_at=CURRENT_TIMESTAMP::text`,
      [relativePath, content]);
      await client.query("COMMIT");
      res.json({ message: "Saved. Your website has been updated.", hash: codeHash(content), size: Buffer.byteLength(content) });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  router.get("/code/history", asyncRoute(async (req, res) => {
    const relativePath = cleanCodePath(req.query.path);
    if (!relativePath) return bad(res, "Choose a valid website file.");
    const result = await pool.query(
      "SELECT id,octet_length(content)::int AS size,created_at FROM code_studio_revisions WHERE path=$1 ORDER BY id DESC LIMIT 10",
      [relativePath]
    );
    res.json({ history: result.rows.map(row => ({ id: row.id, size: row.size, createdAt: row.created_at })) });
  }));

  router.post("/code/restore/:id", asyncRoute(async (req, res) => {
    const id = String(req.params.id || "");
    if (!/^\d{1,18}$/.test(id)) return bad(res, "Invalid backup.");
    const revision = await pool.query("SELECT path,content FROM code_studio_revisions WHERE id=$1", [id]);
    const backup = revision.rows[0];
    if (!backup) return bad(res, "Backup not found.", 404);
    const relativePath = cleanCodePath(backup.path);
    const file = relativePath && resolveCodeFile(relativePath);
    if (!file) return bad(res, "The original website file is no longer available.", 404);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["darz:code:" + relativePath]);
      const currentResult = await client.query("SELECT content FROM code_studio_files WHERE path=$1 FOR UPDATE", [relativePath]);
      const current = currentResult.rows[0] ? currentResult.rows[0].content : fs.readFileSync(file.absolute, "utf8");
      await client.query("INSERT INTO code_studio_revisions (path,content) VALUES ($1,$2)", [relativePath, current]);
      await client.query("DELETE FROM code_studio_revisions WHERE path=$1 AND id NOT IN (SELECT id FROM code_studio_revisions WHERE path=$1 ORDER BY id DESC LIMIT 10)", [relativePath]);
      await client.query(`INSERT INTO code_studio_files (path,content,updated_at) VALUES ($1,$2,CURRENT_TIMESTAMP::text)
        ON CONFLICT(path) DO UPDATE SET content=EXCLUDED.content,updated_at=CURRENT_TIMESTAMP::text`,
      [relativePath, backup.content]);
      await client.query("COMMIT");
      res.json({ message: "Backup restored. The website file has been updated.", hash: codeHash(backup.content), content: backup.content });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }));

  return router;
}

// Serves owner-edited HTML/CSS/JS overrides before the immutable deployed bundle.
function createCodeOverrideMiddleware({ pool }) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  return asyncRoute(async (req, res, next) => {
    if (!["GET", "HEAD"].includes(req.method)) return next();
    let requestPath = String(req.path || "").replace(/^\/+/, "").replace(/\/+$/, "");
    if (!requestPath) requestPath = "index.html";
    if (requestPath.includes("\\") || requestPath.split("/").some(part => part === ".." || part.startsWith("."))) return next();
    const candidates = path.extname(requestPath)
      ? [cleanCodePath(requestPath)]
      : [cleanCodePath(requestPath + ".html"), cleanCodePath(requestPath + "/index.html")].filter(Boolean);
    const valid = candidates.filter(Boolean);
    if (!valid.length) return next();
    const result = await pool.query("SELECT path,content FROM code_studio_files WHERE path=ANY($1::text[])", [valid]);
    const override = valid.map(candidate => result.rows.find(row => row.path === candidate)).find(Boolean);
    if (!override) return next();
    const extension = path.extname(override.path).toLowerCase();
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", extension === ".html" ? "no-store" : "public, max-age=300");
    res.type(extension).send(override.content);
  });
}

module.exports = { createPostgresAdminCodeRoutes, createCodeOverrideMiddleware, cleanCodePath };
