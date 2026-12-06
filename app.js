'use strict';

/* ================================================================
 *  Računi i dokumenti — aplikacija za mobitel
 * ================================================================ */

const KLJUC_POSTAVKI = 'racuni.postavke';
const MAX_STRANA_PX = 2000;      // dulja stranica slike u PDF-u
const JPEG_KVALITETA = 0.8;
const MAX_PDF_MB = 25;

const ZADANE_KATEGORIJE = [
  'Namirnice', 'Kućanstvo i higijena', 'Kuća i vrt', 'Kućanski aparati', 'Elektronika',
  'Gorivo i auto', 'Zdravlje i ljekarna', 'Odjeća i obuća', 'Djeca', 'Restorani i kafići',
  'Režije', 'Usluge i servisi', 'Slobodno vrijeme', 'Ugovori', 'Osiguranje',
  'Banka i financije', 'Porez i država', 'Škola i posao', 'Garancije i upute', 'Ostalo',
];

const stanje = {
  cfg: null,
  ekran: null,
  stranice: [],          // { izvor: canvas, rot, rez: {x,y,w,h} (0..1), filtar, slicica }
  uredjuje: -1,
  fileId: null,
  vrsta: 'racun',
  nazivRucno: false,
  kategorije: ZADANE_KATEGORIJE,
  garancijaMjeseci: 24,
  status: null,
};

/* ---------------- pomoćne ---------------- */

const $ = (s) => document.querySelector(s);

function el(oznaka, svojstva, ...djeca) {
  const e = document.createElement(oznaka);
  Object.entries(svojstva || {}).forEach(([k, v]) => {
    if (k === 'klasa') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  });
  djeca.flat().forEach((d) => { if (d !== null && d !== undefined) e.append(d); });
  return e;
}

let porukaTimer;
function poruka(tekst, vrsta) {
  const p = $('#poruka');
  p.textContent = tekst;
  p.className = 'poruka' + (vrsta === 'greska' ? ' greska' : '');
  p.hidden = false;
  clearTimeout(porukaTimer);
  porukaTimer = setTimeout(() => { p.hidden = true; }, vrsta === 'greska' ? 7000 : 3500);
}

function ucitajCfg() {
  try { return JSON.parse(localStorage.getItem(KLJUC_POSTAVKI)) || null; } catch (e) { return null; }
}
function spremiCfg(cfg) {
  stanje.cfg = cfg;
  try { localStorage.setItem(KLJUC_POSTAVKI, JSON.stringify(cfg)); } catch (e) { /* privatni prozor */ }
}

function danasISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function dodajMjesece(iso, mjeseci) {
  const [g, m, d] = iso.split('-').map(Number);
  const x = new Date(g, m - 1 + mjeseci, d);
  return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
}
const eur = (n) => new Intl.NumberFormat('hr-HR', { style: 'currency', currency: 'EUR' }).format(n);
const usd = (n, dec = 2) => '$' + Number(n || 0).toFixed(dec);

