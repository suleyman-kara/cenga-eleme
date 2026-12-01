// Görsel önbelleği ve bu cihazdaki oy kaydı.

import { db, doc, getDoc, getDocs, collection } from './firebase.js';
import { gecerliGorsel } from './images.js';

// ───── Tam boy görseller: sıralı indirme (aynı anda en fazla 3), başarısızlar önbelleğe girmez ─────

const tamBoy = new Map(); // id → Promise<string>
const kuyruk = [];
let calisan = 0;
const ES_ZAMANLI = 3;

function siradakiniCalistir() {
  while (calisan < ES_ZAMANLI && kuyruk.length) {
    const is = kuyruk.shift();
    calisan++;
    is().finally(() => {
      calisan--;
      siradakiniCalistir();
    });
  }
}

function kuyrugaEkle(fn, oncelikli) {
  return new Promise((coz, reddet) => {
    const is = () => fn().then(coz, reddet);
    if (oncelikli) kuyruk.unshift(is);
    else kuyruk.push(is);
    siradakiniCalistir();
  });
}

/** Eserin tam boy görseli. Ekrandaki eserler için `oncelikli` ile sıranın önüne geçer. */
export function eserGorseli(id, oncelikli = true) {
  if (!id) return Promise.resolve(null);
  if (!tamBoy.has(id)) {
    const soz = kuyrugaEkle(
      () =>
        getDoc(doc(db, 'paintings', id)).then((s) => {
          const v = s.exists() ? gecerliGorsel(s.get('image')) : null;
          if (!v) throw new Error('gorsel-yok');
          return v;
        }),
      oncelikli,
    ).catch((e) => {
      tamBoy.delete(id);
      throw e;
    });
    tamBoy.set(id, soz);
  }
  return tamBoy.get(id);
}

/** Arka planda indir; hata yutulur. */
export function onYukle(...idler) {
  for (const id of idler) if (id && !tamBoy.has(id)) eserGorseli(id, false).catch(() => {});
}

// ───── Küçük resimler (turnuva ağacı, yönetici listeleri) ─────

const kucukler = new Map(); // id → veri adresi
const kucukBekleyen = new Map(); // id → Promise

function kucukGetir(id) {
  if (kucukler.has(id)) return Promise.resolve(kucukler.get(id));
  if (!kucukBekleyen.has(id)) {
    const soz = getDoc(doc(db, 'thumbs', id))
      .then((s) => {
        const v = s.exists() ? gecerliGorsel(s.get('thumb')) : null;
        if (v) kucukler.set(id, v);
        return v;
      })
      .finally(() => kucukBekleyen.delete(id));
    kucukBekleyen.set(id, soz);
  }
  return kucukBekleyen.get(id);
}

/** Verilen kimliklerin küçük resimleri (id → veri adresi). Eksikleri tek tek okur. */
export async function kucukResimler(idler = []) {
  const benzersiz = [...new Set(idler.filter(Boolean))];
  await Promise.allSettled(benzersiz.map(kucukGetir));
  return kucukler;
}

let tumuOkundu = null;

/**
 * Yönetici: küçük resimleri ilk seferde tek sorguyla okur (listeleme yalnızca yöneticiye açık);
 * sonraki çağrılarda yalnızca verilen kimliklerden eksik olanları tek tek okur.
 */
export async function tumKucukResimler(idler = []) {
  if (!tumuOkundu) {
    tumuOkundu = getDocs(collection(db, 'thumbs')).then((q) => {
      q.forEach((d) => {
        const v = gecerliGorsel(d.get('thumb'));
        if (v) kucukler.set(d.id, v);
      });
    });
    tumuOkundu.catch(() => {
      tumuOkundu = null;
    });
  }
  await tumuOkundu;
  return kucukResimler(idler.filter((id) => !kucukler.has(id)));
}

export function kucukEkle(id, veri) {
  kucukler.set(id, veri);
}

export function kucukSil(id) {
  kucukler.delete(id);
  tamBoy.delete(id);
}

// ───── Oy kaydı (yalnızca sunucunun kabul ettiği oylar; yenileyince de hatırlansın diye) ─────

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

// Sunucu yalnızca sayfa açıldığında ekranda olan ilk eşleşme için sorulur (yenileme/yeniden açılma
// durumu); sonraki eşleşmelerde yerel kayıt yeterlidir ve gereksiz okuma yapılmaz.
let ilkSorulanEslesme = null;

/** Yerel kayıt yoksa (yalnızca sayfanın ilk eşleşmesi için) sunucudaki kendi oyunu okur (kurallar kişinin kendi oyunu okumasına izin verir). */
export async function sunucudakiOyum(matchKey, uid) {
  if (ilkSorulanEslesme === null && matchKey) ilkSorulanEslesme = matchKey;
  const yerel = oyum(matchKey);
  if (yerel || !uid || !matchKey) return yerel;
  if (ilkSorulanEslesme !== matchKey) return null;
  try {
    const s = await getDoc(doc(db, 'matches', matchKey, 'votes', uid));
    // Henüz sunucuya ulaşmamış (bekleyen) ya da önbellekten gelen kayıt "kabul edildi" sayılmaz.
    if (s.metadata.hasPendingWrites || s.metadata.fromCache) return null;
    const c = s.exists() ? s.get('choice') : null;
    if (c === 'a' || c === 'b') {
      oyYaz(matchKey, c);
      return c;
    }
  } catch {
    /* çevrimdışı: bilinmiyor */
  }
  return null;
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
