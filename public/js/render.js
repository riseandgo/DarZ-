// Shared renderer: used by the public website AND the owner's live preview iframe.
(function (g) {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = n => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: Number.isInteger(+n) ? 0 : 2 }).format(n);
  const slug = s => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const safeHref = h => (/^(https?:\/\/|mailto:|tel:)/i.test(h || "") || (/^\/(?!\/)/.test(h || ""))) ? h : "#";
  const safeImg = s => /^\/uploads\/[a-f0-9]{32}\.(png|jpg|webp|gif)$/.test(s || "") ? s : "";
  const colourOf = c => /^#[0-9a-f]{6}$/i.test(c || "") ? c : "#aeb6c0";
  const isVehicle = c => /vehicle|\bute|suv|\bcar|truck|4x4|wagon/i.test(c || "");
  const para = t => String(t || "").split(/\n{2,}/).filter(x => x.trim()).map(x => `<p>${esc(x).replace(/\n/g, "<br>")}</p>`).join("");

  let artN = 0;
  const vehicleArt = (colour = "#c9a56a", label = "Illustrative DarZ dual-cab 4x4 concept vehicle") => { colour = colourOf(colour); const id = "g" + (++artN); return `<svg viewBox="0 0 780 360" role="img" aria-label="${esc(label)}"><defs><linearGradient id="body${id}" x2="0" y2="1"><stop stop-color="${colour}" offset="0"/><stop stop-color="${colour}" offset=".58"/><stop stop-color="#303a31" offset="1"/></linearGradient><linearGradient id="glass${id}" x2="0" y2="1"><stop stop-color="#dce7df"/><stop stop-color="#65766f" offset="1"/></linearGradient></defs><ellipse cx="390" cy="300" rx="320" ry="25" fill="#26342b" opacity=".24"/><path d="M65 236 91 192Q100 177 125 171L260 151 320 79Q329 68 346 68H493Q510 68 521 83L579 158H693Q714 158 721 180L733 238 706 258H74Z" fill="url(#body${id})" stroke="#27352b" stroke-width="5"/><path d="m282 148 54-67q5-6 14-6h139q8 0 13 8l48 65Z" fill="url(#glass${id})" stroke="#29372d" stroke-width="5"/><path d="M408 76v73M551 158v91M282 151v99M75 216h650" stroke="#26342b" stroke-width="5" fill="none"/><path d="M91 192h45l-10 23H80ZM693 178h28l10 31h-38Z" fill="#e8e7d5"/><path d="M95 243h590" stroke="#1c251f" stroke-width="14"/><path d="M210 253h390" stroke="#1c251f" stroke-width="10"/><g fill="#151a16" stroke="#39443b" stroke-width="8"><circle cx="218" cy="255" r="54"/><circle cx="616" cy="255" r="54"/></g><g fill="#b5beb2" stroke="#566158" stroke-width="5"><circle cx="218" cy="255" r="27"/><circle cx="616" cy="255" r="27"/></g><g fill="#566158"><path d="M218 232v46M195 255h46M616 232v46M593 255h46" stroke="#566158" stroke-width="7"/></g><path d="M120 169h136M586 164h95" stroke="#f4f3e9" stroke-width="4" opacity=".55"/><text x="460" y="211" font-family="Arial,sans-serif" font-size="22" font-weight="900" letter-spacing="3" fill="#f7f6ed">DZ</text><path d="M65 235h-20v-17h35M716 239h25" stroke="#1a211b" stroke-width="10" fill="none"/></svg>`; };
  const markArt = c => `<div class="mark-art" style="--c:${colourOf(c)}"><span class="brand-mark"><span>DZ</span></span></div>`;
  const productArt = p => isVehicle(p.category) ? vehicleArt(colourOf(p.colour), `${p.name} illustration`) : markArt(p.colour || "#aeb6c0");

  const priceHtml = p => p.priceMode === "coming_soon" ? `<div class="price price-note">Coming soon</div>`
    : p.priceMode === "poa" ? `<div class="price price-note">Price on application</div>`
    : (p.priceAud === null || p.priceAud === undefined) ? `<div class="price price-note">Price to be announced</div>`
    : `<div class="price"><span class="price-cur">AUD</span> ${esc(money(p.priceAud))}</div>`;
  const priceShort = p => p.priceMode === "coming_soon" ? "Coming soon" : p.priceMode === "poa" ? "Price on application" : (p.priceAud == null ? "" : money(p.priceAud));

  const productCard = p => { const img = safeImg((p.images || [])[0]);
    return `<a class="product-card" href="/products/${esc(p.slug)}" style="--accent:${colourOf(p.colour)}"><div class="product-card-img">${img ? `<img src="${img}" alt="${esc(p.name)}" loading="lazy">` : productArt(p)}</div><div class="product-card-body"><span class="tag">${esc(p.category)}</span><h3>${esc(p.name)}</h3>${p.summary ? `<p>${esc(p.summary)}</p>` : ""}<span class="product-card-price">${esc(priceShort(p))}</span></div></a>`; };
  const productGrid = list => list.length ? `<div class="product-grid">${list.map(productCard).join("")}</div>` : `<div class="empty">No products to show here yet.</div>`;

  const specGroups = specs => { const groups = new Map(); for (const s of (specs || []).filter(x => x.value)) { const k = s.group || ""; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); } return groups; };
  const specTable = rows => `<dl class="spec-list">${rows.map(r => `<div><dt>${esc(r.label)}</dt><dd>${esc(r.value) || "—"}</dd></div>`).join("")}</dl>`;

  function renderProduct(p) {
    const localImgs = (p.images || []).map(safeImg).filter(Boolean);
    const printfulImgs = (p.printfulVariants || []).map(v => v.image).filter(Boolean);
    const imgs = [...new Set([...localImgs, ...printfulImgs])].slice(0, 20);
    const main = imgs.length ? `<img id="galleryMain" src="${imgs[0]}" alt="${esc(p.name)} mockup" loading="eager">` : productArt(p);
    const sideMockups = imgs.length > 1 ? `<button type="button" class="gallery-side gallery-side-prev" data-gallery-step="-1" aria-label="Previous mockup"><img src="${esc(imgs[imgs.length - 1])}" alt="" loading="lazy"></button><button type="button" class="gallery-side gallery-side-next" data-gallery-step="1" aria-label="Next mockup"><img src="${esc(imgs[1])}" alt="" loading="lazy"></button>` : "";
    const thumbs = imgs.length > 1 ? `<div class="gallery-thumbs" aria-label="Product mockups">${imgs.map((s, i) => `<button type="button" class="thumb${i ? "" : " on"}" data-thumb="${esc(s)}" aria-label="Show mockup ${i + 1}"><img src="${esc(s)}" alt="Mockup ${i + 1}" loading="lazy"></button>`).join("")}</div>` : "";
    const badge = p.status === "draft" ? "Draft preview" : "";
    const detailVariants = (p.printfulVariants || []).filter(v =>
      v.synced && v.catalogVariantId && v.currency === "AUD" &&
      Number.isFinite(v.retailPrice) && v.retailPrice >= 0 && v.size && v.colour
    );
    const detailSizes = [...new Set(detailVariants.map(v => v.size))];
    const detailColours = [...new Set(detailVariants.map(v => v.colour))];
    const firstVariant = detailVariants[0];
    const buyControls = firstVariant ? `
      <div class="product-buy-options">
        <label for="detailSize">Size
          <select id="detailSize" data-detail-size>${detailSizes.map(s => `<option value="${esc(s)}" ${s === firstVariant.size ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        </label>
        <label for="detailColour">Colour
          <select id="detailColour" data-detail-colour>${detailColours.map(c => `<option value="${esc(c)}" ${c === firstVariant.colour ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        </label>
        <div class="price" data-detail-price>${esc(money(firstVariant.retailPrice))}</div>
        <button class="btn" type="button" data-detail-add>Add to cart +</button>
        <p class="status" data-detail-status role="status" aria-live="polite"></p>
      </div>` : "";
    const specs = [...specGroups(p.specs)].map(([g, rows]) => `<div class="spec-group">${g ? `<h4>${esc(g)}</h4>` : ""}${specTable(rows)}</div>`).join("");
    const subject = encodeURIComponent(p.name);
    return `<div class="page-shell product-page" style="--accent:${colourOf(p.colour)}">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/products">Products</a><span>/</span><a href="/products?category=${esc(slug(p.category))}">${esc(p.category)}</a></nav>
      <div class="container product-hero"><div class="gallery"><div class="gallery-main">${sideMockups}${main}</div>${thumbs}</div>
        <div class="product-summary">${badge ? `<span class="concept-label">${esc(badge)}</span>` : ""}
          <h1 data-vkey="product-name">${esc(p.name)}</h1>${p.model ? `<div class="model">${esc(p.model)}</div>` : ""}
          ${p.summary ? `<p class="lead" data-vkey="product-summary">${esc(p.summary)}</p>` : ""}${firstVariant ? "" : priceHtml(p)}
          ${firstVariant ? buyControls : `<div class="hero-actions"><a class="btn" href="/contact?subject=${subject}">Enquire about this ${isVehicle(p.category) ? "vehicle" : "product"}</a></div>`}</div></div>
      <div class="container product-body">
        ${p.description ? `<section class="pblock"><h2>Overview</h2><div class="prose" data-vkey="product-description">${para(p.description)}</div></section>` : ""}
        ${(p.components || []).length ? `<section class="pblock"><h2>Components</h2><ul class="component-list">${p.components.map(c => `<li><b>${esc(c.name)}</b>${c.optional ? `<span class="chip">Optional</span>` : ""}${c.description ? `<p>${esc(c.description)}</p>` : ""}</li>`).join("")}</ul></section>` : ""}
        ${(p.materials || []).length ? `<section class="pblock"><h2>Materials</h2><div class="material-grid">${p.materials.map(m => `<article class="material"><h3>${esc(m.name)}</h3>${m.description ? `<p>${esc(m.description)}</p>` : ""}${m.usedIn ? `<span class="used-in">Used in: ${esc(m.usedIn)}</span>` : ""}</article>`).join("")}</div></section>` : ""}
        ${specs ? `<section class="pblock"><h2>Specifications</h2>${specs}</section>` : ""}
      </div></div>`;
  }

  function renderBlock(b, products, key) {
    if (b.type === "heading") { const l = [1, 2, 3].includes(b.level) ? b.level : 2; return `<h${l} class="blk-h" data-vkey="${key}-text">${esc(b.text)}</h${l}>`; }
    if (b.type === "paragraph") return `<div class="prose blk" data-vkey="${key}-text">${para(b.text)}</div>`;
    if (b.type === "image") { const s = safeImg(b.src); return s ? `<figure class="blk"><img data-vkey="${key}-image" src="${s}" alt="${esc(b.alt)}">${b.caption ? `<figcaption data-vkey="${key}-caption">${esc(b.caption)}</figcaption>` : ""}</figure>` : `<div class="empty blk">Choose an image for this block.</div>`; }
    if (b.type === "button") return b.label ? `<div class="blk"><a class="btn${b.style === "dark" ? " btn-ink" : ""}" data-vkey="${key}-button" href="${esc(safeHref(b.href))}">${esc(b.label)}</a></div>` : "";
    if (b.type === "products") {
      let list = products || [];
      if ((b.ids || []).length) list = b.ids.map(id => list.find(p => p.id === id)).filter(Boolean);
      else if (b.category) list = list.filter(p => slug(p.category) === slug(b.category));
      return `<div class="blk">${b.title ? `<h2 class="blk-h" data-vkey="${key}-title">${esc(b.title)}</h2>` : ""}${productGrid(list.slice(0, b.limit || 12))}</div>`;
    }
    if (b.type === "specs") return `<div class="blk">${b.title ? `<h2 class="blk-h">${esc(b.title)}</h2>` : ""}${(b.rows || []).length ? specTable(b.rows) : `<div class="empty">Add some specification rows.</div>`}</div>`;
    if (b.type === "divider") return `<hr class="blk-hr">`;
    return "";
  }
  const renderPage = (page, products) => `<div class="page-shell custom-page layout-${esc(page.layout || "standard")}"><div class="custom-inner">${(page.blocks || []).map((b, i) => renderBlock(b, products, `block-${i}`)).join("") || `<div class="empty">This page has no content yet.</div>`}</div></div>`;

  function wireGallery(root) {
    const thumbs = [...root.querySelectorAll("[data-thumb]")];
    const main = root.querySelector("#galleryMain");
    const sideButtons = [...root.querySelectorAll("[data-gallery-step]")];
    if (!main || !thumbs.length) return;
    const images = thumbs.map(b => b.dataset.thumb);
    let current = Math.max(0, thumbs.findIndex(b => b.classList.contains("on")));
    const show = next => {
      current = (next + images.length) % images.length;
      main.src = images[current];
      thumbs.forEach((b,i) => b.classList.toggle("on", i === current));
      const prev = root.querySelector(".gallery-side-prev img");
      const after = root.querySelector(".gallery-side-next img");
      if (prev) prev.src = images[(current - 1 + images.length) % images.length];
      if (after) after.src = images[(current + 1) % images.length];
      thumbs[current].scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    };
    thumbs.forEach((b,i) => b.addEventListener("click", () => show(i)));
    sideButtons.forEach(b => b.addEventListener("click", () => show(current + Number(b.dataset.galleryStep))));
  }
  g.DarZ = { esc, money, slug, safeHref, safeImg, isVehicle, vehicleArt, productArt, productCard, productGrid, renderProduct, renderPage, wireGallery, priceShort };
})(window);
