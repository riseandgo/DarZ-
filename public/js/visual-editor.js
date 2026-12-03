// DarZ Visual Editor — owner-only HTML editor.
(() => {
  const api = window.api;
  let pageKey = "", drafts = {}, published = {}, panel, current = null;

  function assignKeys() {
    let i = 0;
    document.querySelectorAll("#app *").forEach(el => {
      if (el.dataset.vkey) return;
      if (["SCRIPT","STYLE","NOSCRIPT","SVG","PATH"].includes(el.tagName)) return;
      if (el.closest("button,form,nav,input,textarea,select,[role='button'],.btn")) return;
      if (el.querySelector("button,form,input,textarea,select,[role='button']")) return;
      el.dataset.vkey = `auto-${el.tagName.toLowerCase()}-${i++}`;
    });
  }

  function replaceHtml(el, content, key) {
    if (!el || !content?.html) return el;

    const template = document.createElement("template");
    template.innerHTML = content.html;

    if (template.content.childElementCount !== 1) {
      throw new Error("HTML must contain exactly one root element.");
    }

    const replacement = template.content.firstElementChild;
    if (!replacement) throw new Error("No HTML element found.");

    if (["SCRIPT","STYLE","NOSCRIPT","FORM","INPUT","BUTTON","IFRAME","OBJECT","EMBED"].includes(replacement.tagName)) {
      throw new Error("That element type cannot be edited.");
    }

    replacement.dataset.vkey = key;
    el.replaceWith(replacement);
    return replacement;
  }

  function ensurePanel() {
    if (panel) return;

    panel = document.createElement("aside");
    panel.id = "darz-visual-editor";
    panel.innerHTML = `
      <div class="dve-head">
        <strong>DarZ HTML Editor</strong>
        <button type="button" data-action="close" aria-label="Close">×</button>
      </div>
      <div class="dve-body">
        <p>Edit the HTML of this element directly.</p>
        <textarea class="dve-code" spellcheck="false" aria-label="HTML code"></textarea>
        <div class="dve-actions">
          <button type="button" data-action="save">Save draft</button>
          <button type="button" data-action="publish">Publish</button>
          <button type="button" data-action="close">Cancel</button>
        </div>
        <p class="dve-status" aria-live="polite"></p>
        <small>Scripts and unsafe HTML are automatically removed. Drafts are private until published.</small>
      </div>`;

    document.body.appendChild(panel);

    panel.addEventListener("click", async e => {
      const action = e.target.closest("[data-action]")?.dataset.action;
      if (!action) return;

      if (action === "close") {
        panel.classList.remove("open");
        current = null;
        return;
      }

      if (!current) return;

      const status = panel.querySelector(".dve-status");
      const key = current.dataset.vkey;
      const code = panel.querySelector(".dve-code").value;

      status.textContent = "Saving…";

      try {
        const result = await api("/api/owner/visual-edits", {
          method: "PUT",
          body: { pageKey, elementKey: key, content: { html: code } }
        });

        const safeContent = result.content;
        current = replaceHtml(current, safeContent, key);
        drafts[key] = safeContent;

        if (action === "publish") {
          await api(
            `/api/owner/visual-edits/${encodeURIComponent(pageKey)}/${encodeURIComponent(key)}/publish`,
            { method: "POST" }
          );
          published[key] = safeContent;
          status.textContent = "Published! Visitors can now see this change.";
        } else {
          status.textContent = "Draft saved! Only you can see this change.";
        }

        panel.querySelector(".dve-code").value = current.outerHTML;
      } catch (err) {
        status.textContent = err.message || "Couldn't save the HTML.";
      }
    });
  }

  async function init(options) {
    pageKey = options.pageKey;
    drafts = {};
    published = {};

    assignKeys();

    try {
      const result = await api(`/api/visual-edits/${encodeURIComponent(pageKey)}`);
      published = result.edits || {};
    } catch {}

    if (options.isOwner) {
      try {
        const result = await api(`/api/owner/visual-edits/${encodeURIComponent(pageKey)}`);
        for (const item of result.edits || []) {
          if (item.published) published[item.elementKey] = item.published;
          if (item.draft) drafts[item.elementKey] = item.draft;
        }
      } catch (err) {
        console.warn("DarZ HTML Editor could not load saved edits:", err);
      }
    }

    for (const [key, content] of Object.entries(published)) {
      const el = document.querySelector(`#app [data-vkey="${CSS.escape(key)}"]`);
      if (el) {
        try { replaceHtml(el, content, key); } catch (err) { console.warn(err); }
      }
    }

    if (options.isOwner) {
      for (const [key, content] of Object.entries(drafts)) {
        const el = document.querySelector(`#app [data-vkey="${CSS.escape(key)}"]`);
        if (el) {
          try { replaceHtml(el, content, key); } catch (err) { console.warn(err); }
        }
      }
    }

    if (!options.isOwner) return;

    ensurePanel();

    const app = document.querySelector("#app");
    if (app.dataset.dveBound) return;
    app.dataset.dveBound = "1";

    app.addEventListener("contextmenu", e => {
      const el = e.target.closest("#app [data-vkey]");
      if (!el) return;
      if (el.closest("button,form,nav,input,textarea,select,[role='button'],.btn")) return;

      e.preventDefault();
      current = el;

      panel.querySelector(".dve-code").value = el.outerHTML;
      panel.querySelector(".dve-status").textContent =
        `Editing ${el.tagName.toLowerCase()} · ${el.dataset.vkey}`;
      panel.classList.add("open");
    });
  }

  window.DarZVisualEditor = { init };
})();
