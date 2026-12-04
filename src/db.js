// Database layer. Uses CREATE IF NOT EXISTS and additive migrations only,
// so an existing data/darz.sqlite (accounts, enquiries, configurations) is preserved.
const Database = require("better-sqlite3");
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.join(__dirname, "..");
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(ROOT, "data", "darz.sqlite");
const DATA_DIR = path.dirname(DB_PATH);
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('customer','owner')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS enquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL, email TEXT NOT NULL, topic TEXT NOT NULL, message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS configurations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Accessories',
  model TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
  price_mode TEXT NOT NULL DEFAULT 'price' CHECK(price_mode IN ('price','coming_soon','poa')),
  price_aud REAL,
  colour TEXT NOT NULL DEFAULT '#aeb6c0',
  images_json TEXT NOT NULL DEFAULT '[]',
  materials_json TEXT NOT NULL DEFAULT '[]',
  specs_json TEXT NOT NULL DEFAULT '[]',
  components_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_at TEXT
);
CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  layout TEXT NOT NULL DEFAULT 'standard',
  blocks_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
  nav_location TEXT NOT NULL DEFAULT 'none' CHECK(nav_location IN ('main','footer','both','none')),
  nav_label TEXT NOT NULL DEFAULT '',
  nav_order INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_at TEXT
);
CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS visual_edits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_key TEXT NOT NULL,
  element_key TEXT NOT NULL,
  draft_json TEXT NOT NULL DEFAULT '{}',
  published_json TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_at TEXT,
  UNIQUE(page_key, element_key)
);
CREATE TABLE IF NOT EXISTS visual_edit_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_key TEXT NOT NULL,
  element_key TEXT NOT NULL,
  content_json TEXT NOT NULL,
  revision_type TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

// Additive migrations: enquiry status and page archiving
const enquiryCols = db.prepare("PRAGMA table_info(enquiries)").all().map(c => c.name);
if (!enquiryCols.includes("status")) db.exec("ALTER TABLE enquiries ADD COLUMN status TEXT NOT NULL DEFAULT 'new'");

const pageCols = db.prepare("PRAGMA table_info(pages)").all().map(c => c.name);
if (!pageCols.includes("is_archived")) db.exec("ALTER TABLE pages ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0");
db.exec(`
  CREATE TABLE IF NOT EXISTS archived_builtin_pages (
    slug TEXT PRIMARY KEY,
    archived_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`CREATE TABLE IF NOT EXISTS printful_product_links (printful_product_id TEXT PRIMARY KEY, local_product_id INTEGER NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE, thumbnail_url TEXT NOT NULL DEFAULT '', variants_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

const SETTING_DEFAULTS = {
  slogan: "So smooth you can see the starz",
  hero_text: "We’re developing a vision for rugged, reliable and customisable 4x4 vehicles — shaped around the demands of Australian work, travel and adventure.",
  footer_blurb: "An Australian automotive venture exploring rugged, reliable and configurable 4x4 vehicles.",
  contact_email: "",
  contact_phone: "",
  announcement: ""
};
const insertSetting = db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)");
for (const [k, v] of Object.entries(SETTING_DEFAULTS)) insertSetting.run(k, v);

const getSettings = () => Object.fromEntries(db.prepare("SELECT key,value FROM settings").all().map(r => [r.key, r.value]));

module.exports = { db, DB_PATH, DATA_DIR, UPLOAD_DIR, ROOT, SETTING_DEFAULTS, getSettings };
