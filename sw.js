// Service worker: aplikacija se otvara i bez interneta, a "Podijeli → Računi" radi iz drugih aplikacija.
const VERZIJA = 'racuni-v5';
const DATOTEKE = ['./', './index.html', './app.js?v=5', './style.css?v=4', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERZIJA).then((c) => c.addAll(DATOTEKE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((kljucevi) => Promise.all(kljucevi.filter((k) => k !== VERZIJA && k !== 'dijeljeno').map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // Google skripta ide izravno na mrežu

  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) {
    e.respondWith(primiDijeljeno(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;

  // Prvo mreža, uvijek provjereno na poslužitelju (da nova verzija stigne odmah), a bez interneta spremljena kopija.
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache' })
      .then((odgovor) => {
        if (odgovor.ok) {
          const kopija = odgovor.clone();
          caches.open(VERZIJA).then((c) => c.put(e.request, kopija));
        }
        return odgovor;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))),
  );
});

async function primiDijeljeno(zahtjev) {
  const podaci = await zahtjev.formData();
  const datoteke = podaci.getAll('files').filter((d) => d && typeof d === 'object');
  const c = await caches.open('dijeljeno');
  for (const k of await c.keys()) await c.delete(k);
  if (!datoteke.length) {
    // Aplikacija je poslala samo tekst ili link, bez datoteke.
    const tekst = ['title', 'text', 'url'].map((k) => String(podaci.get(k) || '').trim()).filter(Boolean).join(' ');
    await c.put(new Request('./dijeljeno/tekst'), new Response(tekst, { headers: { 'Content-Type': 'text/x-dijeljeni-tekst' } }));
  }
  let i = 0;
  for (const d of datoteke) {
    await c.put(new Request('./dijeljeno/' + i++), new Response(d, {
      headers: { 'Content-Type': d.type || 'application/octet-stream', 'X-Ime': encodeURIComponent(d.name || 'dokument') },
    }));
  }
  return Response.redirect(new URL('./?dijeljeno=1', self.registration.scope).href, 303);
}
