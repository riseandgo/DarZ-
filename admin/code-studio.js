// DarZ Code Studio: owner-only editor for public HTML, CSS and JavaScript files.
(() => {
  const esc = s => DarZ.esc(String(s ?? ""));
  const apiCall = (url, opts) => api(url, opts);
  let main, files = [], activePath = "", original = "", currentHash = "", query = "";
  const dirty = () => Boolean(activePath) && editor()?.value !== original;
  const editor = () => main?.querySelector("#csEditor");
  const status = msg => { const el = main?.querySelector("#csStatus"); if (el) el.textContent = msg; };

  async function loadFiles() {
    const data = await apiCall("/api/owner/code/files");
    files = data.files || [];
    drawFiles();
  }
  function drawFiles() {
    const box = main.querySelector("#csFiles");
    const filtered = files.filter(f => !query || f.path.toLowerCase().includes(query.toLowerCase()));
    box.innerHTML = filtered.length ? filtered.map(f => `<button class="cs-file ${f.path===activePath?"active":""}" data-path="${esc(f.path)}"><span>${esc(f.path)}</span><small>${(f.size/1024).toFixed(1)} KB</small></button>`).join("") : '<p class="hint">No matching files.</p>';
    box.querySelectorAll("[data-path]").forEach(b => b.onclick = () => openFile(b.dataset.path));
  }
  async function openFile(path) {
    if (dirty() && !confirm("You have unsaved code changes. Discard them and open another file?")) return;
    try {
      const data = await apiCall("/api/owner/code/file?path=" + encodeURIComponent(path));
      activePath = data.path; original = data.content; currentHash = data.hash;
      main.querySelector("#csPath").textContent = activePath;
      editor().value = original;
      main.querySelector("#csSave").disabled = true;
      status("Loaded · " + data.size.toLocaleString() + " bytes");
      drawFiles();
      main.querySelector("#csHistory").innerHTML = "";
    } catch (e) { status(e.message); }
  }
  function renderSearch(matches, limited) {
    const box = main.querySelector("#csResults");
    box.innerHTML = matches.length ? matches.map(m => `<button class="cs-result" data-path="${esc(m.path)}"><b>${esc(m.path)} : ${m.line}</b><span>${esc(m.text)}</span></button>`).join("") : '<p class="hint">No matches found.</p>';
    if (limited) box.insertAdjacentHTML("beforeend",'<p class="hint">Showing the first 250 matches.</p>');
    box.querySelectorAll("[data-path]").forEach(b => b.onclick = () => openFile(b.dataset.path));
  }
  async function searchCode() {
    const q = main.querySelector("#csSearch").value.trim();
    if (q.length < 2) { status("Enter at least 2 characters to search."); return; }
    status("Searching website code…");
    try {
      const data = await apiCall("/api/owner/code/search?q=" + encodeURIComponent(q));
      renderSearch(data.matches || [], data.limited);
      status((data.matches || []).length + " matching lines");
    } catch (e) { status(e.message); }
  }
  async function showHistory() {
    if (!activePath) return;
    const box = main.querySelector("#csHistory");
    box.innerHTML = '<p class="hint">Loading backups…</p>';
    try {
      const data = await apiCall("/api/owner/code/history?path=" + encodeURIComponent(activePath));
      box.innerHTML = data.history.length ? '<h3>Previous versions</h3>' + data.history.map(h => `<div class="cs-history"><div><b>${new Date(h.createdAt).toLocaleString("en-AU")}</b><small>${(h.size/1024).toFixed(1)} KB</small></div><button class="btn sm" data-restore="${esc(h.id)}">Restore</button></div>`).join("") : '<p class="hint">No backups yet. A backup is created automatically every time you save.</p>';
      box.querySelectorAll("[data-restore]").forEach(b => b.onclick = async () => {
        if (!confirm("Restore this backup? Your current code will also be backed up first.")) return;
        try {
          const r = await apiCall("/api/owner/code/restore/" + encodeURIComponent(b.dataset.restore), {method:"POST",body:{}});
          original = r.content; currentHash = r.hash; editor().value = r.content;
          main.querySelector("#csSave").disabled = true;
          status(r.message); await showHistory();
        } catch (e) { status(e.message); }
      });
    } catch (e) { box.textContent = e.message; }
  }
  async function saveFile() {
    if (!activePath || !dirty()) return;
    const button = main.querySelector("#csSave");
    button.disabled = true; status("Saving and creating a backup…");
    try {
      const content = editor().value;
      const r = await apiCall("/api/owner/code/file", {method:"PUT",body:{path:activePath,content,expectedHash:currentHash}});
      original = content; currentHash = r.hash;
      status(r.message); await loadFiles(); await showHistory();
    } catch (e) { status(e.message); button.disabled = false; }
  }
  async function render(target) {
    main = target;
    main.innerHTML = `
      <div class="page-title"><div><h1>Code Studio</h1><p>Search and edit the actual website files. Only public HTML, CSS and JavaScript files are shown.</p></div></div>
      <div class="notice warn">Saving changes updates the live website immediately. A backup is automatically made before every save. Do not remove code unless you know what it does.</div>
      <div class="cs-layout">
        <section class="card cs-sidebar">
          <h3>Website files</h3><input id="csFilter" placeholder="Filter file names…" autocomplete="off">
          <div id="csFiles" class="cs-files"><p class="hint">Loading files…</p></div>
          <hr><h3>Search inside code</h3><div class="cs-search"><input id="csSearch" placeholder="Search text or code…" autocomplete="off"><button class="btn sm" id="csSearchBtn">Search</button></div>
          <div id="csResults" class="cs-results"></div>
        </section>
        <section class="card cs-editor-card">
          <div class="cs-toolbar"><div><h3 id="csPath">Choose a file</h3><small>HTML · CSS · JavaScript</small></div><div class="row"><button class="btn sm" id="csHistory" type="button">History</button><button class="btn primary" id="csSave" type="button" disabled>Save changes</button></div></div>
          <textarea id="csEditor" class="cs-editor" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="Choose a file from the left to view and edit its complete code."></textarea>
          <div class="cs-footer"><span id="csStatus" role="status">Choose a website file to begin.</span><span>Autosave: off</span></div>
          <div id="csHistory" class="cs-history-list"></div>
        </section>
      </div>`;
    // History button and history list share one area, so retain the list container separately.
    const historyButton = main.querySelector("#csHistory");
    const historyList = document.createElement("div"); historyList.id = "csHistoryList"; historyList.className = "cs-history-list";
    historyButton.closest(".cs-editor-card").appendChild(historyList);
    historyButton.id = "csHistoryBtn";
    main.querySelector("#csFilter").oninput = e => { query = e.target.value; drawFiles(); };
    main.querySelector("#csSearchBtn").onclick = searchCode;
    main.querySelector("#csSearch").onkeydown = e => { if (e.key === "Enter") searchCode(); };
    main.querySelector("#csSave").onclick = saveFile;
    historyButton.onclick = showHistory;
    editor().addEventListener("input", () => {
      main.querySelector("#csSave").disabled = !dirty();
      status(dirty() ? "Unsaved changes" : "All changes saved");
    });
    // Redirect history rendering to the dedicated list.
    const oldHistory = main.querySelector("#csHistory");
    oldHistory.id = "csHistoryList";
    const btn = main.querySelector("#csHistoryBtn");
    btn.onclick = showHistory;
    await loadFiles();
  }
  window.DarZCodeStudio = { render, isDirty: dirty };
})();
