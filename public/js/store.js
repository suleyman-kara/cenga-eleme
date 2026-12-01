// Görsel önbelleği ve bu cihazdaki oy kaydı.

import { db, doc, getDoc, getDocs, collection } from './firebase.js';
import { gecerliGorsel } from './images.js';

const tamBoy = new Map();

/** Eserin tam boy görseli (aynı anda tek istek). */
export function eserGorseli(id) {
  if (!id) return Promise.resolve(null);
  if (!tamBoy.has(id)) {
    const soz = getDoc(doc(db, 'paintings', id))
      .then((s) => (s.exists() ? gecerliGorsel(s.get('image')) : null))
      .catch((e) => {
        tamBoy.delete(id);
        throw e;
      });
    tamBoy.set(id, soz);
  }
  return tamBoy.get(id);
}

/** Arka planda indir; hata yutulur. */
export function onYukle(...idler) {
  for (const id of idler) if (id) eserGorseli(id).catch(() => {});
}

let kucukler = new Map();
let kucukSozu = null;

/** Tüm küçük resimler: id → veri adresi. Eksik varsa yeniden çeker. */
export async function kucukResimler(gerekenler = []) {
  const eksik = gerekenler.some((id) => id && !kucukler.has(id));
  if (!kucukSozu || eksik) {
    kucukSozu = getDocs(collection(db, 'thumbs'))
      .then((q) => {
        const yeni = new Map();
        q.forEach((d) => {
          const v = gecerliGorsel(d.get('thumb'));
          if (v) yeni.set(d.id, v);
        });
        kucukler = yeni;
        return kucukler;
      })
      .catch((e) => {
        kucukSozu = null;
        throw e;
      });
  }
  return kucukSozu;
}

export function kucukEkle(id, veri) {
  kucukler.set(id, veri);
}

export function kucukSil(id) {
  kucukler.delete(id);
  tamBoy.delete(id);
}

// ───── Oy kaydı (yalnızca bu cihazda, ekranı yenileyince de hatırlansın diye) ─────

const ANAHTAR = 'cenga-oylar';
let oylar = {};
try {
  oylar = JSON.parse(localStorage.getItem(ANAHTAR) || '{}') || {};
} catch {
  oylar = {};
}

export function oyum(matchKey) {
  return oylar[matchKey] || null;
}

export function oyYaz(matchKey, secim) {
  if (secim) oylar[matchKey] = secim;
  else delete oylar[matchKey];
  const anahtarlar = Object.keys(oylar);
  if (anahtarlar.length > 200) for (const k of anahtarlar.slice(0, anahtarlar.length - 200)) delete oylar[k];
  try {
    localStorage.setItem(ANAHTAR, JSON.stringify(oylar));
  } catch {
    /* gizli sekme vb. */
  }
}

export function yerelOku(anahtar, varsayilan = null) {
  try {
    const v = localStorage.getItem(anahtar);
    return v === null ? varsayilan : v;
  } catch {
    return varsayilan;
  }
}

export function yerelYaz(anahtar, deger) {
  try {
    localStorage.setItem(anahtar, deger);
  } catch {
    /* yok say */
  }
}
