// Küçük DOM yardımcıları ve "Sır" bileşenleri. Tüm kullanıcı metni textContent ile basılır.

const SVG = 'http://www.w3.org/2000/svg';

export function h(etiket, ozellik, ...cocuklar) {
  const el = document.createElement(etiket);
  if (ozellik) {
    for (const [k, v] of Object.entries(ozellik)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k === 'ref') v(el);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  ekle(el, cocuklar);
  return el;
}

function ekle(el, cocuklar) {
  for (const c of cocuklar.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function temizle(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

const IKONLAR = {
  geri: [['path', { d: 'M19 12H5M11 6l-6 6 6 6' }]],
  ileri: [['path', { d: 'M5 12h14M13 6l6 6-6 6' }]],
  sag: [['path', { d: 'M9 6l6 6-6 6' }]],
  agac: [['path', { d: 'M4 5h5v5H4zM4 14h5v5H4zM9 7.5h3v9H9M12 12h3M15 9.5h5v5h-5z' }]],
  onay: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
  yukari: [['path', { d: 'M12 19V5M6 11l6-6 6 6' }]],
  kamera: [['path', { d: 'M4 8h3l2-3h6l2 3h3v11H4z' }], ['circle', { cx: 12, cy: 13, r: 3.5 }]],
  galeri: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ['path', { d: 'M3 16l5-5 4 4 3-3 6 6' }], ['circle', { cx: 8.5, cy: 9.5, r: 1.5 }]],
  dondur: [['path', { d: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4' }]],
  kopyala: [['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }], ['path', { d: 'M5 15V6a2 2 0 0 1 2-2h9' }]],
  paylas: [['path', { d: 'M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6' }]],
  indir: [['path', { d: 'M12 3v12M7 10l5 5 5-5M5 19h14' }]],
  cop: [['path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13' }]],
  kapat: [['path', { d: 'M6 6l12 12M18 6L6 18' }]],
  goz: [['path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z' }], ['circle', { cx: 12, cy: 12, r: 3 }]],
  gozKapali: [['path', { d: 'M3 3l18 18M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.4-1M9.9 9.9a3 3 0 0 0 4.2 4.2' }]],
  telefon: [['rect', { x: 7, y: 2, width: 10, height: 20, rx: 2 }], ['path', { d: 'M11 18h2' }]],
  kilit: [['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2 }], ['path', { d: 'M8 11V8a4 4 0 0 1 8 0v3' }]],
  geriAl: [['path', { d: 'M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3' }]],
  duraklat: [['rect', { x: 6, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }], ['rect', { x: 14, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor', stroke: 'none' }]],
  oynat: [['path', { d: 'M8 5.5v13a1 1 0 0 0 1.5.9l10.2-6.5a1 1 0 0 0 0-1.8L9.5 4.6A1 1 0 0 0 8 5.5z', fill: 'currentColor', stroke: 'none' }]],
};

export function ikon(ad, boyut = 20, kalinlik = 2) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', boyut);
  svg.setAttribute('height', boyut);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', kalinlik);
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [etiket, nit] of IKONLAR[ad] || []) {
    const p = document.createElementNS(SVG, etiket);
    for (const [k, v] of Object.entries(nit)) p.setAttribute(k, v);
    svg.append(p);
  }
  return svg;
}

/** Sekiz köşeli yıldız. tur: 'sayac' | 'vs' | 'madalya' | 'buyuk'. */
export function yildiz(tur = 'sayac', icerik = '') {
  const sayi = h('b', null, icerik);
  const el = h(
    'div',
    { class: `yildiz ${tur === 'sayac' ? '' : tur}`.trim() },
    h('span', { class: 'kat dis' }, h('i'), h('i')),
    h('span', { class: 'kat ic' }, h('i'), h('i')),
    sayi,
  );
  return {
    el,
    yaz(metin) {
      if (sayi.textContent !== String(metin)) sayi.textContent = metin;
    },
    acil(acik) {
      el.classList.toggle('acil', !!acik);
    },
  };
}

export function serit(adet = 9, renkli = false, kucuk = false) {
  const el = h('div', { class: `serit${renkli ? ' renkli' : ''}${kucuk ? ' kucuk' : ''}`, 'aria-hidden': 'true' });
  for (let i = 0; i < adet; i++) el.append(h('span'));
  return el;
}

/**
 * Eser çerçevesi. `getir` görsel veri adresini döndüren bir fonksiyon (ya da söz).
 * Yükleme başarısız olursa çerçeve ekranda kaldığı sürece artan aralıklarla yeniden dener.
 */
export function cerceve(getir, alt = '') {
  const img = h('img', { alt, decoding: 'async' });
  const el = h('span', { class: 'cerceve yukleniyor' }, img);
  const fn = typeof getir === 'function' ? getir : () => Promise.resolve(getir);
  let hazir = false;
  let deneme = 0;
  let coz;
  const bekle = new Promise((r) => {
    coz = r;
  });
  async function dene() {
    deneme++;
    try {
      const src = await fn();
      if (!src) throw new Error('yok');
      img.src = src;
      if (img.decode) await img.decode().catch(() => {});
      hazir = true;
      el.classList.remove('yukleniyor', 'tekrar', 'hatali');
      coz(true);
    } catch {
      const devam = deneme < 15 && (deneme < 3 || el.isConnected);
      if (devam) {
        if (deneme >= 2) el.classList.add('tekrar');
        setTimeout(dene, Math.min(3000, 600 * deneme));
      } else {
        el.classList.remove('yukleniyor', 'tekrar');
        el.classList.add('hatali');
        coz(false);
      }
    }
  }
  dene();
  return { el, bekle, hazirMi: () => hazir };
}

/** src: veri adresi; '' = eser belli ama resim yükleniyor; null = henüz belli değil. */
export function kucukEser(src, sinif = '') {
  if (src === null || src === undefined) return h('span', { class: `kucuk-eser bos ${sinif}`.trim(), 'aria-label': 'Henüz belli değil' }, '?');
  if (!src) return h('span', { class: `kucuk-eser yukleniyor ${sinif}`.trim(), 'aria-label': 'Yükleniyor' });
  return h('span', { class: `kucuk-eser ${sinif}`.trim() }, h('img', { src, alt: '', decoding: 'async', loading: 'lazy' }));
}

let bildirimKutusu = null;
export function bildir(metin, sure = 3200) {
  if (!bildirimKutusu) {
    bildirimKutusu = h('div', { class: 'bildirimler', role: 'status', 'aria-live': 'polite' });
    document.body.append(bildirimKutusu);
  }
  const b = h('div', { class: 'bildirim' }, metin);
  bildirimKutusu.append(b);
  while (bildirimKutusu.children.length > 2) bildirimKutusu.firstElementChild.remove();
  setTimeout(() => b.remove(), sure);
  return b;
}

export function titret(ms = 25) {
  try {
    navigator.vibrate?.(ms);
  } catch {
    /* destek yok */
  }
}

export function yuzde(a, b) {
  const t = a + b;
  if (!t) return [50, 50];
  const pa = Math.round((a / t) * 100);
  return [pa, 100 - pa];
}

export function basHarf(ad) {
  const t = (ad || '').trim();
  return t ? t[0].toLocaleUpperCase('tr-TR') : '?';
}

/** Ekrandan okunan zaman: "2 dk önce" gibi. */
export function onceMetni(ms, simdi = Date.now()) {
  if (!ms) return '';
  const fark = Math.max(0, Math.round((simdi - ms) / 1000));
  if (fark < 60) return 'az önce';
  const dk = Math.round(fark / 60);
  if (dk < 60) return `${dk} dk önce`;
  return `${Math.round(dk / 60)} sa önce`;
}

/** "A’ya" / "B’ye" eki. */
export function harfeYonelme(harf) {
  return harf === 'a' ? 'A’ya' : 'B’ye';
}

/** "Yarı Final" → "Yarı Finale", "Son 16" → "Son 16’ya" gibi yönelme hali. */
export function turaYonelme(ad) {
  if (/Final$/.test(ad)) return `${ad}e`;
  const m = /(\d+)$/.exec(ad);
  if (m) {
    const ek = { 0: 'a', 1: 'e', 2: 'ye', 3: 'e', 4: 'e', 5: 'e', 6: 'ya', 7: 'ye', 8: 'e', 9: 'a' }[m[1].slice(-1)];
    return `${ad}’${ek}`;
  }
  return `${ad}’a`;
}

/** İlerleme çizelgesinde kısa tur adı. */
export function kisaTurAdi(ad) {
  return ad.replace(/ Final$/, '');
}

// firestore.rules → validName ile aynı kural: harf/rakamla başlayan, tek boşlukla ayrılmış sözcükler; . ' ’ - serbest.
const AD_KALIBI = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}.'’-]*( [\p{L}\p{N}][\p{L}\p{N}\p{M}.'’-]*)*$/u;
const DOLGU = /[\u115F\u1160\u3164\uFFA0]/u;

/** Katılımcı adı sunucunun kabul edeceği biçimde mi? (2–24 karakter) */
export function adGecerli(ad) {
  return typeof ad === 'string' && ad.length >= 2 && ad.length <= 24 && AD_KALIBI.test(ad) && !DOLGU.test(ad);
}

export function adTemizle(ad, enFazla = 24) {
  return String(ad || '')
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, enFazla);
}
