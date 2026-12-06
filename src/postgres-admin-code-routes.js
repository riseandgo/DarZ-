"use strict";

// Filesystem-only Code Studio routes. Owner authorization is supplied by the
// PostgreSQL auth module; edits are backed up before atomic replacement.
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

function createPostgresAdminCodeRoutes({ auth, publicDir, dataDir, protect = true }) {
  if (!auth || typeof auth.requireOwner !== "function") throw new TypeError("PostgreSQL owner middleware is required.");
  if (!publicDir || !dataDir) throw new TypeError("Public and data directories are required.");
  const codeRoot = path.resolve(publicDir);
  const backupsDir = path.join(dataDir, "code-studio-backups");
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

  function listCodeFiles(directory = codeRoot, prefix = "") {
    const out = [];
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return out; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const relative = prefix ? prefix + "/" + entry.name : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) out.push(...listCodeFiles(full, relative));
      else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        try {
          const stat = fs.statSync(full);
          if (stat.size <= CODE_MAX_BYTES) out.push({ path: relative, size: stat.size, updatedAt: stat.mtime.toISOString() });
        } catch { /* Ignore files that disappear during listing. */ }
      }
    }
    return out;
  }

  function saveCodeBackup(relativePath, content) {
    fs.mkdirSync(backupsDir, { recursive: true });
    const id = Date.now().toString(36) + "-" + crypto.randomBytes(5).toString("hex");
    const backupName = id + ".bak";
    fs.writeFileSync(path.join(backupsDir, backupName), content, { flag: "wx", mode: 0o600 });
    fs.writeFileSync(path.join(backupsDir, id + ".json"), JSON.stringify({
      id, path: relativePath, size: Buffer.byteLength(content), createdAt: new Date().toISOString(), backupName
    }), { flag: "wx", mode: 0o600 });
  }

  const bad = (res, message, status = 400) => res.status(status).json({ error: message });

  router.get("/code/files", (req, res) => res.json({ files: listCodeFiles() }));

  router.get("/code/file", (req, res) => {
    const relativePath = cleanCodePath(req.query.path);
    const file = relativePath && resolveCodeFile(relativePath);
    if (!file) return bad(res, "That website file could not be found or is not editable.", 404);
    const content = fs.readFileSync(file.absolute, "utf8");
    res.json({ path: relativePath, content, hash: codeHash(content), size: file.stat.size });
  });

  router.get("/code/search", (req, res) => {
    const query = String(req.query.q || "").trim().slice(0, 100);
    if (query.length < 2) return bad(res, "Enter at least 2 characters to search.");
    const needle = query.toLowerCase(), matches = [];
    for (const file of listCodeFiles()) {
      if (matches.length >= 250) break;
      const resolved = resolveCodeFile(file.path);
      if (!resolved) continue;
      let lines;
      try { lines = fs.readFileSync(resolved.absolute, "utf8").split(/\r?\n/); } catch { continue; }
      for (let index = 0; index < lines.length; index++) {
        if (lines[index].toLowerCase().includes(needle)) {
          matches.push({ path: file.path, line: index + 1, text: lines[index].trim().slice(0, 240) });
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
    if (typeof req.body.expectedHash !== "string" || codeHash(current) !== req.body.expectedHash) {
      return bad(res, "This file changed after you opened it. Reload it before saving so you don't overwrite newer changes.", 409);
    }
    try {
      saveCodeBackup(relativePath, current);
      const temporary = file.absolute + ".darz-" + crypto.randomBytes(5).toString("hex") + ".tmp";
      fs.writeFileSync(temporary, content, { flag: "wx", mode: file.stat.mode });
      fs.renameSync(temporary, file.absolute);
      res.json({ message: "Saved. Your website has been updated.", hash: codeHash(content), size: Buffer.byteLength(content) });
    } catch (error) {
      return bad(res, "The file could not be saved. " + error.message, 500);
    }
  });

  router.get("/code/history", (req, res) => {
    const relativePath = cleanCodePath(req.query.path);
    if (!relativePath) return bad(res, "Choose a valid website file.");
    let entries = [];
    try {
      entries = fs.readdirSync(backupsDir).filter(name => name.endsWith(".json")).map(name => {
        try { return JSON.parse(fs.readFileSync(path.join(backupsDir, name), "utf8")); } catch { return null; }
      }).filter(entry => entry && entry.path === relativePath)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
    } catch { /* No backups yet. */ }
    res.json({ history: entries.map(({ id, size, createdAt }) => ({ id, size, createdAt })) });
  });

  router.post("/code/restore/:id", (req, res) => {
    const id = String(req.params.id || "");
    if (!/^[a-z0-9-]{8,60}$/.test(id)) return bad(res, "Invalid backup.");
    const metadataPath = path.join(backupsDir, id + ".json");
    let metadata;
    try { metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8")); } catch { return bad(res, "Backup not found.", 404); }
    const file = resolveCodeFile(metadata.path);
    if (!file || typeof metadata.backupName !== "string" || path.basename(metadata.backupName) !== metadata.backupName) {
      return bad(res, "The original website file is no longer available.", 404);
    }
    let backup;
    try { backup = fs.readFileSync(path.join(backupsDir, metadata.backupName), "utf8"); }
    catch { return bad(res, "Backup file is missing.", 404); }
    const current = fs.readFileSync(file.absolute, "utf8");
    try {
      saveCodeBackup(metadata.path, current);
      const temporary = file.absolute + ".darz-" + crypto.randomBytes(5).toString("hex") + ".tmp";
      fs.writeFileSync(temporary, backup, { flag: "wx", mode: file.stat.mode });
      fs.renameSync(temporary, file.absolute);
      res.json({ message: "Backup restored. The website file has been updated.", hash: codeHash(backup), content: backup });
    } catch (error) {
      return bad(res, "The backup could not be restored. " + error.message, 500);
    }
  });

  return router;
}

module.exports = { createPostgresAdminCodeRoutes, cleanCodePath };
