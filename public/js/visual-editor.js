// DarZ Visual Editor — owner-only HTML editor.
(() => {
  const api = window.api;
  let pageKey = "", drafts = {}, published = {}, panel, current = null, pendingDelete = null;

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
    if (!el || !content) return el;
    if (content.deleted === true) { el.remove(); return null; }
    if (!content.html) return el;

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
          <button type="button" data-action="delete" class="dve-delete">Delete element</button>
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

      const status = panel.querySelector(".dve-status");
      const key = action === "publish" && pendingDelete && !current ? pendingDelete : current?.dataset.vkey;

      if (action === "delete") {
        if (!current) return;
        if (!window.confirm("Delete this element from the page? You can publish the deletion separately.")) return;
        const deleteKey = current.dataset.vkey;
        status.textContent = "Saving deletion draft…";
        try {
          const result = await api("/api/owner/visual-edits", {
            method: "PUT",
            body: { pageKey, elementKey: deleteKey, content: { deleted: true } }
          });
          drafts[deleteKey] = result.content;
          current.remove();
          current = null;
          pendingDelete = deleteKey;
          panel.querySelector(".dve-code").value = "";
          status.textContent = "Element removed from your preview. Click Publish to make the deletion public.";
        } catch (err) {
          status.textContent = err.message || "Couldn't save the deletion.";
        }
        return;
      }

      if (!key || (!current && action !== "publish")) return;
      const code = current ? panel.querySelector(".dve-code").value : "";
      status.textContent = "Saving…";

      try {
        let safeContent;
        if (pendingDelete && !current && action === "publish") {
          safeContent = { deleted: true };
        } else {
          const result = await api("/api/owner/visual-edits", {
            method: "PUT",
            body: { pageKey, elementKey: key, content: { html: code } }
          });
          safeContent = result.content;
          current = replaceHtml(current, safeContent, key);
          drafts[key] = safeContent;
        }

        if (action === "publish") {
          await api("/api/owner/visual-edits/" + encodeURIComponent(pageKey) + "/" + encodeURIComponent(key) + "/publish", { method: "POST" });
          published[key] = safeContent;
          if (pendingDelete === key) pendingDelete = null;
          status.textContent = safeContent.deleted
            ? "Deletion published! Visitors will no longer see this element."
            : "Published! Visitors can now see this change.";
        } else {
          status.textContent = "Draft saved! Only you can see this change.";
        }

        if (current) panel.querySelector(".dve-code").value = current.outerHTML;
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
