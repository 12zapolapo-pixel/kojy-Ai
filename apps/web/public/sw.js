// Step 40: KojyAI's service worker. It makes the site installable and shows
// alerts as notifications. It caches only the app's icons: pages and data
// always come from the server, so nothing is ever stale.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Installable apps need a fetch handler; this one lets the browser do its usual thing.
self.addEventListener("fetch", () => {});

self.addEventListener("push", (e) => {
  let d = { title: "KojyAI", body: "", url: "/studio" };
  try { d = Object.assign(d, e.data ? e.data.json() : {}); } catch (_) { /* plain text */ }
  e.waitUntil(self.registration.showNotification(d.title, {
    body: d.body, icon: "/icon-192.png", badge: "/icon-192.png", data: { url: d.url }, tag: d.url,
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/studio", self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
    for (const w of wins) if (w.url.startsWith(self.location.origin) && "focus" in w) { w.navigate(url); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
