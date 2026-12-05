// DarZ owner panel. All data goes through /api/owner/*, which the server only allows for the owner account.
(() => {
  const { esc } = DarZ;
  const $ = (s, r = document) => r.querySelector(s);
  const main = $("#main"), dlg = $("#dlg");
  const call = async (url, opts) => { try { return await api(url, opts); } catch (e) { if (e.status === 401) location.href = "/account?next=admin"; throw e; } };
  const OWN = "/api/owner";
  const fmtDate = s => s ? new Date(s.replace(" ", "T") + "Z").toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }) : "";
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  function toast(msg, err) {
    const t = document.createElement("div"); t.className = "toast" + (err ? " err" : ""); t.textContent = msg;
    $("#toasts").appendChild(t); setTimeout(() => t.remove(), err ? 7000 : 3500);
  }
  const fail = e => toast(e.message || "Something went wrong.", true);
  function confirmBox({ title, body, ok = "Delete", danger = true }) {
    return new Promise(res => {
      let done = false; const fin = v => { done = true; dlg.close(); res(v); };
      dlg.innerHTML = `<div class="dlg"><h2>${esc(title)}</h2><p>${esc(body)}</p><div class="row"><button class="btn" id="dNo">Cancel</button><button class="btn ${danger ? "danger" : "primary"}" id="dYes">${esc(ok)}</button></div></div>`;
      dlg.showModal(); $("#dNo").onclick = () => fin(false); $("#dYes").onclick = () => fin(true); dlg.onclose = () => { if (!done) res(false); };
    });
  }

  // ----- tiny data binding: inputs with data-path="a.0.b" read/write the draft object -----
  const getP = (o, p) => p.split(".").reduce((a, k) => a?.[k], o);
  const setP = (o, p, v) => { const ks = p.split("."), last = ks.pop(); ks.reduce((a, k) => a[k], o)[last] = v; };
  function bind(root, obj, onChange) {
    root.querySelectorAll("[data-path]").forEach(inp => {
      const p = inp.dataset.path, v = getP(obj, p);
      if (inp.type === "checkbox") inp.checked = !!v; else if (inp.type === "radio") inp.checked = String(v) === inp.value; else inp.value = v ?? "";
      inp.addEventListener(["SELECT"].includes(inp.tagName) || ["radio", "checkbox"].includes(inp.type) ? "change" : "input", () => {
        setP(obj, p, inp.type === "checkbox" ? inp.checked : inp.value); onChange(p, inp);
      });
    });
  }
  const move = (arr, i, dir) => { const j = i + dir; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; };

  // ----- uploads & media picker -----
  async function uploadFiles(files) {
    const out = [];
    for (const f of [...files]) {
      if (f.size > 8 * 1024 * 1024) { toast(`${f.name} is larger than 8 MB.`, true); continue; }
      try { out.push((await call(`${OWN}/media`, { method: "POST", raw: f, headers: { "X-Filename": encodeURIComponent(f.name) } })).media); }
      catch (e) { toast(`${f.name}: ${e.message}`, true); }
    }
    if (out.length) toast(`Uploaded ${out.length} image${out.length > 1 ? "s" : ""}.`);
    return out;
  }
  function pickMedia(multi) {
    return new Promise(async res => {
      let sel = new Set(), done = false;
      const finish = v => { done = true; dlg.close(); res(v); };
      const draw = async () => {
        let media; try { media = (await call(`${OWN}/media`)).media; } catch (e) { fail(e); return finish([]); }
        dlg.innerHTML = `<div class="dlg"><h2>Media Library</h2><p class="hint">${multi ? "Click images to select them." : "Click an image to choose it."}</p>
          <label class="btn sm" style="margin-bottom:12px">Upload new images<input type="file" id="pkUp" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden></label>
          ${media.length ? `<div class="media-grid" style="max-height:52vh;overflow:auto">${media.map(m => `<div class="mi pick ${sel.has(m.url) ? "sel" : ""}" data-url="${esc(m.url)}"><img src="${esc(m.url)}" alt=""><div>${esc(m.name)}</div></div>`).join("")}</div>` : `<div class="empty">No images yet. Upload your first one.</div>`}
          <div class="row"><button class="btn" id="pkNo">Cancel</button><button class="btn primary" id="pkOk">Use selected</button></div></div>`;
        $("#pkUp").onchange = async e => { const up = await uploadFiles(e.target.files); up.forEach(m => sel.add(m.url)); if (!multi && up.length) return finish([up[0].url]); draw(); };
        dlg.querySelectorAll(".pick").forEach(t => t.onclick = () => { const u = t.dataset.url; if (!multi) return finish([u]); sel.has(u) ? sel.delete(u) : sel.add(u); t.classList.toggle("sel"); });
        $("#pkNo").onclick = () => finish([]); $("#pkOk").onclick = () => finish([...sel]);
      };
      dlg.onclose = () => { if (!done) res([]); };
      await draw(); if (!dlg.open) dlg.showModal();
    });
  }

  // ----- navigation -----
  const SECTIONS = [["overview", "Overview"], ["studio", "Design Studio"], ["products", "Product Manager"], ["pages", "Page Manager"], ["media", "Media Library"], ["customers", "Customer Accounts"], ["enquiries", "Customer Enquiries"], ["orders", "Orders"], ["settings", "Website Settings"], ["printful", "Printful"], ["code", "Code Studio"]];
  let dirtyFn = null, currentHash = "", newEnq = 0;
  const go = h => { location.hash = h; };
  function drawNav(active) {
    $("#sideNav").innerHTML = SECTIONS.map(([k, l]) => `<a href="#${k}" class="${k === active ? "on" : ""}">${l}${k === "enquiries" && newEnq ? `<span class="n">${newEnq}</span>` : ""}</a>`).join("");
  }
  window.addEventListener("beforeunload", e => { if (dirtyFn && dirtyFn()) { e.preventDefault(); e.returnValue = ""; } });
  window.addEventListener("hashchange", () => {
    if (dirtyFn && dirtyFn() && !confirm("You have unsaved changes. Leave without saving?")) { history.replaceState(null, "", currentHash || "#overview"); return; }
    route();
  });
  async function route() {
    dirtyFn = null;
    const [sec = "overview", a, b] = (location.hash.slice(1) || "overview").split("/");
    currentHash = location.hash || "#overview";
    drawNav(sec); main.innerHTML = `<div class="loading">Loading…</div>`; window.scrollTo(0, 0);
    try {
      if (sec === "overview") await overview();
      else if (sec === "studio") a ? await studioEditor(a, b) : await studioList();
      else if (sec === "products") await productManager();
      else if (sec === "pages") a ? await pageEditor(a) : await pageList();
      else if (sec === "media") await mediaLibrary();
      else if (sec === "customers") await customers();
      else if (sec === "enquiries") await enquiries();
      else if (sec === "orders") await ordersPage();
      else if (sec === "settings") await settingsPage();
      else if (sec === "printful") await printfulPage();
      else if (sec === "code") { dirtyFn = DarZCodeStudio.isDirty; await DarZCodeStudio.render(main); }
      else go("overview");
    } catch (e) { main.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`; }
  }
  const head = (title, sub, actions = "") => `<div class="page-title"><div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ""}</div><div class="row">${actions}</div></div>`;
  const statusPill = s => `<span class="pill ${s === "published" ? "pub" : ""}">${s === "published" ? "Published" : "Draft"}</span>`;
  const priceText = p => p.priceMode === "coming_soon" ? "Coming soon" : p.priceMode === "poa" ? "Price on application" : p.priceAud == null ? "—" : DarZ.money(p.priceAud);

  // ---------- Overview ----------
  async function overview() {
    const s = await call(`${OWN}/summary`); const c = s.counts; newEnq = c.enquiriesNew; drawNav("overview");
    main.innerHTML = head("Overview", `Signed in as ${me.name}. Everything you publish here appears on the public website straight away.`, `<a class="btn primary" href="#studio/new/wear">New DarZ Wear product</a><a class="btn" href="#pages/new">New page</a>`) + `
      <div class="grid g4"><div class="stat"><b>${c.productsPublished}</b><span>Published products</span></div><div class="stat"><b>${c.productsDraft}</b><span>Draft designs</span></div><div class="stat"><b>${c.pagesPublished}</b><span>Live pages</span></div><div class="stat"><b>${c.customers}</b><span>Customers</span></div></div>
      <div class="grid g2" style="margin-top:16px"><div class="card"><h3>Recent designs</h3>${s.recentProducts.length ? `<table style="margin-top:10px"><tbody>${s.recentProducts.map(p => `<tr><td><a href="#studio/${p.id}"><b>${esc(p.name)}</b></a><br><small>${esc(p.category)}</small></td><td>${statusPill(p.status)}</td><td><small>${fmtDate(p.updated_at)}</small></td></tr>`).join("")}</tbody></table>` : `<p class="hint">No designs yet. Start in the Design Studio.</p>`}</div>
      <div class="card"><h3>Latest enquiries <small>(${c.enquiriesNew} new)</small></h3>${s.recentEnquiries.length ? s.recentEnquiries.map(e => `<div style="padding:8px 0;border-bottom:1px solid #edf0f3"><b>${esc(e.name)}</b> ${e.status === "new" ? '<span class="pill new">New</span>' : ""}<br><small>${esc(e.topic)} · ${fmtDate(e.created_at)}</small></div>`).join("") : `<p class="hint">No enquiries yet.</p>`}<p><a href="#enquiries">All enquiries →</a></p></div></div>
      <div class="card" style="margin-top:16px"><h3>Quick start</h3><ol style="margin:10px 0 0;padding-left:20px;line-height:1.9"><li>Open <b>Design Studio</b> and choose what you are designing.</li><li>Fill in the details; the preview on the right updates as you type.</li><li>Press <b>Publish</b>. It appears on the website, with its own page and category.</li><li>Use <b>Page Manager</b> for any extra website page (About, Dealers, News…).</li></ol></div>`;
  }

  // ---------- Design Studio ----------
  const VEH = [["Engine & drivetrain", ["Engine", "Transmission", "Drivetrain", "Power", "Torque"]], ["Capability", ["Fuel capacity", "Payload", "Towing capacity", "Ground clearance"]], ["Dimensions & weight", ["Dimensions", "Weight"]], ["Safety", ["Safety features"]]];
  const KINDS = {
    car: { label: "DarZ Car", note: "Vehicles and future car designs", category: "DarZ Car", templates: ["Dual-cab ute","SUV","Coupe","4x4 wagon"], specs: VEH, materials: ["High-strength steel", "Aluminium", "Stainless steel", "Carbon fibre", "Leather", "Rubber", "Glass", "Automotive fabric"], componentLabel: "Vehicle components", componentHint: "Parts and optional vehicle equipment, such as bull bars, roof racks, winches and wheels." },
    wear: { label: "DarZ Wear", note: "Clothing and apparel", category: "DarZ Wear", templates: ["Classic T-shirt","Hoodie","Cap","Long-sleeve shirt"], specs: [["Fit & sizing", ["Available sizes", "Fit", "Cut"]], ["Fabric & care", ["Main fabric", "Fabric weight", "Care instructions"]], ["Product details", ["Colour options", "Print method", "Available styles"]]], materials: ["Cotton", "Organic cotton", "Cotton-polyester blend", "Polyester", "Fleece", "French terry", "Nylon", "Elastane", "Embroidered thread", "Screen-print ink"], componentLabel: "Sizes & options", componentHint: "Add available sizes, colours, fits or customisation options customers can choose." },
    scentz: { label: "DarZ Scentz", note: "Fragrances and scent products", category: "DarZ Scentz", templates: ["Classic cylinder bottle","Square glass bottle","Slim travel bottle","Hanging car diffuser"], specs: [["Fragrance", ["Scent family", "Top notes", "Middle notes", "Base notes"]], ["Product details", ["Volume", "Scent strength", "Approximate duration", "Bottle type"]]], materials: ["Fragrance concentrate", "Fragrance base", "Glass", "PET plastic", "Aluminium", "Paper label", "Cardboard packaging", "Wooden cap"], componentLabel: "Scent & packaging options", componentHint: "Add scent variants, bottle styles, sizes and packaging choices." },
    mini: { label: "DarZ Mini", note: "Toys and mini products", category: "DarZ Mini", templates: ["Die-cast miniature","Remote-control model","Plastic model kit","Plush toy"], specs: [["Toy details", ["Recommended age", "Dimensions", "Weight", "Scale"]], ["Safety & finish", ["Material grade", "Finish", "Care instructions"]]], materials: ["ABS plastic", "PLA", "TPU", "Silicone", "Plush fabric", "Polyester stuffing", "Die-cast metal", "Paint", "Cardboard packaging"], componentLabel: "Toy features & options", componentHint: "Add moving parts, accessories, colours, play features or included pieces." },
    gear: { label: "DarZ Gear", note: "Accessories and everyday gear", category: "DarZ Gear", templates: ["Keyring","Bottle","Bag","Storage case"], specs: [["Product details", ["Dimensions", "Weight", "Compatibility"]], ["Use & performance", ["Capacity", "Weather resistance", "Care instructions"]]], materials: ["Nylon", "Polyester", "Canvas", "Leather", "Stainless steel", "Aluminium", "Rubber", "Silicone", "ABS plastic", "Zinc alloy"], componentLabel: "Features & options", componentHint: "Add included accessories, attachment options, compatible items or colour choices." },
    mech: { label: "DarZ Mech", note: "Mechanical parts and equipment", category: "DarZ Mech", templates: ["Mechanical assembly","Vehicle component","Mounting bracket","Custom part"], specs: [["Engineering", ["Part number", "Dimensions", "Weight", "Tolerance"]], ["Fitment & performance", ["Compatibility", "Material grade", "Finish", "Load rating"]]], materials: ["Mild steel", "High-strength steel", "Stainless steel", "Aluminium", "Cast iron", "Brass", "Carbon fibre", "Nylon", "Rubber", "Powder coat"], componentLabel: "Parts & assemblies", componentHint: "Add sub-parts, assemblies, fitment requirements or optional extras." }
  };
  const kindOfCategory = c => Object.entries(KINDS).find(([, k]) => k.category.toLowerCase() === String(c || "").toLowerCase())?.[0] || (/^darz scents$/i.test(String(c || "")) ? "scentz" : (DarZ.isVehicle(c) ? "car" : "gear"));
  const profileFor = d => KINDS[kindOfCategory(d.category)] || KINDS.gear;
    const SWATCHES = ["#aeb6c0", "#46515d", "#10151b", "#c9a56a", "#a9b18c", "#8a2b2b", "#2c4a6e", "#e9edf1"];
  const specRows = k => (KINDS[k]?.specs || []).flatMap(([g, ls]) => ls.map(l => ({ group: g, label: l, value: "" })));
  const blankProduct = k => ({ id: null, slug: "", name: "", category: KINDS[k].category, model: "", summary: "", description: "", status: "draft", priceMode: "price", priceAud: "", colour: "#aeb6c0", images: [], materials: [], specs: specRows(k), components: [] });
  const thumb = p => { const i = (p.images || [])[0]; return i ? `<img src="${esc(i)}" alt="">` : DarZ.productArt(p); };

  async function studioList() {
    const { products } = await call(`${OWN}/products`);
    main.innerHTML = head("Design Studio", "Create products for each DarZ division. Choose a division below, add its details and publish when it is ready.") +
      `<div class="card" style="margin-bottom:22px"><h3>Start a new design</h3><div class="tpl" style="margin-top:12px">${Object.entries(KINDS).map(([k, v]) => `<button data-new="${k}">${esc(v.label)}<small>${esc(v.note)}</small></button>`).join("")}</div></div>
      <h2 style="margin-bottom:12px">Your designs (${products.length})</h2>` +
      (products.length ? `<div class="dcards">${products.map(p => `<article class="dcard" style="--accent:${esc(p.colour)}"><div class="dthumb">${thumb(p)}</div><div class="dbody"><div class="row" style="justify-content:space-between">${statusPill(p.status)}<span class="dmeta">${esc(p.category)}</span></div><h3>${esc(p.name)}</h3><div class="dmeta">${esc(p.model || "No model name")} · ${esc(priceText(p))}</div></div><div class="dact"><a class="btn sm primary" href="#studio/${p.id}">Edit</a>${p.printfulVariantCount ? `<button class="btn sm" data-pf-preview="${p.id}">Preview variants (${p.printfulVariantCount})</button>` : ""}<button class="btn sm" data-dup="${p.id}">Duplicate</button><button class="btn sm danger" data-del="${p.id}" data-name="${esc(p.name)}">Delete</button></div></article>`).join("")}</div>` : `<div class="empty">No products yet. Choose a DarZ division above to create your first one.</div>`);
    main.querySelectorAll("[data-new]").forEach(b => b.onclick = () => go(`studio/new/${b.dataset.new}`));
    main.querySelectorAll("[data-pf-preview]").forEach(b => b.onclick = async () => {
      b.disabled = true; b.textContent = "Loading…";
      try {
        const r = await call(`${OWN}/products/${b.dataset.pfPreview}/printful-preview`);
        const lines = r.variants.map(v => `${v.size || v.name || "Option"}${v.colour ? " · " + v.colour : ""} — ID ${v.syncVariantId}${v.synced ? "" : " (not synced)"}`);
        alert(`${r.product.name} — ${r.variants.length} Printful variants\\n\\n${lines.join("\\n")}\\n\\nProduct status: ${r.product.status}. This is a private owner preview; the product has not been published.`);
      } catch (e) { fail(e); }
      finally { b.disabled = false; b.textContent = "Preview variants"; }
    });
    main.querySelectorAll("[data-dup]").forEach(b => b.onclick = async () => { try { const r = await call(`${OWN}/products/${b.dataset.dup}/duplicate`, { method: "POST", body: {} }); toast(r.message); go(`studio/${r.product.id}`); } catch (e) { fail(e); } });
    main.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { if (!await confirmBox({ title: "Delete this design?", body: `“${b.dataset.name}” will be permanently deleted, including its public page if published. This cannot be undone.` })) return; try { toast((await call(`${OWN}/products/${b.dataset.del}`, { method: "DELETE" })).message); studioList(); } catch (e) { fail(e); } });
  }

  // generic editor used by both the Design Studio and the Page Manager
  async function openEditor(cfg) {
    const d = cfg.draft; let snap = JSON.stringify(d), tab = cfg.tabs[0].id, ready = false;
    const dirty = () => JSON.stringify(d) !== snap; dirtyFn = dirty;
    main.innerHTML = `<div class="toolbar" id="tb"></div><div class="editor"><div><div class="tabs" id="tabs"></div><div class="card" id="tabBody"></div></div><div class="preview"><div class="pvbar"><b>Live preview</b><span class="sp"></span><button class="btn sm" data-dev="desktop">Desktop</button><button class="btn sm" data-dev="mobile">Mobile</button></div><iframe class="pvframe" id="pv" title="Live preview" src="/admin/preview.html"></iframe></div></div>`;
    const body = $("#tabBody"), frame = $("#pv"), tb = $("#tb");
    const send = () => { if (ready) frame.contentWindow.postMessage({ kind: cfg.previewKind, data: cfg.previewData(d), products: cfg.previewProducts?.() }, location.origin); };
    const sendSoon = debounce(send, 120);
    const onMsg = e => { if (e.origin === location.origin && e.data?.ready && e.source === frame.contentWindow) { ready = true; send(); } };
    window.addEventListener("message", onMsg);
    const cleanup = () => window.removeEventListener("message", onMsg); window.addEventListener("hashchange", cleanup, { once: true });
    document.querySelectorAll("[data-dev]").forEach(b => b.onclick = () => frame.classList.toggle("mobile", b.dataset.dev === "mobile"));

    const drawBar = () => {
      const pub = d.status === "published";
      tb.innerHTML = `<a class="btn sm" href="${cfg.listHash}">← ${cfg.listLabel}</a><h2>${esc(d[cfg.titleKey] || `Untitled ${cfg.noun}`)}</h2>${d.id ? statusPill(d.status) : '<span class="pill">New</span>'}${dirty() ? '<span class="pill new">Unsaved changes</span>' : ""}<span class="sp"></span>
        <button class="btn" data-do="save">${pub ? "Save changes" : "Save draft"}</button>
        ${pub ? `<button class="btn" data-do="unpublish">Unpublish</button>` : `<button class="btn good" data-do="publish">Publish</button>`}
        ${pub ? `<a class="btn" href="${esc(cfg.publicUrl(d))}" target="_blank" rel="noopener">View live ↗</a>` : ""}
        <button class="btn" data-do="dup" ${d.id ? "" : "disabled"}>Duplicate</button><button class="btn danger" data-do="del">Delete</button>`;
    };
    const drawTabs = () => { $("#tabs").innerHTML = cfg.tabs.map(t => `<button data-tab="${t.id}" class="${t.id === tab ? "on" : ""}">${t.label}</button>`).join(""); };
    const changed = () => { drawBar(); sendSoon(); };
    const drawTab = () => { const t = cfg.tabs.find(x => x.id === tab); body.innerHTML = t.html(d, cfg); bind(body, d, (p) => { t.onInput?.(p, d); changed(); }); };
    const act = async (name, args, extra) => { const t = cfg.tabs.find(x => x.id === tab); const r = await t.act(name, args, d, extra); if (r !== false) drawTab(); changed(); };

    $("#tabs").addEventListener("click", e => { const b = e.target.closest("[data-tab]"); if (b) { tab = b.dataset.tab; drawTabs(); drawTab(); } });
    body.addEventListener("click", async e => { const b = e.target.closest("[data-act]"); if (!b) return; e.preventDefault(); const [a, ...args] = b.dataset.act.split(":"); try { await act(a, args); } catch (err) { fail(err); } });
    body.addEventListener("change", async e => {
      if (e.target.matches("[data-file]")) { try { await act(e.target.dataset.file, [], e.target.files); } catch (err) { fail(err); } e.target.value = ""; }
      else if (e.target.matches("[data-chg]")) { const [a, ...args] = e.target.dataset.chg.split(":"); try { if (a === "basecar") { const value = e.target.value; let row = d.specs.find(x => x.label === "Based on DarZ Car"); if (!value) { if (row) d.specs.splice(d.specs.indexOf(row),1); } else if (!row) d.specs.push({group:"Miniature base",label:"Based on DarZ Car",value}); else row.value = value; drawBar(); sendSoon(); drawTab(); } else await act(a, args, e.target.type === "checkbox" ? e.target.checked : e.target.value); } catch (err) { fail(err); } }
    });
    // drag and drop (images)
    body.addEventListener("dragstart", e => { const t = e.target.closest("[data-drag]"); if (t) e.dataTransfer.setData("text/plain", t.dataset.drag); });
    body.addEventListener("dragover", e => { if (e.target.closest("[data-drag]")) e.preventDefault(); });
    body.addEventListener("drop", async e => { const t = e.target.closest("[data-drag]"); if (!t) return; e.preventDefault(); const from = +e.dataTransfer.getData("text/plain"), to = +t.dataset.drag; if (Number.isInteger(from) && from !== to) { const [x] = d.images.splice(from, 1); d.images.splice(to, 0, x); drawTab(); changed(); } });

    async function save() {
      const msg = cfg.valid(d); if (msg) { toast(msg, true); return false; }
      try {
        const r = d.id ? await call(`${cfg.api}/${d.id}`, { method: "PUT", body: cfg.payload(d) }) : await call(cfg.api, { method: "POST", body: cfg.payload(d) });
        const fresh = r[cfg.respKey]; const wasNew = !d.id;
        Object.keys(d).forEach(k => delete d[k]); Object.assign(d, fresh); snap = JSON.stringify(d);
        if (wasNew) { history.replaceState(null, "", `${cfg.listHash}/${d.id}`); currentHash = `${cfg.listHash}/${d.id}`; }
        toast(r.message); drawBar(); drawTab(); sendSoon(); return true;
      } catch (e) { fail(e); return false; }
    }
    const setFrom = r => { Object.keys(d).forEach(k => delete d[k]); Object.assign(d, r[cfg.respKey]); snap = JSON.stringify(d); drawBar(); drawTab(); sendSoon(); };
    tb.addEventListener("click", async e => {
      const b = e.target.closest("[data-do]"); if (!b) return; const a = b.dataset.do;
      try {
        if (a === "save") await save();
        else if (a === "publish") { if (await save()) { const r = await call(`${cfg.api}/${d.id}/publish`, { method: "POST", body: {} }); setFrom(r); toast(r.message); } }
        else if (a === "unpublish") { if (dirty() && !await save()) return; const r = await call(`${cfg.api}/${d.id}/unpublish`, { method: "POST", body: {} }); setFrom(r); toast(r.message); }
        else if (a === "dup") { if (dirty() && !await save()) return; const r = await call(`${cfg.api}/${d.id}/duplicate`, { method: "POST", body: {} }); toast(r.message); snap = JSON.stringify(d); go(`${cfg.listHash.slice(1)}/${r[cfg.respKey].id}`); }
        else if (a === "del") {
          if (!await confirmBox({ title: `Delete this ${cfg.noun}?`, body: d.id ? `“${d[cfg.titleKey]}” will be permanently deleted${d.status === "published" ? " and removed from the public website" : ""}. This cannot be undone.` : "Your unsaved work will be discarded." })) return;
          if (d.id) toast((await call(`${cfg.api}/${d.id}`, { method: "DELETE" })).message);
          snap = JSON.stringify(d); go(cfg.listHash.slice(1));
        }
      } catch (err) { fail(err); }
    });
    drawBar(); drawTabs(); drawTab();
  }

  const field = (label, inner, hint) => `<div class="field"><label class="f">${label}</label>${inner}${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;
  const inp = (path, ph = "", type = "text", extra = "") => `<input type="${type}" data-path="${path}" placeholder="${esc(ph)}" ${extra}>`;
  const rowHead = (title, i, list) => `<div class="rep-head"><b>${esc(title)}</b><button class="btn sm" data-act="up:${list}:${i}" title="Move up">↑</button><button class="btn sm" data-act="down:${list}:${i}" title="Move down">↓</button><button class="btn sm danger" data-act="del:${list}:${i}" title="Remove">Remove</button></div>`;
  const listAct = (a, args, d) => { const [list, i] = args; if (a === "up") move(d[list], +i, -1); else if (a === "down") move(d[list], +i, 1); else if (a === "del") d[list].splice(+i, 1); else return null; return true; };

  async function studioEditor(a, b) {
    let draft;
    if (a === "new") { if (!KINDS[b]) return go("studio"); draft = blankProduct(b); }
    else draft = (await call(`${OWN}/products/${encodeURIComponent(a)}`)).product;
    const allProducts = (await call(`${OWN}/products`)).products;
    const carDesigns = allProducts.filter(p => /^darz car$/i.test(p.category || ""));
    const cats = [...new Set([...Object.values(KINDS).map(k => k.category), ...allProducts.map(p => p.category)])].sort();
    const tabs = [
      { id: "template", label: "Template", html: d => {
        const k = kindOfCategory(d.category), profile = KINDS[k], templates = profile?.templates || [];
        const current = d.specs.find(x => x.label === "Design template")?.value || templates[0] || "";
        const base = d.specs.find(x => x.label === "Based on DarZ Car")?.value || "";
        return `<p class="hint">Start with a ${esc(profile?.label || "product")} template, then customise the details. You can switch templates at any time.</p>
          <div class="tpl" style="margin:12px 0">${templates.map(t => `<button class="${current===t?"on":""}" data-act="settemplate:${encodeURIComponent(t)}">${esc(t)}<small>${k==="scentz"?"Bottle / diffuser shape":k==="mini"?"Mini product style":k==="wear"?"Clothing blank":k==="car"?"Vehicle body style":"Product starting shape"}</small></button>`).join("")}</div>
          ${k==="scentz" ? `<div class="card"><h3>Editable bottle design</h3><div class="cols">${field("Bottle shape", inp("model", "e.g. Square glass bottle"))}${field("Bottle volume", inp("summary", "e.g. 100 mL"))}</div><p class="hint">Choose a bottle above, then edit its cap, glass, fragrance and label in the other tabs.</p></div>` : ""}
          ${k==="mini" ? `<div class="card"><h3>Choose an existing DarZ Car design</h3><p class="hint">Use one of your car designs as the base for a miniature. The original car design stays unchanged.</p>${field("Car design", `<select data-chg="basecar"><option value="">Choose a DarZ Car design…</option>${carDesigns.map(p=>`<option value="${p.id}|${esc(p.name)}" ${base.endsWith("|"+p.name)?"selected":""}>${esc(p.name)}${p.status==="draft"?" (draft)":""}</option>`).join("")}</select>`)}${carDesigns.length?"":'<p class="hint">Create a DarZ Car design first and it will appear here.</p>'}</div>` : ""}
          <div class="hint">The selected template is saved with this product. Use Materials, Specifications and Features to customise it.</div>`;
      }, act: (a, args, d) => {
        if (a === "settemplate") {
          const value = decodeURIComponent(args.join(":"));
          let row = d.specs.find(x => x.label === "Design template");
          if (!row) { row = {group:"Template",label:"Design template",value}; d.specs.push(row); } else row.value = value;
          if (kindOfCategory(d.category) === "scentz") d.model = value;
          return;
        }
        return false;
      } },
      { id: "basics", label: "Basics", html: () => `${field("Product name", inp("name", "e.g. DarZ Ranger X", "text", 'maxlength="120"'))}
        <div class="cols">${field("Category", `<input type="text" data-path="category" list="catlist" maxlength="60"><datalist id="catlist">${cats.map(c => `<option value="${esc(c)}">`).join("")}</datalist>`, "Pick one or type a new category.")}${field("Model name", inp("model", "e.g. Ranger X 4x4", "text", 'maxlength="80"'))}</div>
        ${field("Short summary", inp("summary", "One line shown on product cards", "text", 'maxlength="240"'))}
        ${field("Description", `<textarea data-path="description" rows="8" maxlength="8000" placeholder="Describe the product. Leave a blank line between paragraphs."></textarea>`)}
        ${field("Web address", `<div class="row" style="flex-wrap:nowrap"><span>/products/</span>${inp("slug", "created from the name", "text", 'maxlength="60"')}</div>`, "Leave blank to create it from the name. Lowercase letters, numbers and hyphens only.")}
        <div class="hint">Status: <b>${draft.status === "published" ? "Published (live)" : "Draft (private)"}</b>. Use Publish / Unpublish at the top.</div>` },
      { id: "images", label: "Images", html: d => `<label class="btn primary">Upload images<input type="file" data-file="upload" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden></label> <button class="btn" data-act="library">Choose from library</button>
        <p class="hint">The first image is the cover. Drag images to reorder, or use the arrows. Without images, a drawing in your chosen colour is shown. PNG, JPG, GIF or WebP up to 8 MB.</p>
        ${d.images.length ? `<div class="imgs">${d.images.map((u, i) => `<div class="imgt ${i ? "" : "cover"}" draggable="true" data-drag="${i}"><img src="${esc(u)}" alt="">${i ? "" : '<span class="badge">COVER</span>'}<div class="ia"><button class="btn sm" data-act="up:images:${i}">←</button><button class="btn sm" data-act="cover:${i}">Cover</button><button class="btn sm" data-act="down:images:${i}">→</button><button class="btn sm danger" data-act="del:images:${i}">✕</button></div></div>`).join("")}</div>` : `<div class="empty">No images yet.</div>`}`,
        act: async (a, args, d, files) => {
          if (a === "upload") { (await uploadFiles(files)).forEach(m => !d.images.includes(m.url) && d.images.push(m.url)); return; }
          if (a === "library") { (await pickMedia(true)).forEach(u => !d.images.includes(u) && d.images.push(u)); return; }
          if (a === "cover") { const [x] = d.images.splice(+args[0], 1); d.images.unshift(x); return; }
          return listAct(a, args, d) ? undefined : false; } },
      { id: "materials", label: "Materials", html: d => `<p class="hint">Material suggestions for ${esc(profileFor(d).label)}. Add each material and where it is used.</p><div class="chips">${profileFor(d).materials.map(m => `<button class="chip" data-act="addmat:${esc(m)}">+ ${esc(m)}</button>`).join("")}<button class="chip" data-act="addmat:">+ Custom material</button></div>
        ${d.materials.map((m, i) => `<div class="rep">${rowHead(m.name || "Material", i, "materials")}<div class="cols">${field("Material", inp(`materials.${i}.name`, "e.g. Aluminium", "text", 'maxlength="80"'))}${field("Where it is used", inp(`materials.${i}.usedIn`, "e.g. Body panels, wheels", "text", 'maxlength="200"'))}</div>${field("Description", `<textarea rows="2" data-path="materials.${i}.description" maxlength="500" placeholder="Grade, finish, why it was chosen…"></textarea>`)}</div>`).join("") || `<div class="empty">No materials added yet.</div>`}`,
        act: (a, args, d) => { if (a === "addmat") { d.materials.push({ name: args.join(":"), description: "", usedIn: "" }); return; } return listAct(a, args, d) ? undefined : false; } },
      { id: "specs", label: "Specifications", html: d => { const k = kindOfCategory(d.category); return `<p class="hint">Fields depend on what you are designing — add, rename or remove any of them.</p><div class="row" style="margin-bottom:12px"><b>${esc(KINDS[k]?.label || "Product")} template</b><button class="btn sm" data-act="addpreset">Add suggested fields</button><button class="btn sm" data-act="addspec">+ Custom field</button></div>
        ${d.specs.map((s, i) => `<div class="rep">${rowHead(s.label || "Field", i, "specs")}<div class="cols3">${field("Label", inp(`specs.${i}.label`, "e.g. Towing capacity", "text", 'maxlength="80"'))}${field("Value", inp(`specs.${i}.value`, "e.g. 3,500 kg", "text", 'maxlength="300"'))}${field("Group (optional)", inp(`specs.${i}.group`, "e.g. Capability", "text", 'maxlength="60"'))}</div></div>`).join("") || `<div class="empty">No specification fields. Add suggested fields or a custom one.</div>`}<p class="hint">Fields with no value are hidden on the public page.</p>`; },
        act: (a, args, d) => { if (a === "addspec") { d.specs.push({ group: "", label: "", value: "" }); return; } if (a === "addpreset") { const k = kindOfCategory(d.category); specRows(k).forEach(r => { if (!d.specs.some(s => s.label.toLowerCase() === r.label.toLowerCase())) d.specs.push(r); }); return; } return listAct(a, args, d) ? undefined : false; } },
      { id: "components", label: profileFor(draft).componentLabel, html: d => `<p class="hint">${esc(profileFor(d).componentHint)}</p><button class="btn sm" data-act="addcomp">+ Add ${profileFor(d).componentLabel.toLowerCase().replace(/s$/, "")}</button><div style="margin-top:12px">${d.components.map((c, i) => `<div class="rep">${rowHead(c.name || "Component", i, "components")}<div class="cols">${field("Name", inp(`components.${i}.name`, "e.g. Bull bar", "text", 'maxlength="100"'))}<div class="field"><label class="f">Customer option</label><label><input type="checkbox" data-path="components.${i}.optional"> Optional extra</label></div></div>${field("Description", `<textarea rows="2" data-path="components.${i}.description" maxlength="400"></textarea>`)}</div>`).join("") || `<div class="empty">No components added.</div>`}</div>`,
        act: (a, args, d) => { if (a === "addcomp") { d.components.push({ name: "", description: "", optional: false }); return; } return listAct(a, args, d) ? undefined : false; } },
      { id: "pricing", label: "Pricing & colour", html: d => `<h3>Price (AUD)</h3><div class="field" style="margin-top:10px"><label><input type="radio" name="pm" data-path="priceMode" value="price"> Show a price</label><br><label><input type="radio" name="pm" data-path="priceMode" value="coming_soon"> Coming soon (no price shown)</label><br><label><input type="radio" name="pm" data-path="priceMode" value="poa"> Price on application</label></div>
        ${d.priceMode === "price" ? field("Price in Australian dollars", inp("priceAud", "e.g. 62990", "number", 'min="0" step="0.01"'), "You can change this at any time and the website updates when you save.") : ""}
        <h3 style="margin-top:22px">Colour</h3><p class="hint">Sets the accent colour of the product page. For vehicles it also repaints the illustration shown when there are no photos.</p>
        <div class="swatches">${SWATCHES.map(c => `<button class="sw ${d.colour === c ? "on" : ""}" style="background:${c}" data-act="colour:${c}" aria-label="Colour ${c}"></button>`).join("")}</div>${field("Custom colour", inp("colour", "", "color", 'style="width:90px;padding:2px"'))}`,
        onInput: p => { if (p === "priceMode") $("#tabs [data-tab='pricing']").click(); },
        act: (a, args, d) => { if (a === "colour") { d.colour = args[0]; return; } return false; } }
    ];
    await openEditor({ draft, tabs, noun: "design", titleKey: "name", api: `${OWN}/products`, respKey: "product", listHash: "#studio", listLabel: "Designs",
      previewKind: "product", previewData: d => ({ ...d, priceAud: d.priceAud === "" ? null : Number(d.priceAud) }),
      publicUrl: d => `/products/${d.slug}`, valid: d => d.name.trim() ? null : "Give the design a product name first.",
      payload: d => ({ ...d }) });
  }

  // ---------- Product Manager ----------
  async function productManager() {
    let { products } = await call(`${OWN}/products`); let q = "", st = "all";
    const draw = () => {
      const list = products.filter(p => (st === "all" || p.status === st) && (!q || `${p.name} ${p.category} ${p.model}`.toLowerCase().includes(q)));
      $("#pmBody").innerHTML = list.length ? `<div class="tablewrap"><table><thead><tr><th>Product</th><th>Category</th><th>Price (AUD)</th><th>Status</th><th>Updated</th><th>Actions</th></tr></thead><tbody>${list.map(p => `<tr><td><a href="#studio/${p.id}"><b>${esc(p.name)}</b></a><br><small>${esc(p.model || "")}</small></td><td>${esc(p.category)}</td>
        <td><div class="inline-price" data-id="${p.id}"><select data-f="mode"><option value="price" ${p.priceMode === "price" ? "selected" : ""}>Price</option><option value="coming_soon" ${p.priceMode === "coming_soon" ? "selected" : ""}>Coming soon</option><option value="poa" ${p.priceMode === "poa" ? "selected" : ""}>On application</option></select><input type="number" min="0" step="0.01" data-f="amt" value="${p.priceAud ?? ""}" ${p.priceMode === "price" ? "" : "disabled"} aria-label="Price in AUD"><button class="btn sm" data-save="${p.id}">Save</button></div></td>
        <td>${statusPill(p.status)}</td><td><small>${fmtDate(p.updatedAt)}</small></td>
        <td><div class="row"><a class="btn sm" href="#studio/${p.id}">Edit</a>${p.status === "published" ? `<button class="btn sm" data-un="${p.id}">Unpublish</button><a class="btn sm" href="/products/${esc(p.slug)}" target="_blank" rel="noopener">View</a>` : `<button class="btn sm good" data-pub="${p.id}">Publish</button>`}<button class="btn sm" data-dup="${p.id}">Duplicate</button><button class="btn sm danger" data-del="${p.id}">Delete</button></div></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">${products.length ? "No products match your filter." : "No products yet. Create one in the Design Studio."}</div>`;
      const byId = id => products.find(p => p.id === +id);
      const act = async (fn, refresh = true) => { try { const r = await fn(); toast(r.message); if (refresh) { products = (await call(`${OWN}/products`)).products; draw(); } } catch (e) { fail(e); } };
      document.querySelectorAll("[data-f=mode]").forEach(s => s.onchange = () => { s.closest(".inline-price").querySelector("[data-f=amt]").disabled = s.value !== "price"; });
      document.querySelectorAll("[data-save]").forEach(b => b.onclick = () => { const w = b.closest(".inline-price"); act(() => call(`${OWN}/products/${b.dataset.save}/price`, { method: "PATCH", body: { priceMode: w.querySelector("[data-f=mode]").value, priceAud: w.querySelector("[data-f=amt]").value } })); });
      document.querySelectorAll("[data-pub]").forEach(b => b.onclick = () => act(() => call(`${OWN}/products/${b.dataset.pub}/publish`, { method: "POST", body: {} })));
      document.querySelectorAll("[data-un]").forEach(b => b.onclick = () => act(() => call(`${OWN}/products/${b.dataset.un}/unpublish`, { method: "POST", body: {} })));
      document.querySelectorAll("[data-dup]").forEach(b => b.onclick = () => act(() => call(`${OWN}/products/${b.dataset.dup}/duplicate`, { method: "POST", body: {} })));
      document.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { const p = byId(b.dataset.del); if (await confirmBox({ title: "Delete this product?", body: `“${p.name}” will be permanently deleted${p.status === "published" ? " and removed from the public website" : ""}. This cannot be undone.` })) act(() => call(`${OWN}/products/${p.id}`, { method: "DELETE" })); });
    };
    main.innerHTML = head("Product Manager", "Every design in one list. Change prices, publish or unpublish, and keep the catalogue tidy.", `<a class="btn primary" href="#studio">New design</a>`) +
      `<div class="row" style="margin-bottom:14px"><input type="text" id="pmQ" placeholder="Search products…" style="max-width:280px"><select id="pmS" style="width:auto"><option value="all">All statuses</option><option value="published">Published</option><option value="draft">Drafts</option></select></div><div id="pmBody"></div>`;
    $("#pmQ").oninput = e => { q = e.target.value.toLowerCase(); draw(); }; $("#pmS").onchange = e => { st = e.target.value; draw(); }; draw();
  }

  // ---------- Page Manager ----------
  const LAYOUTS = [["standard", "Standard — comfortable reading width"], ["narrow", "Narrow — article style"], ["wide", "Wide — full website width"], ["landing", "Landing — dark, centred, big headings"]];
  const NAVS = [["none", "Not in any menu"], ["main", "Main navigation (top)"], ["footer", "Footer"], ["both", "Main navigation and footer"]];
  const navText = p => NAVS.find(n => n[0] === p.navLocation)[1];
  async function pageList() {
    const { pages } = await call(`${OWN}/pages`);
    const address = p => p.builtinSlug === "home" ? "/" : `/${p.slug}`;
    const rows = pages.map(p => {
      const builtin = p.type === "builtin";
      const archived = Boolean(p.isArchived);
      const url = address(p);
      const actions = builtin
        ? `<button class="btn sm ${archived ? "good" : ""}" data-archive="${esc(p.builtinSlug)}" data-type="builtin" data-state="${archived ? "restore" : "archive"}">${archived ? "Restore" : "Archive"}</button>`
        : `<a class="btn sm" href="#pages/${p.id}">Edit</a>
          ${p.status === "published" ? `<button class="btn sm" data-un="${p.id}">Unpublish</button><a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener">View</a>` : `<button class="btn sm good" data-pub="${p.id}">Publish</button>`}
          <button class="btn sm" data-dup="${p.id}">Duplicate</button>
          <button class="btn sm ${archived ? "good" : ""}" data-archive="${p.id}" data-type="custom" data-state="${archived ? "restore" : "archive"}">${archived ? "Restore" : "Archive"}</button>`;
      return `<tr class="page-manager-row ${archived ? "muted" : ""}">
        <td><b>${esc(p.title)}</b>${builtin ? ` <small>(Built-in)</small>` : ""}${archived ? `<br><small>Archived</small>` : ""}</td>
        <td>${esc(url)}</td>
        <td>${builtin ? "Built-in page" : esc(navText(p))}</td>
        <td>${archived ? `<span class="pill">Archived</span>` : statusPill(p.status)}</td>
        <td><small>${p.updatedAt ? fmtDate(p.updatedAt) : "Built-in"}</small></td>
        <td><div class="row page-manager-actions">${actions}</div></td>
      </tr>`;
    }).join("");

    main.innerHTML = head("Page Manager", "Manage your website pages. Archive pages to hide them safely — restore them whenever you want.", `<a class="btn primary" href="#pages/new">New page</a>`) +
      (pages.length ? `<div class="tablewrap page-manager-table"><table><thead><tr><th>Page</th><th>Address</th><th>Menu</th><th>Status</th><th>Updated</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty">No pages found.</div>`);

    const act = async fn => {
      try {
        const result = await fn();
        toast(result.message);
        await pageList();
      } catch (e) { fail(e); }
    };

    main.querySelectorAll("[data-pub]").forEach(b => b.onclick = () => act(() => call(`${OWN}/pages/${b.dataset.pub}/publish`, { method: "POST", body: {} })));
    main.querySelectorAll("[data-un]").forEach(b => b.onclick = () => act(() => call(`${OWN}/pages/${b.dataset.un}/unpublish`, { method: "POST", body: {} })));
    main.querySelectorAll("[data-dup]").forEach(b => b.onclick = () => act(() => call(`${OWN}/pages/${b.dataset.dup}/duplicate`, { method: "POST", body: {} })));

    main.querySelectorAll("[data-archive]").forEach(b => b.onclick = async () => {
      const restoring = b.dataset.state === "restore";
      const builtin = b.dataset.type === "builtin";
      const name = builtin
        ? pages.find(p => p.builtinSlug === b.dataset.archive)?.title || "this page"
        : pages.find(p => String(p.id) === b.dataset.archive)?.title || "this page";

      if (!restoring && !await confirmBox({
        title: "Archive this page?",
        body: `“${name}” will be hidden from the public website. Its content will be kept, and you can restore it whenever you want.`
      })) return;

      const endpoint = builtin
        ? `${OWN}/builtin-pages/${encodeURIComponent(b.dataset.archive)}/${restoring ? "restore" : "archive"}`
        : `${OWN}/pages/${b.dataset.archive}/${restoring ? "restore" : "archive"}`;

      act(() => call(endpoint, { method: "POST", body: {} }));
    });
  }

  const BLOCKS = { heading: "Heading", paragraph: "Paragraph", image: "Image", button: "Button / link", products: "Product listing", specs: "Specifications", divider: "Divider line" };
  const newBlock = t => ({ heading: { type: "heading", text: "", level: 2 }, paragraph: { type: "paragraph", text: "" }, image: { type: "image", src: "", alt: "", caption: "" }, button: { type: "button", label: "", href: "", style: "primary" }, products: { type: "products", title: "Our products", category: "", ids: [], limit: 12, _mode: "all" }, specs: { type: "specs", title: "Specifications", rows: [{ label: "", value: "" }] }, divider: { type: "divider" } }[t]);
  async function pageEditor(a) {
    const all = (await call(`${OWN}/products`)).products;
    const draft = a === "new" ? { id: null, title: "", slug: "", layout: "standard", status: "draft", navLocation: "none", navLabel: "", navOrder: 100, blocks: [{ type: "heading", text: "", level: 1 }, { type: "paragraph", text: "" }] } : (await call(`${OWN}/pages/${encodeURIComponent(a)}`)).page;
    const cats = [...new Set(all.map(p => p.category))].sort();
    const blockHtml = (b, i, d) => {
      const P = k => `blocks.${i}.${k}`;
      if (b.type === "heading") return `<div class="cols">${field("Heading text", inp(P("text"), "", "text", 'maxlength="300"'))}${field("Size", `<select data-path="${P("level")}"><option value="1">Large (page title)</option><option value="2">Medium</option><option value="3">Small</option></select>`)}</div>`;
      if (b.type === "paragraph") return field("Text", `<textarea rows="5" data-path="${P("text")}" maxlength="6000" placeholder="Leave a blank line between paragraphs."></textarea>`);
      if (b.type === "image") return `${b.src ? `<img src="${esc(b.src)}" alt="" style="max-width:220px;display:block;margin-bottom:8px">` : ""}<div class="row" style="margin-bottom:10px"><button class="btn sm primary" data-act="pick:${i}">${b.src ? "Change image" : "Choose or upload image"}</button>${b.src ? `<button class="btn sm" data-act="clear:${i}">Remove image</button>` : ""}</div><div class="cols">${field("Description (for screen readers)", inp(P("alt"), "", "text", 'maxlength="200"'))}${field("Caption (optional)", inp(P("caption"), "", "text", 'maxlength="300"'))}</div>`;
      if (b.type === "button") return `<div class="cols3">${field("Button text", inp(P("label"), "e.g. Contact us", "text", 'maxlength="80"'))}${field("Link to", inp(P("href"), "/contact or https://…", "text", 'maxlength="500"'))}${field("Style", `<select data-path="${P("style")}"><option value="primary">Silver</option><option value="dark">Dark</option></select>`)}</div><div class="hint">Use /page-address for pages on this website, or a full https:// link.</div>`;
      if (b.type === "products") { const mode = b._mode || (b.ids?.length ? "specific" : b.category ? "category" : "all"); return `${field("Heading (optional)", inp(P("title"), "", "text", 'maxlength="120"'))}<div class="cols">${field("Which products?", `<select data-chg="pmode:${i}"><option value="all" ${mode === "all" ? "selected" : ""}>All published products</option><option value="category" ${mode === "category" ? "selected" : ""}>One category</option><option value="specific" ${mode === "specific" ? "selected" : ""}>Choose specific products</option></select>`)}${field("Maximum shown", inp(P("limit"), "", "number", 'min="1" max="24"'))}</div>
        ${mode === "category" ? field("Category", `<select data-path="${P("category")}"><option value="">Choose…</option>${cats.map(c => `<option>${esc(c)}</option>`).join("")}</select>`) : ""}
        ${mode === "specific" ? `<div class="pcheck">${all.map(p => `<label><input type="checkbox" data-chg="pid:${i}:${p.id}" ${b.ids.includes(p.id) ? "checked" : ""}> ${esc(p.name)} ${p.status === "published" ? "" : "<small>(draft — hidden until published)</small>"}</label>`).join("") || "No products yet."}</div>` : ""}`; }
      if (b.type === "specs") return `${field("Heading (optional)", inp(P("title"), "", "text", 'maxlength="120"'))}${b.rows.map((r, j) => `<div class="row" style="flex-wrap:nowrap;margin-bottom:6px"><input type="text" data-path="${P(`rows.${j}.label`)}" placeholder="Label" maxlength="80"><input type="text" data-path="${P(`rows.${j}.value`)}" placeholder="Value" maxlength="300"><button class="btn sm danger" data-act="delrow:${i}:${j}">✕</button></div>`).join("")}<button class="btn sm" data-act="addrow:${i}">+ Add row</button>`;
      return `<p class="hint">A thin line to separate sections.</p>`;
    };
    const tabs = [
      { id: "settings", label: "Page settings", html: () => `${field("Page name", inp("title", "e.g. Dealer locations", "text", 'maxlength="120"'))}${field("Web address", `<div class="row" style="flex-wrap:nowrap"><span>/</span>${inp("slug", "created from the name", "text", 'maxlength="60"')}</div>`, "Leave blank to create it from the page name.")}
        ${field("Layout", `<select data-path="layout">${LAYOUTS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select>`)}
        <h3 style="margin:18px 0 8px">Where does it appear?</h3>${field("Menu", `<select data-path="navLocation">${NAVS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select>`, "Menus only show the page while it is published.")}
        <div class="cols">${field("Menu label (optional)", inp("navLabel", "Defaults to the page name", "text", 'maxlength="40"'))}${field("Menu order", inp("navOrder", "", "number", 'min="0" max="999"'), "Lower numbers come first.")}</div>` },
      { id: "content", label: "Content", html: d => `<div class="addbar">${Object.entries(BLOCKS).map(([t, l]) => `<button class="btn sm" data-act="add:${t}">+ ${esc(l)}</button>`).join("")}</div>${d.blocks.map((b, i) => `<div class="rep">${rowHead(BLOCKS[b.type], i, "blocks")}${blockHtml(b, i, d)}</div>`).join("") || `<div class="empty">This page is empty. Add a heading or paragraph above.</div>`}`,
        onInput: (p, d) => { if (/\.level$/.test(p)) setP(d, p, Number(getP(d, p))); },
        act: async (a, args, d, extra) => {
          if (a === "add") { d.blocks.push(newBlock(args[0])); return; }
          if (a === "pick") { const [u] = await pickMedia(false); if (u) d.blocks[+args[0]].src = u; return; }
          if (a === "clear") { d.blocks[+args[0]].src = ""; return; }
          if (a === "addrow") { d.blocks[+args[0]].rows.push({ label: "", value: "" }); return; }
          if (a === "delrow") { d.blocks[+args[0]].rows.splice(+args[1], 1); return; }
          if (a === "pmode") { const b = d.blocks[+args[0]]; b._mode = extra; if (extra !== "category") b.category = ""; if (extra !== "specific") b.ids = []; return; }
          if (a === "pid") { const b = d.blocks[+args[0]], id = +args[1]; b.ids = (b.ids || []).filter(x => x !== id); if (extra) b.ids.push(id); b._mode = "specific"; return false; }
          return listAct(a, args, d) ? undefined : false; } }
    ];
    await openEditor({ draft, tabs, noun: "page", titleKey: "title", api: `${OWN}/pages`, respKey: "page", listHash: "#pages", listLabel: "Pages",
      previewKind: "page", previewData: d => d, previewProducts: () => all.filter(p => p.status === "published"),
      publicUrl: d => `/${d.slug}`, valid: d => d.title.trim() ? null : "Give the page a name first.", payload: d => ({ ...d, blocks: d.blocks.map(({ _mode, ...rest }) => rest) }) });
    // product listings in the preview should reflect drafts the owner explicitly chose, so keep the published-only rule (matches the live site)
  }

  // ---------- Media Library ----------
  async function mediaLibrary() {
    const draw = async () => {
      const { media } = await call(`${OWN}/media`);
      $("#mgrid").innerHTML = media.length ? media.map(m => `<div class="mi"><img src="${esc(m.url)}" alt=""><div><b>${esc(m.name)}</b><br>${(m.size / 1024).toFixed(0)} KB${m.usedBy.length ? `<br><small>Used by: ${esc(m.usedBy.join(", "))}</small>` : "<br><small>Not used</small>"}</div><div class="row"><button class="btn sm" data-copy="${esc(m.url)}">Copy link</button><button class="btn sm danger" data-del="${m.id}" data-name="${esc(m.name)}">Delete</button></div></div>`).join("") : `<div class="empty" style="grid-column:1/-1">No images yet. Upload your first image above.</div>`;
      document.querySelectorAll("[data-copy]").forEach(b => b.onclick = () => navigator.clipboard?.writeText(location.origin + b.dataset.copy).then(() => toast("Link copied."), () => toast("Couldn't copy automatically.", true)));
      document.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { if (!await confirmBox({ title: "Delete this image?", body: `“${b.dataset.name}” will be permanently deleted.` })) return; try { toast((await call(`${OWN}/media/${b.dataset.del}`, { method: "DELETE" })).message); draw(); } catch (e) { fail(e); } });
    };
    main.innerHTML = head("Media Library", "Upload the images used by your designs and pages. PNG, JPG, GIF or WebP, up to 8 MB each.") + `<div class="drop" id="drop"><p><b>Drag images here</b> or</p><label class="btn primary">Choose images<input type="file" id="mUp" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden></label></div><div class="media-grid" id="mgrid"></div>`;
    const up = async files => { await uploadFiles(files); draw(); };
    $("#mUp").onchange = e => { up(e.target.files); e.target.value = ""; };
    const drop = $("#drop"); drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); }; drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); up(e.dataTransfer.files); };
    draw();
  }

  // ---------- Customer accounts ----------
  async function customers() {
    const { users } = await call(`${OWN}/users`);
    main.innerHTML = head("Customer Accounts", "People who have registered on the website. Passwords are stored securely hashed and are never shown.") + `<div class="notice">Owner permission can't be given from this panel or from the public website. It is set up on the server only.</div><div class="tablewrap"><table><thead><tr><th>Name</th><th>Email</th><th>Type</th><th>Joined</th><th>Enquiries</th><th>Saved configs</th><th></th></tr></thead><tbody>${users.map(u => `<tr><td><b>${esc(u.name)}</b></td><td>${esc(u.email)}</td><td><span class="pill ${u.role === "owner" ? "pub" : ""}">${u.role === "owner" ? "Owner" : "Customer"}</span></td><td><small>${fmtDate(u.created_at)}</small></td><td>${u.enquiries}</td><td>${u.configurations}</td><td>${u.role === "customer" ? `<button class="btn sm danger" data-del="${u.id}" data-name="${esc(u.name)}">Delete</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
    main.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { if (!await confirmBox({ title: "Delete this customer account?", body: `${b.dataset.name}'s account and saved configurations will be permanently deleted. Their past enquiries are kept.` })) return; try { toast((await call(`${OWN}/users/${b.dataset.del}`, { method: "DELETE" })).message); customers(); } catch (e) { fail(e); } });
  }

  // ---------- Enquiries ----------
  async function enquiries() {
    let { enquiries: list } = await call(`${OWN}/enquiries`); let filter = "all";
    const draw = () => {
      newEnq = list.filter(e => e.status === "new").length; drawNav("enquiries");
      const shown = list.filter(e => filter === "all" || e.status === filter);
      $("#eBody").innerHTML = shown.length ? shown.map(e => `<div class="card" style="margin-bottom:12px"><div class="row" style="justify-content:space-between"><div><b>${esc(e.name)}</b> <a href="mailto:${esc(e.email)}">${esc(e.email)}</a> ${e.status === "new" ? '<span class="pill new">New</span>' : '<span class="pill">Handled</span>'}</div><small>${fmtDate(e.created_at)}</small></div><div class="hint" style="margin:4px 0 8px">${esc(e.topic)}</div><p style="white-space:pre-wrap;margin:0 0 12px">${esc(e.message)}</p><div class="row"><a class="btn sm" href="mailto:${esc(e.email)}?subject=${encodeURIComponent("Re: " + e.topic)}">Reply by email</a><button class="btn sm" data-st="${e.id}:${e.status === "new" ? "handled" : "new"}">${e.status === "new" ? "Mark as handled" : "Mark as new"}</button><button class="btn sm danger" data-del="${e.id}">Delete</button></div></div>`).join("") : `<div class="empty">No enquiries ${filter === "all" ? "yet" : "in this view"}.</div>`;
      document.querySelectorAll("[data-st]").forEach(b => b.onclick = async () => { const [id, s] = b.dataset.st.split(":"); try { await call(`${OWN}/enquiries/${id}`, { method: "PATCH", body: { status: s } }); list.find(e => e.id === +id).status = s; draw(); } catch (e) { fail(e); } });
      document.querySelectorAll("[data-del]").forEach(b => b.onclick = async () => { if (!await confirmBox({ title: "Delete this enquiry?", body: "It will be permanently deleted." })) return; try { await call(`${OWN}/enquiries/${b.dataset.del}`, { method: "DELETE" }); list = list.filter(e => e.id !== +b.dataset.del); draw(); } catch (e) { fail(e); } });
    };
    main.innerHTML = head("Customer Enquiries", "Messages sent from the website's contact form and product pages.") + `<div class="row" style="margin-bottom:14px"><select id="eF" style="width:auto"><option value="all">All</option><option value="new">New</option><option value="handled">Handled</option></select></div><div id="eBody"></div>`;
    $("#eF").onchange = e => { filter = e.target.value; draw(); }; draw();
  }

  // ---------- Website settings ----------
  async function settingsPage() {
    const s = (await call(`${OWN}/settings`)).settings; let snap = JSON.stringify(s); dirtyFn = () => JSON.stringify(s) !== snap;
    main.innerHTML = head("Website Settings", "Text that appears across the public website.") + `<div class="card" style="max-width:760px">
      ${field("Slogan", inp("slogan", "", "text", 'maxlength="120"'), "Shown under the DarZ name in the header and footer.")}${field("Home page introduction", `<textarea rows="3" data-path="hero_text" maxlength="600"></textarea>`)}${field("Footer description", `<textarea rows="2" data-path="footer_blurb" maxlength="300"></textarea>`)}
      <div class="cols">${field("Contact email (shown in footer)", inp("contact_email", "", "email", 'maxlength="254"'))}${field("Contact phone (shown in footer)", inp("contact_phone", "", "text", 'maxlength="40"'))}</div>
      ${field("Announcement banner", inp("announcement", "Leave empty for no banner", "text", 'maxlength="200"'), "A message across the top of every page, e.g. “New ute design now live”.")}
      <button class="btn primary" id="sSave">Save settings</button></div>`;
    bind(main, s, () => {});
    $("#sSave").onclick = async () => { try { const r = await call(`${OWN}/settings`, { method: "PUT", body: s }); snap = JSON.stringify(s); toast(r.message); } catch (e) { fail(e); } };
  }

  // ---------- Orders ----------
  async function ordersPage() {
    const draw = async () => {
      const { orders } = await call(`${OWN}/checkout/orders`);
      main.innerHTML = head("Orders", "Payment and Printful fulfilment status. Failed Printful handoffs can be safely retried here.") +
        (orders.length ? `<div class="tablewrap"><table><thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Status</th><th>Printful</th><th>Placed</th><th></th></tr></thead><tbody>${orders.map(o => {
          const failed = o.status === "fulfilment_error";
          const statusClass = o.status === "printful_draft" ? "pub" : failed ? "new" : "";
          return `<tr><td><b>${esc(o.id.slice(0, 8).toUpperCase())}</b></td><td>${esc(o.email)}</td><td>${(o.total_cents / 100).toLocaleString("en-AU", { style: "currency", currency: "AUD" })}</td><td><span class="pill ${statusClass}">${esc(o.status.replaceAll("_", " "))}</span>${failed && o.error ? `<br><small>${esc(o.error)}</small>` : ""}</td><td>${o.printful_order_id ? esc(o.printful_order_id) : "—"}</td><td><small>${fmtDate(o.created_at)}</small></td><td>${failed ? `<button class="btn sm primary" data-retry-order="${esc(o.id)}">Retry Printful</button>` : ""}</td></tr>`;
        }).join("")}</tbody></table></div>` : `<div class="empty">No orders yet. Paid customer orders will appear here.</div>`);
      main.querySelectorAll("[data-retry-order]").forEach(button => button.onclick = async () => {
        if (!await confirmBox({ title: "Retry Printful handoff?", body: "DarZ will check Printful for this order first, then create or recover its draft. This will not charge the customer again.", ok: "Retry", danger: false })) return;
        button.disabled = true; button.textContent = "Retrying…";
        try {
          const result = await call(`${OWN}/checkout/orders/${encodeURIComponent(button.dataset.retryOrder)}/retry`, { method: "POST", body: {} });
          toast("Printful order recovered. ID: " + result.printfulOrderId);
          await draw();
        } catch (e) { fail(e); button.disabled = false; button.textContent = "Retry Printful"; }
      });
    };
    await draw();
  }

  // ---------- Printful ----------
  async function printfulPage() {
    main.innerHTML = head("Printful", "Connect DarZ Wear to your Printful store and check the exact blank products before syncing artwork.") +
      `<div class="card" id="pfStatus"><p class="hint">Checking your Printful connection…</p></div>
       <div class="card" style="margin-top:16px"><div class="row" style="justify-content:space-between"><div><h3>Products in your Printful store</h3><p class="hint">Import a synced product into DarZ as a private draft. It will not appear in the public shop until you publish it.</p></div><button class="btn" id="pfRefresh">Refresh products</button></div><div id="pfSynced" style="margin-top:12px"><p class="hint">Loading synced products…</p></div></div>
       <div class="card" style="margin-top:16px"><h3>Find a blank product</h3><p class="hint">Search the Printful catalogue by product name, brand or model. Start with “Gildan 5000”.</p>
         <form id="pfSearch" class="row" style="margin-top:12px"><input id="pfQuery" value="Gildan 5000" maxlength="100" placeholder="e.g. Gildan 5000" style="flex:1;min-width:180px"><button class="btn primary" type="submit">Search catalogue</button></form>
         <div id="pfResults" style="margin-top:14px"></div>
       </div><div id="pfDetails" style="margin-top:16px"></div>`;
    const statusEl = $("#pfStatus"), resultsEl = $("#pfResults"), detailsEl = $("#pfDetails");
    try {
      const s = await call(`${OWN}/printful/status`);
      statusEl.innerHTML = `<div class="row" style="justify-content:space-between"><div><h3>Store connection</h3><p style="margin:5px 0 0"><b>${esc(s.store.name)}</b> · Store ID ${esc(s.store.id)}</p></div><span class="pill pub">Connected</span></div><p class="hint" style="margin-top:10px">${s.productCount} synced product${s.productCount === 1 ? "" : "s"} in Printful. Your catalogue and artwork can now be prepared.</p>`;
    } catch (e) {
      statusEl.innerHTML = `<div class="row" style="justify-content:space-between"><div><h3>Store connection</h3><p class="hint">${esc(e.message)}</p></div><span class="pill new">Needs attention</span></div>`;
    }
    const syncedEl = $("#pfSynced");
    const loadSynced = async () => {
      syncedEl.innerHTML = '<p class="hint">Loading products from Printful…</p>';
      try {
        const { products } = await call(`${OWN}/printful/synced`);
        syncedEl.innerHTML = products.length ? `<div class="tablewrap"><table><thead><tr><th>Product</th><th>Variants</th><th>Status</th><th></th></tr></thead><tbody>${products.map(p => `<tr><td><div class="row" style="gap:10px;align-items:center">${p.thumbnail ? `<img src="${esc(p.thumbnail)}" alt="" style="width:54px;height:54px;object-fit:contain;border-radius:6px">` : ""}<b>${esc(p.name)}</b></div></td><td>${p.synced}/${p.variants}</td><td>${p.importedProductId ? '<span class="pill pub">Imported</span>' : '<span class="pill">Ready to import</span>'}</td><td>${p.importedProductId ? `<a class="btn sm" href="#studio/${p.importedProductId}">Open draft</a> <button class="btn sm primary" data-pf-mockups="${p.id}">Generate mockups</button> <button class="btn sm" data-pf-refresh="${p.id}">Refresh from Printful</button>` : `<button class="btn sm primary" data-pf-import="${p.id}">Import as draft</button>`}</td></tr>`).join("")}</tbody></table></div>` : '<div class="empty">No synced products found yet. Publish a product from Printful, then refresh this list.</div>';
        syncedEl.querySelectorAll("[data-pf-refresh]").forEach(button => button.onclick = async () => {
          button.disabled = true; button.textContent = "Refreshing…";
          try {
            const result = await call(`${OWN}/printful/refresh/${encodeURIComponent(button.dataset.pfRefresh)}`, { method: "POST", body: {} });
            toast(result.message + (result.imageImported ? " Product image is available in DarZ." : " No local image was added."));
            await loadSynced();
          } catch (e) { button.disabled = false; button.textContent = "Refresh from Printful"; fail(e); }
        });
        syncedEl.querySelectorAll("[data-pf-import]").forEach(button => button.onclick = async () => {
          button.disabled = true; button.textContent = "Importing…";
          try {
            const result = await call(`${OWN}/printful/import/${encodeURIComponent(button.dataset.pfImport)}`, { method: "POST", body: {} });
            toast(result.message); await loadSynced();
          } catch (e) { button.disabled = false; button.textContent = "Import as draft"; fail(e); }
        });
        syncedEl.querySelectorAll("[data-pf-mockups]").forEach(button => button.onclick = async () => {
          button.disabled = true; button.textContent = "Generating…";
          try {
            const result = await call(`${OWN}/printful/mockups/${encodeURIComponent(button.dataset.pfMockups)}`, { method: "POST", body: {} });
            toast(result.message);
            await loadSynced();
          } catch (e) { button.disabled = false; button.textContent = "Generate mockups"; fail(e); }
        });
      } catch (e) { syncedEl.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`; }
    };
    $("#pfRefresh").onclick = loadSynced;
    await loadSynced();

    const showDetails = async id => {
      detailsEl.innerHTML = `<div class="card"><p class="hint">Loading product variants…</p></div>`;
      try {
        const { product: p } = await call(`${OWN}/printful/catalog/${encodeURIComponent(id)}`);
        detailsEl.innerHTML = `<div class="card"><div class="row" style="align-items:flex-start;gap:16px">${p.image ? `<img src="${esc(p.image)}" alt="" style="width:110px;max-width:30%;object-fit:contain;border-radius:8px">` : ""}<div style="flex:1"><h3>${esc(p.title)}</h3><p class="hint">${esc([p.brand,p.model].filter(Boolean).join(" · "))}</p><p class="hint">Catalogue product ID: ${p.id}</p></div></div>
          <h4 style="margin:16px 0 8px">Available variants</h4><div class="tablewrap"><table><thead><tr><th>Variant ID</th><th>Size</th><th>Colour</th><th>Availability</th></tr></thead><tbody>${p.variants.map(v => `<tr><td>${v.id}</td><td>${esc(v.size || "—")}</td><td>${esc(v.color || v.name || "—")}</td><td>${v.inStock ? "In stock" : "Check availability"}</td></tr>`).join("") || '<tr><td colspan="4">No variants were returned.</td></tr>'}</tbody></table></div>
          <p class="hint" style="margin-top:12px">This is catalogue information only. We’ll use the exact variant IDs and print-file requirements when preparing the DarZ shirt for syncing.</p></div>`;
      } catch (e) { detailsEl.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`; }
    };
    const search = async q => {
      resultsEl.innerHTML = `<p class="hint">Searching Printful…</p>`; detailsEl.innerHTML = "";
      try {
        const { products } = await call(`${OWN}/printful/catalog?q=${encodeURIComponent(q)}`);
        resultsEl.innerHTML = products.length ? `<div class="tablewrap"><table><thead><tr><th>Product</th><th>Model</th><th>Variants</th><th></th></tr></thead><tbody>${products.map(p => `<tr><td><b>${esc(p.title)}</b><br><small>${esc(p.brand || "")}</small></td><td>${esc(p.model || p.typeName || "—")}</td><td>${p.variantCount ?? "—"}</td><td><button class="btn sm primary" data-pf-detail="${p.id}">View variants</button></td></tr>`).join("")}</tbody></table></div>` : '<div class="empty">No matching products found. Try a shorter search, such as “Gildan”.</div>';
        resultsEl.querySelectorAll("[data-pf-detail]").forEach(b => b.onclick = () => showDetails(b.dataset.pfDetail));
      } catch (e) { resultsEl.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`; }
    };
    $("#pfSearch").onsubmit = e => { e.preventDefault(); const q = $("#pfQuery").value.trim(); if (q.length >= 2) search(q); };
    search("Gildan 5000");
  }

  // ---------- Start ----------
  let me = null;
  (async () => {
    try { me = (await api("/api/auth/me")).user; } catch (e) { main.innerHTML = `<div class="notice warn">${esc(e.message)}</div>`; return; }
    if (!me || me.role !== "owner") { location.href = "/account?next=admin"; return; }
    $("#whoami").innerHTML = `Signed in as<br><b style="color:#fff">${esc(me.name)}</b>`;
    $("#signOut").onclick = async () => { try { await api("/api/auth/logout", { method: "POST", body: {} }); } catch { /* ignore */ } location.href = "/"; };
    try { newEnq = (await call(`${OWN}/summary`)).counts.enquiriesNew; } catch { /* ignore */ }
    route();
  })();
})();
