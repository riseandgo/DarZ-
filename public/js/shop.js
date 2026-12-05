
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

  function add(product, size, colour, syncVariantId = null, unitPrice = product.priceAud) {
    const items = bag();
    const found = items.find(x => x.slug === product.slug && x.size === size && x.colour === colour && x.syncVariantId === syncVariantId);
    if (found) {
      found.quantity = Math.min(10, Math.max(1, Number(found.quantity) || 1));
      if (found.quantity >= 10) return false;
      found.quantity += 1;
    } else items.push({
      slug: product.slug,
      name: product.name,
      price: Number(unitPrice),
      image: DarZ.safeImg((product.images || [])[0]),
      size, colour, syncVariantId, quantity: 1
    });
    save(items);
    return true;
  }

  function total(items) {
    return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  }

  async function refreshCartPrices() {
    const items = bag();
    if (!items.length) return;
    const { products } = await api("/api/products?category=darz-wear");
    let changed = false;
    for (const item of items) {
      const product = products.find(p => p.slug === item.slug);
      const variant = (product?.printfulVariants || []).find(v =>
        String(v.syncVariantId) === String(item.syncVariantId)
      );
      if (variant && variant.synced && variant.catalogVariantId &&
          variant.currency === "AUD" && Number.isFinite(variant.retailPrice) &&
          variant.retailPrice >= 0 && item.price !== variant.retailPrice) {
        item.price = variant.retailPrice;
        changed = true;
      }
    }
    if (changed) save(items);
  }

  function bagCount() {
    return bag().reduce((sum, item) => sum + item.quantity, 0);
  }

  function productCard(p) {
    const price = Number(p.priceAud);
    const pricedVariants = (p.printfulVariants || []).filter(v =>
      v.synced && v.catalogVariantId && v.currency === "AUD" &&
      Number.isFinite(v.retailPrice) && v.retailPrice >= 0
    );
    const printfulPriced = pricedVariants.length > 0;
    const startingPrice = printfulPriced
      ? Math.min(...pricedVariants.map(v => v.retailPrice)) : price;
    const purchasable = printfulPriced || (
      p.priceMode !== "coming_soon" && p.priceMode !== "poa" &&
      p.priceAud != null && Number.isFinite(price) && price >= 0
    );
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
          <div class="wear-price">${purchasable ? (printfulPriced ? `From ${money(startingPrice)}` : money(price)) : esc(DarZ.priceShort(p) || "Price to be announced")}</div>
          ${purchasable ? `
            ${Array.isArray(p.printfulVariants) && p.printfulVariants.length ? `
              <label>Size & colour
                <select data-variant="${esc(p.slug)}">
                  ${p.printfulVariants.map(v => {
                    const label = [v.size, v.colour].filter(Boolean).join(" · ") || v.name || `Variant ${v.syncVariantId}`;
                    const available = v.synced && v.catalogVariantId && v.currency === "AUD" && Number.isFinite(v.retailPrice) && v.retailPrice >= 0;
                    return `<option value="${v.syncVariantId}" ${available ? "" : "disabled"}>${esc(label)}${available ? ` — ${money(v.retailPrice)}` : ""}</option>`;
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
            <button class="btn wear-add" data-add="${esc(p.slug)}">Add to cart +</button>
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
          <a class="btn btn-ink" href="/wear/cart">Cart (${bagCount()})</a>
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
    if (!items.length) return `<section class="wear-section"><span class="wear-kicker">DARZ WEAR</span><h1>Your cart is empty.</h1><p>Looks like you haven't added anything yet.</p><a class="btn" href="/wear">Explore DarZ Wear</a></section>`;
    return `<section class="wear-section"><span class="wear-kicker">DARZ WEAR</span><h1>Your cart.</h1><div class="wear-bag-layout">
      <div class="wear-bag-items">${items.map((item, i) => `<article class="wear-bag-item">${item.image ? `<img src="${esc(item.image)}" alt="${esc(item.name)}">` : ""}<div><h3>${esc(item.name)}</h3><p>${esc(item.size)}${item.colour ? " · " + esc(item.colour) : ""}</p><div class="wear-quantity" aria-label="Quantity controls"><button type="button" data-qty-minus="${i}" aria-label="Decrease quantity">−</button><output aria-live="polite">${item.quantity}</output><button type="button" data-qty-plus="${i}" aria-label="Increase quantity" ${item.quantity >= 10 ? "disabled" : ""}>+</button><span class="wear-quantity-limit">Max 10</span></div><strong>${money(item.price * item.quantity)}</strong><button class="wear-remove" data-remove="${i}">Remove</button></div></article>`).join("")}</div>
      <aside class="wear-checkout"><h2>Order summary</h2><div class="wear-total"><span>Subtotal</span><strong>${money(total(items))}</strong></div>
      <p>Delivery is calculated using live Printful shipping rates for Australian addresses.</p>
      <form id="wear-checkout-form">
        <label>Full name<input name="name" maxlength="100" autocomplete="name" required></label>
        <label>Email address<input name="email" type="email" maxlength="254" autocomplete="email" required></label>
        <label>Address line 1<input name="address1" maxlength="200" autocomplete="address-line1" required></label>
        <label>Address line 2 (optional)<input name="address2" maxlength="200" autocomplete="address-line2"></label>
        <label>Suburb / town<input name="city" maxlength="100" autocomplete="address-level2" required></label>
        <label>State<select name="state" autocomplete="address-level1" required><option value="">Choose state</option>${["QLD","NSW","VIC","SA","WA","TAS","NT","ACT"].map(x => `<option value="${x}">${x}</option>`).join("")}</select></label>
        <label>Postcode<input name="postcode" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="postal-code" required></label>
        <button class="btn" type="submit">Calculate shipping</button><div class="status" id="wear-order-status" role="status" aria-live="polite"></div>
      </form><div id="wear-shipping-options"></div>
      <p class="wear-payment-note">Secure test-mode checkout. DarZ currently ships to Australian addresses only. Payments are processed by Stripe; paid orders are then sent to Printful for fulfilment.</p></aside></div></section>`;
  }
  async function page(path) {
    if (path === "/wear/bag" || path === "/wear/cart") {
      try { await refreshCartPrices(); } catch {}
      return bagPage();
    }
    if (path === "/wear/order-success") return `<section class="wear-section"><span class="wear-kicker">DARZ WEAR · CHECKOUT</span><h1>Thanks for your order.</h1><p>Stripe has returned you to DarZ. We are confirming the payment securely and, once confirmed, preparing your order with Printful.</p><p>Please do not submit the same order again. Your cart has been kept until payment confirmation.</p><a class="btn" href="/wear">Back to DarZ Wear</a></section>`;
    return await shopPage();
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
            if (!variant.synced || !variant.catalogVariantId || variant.currency !== "AUD" || !Number.isFinite(variant.retailPrice) || variant.retailPrice < 0) {
              button.textContent = "Choose an available option";
              return;
            }
            if (!add(product, variant.size || variant.name || "Selected option", variant.colour || "", variant.syncVariantId, variant.retailPrice)) {
              button.textContent = "Maximum quantity is 10";
              return;
            }
          } else {
            const size = document.querySelector(`[data-size="${CSS.escape(slug)}"]`).value;
            const colour = document.querySelector(`[data-colour="${CSS.escape(slug)}"]`).value;
            if (!add(product, size, colour)) {
              button.textContent = "Maximum quantity is 10";
              return;
            }
          }
          button.textContent = "Added to cart ✓";
          const bagLink = document.querySelector(".wear-heading .btn");
          if (bagLink) bagLink.textContent = `Cart (${bagCount()})`;
          const headerCart = document.querySelector('.nav-actions a[href="/wear/cart"]');
          if (headerCart) headerCart.innerHTML = `Cart <span class="cart-count">${bagCount()}</span>`;
        } catch (e) { button.textContent = e.message; }
      });
    });

    document.querySelectorAll("[data-qty-minus], [data-qty-plus]").forEach(button => {
      button.addEventListener("click", () => {
        const index = Number(button.dataset.qtyMinus ?? button.dataset.qtyPlus);
        if (!Number.isInteger(index)) return;
        const items = bag();
        const item = items[index];
        if (!item) return;
        const current = Math.min(10, Math.max(1, Number(item.quantity) || 1));
        item.quantity = button.hasAttribute("data-qty-plus") ? Math.min(10, current + 1) : Math.max(1, current - 1);
        save(items);
        DarZ.go("/wear/cart");
      });
    });

    document.querySelectorAll("[data-remove]").forEach(button => {
      button.addEventListener("click", () => {
        const items = bag();
        items.splice(Number(button.dataset.remove), 1);
        save(items);
        DarZ.go("/wear/cart");
      });
    });

    const form = document.querySelector("#wear-checkout-form");
    if (form) {
      let activeQuote = null, selectedRate = null;
      const status = document.querySelector("#wear-order-status");
      const options = document.querySelector("#wear-shipping-options");
      form.addEventListener("submit", async e => {
        e.preventDefault();
        const button = form.querySelector('button[type="submit"]');
        const items = bag(); if (!items.length) return;
        button.disabled = true; options.innerHTML = ""; selectedRate = null;
        status.textContent = "Calculating Australian delivery options…";
        try {
          const data = new FormData(form);
          const result = await api("/api/checkout/quote", { method: "POST", body: {
            name: data.get("name"), email: data.get("email"), address1: data.get("address1"),
            address2: data.get("address2"), city: data.get("city"), state: data.get("state"), postcode: data.get("postcode"),
            items: items.map(x => ({ slug: x.slug, quantity: x.quantity, syncVariantId: x.syncVariantId }))
          }});
          activeQuote = result;
          status.textContent = result.rates.length > 1 ? "Choose a delivery option:" : "Delivery included:";
          options.innerHTML = `${result.rates.length > 1
            ? `<div class="wear-shipping-list">${result.rates.map((rate, i) => `<label class="wear-shipping-option"><input type="radio" name="wear-shipping-rate" value="${esc(rate.id)}" ${i === 0 ? "checked" : ""}><span>${esc(rate.name)}</span><strong>Included</strong></label>`).join("")}</div>`
            : `<p class="wear-shipping-option"><span>${esc(result.rates[0].name)} · Included</span></p>`}
            <div class="wear-total"><span>Total</span><strong id="wear-grand-total"></strong></div><button class="btn" id="wear-pay-button" type="button">Continue to secure payment ↗</button><p class="status" id="wear-pay-status" role="status" aria-live="polite"></p>`;
          selectedRate = result.rates[0]?.id || null;
          const updateTotal = () => {
            const chosenRate = options.querySelector('input[name="wear-shipping-rate"]:checked');
            if (chosenRate) selectedRate = chosenRate.value;
            else if (!selectedRate) selectedRate = result.rates[0]?.id || null;
            const rate = result.rates.find(x => x.id === selectedRate);
            const totalEl = document.querySelector("#wear-grand-total");
            if (totalEl && rate) totalEl.textContent = money((result.subtotalCents + rate.cents) / 100);
          };
          options.querySelectorAll('input[name="wear-shipping-rate"]').forEach(r => r.addEventListener("change", updateTotal));
          updateTotal();
          document.querySelector("#wear-pay-button").addEventListener("click", async () => {
            const payButton = document.querySelector("#wear-pay-button");
            const payStatus = document.querySelector("#wear-pay-status");
            if (!activeQuote || !selectedRate) return;
            payButton.disabled = true; payStatus.textContent = "Opening secure Stripe checkout…";
            try {
              const checkout = await api("/api/checkout/create", { method: "POST", body: { quoteId: activeQuote.quoteId, rateId: selectedRate } });
              if (!checkout.checkoutUrl || !/^https:\/\/checkout\.stripe\.com\//.test(checkout.checkoutUrl)) throw new Error("Stripe did not return a valid checkout link.");
              window.location.href = checkout.checkoutUrl;
            } catch (err) { payStatus.textContent = err.message; payButton.disabled = false; }
          });
        } catch (err) { status.textContent = err.message; }
        finally { button.disabled = false; }
      });
    }
  }

  function wireProductDetail(product) {
    const sizeSelect = document.querySelector("[data-detail-size]");
    const colourSelect = document.querySelector("[data-detail-colour]");
    const addButton = document.querySelector("[data-detail-add]");
    const priceEl = document.querySelector("[data-detail-price]");
    const status = document.querySelector("[data-detail-status]");
    if (!sizeSelect || !colourSelect || !addButton) return;
    const variants = (product.printfulVariants || []).filter(v =>
      v.synced && v.catalogVariantId && v.currency === "AUD" &&
      Number.isFinite(v.retailPrice) && v.retailPrice >= 0
    );
    const selectedVariant = () => variants.find(v =>
      v.size === sizeSelect.value && v.colour === colourSelect.value
    );
    const update = () => {
      const variant = selectedVariant();
      addButton.disabled = !variant;
      addButton.textContent = variant ? "Add to cart +" : "Unavailable combination";
      if (priceEl) priceEl.textContent = variant ? money(variant.retailPrice) : "Unavailable";
    };
    sizeSelect.addEventListener("change", update);
    colourSelect.addEventListener("change", update);
    addButton.addEventListener("click", () => {
      const variant = selectedVariant();
      if (!variant) return;
      if (!add(product, variant.size, variant.colour, variant.syncVariantId, variant.retailPrice)) {
        if (status) status.textContent = "Maximum quantity of 10 reached for this option.";
        return;
      }
      addButton.textContent = "Added to cart ✓";
      if (status) status.textContent = `${variant.size} · ${variant.colour} added to your cart.`;
      const headerCart = document.querySelector('.nav-actions a[href="/wear/cart"]');
      if (headerCart) headerCart.innerHTML = `Cart <span class="cart-count">${bagCount()}</span>`;
    });
    update();
  }

  window.DarZWear = { page, wire, wireProductDetail, cartCount: bagCount };
})();
