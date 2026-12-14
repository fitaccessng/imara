const CACHE_NAME = "imara-shell-v1";
const OFFLINE_SHELL = "/__imara_offline_shell__";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const response = await fetch("/", { cache: "reload" });
    if (!response.ok) throw new Error("Unable to cache the IMARA app shell.");
    await cache.put(OFFLINE_SHELL, response);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("imara-shell-") && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("push", (event) => {
  const payload = event.data ? event.data.json() : {};
  const rawUrl = typeof payload.url === "string" ? payload.url : "/notifications";
  const targetUrl = new URL(rawUrl, self.location.origin);
  const url = targetUrl.origin === self.location.origin
    ? `${targetUrl.pathname}${targetUrl.search}${targetUrl.hash}`
    : "/notifications";

  event.waitUntil(self.registration.showNotification(
    typeof payload.title === "string" ? payload.title : "IMARA",
    {
      body: typeof payload.body === "string" ? payload.body : "You have a new notification.",
      icon: typeof payload.icon === "string" ? payload.icon : "/images/imara-symbol.png",
      badge: typeof payload.badge === "string" ? payload.badge : "/images/imara-symbol.png",
      data: { url },
    },
  ));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url;
  const targetUrl = new URL(typeof rawUrl === "string" ? rawUrl : "/notifications", self.location.origin);
  const url = targetUrl.origin === self.location.origin
    ? targetUrl.href
    : new URL("/notifications", self.location.origin).href;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        await client.navigate(url);
        return client.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return await fetch(request);
      } catch {
        const cache = await caches.open(CACHE_NAME);
        const shell = await cache.match(OFFLINE_SHELL);
        if (shell) return shell;
        throw new Error("The IMARA app shell is not cached yet.");
      }
    })());
    return;
  }

  if (url.pathname.startsWith("/assets/") || url.pathname === "/favicon.ico") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })());
  }
});
