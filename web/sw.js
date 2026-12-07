// Service worker til push-notifikationer. Den cacher intet og har ingen fetch-handler,
// så appen altid hentes frisk fra nettet.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let msg = {};
  try {
    msg = event.data ? event.data.json() : {};
  } catch {
    msg = { body: event.data ? event.data.text() : "" };
  }
  const title = String(msg.title || "Mymatti");
  event.waitUntil(self.registration.showNotification(title, {
    body: String(msg.body || ""),
    tag: msg.tag ? String(msg.tag) : undefined,
    icon: "icon-192.png",
    badge: "icon-192.png",
    lang: "da",
    data: { url: String(msg.url || "/") },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Er appen allerede åben, bruges det vindue – medmindre linket peger ud af appen (fx en tilbagekaldelse).
    if (target.origin === self.location.origin) {
      const own = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (own) {
        await own.focus();
        if (target.pathname !== "/" || target.search || target.hash) await own.navigate(target.href).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
