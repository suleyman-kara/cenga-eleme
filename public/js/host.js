// Turnuvayı ilerleten döngü. Yalnızca yönetici telefonunda çalışır.
// Ücretsiz planda sunucu tarafı zamanlayıcı olmadığı için fazlar buradan değiştirilir.
// Her geçiş bir işlemle (transaction) yapılır ve sunucudaki güncel durum yeniden kontrol edilir;
// bu yüzden iki cihaz aynı anda açık olsa ya da aynı adım iki kez denense de sonuç bozulmaz.

import { db, doc, getDoc, getDocsFromServer, collection, runTransaction, serverTimestamp, getCountFromServer } from './firebase.js';
import { sunucuSimdi, ms } from './clock.js';
import { kapanisDurumu, ilerlemeDurumu } from './bracket.js';

// Oylama penceresi (voteMs) + kurallardaki 1 sn tolerans + küçük bir pay.
// Kapanışı kurallar da denetler: süre dolmadan "closing" fazına geçilemez, geçildikten sonra oy kabul edilmez.
// Sayım ancak kapanıştan sonra yapıldığı için sonuç bu telefonun saatine bağlı değildir.
export const KAPANIS_PAYI = 1300;

let son = null;
let onayliKaynak = () => null;
let bekleyenYazma = false;
let zamanlayici = null;
let mesgul = false;
let beklemeSonu = 0;
let sonHata = null;
const dinleyiciler = new Set();

const durumRef = () => doc(db, 'state', 'current');

export function hostDurum(veri, bekleyen) {
  son = veri;
  bekleyenYazma = !!bekleyen;
}

/** Onaylı katılımcı kimliklerini (Set) veren fonksiyon; yalnızca onların oyları sayılır. */
export function hostOnaylilar(fn) {
  onayliKaynak = fn;
}

export function hostBaslat() {
  if (!zamanlayici) zamanlayici = setInterval(tik, 300);
}

export function hostDurdur() {
  clearInterval(zamanlayici);
  zamanlayici = null;
}

export function hostHatasi() {
  return sonHata;
}

export function hostDinle(fn) {
  dinleyiciler.add(fn);
  return () => dinleyiciler.delete(fn);
}

function hataYaz(e) {
  const onceki = sonHata;
  sonHata = e ? { mesaj: hataMetni(e), zaman: Date.now() } : null;
  if (onceki !== sonHata) dinleyiciler.forEach((fn) => fn(sonHata));
}

function hataMetni(e) {
  if (e?.code === 'permission-denied') return 'Yetki reddedildi. Yönetici hesabıyla giriş yaptığından emin ol.';
  if (e?.code === 'unavailable' || e?.code === 'deadline-exceeded') return 'Bağlantı yok. Yeniden deneniyor…';
  return 'Turnuva ilerletilemedi. Yeniden deneniyor…';
}

/** Şu an yapılması gereken adım (saf; test edilebilir). */
export function yapilacakAdim(s, simdi) {
  if (!s || s.status !== 'running' || !s.bracket) return null;
  const t0 = ms(s.phaseAt);
  if (t0 === null) return null;
  if (s.phase === 'intro' && !s.paused && simdi >= t0 + s.introMs) return 'oylamaBaslat';
  if (s.phase === 'voting' && simdi >= t0 + s.voteMs + KAPANIS_PAYI) return 'oylamaKapat';
  if (s.phase === 'closing') return 'sonucYaz';
  if (s.phase === 'result' && !s.paused && simdi >= t0 + s.resultMs) return 'ilerle';
  return null;
}

async function tik() {
  if (mesgul || bekleyenYazma || Date.now() < beklemeSonu) return;
  const s = son;
  const adim = yapilacakAdim(s, sunucuSimdi());
  if (!adim) return;
  mesgul = true;
  try {
    if (adim === 'oylamaBaslat') await oylamaBaslat(s);
    else if (adim === 'oylamaKapat') await oylamaKapat(s);
    else if (adim === 'sonucYaz') await sonucYaz(s);
    else if (adim === 'ilerle') await ilerle(s);
    hataYaz(null);
  } catch (e) {
    if (adim === 'oylamaKapat' && e?.code === 'permission-denied') {
      // Bu telefonun saati biraz ileride: kurallar süre dolmadan kapanışa izin vermedi. Az sonra yeniden dene.
      beklemeSonu = Date.now() + 500;
    } else {
      console.error('Host adımı başarısız', adim, e);
      hataYaz(e);
      beklemeSonu = Date.now() + 1500;
    }
  } finally {
    mesgul = false;
  }
}

