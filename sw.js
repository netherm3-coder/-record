const CACHE_NAME = "records-room-v21";

const BYPASS = [
  /firestore\.googleapis\.com/,
  /firebase\.googleapis\.com/,
  /identitytoolkit\.googleapis\.com/,
  /securetoken\.googleapis\.com/,
  /firebaseinstallations\.googleapis\.com/,
  /www\.gstatic\.com\/firebasejs/,
  /firebaseapp\.com\//,
  /bank\.gov\.ua/,
  /coingecko\.com/,
  /goldprice\.org/,
];

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
  // Налаштування → «Оновити додаток» показують версію — назву цього кешу
  if (event.data && event.data.type === "VERSION" && event.ports && event.ports[0]) event.ports[0].postMessage(CACHE_NAME);
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      clients.claim(),
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      ),
    ])
  );
});

self.addEventListener("fetch", (event) => {
  var req = event.request;
  if (req.method !== "GET" || !req.url.startsWith("http")) return;

  if (BYPASS.some((p) => p.test(req.url))) {
    event.respondWith(fetch(req).catch(() => new Response("offline", { status: 503 })));
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.status === 200) {
          var clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone));
        }
        return res;
      })
      // Офлайн і копії немає: сторінці — головна, решті (скрипти з CDN, картинки) — помилка мережі.
      // Раніше головна йшла на будь-який запит, і браузер намагався виконати HTML як скрипт.
      .catch(() => caches.match(req).then((c) => c || (req.mode === "navigate" ? caches.match("./index.html") : Response.error())))
  );
});