function parsirajIznos(s) {
  let t = String(s || '').replace(/\s|€/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  const n = Number(t);
  return isNaN(n) ? null : Math.round(n * 100) / 100;
}
function formatIznosUnos(n) {
  return n === null || n === undefined || n === '' ? '' : Number(n).toFixed(2).replace('.', ',');
}

function ocistiNaziv(s) {
  return String(s || '')
    .replace(/\.pdf$/i, '')
    .replace(/[\\/:*?"<>|#%]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 120);
}

/* ---------------- navigacija ---------------- */

const NASLOVI = {
  'ekran-postavljanje': 'Postavljanje',
  'ekran-pocetna': 'Računi i dokumenti',
  'ekran-stranice': 'Stranice',
  'ekran-uredi': 'Uredi stranicu',
  'ekran-rad': 'Računi i dokumenti',
  'ekran-provjera': 'Provjeri podatke',
  'ekran-gotovo': 'Spremljeno',
  'ekran-postavke': 'Postavke',
};

function prikazi(id) {
  stanje.ekran = id;
  document.querySelectorAll('main > section').forEach((s) => { s.hidden = s.id !== id; });
  $('#naslov').textContent = NASLOVI[id] || '';
  const naPocetnoj = id === 'ekran-pocetna';
  $('#natrag').hidden = naPocetnoj || id === 'ekran-rad' || id === 'ekran-postavljanje';
  $('#otvori-postavke').hidden = !naPocetnoj;
  if (!naPocetnoj && id !== 'ekran-postavljanje' && !(history.state && history.state.unutra)) {
    history.pushState({ unutra: true }, '');
  }
  window.scrollTo(0, 0);
}

function natrag() {
  switch (stanje.ekran) {
    case 'ekran-uredi': zatvoriUrednik(); break;
    case 'ekran-stranice':
      if (!stanje.stranice.length || confirm('Odbaciti slikane stranice?')) { stanje.stranice = []; osvjeziPocetnu(); }
      break;
    case 'ekran-provjera':
      poruka('Dokument čeka pod "Na čekanju".');
      osvjeziPocetnu();
      break;
    case 'ekran-rad': break;
    default: osvjeziPocetnu();
  }
}

window.addEventListener('popstate', () => {
  if (stanje.ekran && stanje.ekran !== 'ekran-pocetna' && stanje.ekran !== 'ekran-postavljanje') {
    natrag();
    if (stanje.ekran !== 'ekran-pocetna') history.pushState({ unutra: true }, '');
  }
});

function radim(tekst) {
  $('#rad-tekst').textContent = tekst;
  prikazi('ekran-rad');
}

/* ---------------- veza sa skriptom ---------------- */

async function api(akcija, podaci) {
  if (!navigator.onLine) throw new Error('Nema interneta.');
  let odgovor;
  try {
    // Tijelo kao običan tekst: tako preglednik ne radi CORS predzahtjev, što Google skripta ne podržava.
    odgovor = await fetch(stanje.cfg.url, {
      method: 'POST',
      body: JSON.stringify(Object.assign({ akcija: akcija, token: stanje.cfg.token }, podaci || {})),
    });
  } catch (e) {
    throw new Error('Nema veze sa skriptom. Provjeri internet.');
  }
  if (!odgovor.ok) throw new Error('Skripta je vratila grešku ' + odgovor.status + '.');
  let json;
  try { json = await odgovor.json(); } catch (e) { throw new Error('Skripta nije vratila ispravan odgovor. Je li objavljena za "Anyone"?'); }
  if (json.ok === false && json.greska) throw new Error(json.greska);
  if (json.postavke) {
    stanje.kategorije = json.postavke.kategorije || stanje.kategorije;
    stanje.garancijaMjeseci = json.postavke.garancijaMjeseci || stanje.garancijaMjeseci;
  }
  return json;
}

/* ---------------- postavljanje ---------------- */

function procitajLinkZaPostavljanje() {
  const m = /[#&]postavi=([^&]+)/.exec(location.hash);
  if (!m) return;
  try {
    const json = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
    const stari = ucitajCfg() || {};
    spremiCfg({ url: json.u, token: json.t, ime: stari.ime || '' });
    poruka('Mobitel je povezan sa skriptom.');
  } catch (e) {
    poruka('Link za postavljanje nije ispravan.', 'greska');
  }
  history.replaceState(null, '', location.pathname + location.search);
}

function otvoriPostavljanje() {
  const c = stanje.cfg || {};
  $('#post-url').value = c.url || '';
  $('#post-token').value = c.token || '';
  $('#post-ime').value = c.ime || '';
  $('#tko-cip').hidden = true;
  prikazi('ekran-postavljanje');
  if (c.url && c.token) $('#post-ime').focus();
}

$('#post-spremi').addEventListener('click', () => {
  const url = $('#post-url').value.trim();
  const token = $('#post-token').value.trim();
  const ime = $('#post-ime').value.trim();
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) return poruka('Adresa skripte mora počinjati s https://script.google.com/ i završavati s /exec.', 'greska');
  if (!token) return poruka('Upiši pristupni kod.', 'greska');
  if (!ime) return poruka('Upiši svoje ime.', 'greska');
  spremiCfg({ url, token, ime });
  pokreni();
});

/* ---------------- početna ---------------- */

async function osvjeziPocetnu() {
  prikazi('ekran-pocetna');
  try {
    const s = await api('status');
    stanje.status = s;
    if (stanje.ekran === 'ekran-pocetna') prikaziPocetnu(s);
  } catch (e) {
    $('#zadnji-popis').replaceChildren(el('li', { klasa: 'sporedno' }, e.message));
  }
}

function prikaziPocetnu(s) {
  prikaziKreditTraku(s.kredit);

  const cekanje = s.naCekanju || [];
  $('#cekanje-blok').hidden = cekanje.length === 0;
  $('#cekanje-popis').replaceChildren(...cekanje.map((c) => el('li', {},
    el('div', { klasa: 'tijelo' },
      el('div', { klasa: 'ime' }, c.naziv),
      el('div', { klasa: 'meta' }, (c.tko ? c.tko + ' · ' : '') + (c.razlog || 'Nije dovršeno'))),
    el('button', { onclick: () => obradiCekanje(c.fileId) }, 'Obradi'),
    el('button', { klasa: 'opasno', 'aria-label': 'Odbaci', onclick: () => odbaciCekanje(c.fileId) }, '✕'),
  )));

  const zadnji = s.zadnji || [];
  if (!zadnji.length) {
    $('#zadnji-popis').replaceChildren(el('li', { klasa: 'sporedno' }, 'Još ništa. Slikaj prvi račun.'));
    return;
  }
  $('#zadnji-popis').replaceChildren(...zadnji.map((z) => el('li', {},
    el('a', { href: z.url || '#', target: '_blank', rel: 'noopener' },
      el('div', { klasa: 'tijelo' },
        el('div', { klasa: 'ime' }, z.naziv),
        el('div', { klasa: 'meta' }, [z.tko, z.vrsta === 'dokument' ? 'dokument' : (z.iznos !== '' && z.iznos !== null ? eur(z.iznos) : '')].filter(Boolean).join(' · '))),
      z.garancija ? el('span', { klasa: 'znacka' }, 'garancija') : el('span', { klasa: 'kvacica-mala' }, '✓')),
    z.fileId ? el('button', { klasa: 'opasno', 'aria-label': 'Obriši ' + z.naziv, onclick: () => obrisiSpremljeno(z) }, '🗑') : null,
  )));
}

async function obrisiSpremljeno(z) {
  if (!confirm('Obrisati "' + z.naziv + '"?\n\nPDF ide u Otpad na Driveu (može se vratiti 30 dana), a red se briše iz tablice.')) return;
  try {
    await api('obrisi', { fileId: z.fileId });
    poruka('Obrisano.');
  } catch (e) {
    poruka(e.message, 'greska');
  }
  osvjeziPocetnu();
}

function prikaziKreditTraku(k) {
  const t = $('#kredit-traka');
  if (!k) { t.hidden = true; return; }
  if (k.upozorenje) {
    t.className = 'obavijest upozorenje';
    const dijelovi = [];
    if (k.danaDo !== null) dijelovi.push('≈ ' + k.danaDo + ' dana');
    if (k.racunaDo !== null) dijelovi.push('≈ ' + k.racunaDo + ' računa');
    t.textContent = 'Kredit pri kraju: preostalo ' + usd(k.preostalo) + (dijelovi.length ? ' (' + dijelovi.join(', ') + ')' : '') +
      '. Nadoplati na console.anthropic.com pa upiši uplatu u Postavkama.';
    t.hidden = false;
  } else if (k.nepoznato) {
    t.className = 'obavijest';
    t.textContent = 'Upiši koliko si uplatio kredita (Postavke → Dodaj uplatu) da bih mogao pratiti potrošnju.';
    t.hidden = false;
  } else {
    t.hidden = true;
  }
}

async function obradiCekanje(fileId) {
  radim('Čitam dokument…');
  try {
    const r = await api('analizirajPostojeci', { fileId, tko: stanje.cfg.ime });
    obradiOdgovorAnalize(r);
  } catch (e) {
    poruka(e.message, 'greska');
    osvjeziPocetnu();
  }
}

async function odbaciCekanje(fileId) {
  if (!confirm('Odbaciti ovaj dokument? PDF ide u Otpad na Driveu.')) return;
  try {
    await api('odbaci', { fileId });
    poruka('Odbačeno.');
  } catch (e) {
    poruka(e.message, 'greska');
  }
  osvjeziPocetnu();
}

$('#gumb-slikaj').addEventListener('click', () => $('#ulaz-kamera').click());
$('#gumb-ucitaj').addEventListener('click', () => $('#ulaz-datoteke').click());
$('#otvori-postavke').addEventListener('click', otvoriPostavke);
$('#natrag').addEventListener('click', () => history.back());

$('#ulaz-kamera').addEventListener('change', (e) => {
  const datoteke = Array.from(e.target.files || []);
  e.target.value = '';
  if (datoteke.length) dodajSlike(datoteke);
});
$('#ulaz-datoteke').addEventListener('change', (e) => {
  const datoteke = Array.from(e.target.files || []);
  e.target.value = '';
  if (datoteke.length) obradiOdabrane(datoteke);
});

// Neke aplikacije šalju datoteku bez pravog tipa (npr. application/octet-stream): prepoznaj je po prvim bajtovima.
async function prepoznajVrstu(d) {
  if (d.type === 'application/pdf' || /\.pdf$/i.test(d.name)) return 'pdf';
  if (d.type.startsWith('image/')) return 'slika';
  try {
    const b = new Uint8Array(await d.slice(0, 8).arrayBuffer());
    if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf'; // %PDF
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'slika'; // JPEG
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'slika'; // PNG
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return 'slika'; // WEBP
  } catch (e) { /* nepoznato */ }
  return '';
}

async function obradiOdabrane(datoteke) {
  const vrste = await Promise.all(datoteke.map(prepoznajVrstu));
  const pdfovi = datoteke.filter((d, i) => vrste[i] === 'pdf');
  const slike = datoteke.filter((d, i) => vrste[i] === 'slika');
  if (pdfovi.length) {
    if (pdfovi.length > 1 || slike.length) poruka('Obrađujem samo prvi PDF.');
    posaljiPdf(pdfovi[0], pdfovi[0].name);
  } else if (slike.length) {
    dodajSlike(slike);
  } else {
    poruka(datoteke.length ? 'Ova datoteka nije PDF ni slika.' : 'Odaberi PDF ili slike.', 'greska');
    if (!stanje.stranice.length) osvjeziPocetnu();
  }
}

/* ---------------- slike i stranice ---------------- */

async function ucitajSliku(datoteka) {
  const bmp = await createImageBitmap(datoteka, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_STRANA_PX / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  if (bmp.close) bmp.close();
  const s = { izvor: c, rot: 0, kutovi: PUNI_KUTOVI(), filtar: 'dokument', slicica: '' };
  s.kutovi = detektirajPapir(rotiranoPlatno(s)) || PUNI_KUTOVI();
  return s;
}

/* ---------------- prepoznavanje ruba papira ---------------- */

// Kutovi su [gore-lijevo, gore-desno, dolje-desno, dolje-lijevo], u udjelima širine i visine (0..1).
const PUNI_KUTOVI = () => [[0, 0], [1, 0], [1, 1], [0, 1]];

/**
 * Traži papir na fotografiji: papir je najveća svijetla ploha.
 * Vraća 4 kuta ili null ako papir nije jasno odvojen od pozadine.
 */
function detektirajPapir(platno) {
  const MAX = 360;
  const k = Math.min(1, MAX / Math.max(platno.width, platno.height));
  const w = Math.max(1, Math.round(platno.width * k)), h = Math.max(1, Math.round(platno.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(platno, 0, 0, w, h);
  const p = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;

  // sivo + lagano zamućenje (3x3) da tekst i šum ne razbiju papir
  const sivo0 = new Float32Array(n);
  for (let i = 0, j = 0; j < n; i += 4, j++) sivo0[j] = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000;
  const sivo = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let zbroj = 0, broj = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          zbroj += sivo0[yy * w + xx]; broj++;
        }
      }
      const g = Math.round(zbroj / broj);
      sivo[y * w + x] = g;
      hist[g]++;
    }
  }

  // Otsu: prag koji najbolje dijeli svijetlo (papir) od tamnog (pozadina)
  let ukupno = 0;
  for (let v = 0; v < 256; v++) ukupno += v * hist[v];
  let sumB = 0, wB = 0, najbolja = -1, prag = 128;
  for (let v = 0; v < 256; v++) {
    wB += hist[v];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += v * hist[v];
    const razlika = sumB / wB - (ukupno - sumB) / wF;
    const izmedju = wB * wF * razlika * razlika;
    if (izmedju > najbolja) { najbolja = izmedju; prag = v; }
  }

  // najveća povezana svijetla ploha
  const posjecen = new Uint8Array(n);
  const stog = new Int32Array(n);
  let najveca = 0, pocetak = -1;
  const poplavi = (s0, oznaka) => {
    let vrh = 0, vel = 0;
    stog[vrh++] = s0; posjecen[s0] = oznaka;
    while (vrh) {
      const t = stog[--vrh];
      vel++;
      const x = t % w;
      const susjedi = [x > 0 ? t - 1 : -1, x < w - 1 ? t + 1 : -1, t - w, t + w];
      for (const s of susjedi) {
        if (s >= 0 && s < n && posjecen[s] !== oznaka && posjecen[s] === (oznaka === 1 ? 0 : 1) && sivo[s] > prag) {
          posjecen[s] = oznaka; stog[vrh++] = s;
        }
      }
    }
    return vel;
  };
  for (let s = 0; s < n; s++) {
    if (posjecen[s] || sivo[s] <= prag) continue;
    const vel = poplavi(s, 1);
    if (vel > najveca) { najveca = vel; pocetak = s; }
  }
  const udio = najveca / n;
  if (pocetak < 0 || udio < 0.06 || udio > 0.97) return null;

  // označi samo najveću plohu (oznaka 2) i nađi njene krajnje točke
  poplavi(pocetak, 2);
  let tl = [0, 0, Infinity], br = [0, 0, -Infinity], tr = [0, 0, -Infinity], bl = [0, 0, Infinity];
  let rubnih = 0;
  for (let t = 0; t < n; t++) {
    if (posjecen[t] !== 2) continue;
    const x = t % w, y = (t / w) | 0;
    if (x + y < tl[2]) tl = [x, y, x + y];
    if (x + y > br[2]) br = [x, y, x + y];
    if (x - y > tr[2]) tr = [x, y, x - y];
    if (x - y < bl[2]) bl = [x, y, x - y];
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) rubnih++;
  }
  // ploha koja grli velik dio ruba slike je vjerojatno svijetli stol, a ne papir
  if (rubnih > 2 * (w + h) * 0.6) return null;

  let q = [tl, tr, br, bl].map(([x, y]) => [x, y]);
  const povrsina = Math.abs(q.reduce((s, [x, y], i) => {
    const [x2, y2] = q[(i + 1) % 4];
    return s + x * y2 - x2 * y;
  }, 0)) / 2;
  // ako četverokut slabo pokriva plohu (čudan oblik), uzmi pravokutnik oko plohe
  if (povrsina < najveca * 0.75 || povrsina > najveca * 1.6) {
    const xs = q.map((t) => t[0]), ys = q.map((t) => t[1]);
    let x1 = w, y1 = h, x2 = 0, y2 = 0;
    for (let t = 0; t < n; t++) {
      if (posjecen[t] !== 2) continue;
      const x = t % w, y = (t / w) | 0;
      if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
    }
    if (!xs.length || !ys.length) return null;
    q = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
  }
  if (povrsina > n * 0.95) return null;
  return q.map(([x, y]) => [Math.min(1, Math.max(0, (x + 0.5) / w)), Math.min(1, Math.max(0, (y + 0.5) / h))]);
}

/** Koeficijenti preslikavanja koje točke iz `iz` (4 točke) šalje u `u` (4 točke). */
function homografija(iz, u) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = iz[i], [X, Y] = u[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  }
  for (let k = 0; k < 8; k++) {
    let max = k;
    for (let i = k + 1; i < 8; i++) if (Math.abs(A[i][k]) > Math.abs(A[max][k])) max = i;
    [A[k], A[max]] = [A[max], A[k]]; [b[k], b[max]] = [b[max], b[k]];
    for (let i = k + 1; i < 8; i++) {
      const f = A[i][k] / A[k][k];
      for (let j = k; j < 8; j++) A[i][j] -= f * A[k][j];
      b[i] -= f * b[k];
    }
  }
  const hh = new Array(8);
  for (let i = 7; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < 8; j++) s -= A[i][j] * hh[j];
    hh[i] = s / A[i][i];
  }
  return hh;
}

