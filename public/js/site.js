// DarZ public website: routing, navigation, accounts, products and custom pages.
(() => {
  const { esc } = DarZ;
  const $ = (s, root = document) => root.querySelector(s);
  const app = $("#app");
  const S = DarZStatic;
  let setupOpen = false, me = null, site = null, serverDown = false, renderToken = 0;
  const DEFAULT_SITE = { settings: { slogan: "So smooth you can see the starz", heroText: "", footerBlurb: "One growing Australian brand. Six creative directions. Starting with DarZ Wear.", contactEmail: "", contactPhone: "", announcement: "" }, nav: { main: [], footer: [] }, categories: [] };

  const go = (href, replace) => { history[replace ? "replaceState" : "pushState"](null, "", href); render(); };
  DarZ.go = go;
  document.addEventListener("click", e => {
    const a = e.target.closest("a[href]");
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || a.target) return;
    const h = a.getAttribute("href");
    if (!h.startsWith("/") || h.startsWith("//") || /^\/(admin|api|uploads)(\/|$)/.test(h)) return;
    e.preventDefault(); go(h);
  });
  window.addEventListener("popstate", render);

  async function loadMe() { try { me = (await api("/api/auth/me")).user; } catch { me = null; } }
  async function loadSite() {
    try { site = await api("/api/site"); serverDown = false; }
    catch (e) { site = site || DEFAULT_SITE; serverDown = e.status === undefined; }
  }

  // ---------- Header / footer ----------
  function renderChrome() {
    const s = (site || DEFAULT_SITE), st = s.settings;
    const ban = $("#banner");
    const msg = serverDown ? "The DarZ server can't be reached right now, so accounts, products and enquiries are unavailable. See HOW-TO-USE.txt to start it." : st.announcement;
    ban.textContent = msg || ""; ban.classList.toggle("hidden", !msg); ban.classList.toggle("banner-warn", serverDown);
    if (!msg && setupOpen && !me) { ban.innerHTML = 'Welcome! Create your owner account to start managing DarZ: <a href="/setup" style="color:#fff;text-decoration:underline">First-time setup</a>'; ban.classList.remove("hidden"); }
    document.querySelectorAll(".brand-tag").forEach(t => t.textContent = st.slogan);
    const archived = new Set(s.archivedBuiltins || []);
    const visible = (slug) => !archived.has(slug);
    const links = [["/", "Home", "home"], ["/wear", "Wear", "wear"], ["/scents", "Scents", "scents"], ["/mini", "Mini", "mini"], ["/gear", "Gear", "gear"], ["/mech", "Mech", "mech"], ["/carz", "CarZ", "carz"]]
      .filter(([href, label, slug]) => visible(slug))
      .map(([href, label]) => [href, label]);
    if (s.categories.length && visible("products")) links.push(["/products", "Products"]);
    for (const [slug, label, href] of [["about","About","/about"],["contact","Contact","/contact"],["support","Support","/support"]]) {
      if (visible(slug)) links.push([href, label]);
    }
    links.push(...s.nav.main.filter(l => !["/studio", "/configure"].includes(String(l.href).split("?")[0].replace(/\/$/, ""))).map(l => [l.href, l.label]));
    $("#mainNav").innerHTML = links.map(([h, l]) => `<a href="${esc(h)}">${esc(l)}</a>`).join("");
    $("#navActions").innerHTML = (me?.role === "owner" ? `<a class="btn btn-small" href="/admin">Owner panel</a>` : "") +
      `<a class="btn btn-small btn-dark" href="/wear/cart">Cart <span class="cart-count">${DarZWear.cartCount()}</span></a><a class="btn btn-small btn-dark" href="/account">${me ? esc(me.name.split(" ")[0]) : "My DarZ"}</a>`;
    const footerPages = [["wear","DarZ Wear"],["scents","DarZ Scents"],["mini","DarZ Mini"],["gear","DarZ Gear"],["mech","DarZ Mech"],["carz","DarZ CarZ"],["products","All products"],["about","About DarZ"]];
    $("#footerLinks").innerHTML = `<h3 style="font-size:18px">Explore DarZ</h3>${footerPages.filter(([slug]) => visible(slug) && (slug !== "products" || s.categories.length)).map(([slug,label]) => `<a href="/${slug}">${label}</a>`).join("")}${s.nav.footer.filter(l => !["/studio", "/configure"].includes(String(l.href).split("?")[0].replace(/\/$/, ""))).map(l => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join("")}`;
    $("#footerCats").innerHTML = `<h3 style="font-size:18px">Get in touch</h3><a href="/contact">General enquiries</a><a href="/support">Customer support</a><a href="/account">Customer account</a>${st.contactEmail ? `<a href="mailto:${esc(st.contactEmail)}">${esc(st.contactEmail)}</a>` : ""}${st.contactPhone ? `<a href="tel:${esc(st.contactPhone.replace(/[^\d+]/g, ""))}">${esc(st.contactPhone)}</a>` : ""}${s.categories.length ? `<h3 style="font-size:18px;margin-top:22px">Products</h3>${s.categories.map(c => `<a href="/products?category=${esc(c.slug)}">${esc(c.name)}</a>`).join("")}` : ""}`;
    $("#footerBlurb").textContent = st.footerBlurb;
  }
  function markNav(path) {
    document.querySelectorAll(".nav-links a").forEach(a => { const p = a.getAttribute("href"); (p === path || (p !== "/" && path.startsWith(p + "/"))) ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); });
  }

  // ---------- Pages ----------
  const notice = (title, body, cta) => `<div class="page-shell"><div class="container narrow-box"><div class="panel"><h3>${esc(title)}</h3><p>${body}</p>${cta || ""}</div></div></div>`;
  const notFound = () => notice("Page not found", "That page doesn't exist, or it hasn't been published yet.", `<a class="btn" href="/">Back to home</a>`);

  async function homePage() {
    let html = DarZStudio.home();
    try {
      const { products } = await api("/api/products");
      if (products.length) {
        const feat = `<section class="dz-latest"><div class="container"><div class="dz-section-head"><span class="dz-kicker">FRESH FROM DARZ</span><h2>Latest releases.</h2><p>Explore the newest products published by DarZ.</p></div>${DarZ.productGrid(products.slice(0, 3))}<p style="margin-top:28px"><a class="btn btn-ink" href="/products">Explore all products <span>↗</span></a></p></div></section>`;
        html = html.replace('<section class="dz-latest-slot"></section>', feat);
      }
    } catch { /* keep the homepage available while the product service is offline */ }
    return html;
  }

  async function productsPage(query) {
    const cat = new URLSearchParams(query).get("category") || "";
    const { products } = await api("/api/products" + (cat ? `?category=${encodeURIComponent(cat)}` : ""));
    const cats = (site || DEFAULT_SITE).categories;
    const cur = cats.find(c => c.slug === cat);
    return `<div class="page-shell"><div class="page-head"><div class="eyebrow">DarZ products</div><h1>${cur ? esc(cur.name) : "The DarZ<br>collection."}</h1><p>${cur ? "" : "Explore the products and ideas taking shape across the DarZ universe."}</p></div><div class="container">
      ${cats.length ? `<div class="chips"><a class="chip-link${cat ? "" : " on"}" href="/products">All</a>${cats.map(c => `<a class="chip-link${c.slug === cat ? " on" : ""}" href="/products?category=${esc(c.slug)}">${esc(c.name)} <small>${c.count}</small></a>`).join("")}</div>` : ""}
      ${products.length ? DarZ.productGrid(products) : `<div class="empty">No products have been published yet. Please check back soon.</div>`}</div></div>`;
  }

  function accountPage() {
    return `<div class="page-shell"><div class="page-head" style="text-align:center"><div class="eyebrow" style="justify-content:center">My DarZ</div><h1>My DarZ.</h1><p style="margin-left:auto;margin-right:auto">Create an account to manage your details and keep your DarZ enquiries together.</p></div><div class="account-layout"><div class="account-switch" id="accountSwitch"><button class="active" data-mode="login">Sign in</button><button data-mode="register">Create account</button></div><form class="panel" id="accountForm" novalidate><div class="field hidden" id="nameField"><label for="accountName">Full name</label><input id="accountName" name="name" autocomplete="name" maxlength="100"></div><div class="field" style="margin-top:14px"><label for="accountEmail">Email address</label><input id="accountEmail" name="email" type="email" autocomplete="email" maxlength="254"></div><div class="field" style="margin-top:14px"><label for="accountPassword">Password</label><input id="accountPassword" name="password" type="password" autocomplete="current-password"></div><button class="btn" style="margin-top:20px" type="submit" id="accountSubmit">Sign in ↗</button><div class="status" id="accountStatus" role="status" aria-live="polite"></div><p class="small muted" style="margin-top:18px">Use a unique password of at least 12 characters. Your account is managed by DarZ's server and is not stored in your browser.</p></form><div class="panel hidden" id="accountDetails" style="margin-top:18px"></div></div></div>`;
  }
  function wireAccount() {
    let mode = "login";
    const status = $("#accountStatus");
    const showDetails = async () => {
      $("#accountForm").classList.add("hidden"); $("#accountSwitch").classList.add("hidden");
      const d = $("#accountDetails"); d.classList.remove("hidden");
      d.innerHTML = `<h3>Welcome, ${esc(me.name)}</h3><p>${esc(me.email)}</p>
        ${me.role === "owner" ? `<p><a class="btn" href="/admin">Open owner panel</a></p>` : ""}
        <section class="customer-orders" aria-labelledby="customerOrdersTitle">
          <h3 id="customerOrdersTitle">Your orders</h3><p class="muted">Your DarZ Wear purchases and their latest status.</p>
          <div id="customerOrdersList" class="status" role="status" aria-live="polite">Loading your orders…</div>
        </section>
        <button class="btn btn-ink" id="signOut">Sign out</button><div class="status" id="signOutStatus" role="status"></div>`;
      const list = $("#customerOrdersList");
      try {
        const result = await api("/api/customer/orders");
        if (!result.orders.length) {
          list.innerHTML = '<p>You don’t have any orders yet. Your purchases will appear here.</p>';
        } else {
          const labels = {
            pending: "Awaiting payment", checkout_created: "Payment checkout started",
            checkout_error: "Checkout could not be started", fulfilment_processing: "Preparing your order",
            printful_draft: "Order received by our fulfilment partner",
            shipped: "Shipped — your DarZ gear is on its way",
            fulfilment_error: "Payment received — fulfilment needs attention"
          };
          list.innerHTML = result.orders.map(order => {
            const date = new Date(String(order.createdAt).replace(" ", "T") + "Z");
            const when = Number.isNaN(date.getTime()) ? esc(order.createdAt) : esc(date.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }));
            const total = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format((Number(order.totalCents) || 0) / 100);
            const items = order.items.map(item => `<li>${esc(item.name)} · ${item.quantity}${item.size ? " · " + esc(item.size) : ""}${item.colour ? " · " + esc(item.colour) : ""}</li>`).join("");
            const tracking = (order.shipments || []).map(shipment => {
              const details = [shipment.carrier, shipment.service, shipment.trackingNumber ? "Tracking " + shipment.trackingNumber : ""].filter(Boolean).map(esc).join(" · ");
              const link = /^https:\/\//i.test(String(shipment.trackingUrl || "")) ? `<a href="${esc(shipment.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track shipment ↗</a>` : "";
              return `<p class="order-tracking">${details || "Shipment dispatched"} ${link}</p>`;
            }).join("");
            return `<article class="customer-order"><div><strong>Order #${esc(order.reference)}</strong><span>${when}</span></div><p>${esc(labels[order.status] || "Order status updating")}</p><ul>${items}</ul>${tracking}<strong>${total}</strong></article>`;
          }).join("");
        }
      } catch (error) {
        list.textContent = error.message || "Your orders could not be loaded right now.";
      }
      $("#signOut").addEventListener("click", async () => {
        try { await api("/api/auth/logout", { method: "POST", body: {} }); api.resetToken(); me = null; renderChrome(); go("/account", true); }
        catch (e) { $("#signOutStatus").textContent = e.message; }
      });
    };
    if (me) return showDetails();
    document.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click", () => {
      mode = b.dataset.mode; status.textContent = "";
      document.querySelectorAll("[data-mode]").forEach(x => x.classList.toggle("active", x === b));
      $("#nameField").classList.toggle("hidden", mode !== "register");
      $("#accountSubmit").textContent = mode === "register" ? "Create account ↗" : "Sign in ↗";
      $("#accountPassword").autocomplete = mode === "register" ? "new-password" : "current-password";
    }));
    $("#accountForm").addEventListener("submit", async e => {
      e.preventDefault();
      const body = { email: $("#accountEmail").value, password: $("#accountPassword").value };
      if (mode === "register") body.name = $("#accountName").value;
      const btn = $("#accountSubmit"); btn.disabled = true; status.textContent = mode === "register" ? "Creating your account…" : "Signing in…";
      try {
        const r = await api("/api/auth/" + mode, { method: "POST", body });
        api.resetToken(); me = r.user; renderChrome();
        if (new URLSearchParams(location.search).get("next") === "admin" && me.role === "owner") { location.href = "/admin"; return; }
        status.textContent = r.message; showDetails();
      } catch (err) { status.textContent = err.message; status.classList.add("error"); }
      btn.disabled = false;
    });
  }

  async function setupPage() {
    let st; try { st = await api("/api/setup/status"); } catch (e) { return notice("Can't reach the server", esc(e.message)); }
    if (!st.needsOwner) return notice("Setup is complete", "An owner account already exists. Sign in with it to open the owner panel.", `<a class="btn" href="/account">Sign in</a>`);
    if (!st.allowed) return notice("First-time setup", "The owner account can only be created from the computer that runs the DarZ server, using http://localhost:3000/setup. See HOW-TO-USE.txt for other options.");
    return `<div class="page-shell"><div class="page-head"><div class="eyebrow">First-time setup</div><h1>Create the<br>owner account.</h1><p>This account controls the whole website. Choose a strong password — you can't recover it by email.</p></div><div class="account-layout"><form class="panel" id="setupForm" novalidate><div class="field"><label for="sName">Your name</label><input id="sName" autocomplete="name" maxlength="100"></div><div class="field" style="margin-top:14px"><label for="sEmail">Email address</label><input id="sEmail" type="email" autocomplete="email" maxlength="254"></div><div class="field" style="margin-top:14px"><label for="sPass">Password (at least 12 characters)</label><input id="sPass" type="password" autocomplete="new-password"></div><button class="btn" style="margin-top:20px" type="submit">Create owner account ↗</button><div class="status" id="setupStatus" role="status" aria-live="polite"></div></form></div></div>`;
  }
  function wireSetup() {
    const f = $("#setupForm"); if (!f) return;
    f.addEventListener("submit", async e => {
      e.preventDefault(); const status = $("#setupStatus");
      try {
        const r = await api("/api/setup/owner", { method: "POST", body: { name: $("#sName").value, email: $("#sEmail").value, password: $("#sPass").value } });
        api.resetToken(); me = r.user; location.href = "/admin";
      } catch (err) { status.textContent = err.message; status.classList.add("error"); }
    });
  }

  // ---------- Router ----------
  const STATIC = { "/vehicles": "vehicles", "/about": "about", "/contact": "contact", "/support": "support" };
  async function render() {
    const token = ++renderToken;
    await loadSite(); if (token !== renderToken) return; renderChrome();
    // legacy links from the first version (#vehicles etc.)
    if (location.pathname === "/" && /^#[a-z]+$/.test(location.hash)) { const k = location.hash.slice(1); if (STATIC[`/${k}`] || ["account"].includes(k)) { history.replaceState(null, "", `/${k}`); } }
    const path = location.pathname.replace(/\/+$/, "") || "/";
    const builtinSlug = path === "/" ? "home" : path.slice(1).split("/")[0];
    if ((site?.archivedBuiltins || []).includes(builtinSlug)) {
      app.innerHTML = notFound();
      document.title = "Page not found — DarZ";
      markNav(path);
      return;
    }
    let html = "", after = () => {}, title = "";
    try {
      if (path === "/") html = await homePage();
      else if (path === "/studio" || path === "/configure") { html = notFound(); title = "Page not found"; }
      else if (["/scents","/mini","/gear","/mech","/carz"].includes(path)) { html = DarZStudio.divisionPage(path.slice(1)); title = "DarZ " + path.slice(1); }
      else if (STATIC[path]) { html = S[STATIC[path]](); title = STATIC[path]; after = () => { if (path === "/configure") S.wireConfig(); if (path === "/contact") { S.wireContact(); const subj = new URLSearchParams(location.search).get("subject"); if (subj) { $("#contactTopic").value = "Product enquiry"; $("#contactMessage").value = `I'd like to know more about: ${subj}\n\n`; } } }; }
      else if (path === "/account") { html = accountPage(); after = wireAccount; title = "My DarZ"; }
      else if (path === "/setup") { html = await setupPage(); after = wireSetup; title = "Setup"; }
      else if (path === "/wear" || path === "/wear/bag" || path === "/wear/cart" || path === "/wear/order-success") {
        html = await DarZWear.page(path);
        title = (path === "/wear/bag" || path === "/wear/cart") ? "Cart" : path === "/wear/order-success" ? "Order received" : "DarZ Wear";
        after = DarZWear.wire;
      }
      else if (path === "/products") { html = await productsPage(location.search); title = "Products"; }
      else if (/^\/products\/[a-z0-9-]+$/.test(path)) {
        const { product } = await api("/api/products/" + path.split("/")[2]);
        html = DarZ.renderProduct(product); title = product.name; after = () => { DarZ.wireGallery(app); DarZWear.wireProductDetail(product); };
      } else if (/^\/[a-z0-9-]+$/.test(path)) {
        const { page, products } = await api("/api/pages/" + path.slice(1));
        html = DarZ.renderPage(page, products); title = page.title;
      } else html = notFound();
    } catch (e) {
      html = e.status === 404 ? notFound() : notice("Something went wrong", esc(e.message), `<a class="btn" href="/">Back to home</a>`);
    }
    if (token !== renderToken) return;
    app.innerHTML = html;
    document.title = title ? `${title.charAt(0).toUpperCase() + title.slice(1)} — DarZ` : "DarZ — So smooth you can see the starz";
    markNav(path);
    $("#mainNav").classList.remove("open"); $("#menuToggle").setAttribute("aria-expanded", "false");
    window.scrollTo(0, 0); after();
    if (window.DarZVisualEditor) {
      const pageKey = path === "/" ? "home"
        : path === "/products" ? "products"
        : path.startsWith("/products/") ? "product-" + path.split("/")[2]
        : ["/wear","/scents","/mini","/gear","/mech","/carz","/about","/contact","/support","/vehicles"].includes(path) ? path.slice(1)
        : path.startsWith("/account") || path.startsWith("/setup") ? null
        : "page-" + path.slice(1).replace(/[^a-z0-9_-]/gi, "-");
      if (pageKey) window.DarZVisualEditor.init({ isOwner: me?.role === "owner", pageKey });
    }
  }

  $("#menuToggle").addEventListener("click", () => { const n = $("#mainNav"), open = !n.classList.contains("open"); n.classList.toggle("open", open); $("#menuToggle").setAttribute("aria-expanded", String(open)); });
  $("#year").textContent = new Date().getFullYear();
  (async () => {
    await loadMe(); render();
    // First run on the server computer: point the owner to the one-time setup page.
    try {
      const st = await api("/api/setup/status");
      if (st.allowed && !me) { setupOpen = true; renderChrome(); }
    } catch { /* ignore */ }
  })();
})();
