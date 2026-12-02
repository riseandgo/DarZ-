// Small fetch helper shared by the public site and the owner panel. Gives clear, specific error messages.
(function (g) {
  let token = null;
  async function getToken(force) {
    if (token && !force) return token;
    const r = await fetch("/api/csrf", { credentials: "same-origin" });
    token = (await r.json()).token; return token;
  }
  async function api(url, opts = {}, retried = false) {
    if (location.protocol === "file:") throw new Error("This page was opened as a file, so it can't reach the DarZ server. Start the server and open http://localhost:3000 instead (see HOW-TO-USE.txt).");
    let res;
    try {
      const headers = { "X-CSRF-Token": await getToken(retried) };
      let body;
      if (opts.raw) { body = opts.raw; headers["Content-Type"] = "application/octet-stream"; Object.assign(headers, opts.headers || {}); }
      else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers["Content-Type"] = "application/json"; }
      res = await fetch(url, { method: opts.method || "GET", credentials: "same-origin", headers, body });
    } catch (e) {
      throw new Error("Can't reach the DarZ server. Check that it is still running (see HOW-TO-USE.txt), then try again.");
    }
    let data = {};
    try { data = await res.json(); } catch { /* non-JSON response */ }
    if (res.status === 403 && data.code === "CSRF" && !retried) return api(url, opts, true);
    if (!res.ok) { const e = new Error(data.error || `The server returned an error (${res.status}).`); e.status = res.status; e.code = data.code; throw e; }
    return data;
  }
  api.resetToken = () => { token = null; };
  g.api = api;
})(window);