function podaciRotiranog(s) {
  const r = rotiranoPlatno(s);
  if (!s._rc.podaci) s._rc.podaci = r.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, r.width, r.height);
  return s._rc.podaci;
}

async function dodajSlike(datoteke) {
  radim('Učitavam sliku…');
  for (const d of datoteke) {
    try {
      const s = await ucitajSliku(d);
      osvjeziSlicicu(s);
      stanje.stranice.push(s);
    } catch (e) {
      poruka('Ne mogu otvoriti sliku ' + d.name + '.', 'greska');
    }
  }
  if (!stanje.stranice.length) return osvjeziPocetnu();
  prikaziStranice();
}

function rotiranoPlatno(s) {
  if (s._rc && s._rc.rot === s.rot) return s._rc.platno;
  const iz = s.izvor;
  const okomito = s.rot === 90 || s.rot === 270;
  const c = document.createElement('canvas');
  c.width = okomito ? iz.height : iz.width;
  c.height = okomito ? iz.width : iz.height;
  const x = c.getContext('2d');
  x.translate(c.width / 2, c.height / 2);
  x.rotate(s.rot * Math.PI / 180);
  x.drawImage(iz, -iz.width / 2, -iz.height / 2);
  s._rc = { rot: s.rot, platno: c };
  return c;
}

