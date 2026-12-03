// Validation and row mapping for products (designs) and pages.
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IMG_RE = /^\/uploads\/[a-f0-9]{32}\.(png|jpg|webp|gif)$/;
const RESERVED_SLUGS = new Set(["api", "admin", "uploads", "products", "product", "account", "home", "vehicles", "configure", "about", "contact", "support", "owner", "setup", "js", "css", "index", "assets"]);

const slugify = s => str(s, 120).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");

const safeHref = h => {
  const v = str(h, 500);
  if (!v) return "";
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  if (v.startsWith("/") && !v.startsWith("//")) return v;
  return null; // rejected (javascript:, data:, etc.)
};

const parse = (json, fallback) => { try { return JSON.parse(json); } catch { return fallback; } };

const productFromRow = r => r && ({
  id: r.id, slug: r.slug, name: r.name, category: r.category, model: r.model, summary: r.summary,
  description: r.description, status: r.status, priceMode: r.price_mode, priceAud: r.price_aud, colour: r.colour,
  images: parse(r.images_json, []), materials: parse(r.materials_json, []), specs: parse(r.specs_json, []),
  components: parse(r.components_json, []), createdAt: r.created_at, updatedAt: r.updated_at, publishedAt: r.published_at
});
const pageFromRow = r => r && ({
  id: r.id, slug: r.slug, title: r.title, layout: r.layout, blocks: parse(r.blocks_json, []), status: r.status,
  navLocation: r.nav_location, navLabel: r.nav_label, navOrder: r.nav_order, createdAt: r.created_at, updatedAt: r.updated_at, publishedAt: r.published_at,
  isArchived: Boolean(r.is_archived)
});

const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

// Returns { value } or { error }. Drafts only need a name; publishing adds more rules (see publishProblems).
function cleanProduct(b) {
  b = b || {};
  const name = str(b.name, 120);
  if (!name) return { error: "Give the design a product name." };
  const priceMode = ["price", "coming_soon", "poa"].includes(b.priceMode) ? b.priceMode : "price";
  let priceAud = null;
  if (b.priceAud !== null && b.priceAud !== undefined && b.priceAud !== "") {
    priceAud = Number(b.priceAud);
    if (!Number.isFinite(priceAud) || priceAud < 0 || priceAud > 1e9) return { error: "Enter a valid price in AUD (a number of 0 or more)." };
    priceAud = Math.round(priceAud * 100) / 100;
  }
  const colour = /^#[0-9a-f]{6}$/i.test(b.colour || "") ? b.colour.toLowerCase() : "#aeb6c0";
  const images = [...new Set(arr(b.images, 20).map(x => str(x, 100)).filter(x => IMG_RE.test(x)))];
  const materials = arr(b.materials, 40).map(m => ({ name: str(m?.name, 80), description: str(m?.description, 500), usedIn: str(m?.usedIn, 200) })).filter(m => m.name);
  const specs = arr(b.specs, 80).map(s => ({ label: str(s?.label, 80), value: str(s?.value, 300), group: str(s?.group, 60) })).filter(s => s.label);
  const components = arr(b.components, 40).map(c => ({ name: str(c?.name, 100), description: str(c?.description, 400), optional: !!c?.optional })).filter(c => c.name);
  const slugRaw = str(b.slug, 80).toLowerCase();
  if (slugRaw && (!SLUG_RE.test(slugRaw) || slugRaw.length > 60)) return { error: "The web address can only use lowercase letters, numbers and hyphens." };
  return { value: {
    name, slug: slugRaw, category: str(b.category, 60) || "Accessories", model: str(b.model, 80), summary: str(b.summary, 240),
    description: str(b.description, 8000), priceMode, priceAud, colour, images, materials, specs, components
  } };
}
const productPublishProblems = p => {
  const out = [];
  if (!p.name) out.push("a product name");
  if (!p.category) out.push("a category");
  if (p.price_mode === "price" && (p.price_aud === null || p.price_aud === undefined)) out.push("a price (or choose Coming soon / Price on application)");
  return out;
};

const BLOCK_TYPES = ["heading", "paragraph", "image", "button", "products", "specs", "divider"];
const LAYOUTS = ["standard", "narrow", "wide", "landing"];
function cleanPage(b) {
  b = b || {};
  const title = str(b.title, 120);
  if (!title) return { error: "Give the page a name." };
  const slug = str(b.slug, 80).toLowerCase() || slugify(title);
  if (!SLUG_RE.test(slug) || slug.length > 60) return { error: "The page address can only use lowercase letters, numbers and hyphens." };
  if (RESERVED_SLUGS.has(slug)) return { error: `"${slug}" is used by the website itself. Choose a different address.` };
  const layout = LAYOUTS.includes(b.layout) ? b.layout : "standard";
  const navLocation = ["main", "footer", "both", "none"].includes(b.navLocation) ? b.navLocation : "none";
  const blocks = [];
  for (const raw of arr(b.blocks, 120)) {
    const t = raw?.type;
    if (!BLOCK_TYPES.includes(t)) continue;
    if (t === "heading") blocks.push({ type: t, text: str(raw.text, 300), level: [1, 2, 3].includes(Number(raw.level)) ? Number(raw.level) : 2 });
    else if (t === "paragraph") blocks.push({ type: t, text: str(raw.text, 6000) });
    else if (t === "image") {
      const src = str(raw.src, 100);
      if (src && !IMG_RE.test(src)) return { error: "An image block uses a picture that is not in the Media Library." };
      blocks.push({ type: t, src, alt: str(raw.alt, 200), caption: str(raw.caption, 300) });
    } else if (t === "button") {
      const href = safeHref(raw.href);
      if (href === null) return { error: "Button links must start with https://, http://, mailto:, tel: or / (for pages on this website)." };
      blocks.push({ type: t, label: str(raw.label, 80), href, style: raw.style === "dark" ? "dark" : "primary" });
    } else if (t === "products") {
      blocks.push({ type: t, title: str(raw.title, 120), category: str(raw.category, 60), ids: arr(raw.ids, 24).map(Number).filter(Number.isInteger), limit: Math.min(24, Math.max(1, Number(raw.limit) || 12)) });
    } else if (t === "specs") {
      blocks.push({ type: t, title: str(raw.title, 120), rows: arr(raw.rows, 60).map(r => ({ label: str(r?.label, 80), value: str(r?.value, 300) })).filter(r => r.label) });
    } else blocks.push({ type: "divider" });
  }
  return { value: { title, slug, layout, navLocation, navLabel: str(b.navLabel, 40), navOrder: Math.min(999, Math.max(0, parseInt(b.navOrder, 10) || 100)), blocks } };
}

module.exports = { str, slugify, safeHref, productFromRow, pageFromRow, cleanProduct, cleanPage, productPublishProblems, RESERVED_SLUGS, SLUG_RE, IMG_RE, LAYOUTS };
