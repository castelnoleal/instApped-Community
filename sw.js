/* instApped Community: offline shell (network first, cached copy when offline) and push notifications. */
const CACHE = "ic-shell-v6";
const SHELL = ["./", "./index.html", "./community-client.js", "./manifest.webmanifest", "./instapped-icon-96.png", "./instapped-icon-256.png", "./instapped-bg.webp"];
const SCOPE = () => self.registration.scope;
const API = () => (new URL(SCOPE()).hostname === "instapped.com" ? SCOPE().replace(/\/$/, "") : "https://instapped-community-api.nolealtohka.workers.dev") + "/api/";

self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  const base = new URL(SCOPE()).pathname;
  if (req.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith(base)) return;
  if (url.pathname.startsWith(base + "api/")) return; /* live data is never cached */
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then(hit => hit || caches.match("./index.html"))));
});

/* A push carries no data. The newest announcement is fetched here, shown as a notification,
   and every open Community screen is told to show it right away. */
self.addEventListener("push", e => {
  e.waitUntil((async () => {
    let a = null;
    try { const r = await fetch(API() + "push/latest", { cache: "no-store" }); a = (await r.json()).announcement || null; } catch (err) {}
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    open.forEach(c => c.postMessage({ type: "news" }));
    await self.registration.showNotification(a && a.title ? a.title : "instApped Community", {
      body: a ? String(a.body || "New announcement").slice(0, 180) : "There's news in the community.",
      icon: "./instapped-icon-256.png",
      badge: "./instapped-icon-96.png",
      tag: "ic-news",
      renotify: true,
      data: { id: a && a.id }
    });
  })());
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const mine = open.find(c => c.url.startsWith(SCOPE()));
    if (mine) { await mine.focus(); mine.postMessage({ type: "news", open: "inbox" }); return; }
    await self.clients.openWindow(SCOPE() + "#/discover");
  })());
});
