// Imported into the generated Workbox service worker: Web Push handlers.
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: "Leverage Radar", body: event.data && event.data.text() }; }
  const title = (d.early ? "⚠︎ Early Warning · " : "") + (d.title || "Leverage Radar");
  event.waitUntil(self.registration.showNotification(title, { body: d.body || "", tag: d.tag, icon: "/icon-192.png", badge: "/icon-192.png", dir: "auto", data: { url: "/" } }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window" }).then((cs) => {
    for (const c of cs) if ("focus" in c) return c.focus();
    return self.clients.openWindow((event.notification.data && event.notification.data.url) || "/");
  }));
});