/** Izreže papir unutar 4 kuta i ispravi perspektivu, tako da list izgleda kao skeniran ravno odozgo. */
function renderStranica(s, maxDim) {
  const r = rotiranoPlatno(s);
  const q = s.kutovi.map(([x, y]) => [x * r.width, y * r.height]);
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const sw = Math.max(1, d(q[0], q[1]), d(q[3], q[2]));
  const sh = Math.max(1, d(q[0], q[3]), d(q[1], q[2]));
  const k = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);

  const pravokutnik = Math.abs(q[0][1] - q[1][1]) < 1 && Math.abs(q[3][1] - q[2][1]) < 1 &&
    Math.abs(q[0][0] - q[3][0]) < 1 && Math.abs(q[1][0] - q[2][0]) < 1;
  if (pravokutnik) {
    ctx.drawImage(r, q[0][0], q[0][1], q[1][0] - q[0][0], q[3][1] - q[0][1], 0, 0, w, h);
  } else {
    const izvor = podaciRotiranog(s);
    const src = izvor.data, W = izvor.width, H = izvor.height;
    const m = homografija([[0, 0], [w, 0], [w, h], [0, h]], q);
    const izlaz = ctx.createImageData(w, h);
    const o = izlaz.data;
    for (let v = 0; v < h; v++) {
      for (let u = 0; u < w; u++) {
        const uu = u + 0.5, vv = v + 0.5;
        const z = m[6] * uu + m[7] * vv + 1;
        const x = (m[0] * uu + m[1] * vv + m[2]) / z - 0.5;
        const y = (m[3] * uu + m[4] * vv + m[5]) / z - 0.5;
        const i = (v * w + u) * 4;
        if (x < 0 || y < 0 || x >= W - 1 || y >= H - 1) { o[i] = o[i + 1] = o[i + 2] = o[i + 3] = 255; continue; }
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
        const a = (y0 * W + x0) * 4, b = a + 4, cc = a + W * 4, dd = cc + 4;
        for (let ch = 0; ch < 3; ch++) {
          const gore = src[a + ch] + (src[b + ch] - src[a + ch]) * fx;
          const dolje = src[cc + ch] + (src[dd + ch] - src[cc + ch]) * fx;
          o[i + ch] = gore + (dolje - gore) * fy;
        }
        o[i + 3] = 255;
      }
    }
    ctx.putImageData(izlaz, 0, 0);
  }
  if (s.filtar === 'dokument') filtarDokument(ctx, w, h);
  return c;
}