function ayniAdim(g, s, faz) {
  return !!g && g.status === 'running' && g.runId === s.runId && g.cur === s.cur && g.phase === faz;
}

async function oylamaBaslat(s) {
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(durumRef());
    const g = snap.data();
    if (!ayniAdim(g, s, 'intro') || g.paused) return;
    if (sunucuSimdi() < ms(g.phaseAt) + g.introMs) return;
    tx.update(durumRef(), { phase: 'voting', phaseAt: serverTimestamp() });
  });
}

/**
 * Bir eşleşmenin oylarını sayar (onaylilar verilirse yalnızca onların). Her zaman sunucudan okunur:
 * bağlantı yokken önbellekten (boş) sonuç dönmez, hata fırlatır. Turnuva döngüsü sonucu sonucYaz()
 * içindeki işlemle sayar; bu fonksiyon araçlar ve testler içindir.
 */
export async function oySayilari(matchKey, onaylilar) {
  const q = await getDocsFromServer(collection(db, 'matches', matchKey, 'votes'));
  if (q.metadata && q.metadata.fromCache) throw Object.assign(new Error('Oylar sunucudan okunamadı.'), { code: 'unavailable' });
  let va = 0;
  let vb = 0;
  q.forEach((d) => {
    if (onaylilar && !onaylilar.has(d.id)) return;
    const c = d.get('choice');
    if (c === 'a') va++;
    else if (c === 'b') vb++;
  });
  return { va, vb };
}

export async function toplamOy(matchKey) {
  const s = await getCountFromServer(collection(db, 'matches', matchKey, 'votes'));
  return s.data().count;
}

async function oylamaKapat(s) {
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(durumRef());
    const g = snap.data();
    if (!ayniAdim(g, s, 'voting') || g.matchKey !== s.matchKey) return;
    tx.update(durumRef(), { phase: 'closing' });
  });
}

/**
 * Sonucu yazar. Oylar, sonucu yazan işlemin İÇİNDE, onaylı her katılımcının oy belgesi tek tek
 * okunarak sayılır. İşlem okumaları her zaman sunucudan yapılır (önbellek yok) ve canlı dinleme
 * akışını kullanmaz: bağlantı yoksa işlem hata verir, döngü az sonra yeniden dener; eksik sayım yazılmaz.
 * Kapanıştan sonra kurallar yeni oy kabul etmediği için okunan oylar kesindir.
 */
async function sonucYaz(s) {
  const onaylilar = onayliKaynak();
  if (!onaylilar) throw new Error('Katılımcı listesi henüz yüklenmedi.');
  const idler = [...onaylilar];
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(durumRef());
    const g = snap.data();
    if (!ayniAdim(g, s, 'closing') || g.matchKey !== s.matchKey) return;
    const oylar = await Promise.all(idler.map((uid) => tx.get(doc(db, 'matches', g.matchKey, 'votes', uid))));
    let va = 0;
    let vb = 0;
    for (const o of oylar) {
      const c = o.exists() ? o.get('choice') : null;
      if (c === 'a') va++;
      else if (c === 'b') vb++;
    }
    tx.update(durumRef(), { ...kapanisDurumu(g, va, vb), phaseAt: serverTimestamp() });
  });
}

async function ilerle(s) {
  const tahmin = ilerlemeDurumu(s);
  let kazananAdi = '';
  if (tahmin.status === 'finished' && tahmin.winnerPid) {
    const a = await getDoc(doc(db, 'artists', tahmin.winnerPid));
    kazananAdi = a.exists() ? String(a.get('name') || '') : '';
  }
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(durumRef());
    const g = snap.data();
    if (!ayniAdim(g, s, 'result') || g.paused) return;
    if (sunucuSimdi() < ms(g.phaseAt) + g.resultMs) return;
    const p = ilerlemeDurumu(g);
    if (p.status === 'finished') {
      tx.update(durumRef(), {
        status: 'finished',
        phase: null,
        cur: null,
        matchKey: null,
        paused: false,
        phaseAt: serverTimestamp(),
        finishedAt: serverTimestamp(),
        winner: { pid: p.winnerPid, name: p.winnerPid === tahmin.winnerPid ? kazananAdi : '' },
      });
    } else {
      tx.update(durumRef(), { cur: p.cur, matchKey: p.matchKey, phase: p.phase, phaseAt: serverTimestamp() });
    }
  });
}
