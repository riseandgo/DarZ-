(() => {
  const $ = selector => document.querySelector(selector);
  const productSelect = $("#product"), variantSelect = $("#variant");
  const status = $("#status"), quoteButton = $("#quote-button");
  let products = [], currentQuote = null;

  function say(message) { status.textContent = message; }
  function selectedProduct() { return products.find(product => product.slug === productSelect.value); }
  function fillVariants() {
    const product = selectedProduct();
    variantSelect.replaceChildren();
    for (const variant of (product?.variants || [])) {
      const option = document.createElement("option");
      option.value = String(variant.id);
      option.textContent = [variant.size, variant.colour].filter(Boolean).join(" / ") || ("Variant " + variant.id);
      variantSelect.append(option);
    }
  }

  async function loadProducts() {
    try {
      const result = await api("/api/owner/checkout/test/products");
      products = result.products || [];
      productSelect.replaceChildren();
      if (!products.length) {
        const option = document.createElement("option");
        option.textContent = "No linked Printful products found";
        option.value = "";
        productSelect.append(option);
        say("There are no draft or published products with synced Printful variants yet.");
        return;
      }
      for (const product of products) {
        const option = document.createElement("option");
        option.value = product.slug;
        option.textContent = product.name + " (" + product.status + ")";
        productSelect.append(option);
      }
      fillVariants();
      say("Products loaded. Your product remains private.");
    } catch (error) {
      say(error.message);
    }
  }

  productSelect.addEventListener("change", fillVariants);

  $("#test-form").addEventListener("submit", async event => {
    event.preventDefault();
    $("#rates").hidden = true;
    currentQuote = null;
    quoteButton.disabled = true;
    say("Calculating Australian shipping with Printful…");
    const product = selectedProduct();
    if (!product) { say("Choose a product first."); quoteButton.disabled = false; return; }
    const body = {
      name: $("#name").value, email: $("#email").value,
      address1: $("#address1").value, address2: $("#address2").value,
      city: $("#city").value, state: $("#state").value, postcode: $("#postcode").value,
      items: [{ slug: product.slug, quantity: Number($("#quantity").value), syncVariantId: Number(variantSelect.value) }]
    };
    try {
      currentQuote = await api("/api/owner/checkout/test/quote", { method: "POST", body });
      const list = $("#rate-list");
      list.replaceChildren();
      for (const rate of currentQuote.rates || []) {
        const row = document.createElement("div");
        row.className = "rate";
        const details = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = rate.name;
        const price = document.createElement("div");
        price.className = "muted";
        price.textContent = "AUD $" + (rate.cents / 100).toFixed(2);
        details.append(name, price);
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Continue to test payment";
        button.addEventListener("click", () => startCheckout(rate.id, button));
        row.append(details, button);
        list.append(row);
      }
      $("#rates").hidden = false;
      say("Shipping calculated. Choose a rate to open Stripe test checkout.");
    } catch (error) {
      say(error.message);
    } finally {
      quoteButton.disabled = false;
    }
  });

  async function startCheckout(rateId, button) {
    if (!currentQuote) return;
    button.disabled = true;
    say("Creating secure Stripe test checkout…");
    try {
      const result = await api("/api/owner/checkout/test/create", {
        method: "POST", body: { quoteId: currentQuote.quoteId, rateId }
      });
      if (!result.checkoutUrl || !result.checkoutUrl.startsWith("https://checkout.stripe.com/")) {
        throw new Error("Stripe did not return a valid checkout link.");
      }
      window.location.assign(result.checkoutUrl);
    } catch (error) {
      button.disabled = false;
      say(error.message);
    }
  }

  loadProducts();
})();