/** Sivi tonovi + rastezanje kontrasta: papir postane bijel, tekst taman. */
function filtarDokument(ctx, w, h) {
  const slika = ctx.getImageData(0, 0, w, h);
  const p = slika.data;
  const n = w * h;
  const sivo = new Uint8ClampedArray(n);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; j < n; i += 4, j++) {
    const g = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000;
    sivo[j] = g;
    hist[sivo[j]]++;
  }
  const percentil = (udio) => {
    const cilj = n * udio;
    let zbroj = 0;
    for (let v = 0; v < 256; v++) { zbroj += hist[v]; if (zbroj >= cilj) return v; }
    return 255;
  };
  const lo = percentil(0.01);
  const hi = Math.max(lo + 30, Math.min(255, percentil(0.9) - 5));
  const tablica = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
    tablica[v] = Math.round(Math.pow(t, 1.25) * 255);
  }
  for (let i = 0, j = 0; j < n; i += 4, j++) {
    const v = tablica[sivo[j]];
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  ctx.putImageData(slika, 0, 0);
}

function osvjeziSlicicu(s) {
  s.slicica = renderStranica(s, 360).toDataURL('image/jpeg', 0.7);
}

function prikaziStranice() {
  const n = stanje.stranice.length;
  $('#stranice-mreza').replaceChildren(...stanje.stranice.map((s, i) =>
    el('button', { 'aria-label': 'Stranica ' + (i + 1), onclick: () => otvoriUrednik(i) },
      el('img', { src: s.slicica, alt: '' }),
      el('span', { klasa: 'broj' }, String(i + 1)))));
  $('#str-gotovo').textContent = 'Gotovo, napravi PDF (' + n + (n === 1 ? ' stranica)' : n < 5 ? ' stranice)' : ' stranica)');
  prikazi('ekran-stranice');
}

$('#str-slikaj').addEventListener('click', () => $('#ulaz-kamera').click());
$('#str-galerija').addEventListener('click', () => $('#ulaz-datoteke').click());
$('#str-odustani').addEventListener('click', () => {
  if (confirm('Odbaciti slikane stranice?')) { stanje.stranice = []; osvjeziPocetnu(); }
});
$('#str-gotovo').addEventListener('click', zavrsiStranice);

async function zavrsiStranice() {
  if (!stanje.stranice.length) return;
  radim('Radim PDF…');
  await new Promise((r) => setTimeout(r, 30)); // da se ekran stigne iscrtati
  try {
    const jpegovi = [];
    for (const s of stanje.stranice) {
      const c = renderStranica(s, MAX_STRANA_PX);
      jpegovi.push({ bajtovi: await platnoUJpeg(c, JPEG_KVALITETA), w: c.width, h: c.height });
    }
    const pdf = napraviPdf(jpegovi);
    await posaljiPdf(pdf, '');
  } catch (e) {
    poruka('Nisam uspio napraviti PDF: ' + e.message, 'greska');
    prikaziStranice();
  }
}

/* ---------------- uređivanje stranice ---------------- */

let ur = null;

function otvoriUrednik(i) {
  stanje.uredjuje = i;
  const s = stanje.stranice[i];
  prikazi('ekran-uredi');
  $('#ur-filtar').textContent = 'Filtar: ' + (s.filtar === 'dokument' ? 'Dokument' : 'Original');

  const rot = rotiranoPlatno(s);
  const okvir = $('.platno-okvir');
  const maxW = okvir.clientWidth || 320;
  const maxH = Math.max(240, window.innerHeight * 0.55);
  const skala = Math.min(maxW / rot.width, maxH / rot.height);
  const w = Math.round(rot.width * skala), h = Math.round(rot.height * skala);
  const dpr = window.devicePixelRatio || 1;
  const platno = $('#uredi-platno');
  platno.width = Math.round(w * dpr);
  platno.height = Math.round(h * dpr);
  platno.style.width = w + 'px';
  platno.style.height = h + 'px';
  const ctx = platno.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ur = { s, rot, ctx, w, h, q: s.kutovi.map(([x, y]) => [x * w, y * h]), vuce: null };
  crtajUrednik();
}

