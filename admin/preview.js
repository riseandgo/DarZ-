// Receives the in-progress design/page from the owner panel and renders it with the same code as the public site.
const app = document.getElementById("app");
window.addEventListener("message", e => {
  if (e.origin !== location.origin || !e.data) return;
  const { kind, data, products } = e.data;
  const y = window.scrollY;
  if (kind === "product") app.innerHTML = DarZ.renderProduct({ ...data, status: "published" });
  else if (kind === "page") app.innerHTML = DarZ.renderPage(data, products || []);
  DarZ.wireGallery(app);
  app.querySelectorAll("a").forEach(a => a.addEventListener("click", ev => ev.preventDefault())); // links don't navigate inside the preview
  window.scrollTo(0, y);
});
parent.postMessage({ ready: true }, location.origin);
