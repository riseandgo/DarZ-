
(() => {
  const KEY = "darz-wear-bag-v1";
  const esc = DarZ.esc;
  const money = DarZ.money;

  function bag() {
    try {
      const value = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(value) ? value : [];
    } catch { return []; }
  }

  function save(items) {
    localStorage.setItem(KEY, JSON.stringify(items));
  }

  function add(product, size, colour, syncVariantId = null) {
    const items = bag();
    const found = items.find(x => x.slug === product.slug && x.size === size && x.colour === colour && x.syncVariantId === syncVariantId);
    if (found) found.quantity += 1;
    else items.push({
      slug: product.slug,
      name: product.name,
      price: Number(product.priceAud),
      image: DarZ.safeImg((product.images || [])[0]),
      size, colour, syncVariantId, quantity: 1
    });
    save(items);
  }

  function total(items) {
    return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  }

  function bagCount() {
    return bag().reduce((sum, item) => sum + item.quantity, 0);
  }

  function productCard(p) {
    const price = Number(p.priceAud);
    const purchasable = p.priceMode !== "coming_soon" &&
      p.priceMode !== "poa" && p.priceAud != null &&
      Number.isFinite(price) && price >= 0;
    const img = DarZ.safeImg((p.images || [])[0]);
    return `
      <article class="wear-card">
        <a class="wear-photo" href="/products/${esc(p.slug)}">
          ${img ? `<img src="${img}" alt="${esc(p.name)}">` : DarZ.productArt(p)}
        </a>
        <div class="wear-info">
          <span class="wear-kicker">DARZ WEAR · FIRST TRACKS</span>
          <h2>${esc(p.name)}</h2>
          <p>${esc(p.summary || p.description || "A DarZ Wear design.")}</p>
          <div class="wear-price">${purchasable ? money(price) : esc(DarZ.priceShort(p) || "Price to be announced")}</div>
          ${purchasable ? `
            ${Array.isArray(p.printfulVariants) && p.printfulVariants.length ? `
              <label>Size & colour
                <select data-variant="${esc(p.slug)}">
                  ${p.printfulVariants.map(v => {
                    const label = [v.size, v.colour].filter(Boolean).join(" · ") || v.name || `Variant ${v.syncVariantId}`;
                    return `<option value="${v.syncVariantId}" ${v.synced ? "" : "disabled"}>${esc(label)}</option>`;
                  }).join("")}
                </select>
              </label>
            ` : `
              <label>Size
                <select data-size="${esc(p.slug)}">
                  ${["XS","S","M","L","XL","XXL"].map(s => `<option>${s}</option>`).join("")}
                </select>
              </label>
              <label>Colour
                <select data-colour="${esc(p.slug)}">
                  ${["Black","White","Red"].map(c => `<option>${c}</option>`).join("")}
                </select>
              </label>
            `}
            <button class="btn wear-add" data-add="${esc(p.slug)}">Add to bag +</button>
          ` : `<p class="wear-unavailable">Not available to order yet.</p>`}
        </div>
      </article>`;
  }

  async function shopPage() {
    const { products } = await api("/api/products?category=darz-wear");
    return `
      <section class="wear-hero">
        <div class="wear-hero-inner">
          <span class="wear-kicker">DARZ · COLLECTION 001 · AUSTRALIA</span>
          <h1>FIRST<br><span>TRACKS.</span></h1>
          <p>DarZ Wear. Made for the road ahead.</p>
          <a class="btn" href="#wear-products">Explore the collection ↓</a>
        </div>
      </section>
      <section class="wear-section" id="wear-products">
        <div class="wear-heading">
          <div><span class="wear-kicker">THE FIRST DROP</span><h2>Wear the journey.</h2></div>
          <a class="btn btn-ink" href="/wear/bag">Shopping bag (${bagCount()})</a>
        </div>
        ${products.length
          ? `<div class="wear-grid">${products.map(productCard).join("")}</div>`
          : `<div class="empty">The first DarZ Wear products are not published yet. Check back soon.</div>`}
      </section>
      <section class="wear-note">
        <span class="wear-kicker">THE DARZ DIRECTION</span>
        <h2>So smooth you can see the starz.</h2>
        <p>Collection 001 · First Tracks · Australia</p>
      </section>`;
  }

  function bagPage() {
    const items = bag();
    if (!items.length) return `
      <section class="wear-section">
        <span class="wear-kicker">DARZ WEAR</span>
        <h1>Your bag is empty.</h1>
        <p>Looks like you haven't added anything yet.</p>
        <a class="btn" href="/wear">Explore DarZ Wear</a>
      </section>`;

    return `
      <section class="wear-section">
        <span class="wear-kicker">DARZ WEAR</span>
        <h1>Your shopping bag.</h1>
        <div class="wear-bag-layout">
          <div class="wear-bag-items">
            ${items.map((item, i) => `
              <article class="wear-bag-item">
                ${item.image ? `<img src="${esc(item.image)}" alt="${esc(item.name)}">` : ""}
                <div>
                  <h3>${esc(item.name)}</h3>
                  <p>${esc(item.size)} · ${esc(item.colour)}</p>
                  <p>Quantity: ${item.quantity}</p>
                  <strong>${money(item.price * item.quantity)}</strong>
                  <button class="wear-remove" data-remove="${i}">Remove</button>
                </div>
              </article>`).join("")}
          </div>
          <aside class="wear-checkout">
            <h2>Order summary</h2>
            <div class="wear-total"><span>Subtotal</span><strong>${money(total(items))}</strong></div>
            <p>Shipping costs and availability will be confirmed by DarZ.</p>
            <form id="wear-order-form">
              <label>Your name<input name="name" maxlength="100" required></label>
              <label>Email address<input name="email" type="email" maxlength="254" required></label>
              <label>Suburb and postcode<input name="location" maxlength="150" required></label>
              <label>Extra notes (optional)<textarea name="notes" maxlength="1000"></textarea></label>
              <button class="btn" type="submit">Submit order enquiry ↗</button>
              <div class="status" id="wear-order-status" role="status" aria-live="polite"></div>
            </form>
            <p class="wear-payment-note">This is an order enquiry, not a completed purchase. No payment is taken. DarZ will confirm stock, shipping and payment arrangements with you.</p>
          </aside>
        </div>
      </section>`;
  }

  async function page(path) {
    return path === "/wear/bag" ? bagPage() : await shopPage();
  }

  function wire() {
    document.querySelectorAll("[data-add]").forEach(button => {
      button.addEventListener("click", async () => {
        const slug = button.dataset.add;
        try {
          const { products } = await api("/api/products?category=darz-wear");
          const product = products.find(p => p.slug === slug);
          if (!product) return;
          const variantSelect = document.querySelector(`[data-variant="${CSS.escape(slug)}"]`);
          if (variantSelect) {
            const variant = (product.printfulVariants || []).find(v => String(v.syncVariantId) === variantSelect.value);
            if (!variant) { button.textContent = "Choose an available option"; return; }
            add(product, variant.size || variant.name || "Selected option", variant.colour || "", variant.syncVariantId);
          } else {
            const size = document.querySelector(`[data-size="${CSS.escape(slug)}"]`).value;
            const colour = document.querySelector(`[data-colour="${CSS.escape(slug)}"]`).value;
            add(product, size, colour);
          }
          button.textContent = "Added to bag ✓";
          const bagLink = document.querySelector(".wear-heading .btn");
          if (bagLink) bagLink.textContent = `Shopping bag (${bagCount()})`;
        } catch (e) { button.textContent = e.message; }
      });
    });

    document.querySelectorAll("[data-remove]").forEach(button => {
      button.addEventListener("click", () => {
        const items = bag();
        items.splice(Number(button.dataset.remove), 1);
        save(items);
        DarZ.go("/wear/bag");
      });
    });

    const form = document.querySelector("#wear-order-form");
    if (form) form.addEventListener("submit", async e => {
      e.preventDefault();
      const status = document.querySelector("#wear-order-status");
      const button = form.querySelector("button[type=submit]");
      const items = bag();
      if (!items.length) return;
      const data = new FormData(form);
      const lines = items.map(x =>
        `${x.quantity} x ${x.name} — Option: ${x.size}${x.colour ? `, ${x.colour}` : ""}${x.syncVariantId ? ` — Printful sync variant ID: ${x.syncVariantId}` : ""} — ${money(x.price * x.quantity)}`
      ).join("\n");
      const message = [
        "DARZ WEAR ORDER ENQUIRY",
        "",
        lines,
        "",
        `Subtotal: ${money(total(items))}`,
        `Suburb/postcode: ${data.get("location")}`,
        `Extra notes: ${data.get("notes") || "None"}`,
        "",
        "Customer understands this is an enquiry and no payment has been taken."
      ].join("\n");

      button.disabled = true;
      status.textContent = "Sending your order enquiry…";
      try {
        const result = await api("/api/enquiries", {
          method: "POST",
          body: {
            name: data.get("name"),
            email: data.get("email"),
            topic: "DarZ Wear order enquiry",
            message
          }
        });
        save([]);
        form.innerHTML = `<h3>Enquiry received.</h3><p>${esc(result.message)}</p><p>DarZ will need to confirm availability, shipping and payment with you.</p><a class="btn" href="/wear">Back to DarZ Wear</a>`;
      } catch (err) {
        status.textContent = err.message;
        button.disabled = false;
      }
    });
  }

  window.DarZWear = { page, wire };
})();