function crtajUrednik() {
  const { ctx, rot, w, h, q } = ur;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(rot, 0, 0, w, h);
  ctx.save();
  const put = () => {
    ctx.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]);
    ctx.closePath();
  };
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  put();
  ctx.fill('evenodd');
  ctx.strokeStyle = '#5cc0a0';
  ctx.lineWidth = 3;
  ctx.beginPath();
  put();
  ctx.stroke();
  ctx.fillStyle = 'rgba(92,192,160,0.35)';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  q.forEach(([x, y]) => {
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

function pozicija(e) {
  const b = $('#uredi-platno').getBoundingClientRect();
  return { x: e.clientX - b.left, y: e.clientY - b.top };
}

function unutarCetverokuta(q, x, y) {
  let unutra = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const [xi, yi] = q[i], [xj, yj] = q[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) unutra = !unutra;
  }
  return unutra;
}

const platnoUrednika = $('#uredi-platno');
platnoUrednika.addEventListener('pointerdown', (e) => {
  if (!ur) return;
  const p = pozicija(e);
  let k = -1, najbliza = 40;
  ur.q.forEach(([x, y], i) => {
    const dist = Math.hypot(x - p.x, y - p.y);
    if (dist < najbliza) { najbliza = dist; k = i; }
  });
  if (k >= 0) ur.vuce = { vrsta: 'kut', k };
  else if (unutarCetverokuta(ur.q, p.x, p.y)) ur.vuce = { vrsta: 'pomak', zadnja: p };
  else return;
  platnoUrednika.setPointerCapture(e.pointerId);
  e.preventDefault();
});
platnoUrednika.addEventListener('pointermove', (e) => {
  if (!ur || !ur.vuce) return;
  const p = pozicija(e);
  if (ur.vuce.vrsta === 'pomak') {
    const xs = ur.q.map((t) => t[0]), ys = ur.q.map((t) => t[1]);
    const dx = Math.min(Math.max(p.x - ur.vuce.zadnja.x, -Math.min(...xs)), ur.w - Math.max(...xs));
    const dy = Math.min(Math.max(p.y - ur.vuce.zadnja.y, -Math.min(...ys)), ur.h - Math.max(...ys));
    ur.q = ur.q.map(([x, y]) => [x + dx, y + dy]);
    ur.vuce.zadnja = p;
  } else {
    ur.q[ur.vuce.k] = [Math.min(Math.max(p.x, 0), ur.w), Math.min(Math.max(p.y, 0), ur.h)];
  }
  crtajUrednik();
});
const pusti = () => { if (ur) ur.vuce = null; };
platnoUrednika.addEventListener('pointerup', pusti);
platnoUrednika.addEventListener('pointercancel', pusti);

/** Poreda kutove (gore-lijevo, gore-desno, dolje-desno, dolje-lijevo) ako su se pri povlačenju ispremiješali. */
function poredajKutove(q) {
  const cx = q.reduce((s, t) => s + t[0], 0) / 4, cy = q.reduce((s, t) => s + t[1], 0) / 4;
  const po = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let prvi = 0;
  po.forEach((t, i) => { if (t[0] + t[1] < po[prvi][0] + po[prvi][1]) prvi = i; });
  return [0, 1, 2, 3].map((i) => po[(prvi + i) % 4]);
}

function spremiKutove() {
  if (!ur) return;
  ur.s.kutovi = poredajKutove(ur.q).map(([x, y]) => [x / ur.w, y / ur.h]);
}

function zatvoriUrednik() {
  spremiKutove();
  if (ur) osvjeziSlicicu(ur.s);
  ur = null;
  prikaziStranice();
}

$('#ur-gotovo').addEventListener('click', zatvoriUrednik);
$('#ur-okreni').addEventListener('click', () => {
  const s = ur.s;
  s.rot = (s.rot + 90) % 360;
  s.kutovi = detektirajPapir(rotiranoPlatno(s)) || PUNI_KUTOVI();
  otvoriUrednik(stanje.uredjuje);
});
$('#ur-filtar').addEventListener('click', () => {
  ur.s.filtar = ur.s.filtar === 'dokument' ? 'original' : 'dokument';
  $('#ur-filtar').textContent = 'Filtar: ' + (ur.s.filtar === 'dokument' ? 'Dokument' : 'Original');
});
$('#ur-cijela').addEventListener('click', () => {
  ur.q = PUNI_KUTOVI().map(([x, y]) => [x * ur.w, y * ur.h]);
  crtajUrednik();
});
$('#ur-auto').addEventListener('click', () => {
  const k = detektirajPapir(ur.rot);
  if (!k) return poruka('Nisam pronašao rub papira. Povuci kutove ručno.', 'greska');
  ur.q = k.map(([x, y]) => [x * ur.w, y * ur.h]);
  crtajUrednik();
});
function pomakni(smjer) {
  const i = stanje.uredjuje, j = i + smjer;
  if (j < 0 || j >= stanje.stranice.length) return;
  spremiKutove();
  [stanje.stranice[i], stanje.stranice[j]] = [stanje.stranice[j], stanje.stranice[i]];
  stanje.uredjuje = j;
  poruka('Sada je ' + (j + 1) + '. stranica.');
}
$('#ur-lijevo').addEventListener('click', () => pomakni(-1));
$('#ur-desno').addEventListener('click', () => pomakni(1));
$('#ur-obrisi').addEventListener('click', () => {
  if (!confirm('Obrisati ovu stranicu?')) return;
  stanje.stranice.splice(stanje.uredjuje, 1);
  ur = null;
  if (stanje.stranice.length) prikaziStranice(); else osvjeziPocetnu();
});

/* ---------------- PDF ---------------- */

function platnoUJpeg(platno, kvaliteta) {
  return new Promise((res, rej) => {
    platno.toBlob(async (b) => {
      if (!b) return rej(new Error('JPEG nije uspio'));
      res(new Uint8Array(await b.arrayBuffer()));
    }, 'image/jpeg', kvaliteta);
  });
}

/** Složi PDF u kojem je svaka stranica jedna JPEG slika (širina A4, visina po omjeru slike). */
function napraviPdf(stranice) {
  const enc = new TextEncoder();
  const dijelovi = [];
  const offseti = [];
  let duljina = 0;
  const dodaj = (d) => {
    const b = typeof d === 'string' ? enc.encode(d) : d;
    dijelovi.push(b);
    duljina += b.length;
  };
  const objekt = (broj, tijelo) => {
    offseti[broj] = duljina;
    dodaj(broj + ' 0 obj\n');
    tijelo();
    dodaj('\nendobj\n');
  };

  dodaj('%PDF-1.4\n');
  dodaj(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const n = stranice.length;
  const kids = stranice.map((_, i) => (3 + i * 3) + ' 0 R').join(' ');
  objekt(1, () => dodaj('<< /Type /Catalog /Pages 2 0 R >>'));
  objekt(2, () => dodaj('<< /Type /Pages /Kids [' + kids + '] /Count ' + n + ' >>'));

  stranice.forEach((s, i) => {
    const str = 3 + i * 3, slika = str + 1, sadrzaj = str + 2;
    const W = 595.28;
    const H = Math.round(W * s.h / s.w * 100) / 100;
    objekt(str, () => dodaj('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + W + ' ' + H + '] ' +
      '/Resources << /XObject << /Im' + i + ' ' + slika + ' 0 R >> >> /Contents ' + sadrzaj + ' 0 R >>'));
    objekt(slika, () => {
      dodaj('<< /Type /XObject /Subtype /Image /Width ' + s.w + ' /Height ' + s.h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + s.bajtovi.length + ' >>\nstream\n');
      dodaj(s.bajtovi);
      dodaj('\nendstream');
    });
    const tok = 'q ' + W + ' 0 0 ' + H + ' 0 0 cm /Im' + i + ' Do Q';
    objekt(sadrzaj, () => dodaj('<< /Length ' + tok.length + ' >>\nstream\n' + tok + '\nendstream'));
  });

  const ukupnoObjekata = 2 + n * 3;
  const xref = duljina;
  dodaj('xref\n0 ' + (ukupnoObjekata + 1) + '\n0000000000 65535 f \n');
  for (let k = 1; k <= ukupnoObjekata; k++) dodaj(String(offseti[k]).padStart(10, '0') + ' 00000 n \n');
  dodaj('trailer\n<< /Size ' + (ukupnoObjekata + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');

  return new Blob(dijelovi, { type: 'application/pdf' });
}

function blobUBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

/* ---------------- slanje i čitanje ---------------- */

async function posaljiPdf(blob, izvorniNaziv) {
  if (blob.size > MAX_PDF_MB * 1024 * 1024) {
    poruka('PDF je veći od ' + MAX_PDF_MB + ' MB.', 'greska');
    return stanje.stranice.length ? prikaziStranice() : osvjeziPocetnu();
  }
  radim('Šaljem i čitam dokument…');
  try {
    const pdfBase64 = await blobUBase64(blob);
    const r = await api('analiziraj', { pdfBase64, tko: stanje.cfg.ime, izvorniNaziv: izvorniNaziv || '' });
    stanje.stranice = [];
    obradiOdgovorAnalize(r);
  } catch (e) {
    poruka('Slanje nije uspjelo: ' + e.message, 'greska');
    if (stanje.stranice.length) prikaziStranice(); else osvjeziPocetnu();
  }
}

function obradiOdgovorAnalize(r) {
  if (r.naCekanju) {
    poruka(r.poruka || 'Dokument čeka.', 'greska');
    osvjeziPocetnu();
    return;
  }
  stanje.fileId = r.fileId;
  popuniProvjeru(r.prijedlog, r.upozorenje, r.kredit, r.duplikati);
  prikazi('ekran-provjera');
}

/* ---------------- provjera ---------------- */

function postaviVrstu(vrsta) {
  stanje.vrsta = vrsta;
  document.querySelectorAll('.segment button').forEach((b) => b.classList.toggle('odabran', b.dataset.vrsta === vrsta));
  document.querySelectorAll('#ekran-provjera .samo-racun').forEach((e) => { e.hidden = vrsta !== 'racun'; });
  $('#prov-naslov-oznaka').textContent = vrsta === 'racun' ? 'Dio naziva (Razno ili glavna stavka)' : 'Naslov dokumenta';
  azurirajNaziv();
}

function popuniProvjeru(p, upozorenje, kredit, duplikati) {
  const upoz = [];
  if (duplikati && duplikati.length) {
    upoz.push('Možda je već spremljeno: ' + duplikati.map((d) => d.naziv + (d.tko ? ' (' + d.tko + ')' : '')).join(', ') +
      '. Ako je isti račun, klikni Odbaci.');
  }
  if (upozorenje) upoz.push(upozorenje);
  if (p && p.datumProcitan === false) upoz.push('Datum nije pronađen pa sam stavio današnji.');
  if (kredit && kredit.upozorenje) upoz.push('Kredit je pri kraju (' + usd(kredit.preostalo) + ').');
  $('#prov-upozorenje').textContent = upoz.join(' ');
  $('#prov-upozorenje').hidden = upoz.length === 0;

  const sel = $('#prov-kategorija');
  sel.replaceChildren(...stanje.kategorije.map((k) => el('option', { value: k }, k)));
  sel.value = stanje.kategorije.includes(p.kategorija) ? p.kategorija : 'Ostalo';

  $('#prov-datum').value = p.datum || danasISO();
  $('#prov-iznos').value = formatIznosUnos(p.ukupno);
  $('#prov-trgovac').value = p.trgovac || '';
  $('#prov-naslov').value = p.naslov || '';
  $('#prov-opis').value = p.opis || '';
  $('#prov-garancija').checked = !!p.garancija;
  $('#prov-garancija-do').value = p.garancijaDo || '';
  $('#prov-garancija-do-okvir').hidden = !p.garancija;

  const stavke = p.stavke || [];
  $('#prov-stavke-okvir').hidden = stavke.length === 0 || p.vrsta !== 'racun';
  $('#prov-stavke').replaceChildren(...stavke.map((s) =>
    el('li', {}, el('span', {}, s.naziv), el('span', {}, s.cijena === null || s.cijena === undefined ? '' : eur(s.cijena)))));

  stanje.nazivRucno = false;
  postaviVrstu(p.vrsta === 'dokument' ? 'dokument' : 'racun');
}

function sloziNaziv() {
  const datum = ($('#prov-datum').value || danasISO()).replace(/-/g, '');
  const dijelovi = [datum];
  if (stanje.vrsta === 'racun') {
    const trgovac = $('#prov-trgovac').value.replace(/\s+/g, '');
    if (trgovac) dijelovi.push(trgovac);
    dijelovi.push($('#prov-naslov').value.trim() || 'Razno');
  } else {
    dijelovi.push($('#prov-naslov').value.trim() || 'Dokument');
  }
  return ocistiNaziv(dijelovi.join('_'));
}

function azurirajNaziv() {
  if (!stanje.nazivRucno) $('#prov-naziv').value = sloziNaziv();
}

document.querySelectorAll('.segment button').forEach((b) => b.addEventListener('click', () => postaviVrstu(b.dataset.vrsta)));
['#prov-datum', '#prov-trgovac', '#prov-naslov'].forEach((s) => $(s).addEventListener('input', azurirajNaziv));
$('#prov-naziv').addEventListener('input', () => { stanje.nazivRucno = true; });
$('#prov-garancija').addEventListener('change', (e) => {
  $('#prov-garancija-do-okvir').hidden = !e.target.checked;
  if (e.target.checked && !$('#prov-garancija-do').value) {
    $('#prov-garancija-do').value = dodajMjesece($('#prov-datum').value || danasISO(), stanje.garancijaMjeseci);
  }
});

$('#prov-spremi').addEventListener('click', async () => {
  const naziv = ocistiNaziv($('#prov-naziv').value);
  if (!naziv) return poruka('Upiši naziv datoteke.', 'greska');
  if (!$('#prov-datum').value) return poruka('Upiši datum.', 'greska');
  const iznosTekst = $('#prov-iznos').value.trim();
  const ukupno = parsirajIznos(iznosTekst);
  if (stanje.vrsta === 'racun' && iznosTekst && ukupno === null) return poruka('Iznos nije ispravan broj.', 'greska');

  const podaci = {
    vrsta: stanje.vrsta,
    naziv,
    datum: $('#prov-datum').value,
    trgovac: stanje.vrsta === 'racun' ? $('#prov-trgovac').value.trim() : '',
    naslov: $('#prov-naslov').value.trim(),
    ukupno: stanje.vrsta === 'racun' ? ukupno : null,
    kategorija: $('#prov-kategorija').value,
    opis: $('#prov-opis').value.trim(),
    garancija: stanje.vrsta === 'racun' && $('#prov-garancija').checked,
    garancijaDo: $('#prov-garancija').checked ? $('#prov-garancija-do').value : '',
  };

  radim('Spremam na Drive…');
  try {
    const r = await api('spremi', { fileId: stanje.fileId, tko: stanje.cfg.ime, podaci });
    stanje.fileId = null;
    $('#gotovo-putanja').textContent = r.putanja;
    $('#gotovo-naziv').textContent = r.naziv;
    $('#gotovo-otvori').href = r.url;
    prikazi('ekran-gotovo');
  } catch (e) {
    poruka('Spremanje nije uspjelo: ' + e.message, 'greska');
    prikazi('ekran-provjera');
  }
});

$('#prov-kasnije').addEventListener('click', () => {
  poruka('Dokument čeka pod "Na čekanju".');
  osvjeziPocetnu();
});
$('#prov-odbaci').addEventListener('click', async () => {
  if (!confirm('Odbaciti ovaj dokument? PDF ide u Otpad na Driveu.')) return;
  try { await api('odbaci', { fileId: stanje.fileId }); } catch (e) { poruka(e.message, 'greska'); }
  stanje.fileId = null;
  osvjeziPocetnu();
});

$('#gotovo-slikaj').addEventListener('click', () => { osvjeziPocetnu(); $('#ulaz-kamera').click(); });
$('#gotovo-pocetna').addEventListener('click', osvjeziPocetnu);

/* ---------------- postavke ---------------- */

async function otvoriPostavke() {
  $('#postavke-ime').value = stanje.cfg.ime || '';
  prikaziKreditBrojke(stanje.status && stanje.status.kredit);
  prikazi('ekran-postavke');
  try {
    const s = await api('status');
    stanje.status = s;
    prikaziKreditBrojke(s.kredit);
  } catch (e) {
    poruka(e.message, 'greska');
  }
}

function prikaziKreditBrojke(k) {
  const dl = $('#kredit-brojke');
  if (!k) { dl.replaceChildren(el('dt', {}, 'Učitavam…')); return; }
  const red = (a, b) => [el('dt', {}, a), el('dd', {}, b)];
  const procjena = [];
  if (k.danaDo !== null) procjena.push('≈ ' + k.danaDo + ' dana');
  if (k.racunaDo !== null) procjena.push('≈ ' + k.racunaDo + ' računa');
  dl.replaceChildren(
    ...red('Uplaćeno', usd(k.uplaceno)),
    ...red('Potrošeno', usd(k.potroseno, 4)),
    ...red('Preostalo', usd(k.preostalo)),
    ...red('Ovaj mjesec', usd(k.ovajMjesec, 4)),
    ...red('Prosjek po dokumentu', k.poDokumentu ? usd(k.poDokumentu, 4) : '–'),
    ...red('Dovoljno za', k.nepoznato ? 'upiši uplatu' : (procjena.join(', ') || '–')),
  );
}

$('#uplata-dodaj').addEventListener('click', async () => {
  const iznos = parsirajIznos($('#uplata-iznos').value);
  if (!(iznos > 0)) return poruka('Upiši iznos uplate, npr. 5.', 'greska');
  try {
    const r = await api('dodajUplatu', { iznos, tko: stanje.cfg.ime });
    $('#uplata-iznos').value = '';
    prikaziKreditBrojke(r.kredit);
    if (stanje.status) stanje.status.kredit = r.kredit;
    poruka('Uplata dodana.');
  } catch (e) {
    poruka(e.message, 'greska');
  }
});

$('#postavke-ime-spremi').addEventListener('click', () => {
  const ime = $('#postavke-ime').value.trim();
  if (!ime) return poruka('Upiši ime.', 'greska');
  spremiCfg(Object.assign({}, stanje.cfg, { ime }));
  $('#tko-cip').textContent = ime;
  poruka('Spremljeno.');
});

$('#postavke-odspoji').addEventListener('click', () => {
  if (!confirm('Odspojiti ovaj mobitel? Trebat ćeš ponovno otvoriti link za postavljanje.')) return;
  try { localStorage.removeItem(KLJUC_POSTAVKI); } catch (e) { /* ništa */ }
  stanje.cfg = null;
  otvoriPostavljanje();
});

/* ---------------- dijeljenje iz drugih aplikacija ---------------- */

async function preuzmiDijeljeno() {
  history.replaceState(null, '', location.pathname);
  if (!('caches' in window)) return osvjeziPocetnu();
  const c = await caches.open('dijeljeno');
  const kljucevi = await c.keys();
  const datoteke = [];
  let tekst = null;
  for (const k of kljucevi) {
    const r = await c.match(k);
    if (r.headers.get('Content-Type') === 'text/x-dijeljeni-tekst') {
      tekst = await r.text();
      await c.delete(k);
      continue;
    }
    const blob = await r.blob();
    const ime = decodeURIComponent(r.headers.get('X-Ime') || 'dokument');
    datoteke.push(new File([blob], ime, { type: blob.type }));
    await c.delete(k);
  }
  if (datoteke.length) return obradiOdabrane(datoteke);
  osvjeziPocetnu();
  if (tekst !== null) {
    alert('Druga aplikacija je poslala samo tekst ili link, a ne PDF ili sliku:\n\n' + (tekst || '(prazno)').slice(0, 300) +
      '\n\nU toj aplikaciji potraži opciju „Spremi/Preuzmi PDF“ ili napravi snimku zaslona pa je podijeli ili učitaj ovdje.');
  }
}

/* ---------------- pokretanje ---------------- */

function pokreni() {
  $('#tko-cip').textContent = stanje.cfg.ime;
  $('#tko-cip').hidden = false;
  if (/[?&]dijeljeno=1/.test(location.search)) preuzmiDijeljeno();
  else osvjeziPocetnu();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update())
    .catch(() => { /* aplikacija radi i bez njega */ });
}

procitajLinkZaPostavljanje();
stanje.cfg = ucitajCfg();
if (!stanje.cfg || !stanje.cfg.url || !stanje.cfg.token || !stanje.cfg.ime) otvoriPostavljanje();
else pokreni();
