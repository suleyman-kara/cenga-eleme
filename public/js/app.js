// Uygulama girişi: kimlik, canlı dinleyiciler, yönlendirme ve ekran seçimi.

import {
  firebaseBaslat,
  emulator,
  auth,
  db,
  onAuthStateChanged,
  signInAnonymously,
  doc,
  setDoc,
  onSnapshot,
  serverTimestamp,
  runTransaction,
} from './firebase.js';
import { saatEsitle } from './clock.js';
import { uyanikTut } from './wake.js';
import { h, temizle, bildir } from './ui.js';
import { baslangicDurumu, VARSAYILAN_SURELER } from './bracket.js';
import { hostDurum, hostBaslat, hostDurdur, hostOnaylilar } from './host.js';
import * as K from './participant.js';
import * as Y from './admin.js';

const kok = document.getElementById('app');

const c = {
  user: undefined, // undefined: bekleniyor, null: yok
  yonetici: false,
  yoneticiKontrol: false,
  oyun: undefined, // state/current; null: henüz yok
  ben: undefined, // participants/{uid}; null: katılmamış
  rota: '/',
  hata: null,
};

// Emülatörde ?hizli ile kısa süreler (yalnızca test için).
const SURELER =
  emulator && new URLSearchParams(location.search).has('hizli')
    ? { introMs: 1500, voteMs: 5000, resultMs: 2000 }
    : VARSAYILAN_SURELER;

const durumRef = () => doc(db, 'state', 'current');
const SIFIRLANMIS = { status: 'lobby', runId: null, bracket: null, cur: null, matchKey: null, phase: null, phaseAt: null, paused: false, winner: null, startedAt: null, finishedAt: null };

// ───────── Eylemler ─────────

const eylem = {
  async katil(ad) {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new Error('oturum-yok');
    await setDoc(doc(db, 'participants', uid), { name: ad, joinedAt: serverTimestamp() });
  },
  async baslat(idler) {
    const runId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    const yeni = baslangicDurumu(idler, runId, SURELER);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(durumRef());
      if (snap.exists() && snap.get('status') === 'running') throw new Error('Turnuva zaten sürüyor.');
      tx.set(durumRef(), { ...yeni, paintingCount: idler.length, phaseAt: serverTimestamp(), startedAt: serverTimestamp(), finishedAt: null }, { merge: true });
    });
  },
  /** Yalnızca ekranda görülen turnuvayı sıfırlar; başka telefondan yeni bir turnuva başlatılmışsa dokunmaz. */
  async sifirla(beklenenRunId) {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(durumRef());
      if (!snap.exists()) return;
      if ((snap.get('runId') || null) !== (beklenenRunId || null)) {
        throw new Error('Bu arada başka bir turnuva başlatılmış; sıfırlanmadı.');
      }
      tx.set(durumRef(), SIFIRLANMIS, { merge: true });
    });
  },
};

// ───────── Yönlendirme ─────────

function rotaOku() {
  const ham = (location.hash || '#/').slice(1) || '/';
  return ham.startsWith('/') ? ham : `/${ham}`;
}

const yonetimRotasi = () => c.rota.startsWith('/yonetim');

function gorunumSec() {
  const r = c.rota;
  const s = c.oyun;
  if (c.hata && s === undefined) return ['hata', K.hataEkrani, yonetimRotasi() ? 'atolye' : 'sahne'];

  if (yonetimRotasi()) {
    if (c.user === undefined) return ['yukleniyor', K.yukleniyorEkrani, 'atolye'];
    if (!c.user || c.user.isAnonymous) return ['giris', Y.girisEkrani, 'atolye'];
    if (!c.yoneticiKontrol) return ['yukleniyor', K.yukleniyorEkrani, 'atolye'];
    if (!c.yonetici) return ['yetkisiz', Y.yetkisizEkrani, 'atolye'];
    if (s === undefined || Y.yon.sanatcilar === null || Y.yon.katilimcilar === null) return ['yukleniyor', K.yukleniyorEkrani, 'atolye'];
    if (r === '/yonetim/ekle') return ['ekle', Y.ekleEkrani, 'atolye'];
    if (r === '/yonetim/eserler') return ['eserler', Y.eserlerEkrani, 'atolye'];
    if (r === '/yonetim/katilimcilar') return ['katilimcilar', Y.katilimcilarEkrani, 'atolye'];
    if (r === '/yonetim/baslat') return ['baslat', Y.baslatEkrani, 'atolye'];
    if (s?.status === 'running' && s.bracket) return [`canli:${s.runId}`, Y.canliEkrani, 'atolye'];
    if (s?.status === 'finished') return [`bitti:${s.runId}`, Y.bittiEkrani, 'atolye'];
    return ['panel', Y.panelEkrani, 'atolye'];
  }

  if (c.user === undefined || s === undefined || (c.user && c.ben === undefined)) return ['yukleniyor', K.yukleniyorEkrani, 'sahne'];
  if (r === '/agac') return ['agac', K.agacEkrani, 'sahne'];
  if (s?.status === 'finished' && s.winner) return [`kazanan:${s.runId}`, K.kazananEkrani, 'sahne'];
  if (!c.ben) return ['katil', K.katilEkrani, 'sahne'];
  if (c.ben.approved === false) return ['cikarildi', K.cikarildiEkrani, 'sahne'];
  if (!s || s.status !== 'running' || !s.bracket || s.cur === null || s.cur === undefined) return ['lobi', K.lobiEkrani, 'sahne'];
  if (s.phase === 'intro') return [`tur:${s.matchKey}`, K.turEkrani, 'sahne'];
  if (s.phase === 'voting' || s.phase === 'closing') return [`oy:${s.matchKey}`, K.oylamaEkrani, 'sahne'];
  if (s.phase === 'result') return [`sonuc:${s.matchKey}`, K.sonucEkrani, 'sahne'];
  return ['lobi', K.lobiEkrani, 'sahne'];
}

// ───────── Çizim ─────────

let aktifAnahtar = null;
let aktif = null;
let cizimBekliyor = false;

function ciz() {
  if (cizimBekliyor) return;
  cizimBekliyor = true;
  queueMicrotask(() => {
    cizimBekliyor = false;
    cizHemen();
  });
}

function cizHemen() {
  agactanDon();
  // Yöneticiye turnuva ağacında boyayan adları da gösterilir (yalnızca yönetici okuyabilir).
  c.adlar = c.yonetici && Y.yon.sanatcilar ? new Map(Y.yon.sanatcilar.map((e) => [e.id, e.ad])) : null;
  const [anahtar, fabrika, tema] = gorunumSec();
  document.body.dataset.theme = tema;
  if (anahtar !== aktifAnahtar) {
    try {
      aktif?.yokEt?.();
    } catch (e) {
      console.warn(e);
    }
    temizle(kok);
    aktifAnahtar = anahtar;
    aktif = fabrika(kok, c, eylem) || {};
    window.scrollTo(0, 0);
    // Ekran okuyucular yeni ekranı duyursun: odağı ekranın başlığına taşı (giriş alanı olan ekranlar hariç).
    const odak = document.activeElement;
    if (!odak || odak === document.body || !kok.contains(odak)) {
      const baslik = kok.querySelector('h1');
      if (baslik) {
        baslik.setAttribute('tabindex', '-1');
        baslik.focus({ preventScroll: true });
      }
    }
  } else {
    aktif?.guncelle?.(c);
  }
  const s = c.oyun;
  const katilimciBekliyor = !!c.ben && c.ben.approved !== false && s?.status !== 'finished';
  uyanikTut(katilimciBekliyor || (c.yonetici && s?.status === 'running'));
}

/**
 * Ağaç ekranındaki katılımcıyı yeni oylama başlayınca oylamaya, turnuva bitince kazanan ekranına götürür.
 * Yalnızca durum değiştiği anda çalışır; ağacı sonradan kendisi açan kişiyi yönlendirmez.
 */
let sonOylama = null;
let oncekiDurum = undefined;
function agactanDon() {
  const s = c.oyun;
  const durum = s ? `${s.status}:${s.runId}` : null;
  const bittiYeni = s?.status === 'finished' && oncekiDurum !== undefined && oncekiDurum !== durum;
  oncekiDurum = durum;
  if (c.rota !== '/agac' || c.yonetici) {
    if (s?.status === 'running' && s.phase === 'voting') sonOylama = s.matchKey;
    return;
  }
  if (bittiYeni) {
    history.replaceState(null, '', '#/');
    c.rota = '/';
    return;
  }
  if (s?.status !== 'running' || s.phase !== 'voting' || s.matchKey === sonOylama) return;
  sonOylama = s.matchKey;
  if (c.ben && c.ben.approved === true) {
    history.replaceState(null, '', '#/');
    c.rota = '/';
    bildir('Oylama başladı!');
  }
}

setInterval(() => {
  try {
    aktif?.tik?.();
  } catch (e) {
    console.warn(e);
  }
}, 200);

window.addEventListener('hashchange', () => {
  c.rota = rotaOku();
  if (!yonetimRotasi() && c.user === null) anonimGir();
  ciz();
});

// ───────── Bağlantı şeridi ─────────
// Tarayıcı çevrimdışıysa hemen; Wi-Fi bağlı ama Firestore'a ulaşılamıyorsa birkaç saniye sonra gösterilir.

const serit = h('div', { class: 'baglanti-serit', role: 'status', hidden: true }, 'Bağlantı yok. Yeniden bağlanıyor…');
document.body.append(serit);
let onbellekten = false;
let nabizKayip = false;
let seritZamani = null;
function seritGoster(acik) {
  serit.hidden = !acik;
  document.body.classList.toggle('baglanti-yok', acik);
}
function seritGuncelle() {
  const kopuk = !navigator.onLine || onbellekten || nabizKayip;
  if (!kopuk) {
    clearTimeout(seritZamani);
    seritZamani = null;
    seritGoster(false);
    return;
  }
  if (!navigator.onLine) {
    seritGoster(true);
    return;
  }
  if (!seritZamani && serit.hidden) {
    seritZamani = setTimeout(() => {
      seritZamani = null;
      if (onbellekten || nabizKayip || !navigator.onLine) seritGoster(true);
    }, 3500);
  }
}
window.addEventListener('online', seritGuncelle);
window.addEventListener('offline', seritGuncelle);

// Nabız: Wi-Fi "bağlı" görünüp internet yokken Firestore bunu geç fark eder. Siteye 8 sn'de bir
// küçük bir HEAD isteği atarız. Ağ hatası (istek hemen düşer) şeridi hemen gösterir; yalnızca yavaş
// yanıt (5 sn zaman aşımı) ise üst üste iki kez olursa gösterir: kalabalık Wi-Fi'de yanlış alarm olmasın.
let yavasSayisi = 0;
async function nabiz() {
  if (document.visibilityState !== 'visible') return;
  const iptal = new AbortController();
  const zaman = setTimeout(() => iptal.abort(), 5000);
  let durum = 'tamam';
  try {
    const r = await fetch(`/saat.txt?n=${Date.now()}`, { method: 'HEAD', cache: 'no-store', signal: iptal.signal });
    if (!r.ok) durum = 'hata';
  } catch {
    durum = iptal.signal.aborted ? 'yavas' : 'hata';
  } finally {
    clearTimeout(zaman);
  }
  yavasSayisi = durum === 'yavas' ? yavasSayisi + 1 : 0;
  const kayip = durum === 'hata' || yavasSayisi >= 2;
  if (nabizKayip === kayip) return;
  nabizKayip = kayip;
  if (nabizKayip) {
    clearTimeout(seritZamani);
    seritZamani = null;
    seritGoster(true);
  } else {
    seritGuncelle();
  }
}
setInterval(nabiz, 8000);

// ───────── Dinleyiciler ─────────

let durumDinleyici = null;
let durumYenidenZamani = null;
let benDinleyici = null;

function durumuDinle() {
  if (durumDinleyici) return;
  durumDinleyici = onSnapshot(
    durumRef(),
    { includeMetadataChanges: true },
    (snap) => {
      const veri = snap.exists() ? snap.data({ serverTimestamps: 'estimate' }) : null;
      c.oyun = veri;
      c.hata = null;
      onbellekten = snap.metadata.fromCache;
      seritGuncelle();
      hostDurum(veri, snap.metadata.hasPendingWrites);
      ciz();
    },
    (e) => {
      console.error('Durum okunamadı', e);
      durumDinleyici = null;
      if (c.oyun === undefined && e?.code !== 'permission-denied') {
        c.hata = 'baglanti';
        ciz();
      }
      // Kimlik yenilenirken ya da bağlantı dönünce kendiliğinden yeniden dene.
      clearTimeout(durumYenidenZamani);
      durumYenidenZamani = setTimeout(() => {
        if (c.user) durumuDinle();
      }, 2000);
    },
  );
}

function durumuBirak() {
  clearTimeout(durumYenidenZamani);
  durumDinleyici?.();
  durumDinleyici = null;
}

function beniDinle(uid) {
  benDinleyici?.();
  benDinleyici = null;
  if (!uid) {
    c.ben = null;
    return;
  }
  c.ben = undefined;
  benDinleyici = onSnapshot(
    doc(db, 'participants', uid),
    (snap) => {
      c.ben = snap.exists() ? snap.data() : null;
      ciz();
    },
    (e) => {
      console.warn('Katılımcı belgesi okunamadı', e);
      if (c.ben === undefined) c.ben = null;
      ciz();
    },
  );
}

/**
 * Yönetici mi? Yönetici-yalnız bir belgeyi canlı dinler: sunucu "izin yok" derse hayır, sunucudan
 * (önbellekten değil) bir yanıt gelirse evet. Bağlantı yokken bekler; bağlantı gelince hemen yanıtlanır.
 */
function yoneticiMi(uid) {
  return new Promise((coz) => {
    let bitti = false;
    const sonlandir = (deger) => {
      if (bitti) return;
      bitti = true;
      try {
        dur();
      } catch {
        /* zaten kapandı */
      }
      coz(deger);
    };
    const dur = onSnapshot(
      doc(db, 'artists', '__yetki'),
      { includeMetadataChanges: true },
      (snap) => {
        if (auth.currentUser?.uid !== uid) return sonlandir(false);
        if (!snap.metadata.fromCache) sonlandir(true);
      },
      (e) => {
        if (e?.code === 'permission-denied' || auth.currentUser?.uid !== uid) return sonlandir(false);
        // Beklenmeyen hata: kısa süre sonra yeniden dene.
        bitti = true;
        setTimeout(() => yoneticiMi(uid).then(coz), 2000);
      },
    );
  });
}

let anonimDeneniyor = false;
async function anonimGir() {
  if (anonimDeneniyor || auth.currentUser || yonetimRotasi()) return;
  anonimDeneniyor = true;
  try {
    await signInAnonymously(auth);
  } catch (e) {
    console.error('Anonim giriş başarısız', e);
    setTimeout(() => {
      anonimDeneniyor = false;
      anonimGir();
    }, 3000);
    return;
  }
  anonimDeneniyor = false;
}

let oturumSayaci = 0;
async function kullaniciDegisti(user) {
  const oturum = ++oturumSayaci;
  c.user = user;
  c.yonetici = false;
  c.yoneticiKontrol = false;
  hostDurdur();
  Y.yoneticiVerisiniBirak();
  durumuBirak();
  if (!user) {
    c.ben = undefined;
    ciz();
    // Yönetici giriş ekranındayken anonim oturum açma: giriş yarışını önler.
    anonimGir();
    return;
  }
  beniDinle(user.uid);
  durumuDinle();
  ciz();
  if (!user.isAnonymous) {
    const yonetici = await yoneticiMi(user.uid);
    if (oturum !== oturumSayaci) return;
    c.yonetici = yonetici;
    c.yoneticiKontrol = true;
    if (yonetici) {
      Y.yoneticiVerisiniDinle(ciz);
      hostBaslat();
    }
  }
  ciz();
}

hostOnaylilar(() => {
  const liste = Y.yon.katilimcilar;
  return liste ? new Set(liste.filter((k) => k.approved === true).map((k) => k.id)) : null;
});

// Saat: açılışta, ekran geri gelince ve turnuva sürerken birkaç dakikada bir eşitlenir.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') saatEsitle();
});
setInterval(() => {
  if (document.visibilityState === 'visible') saatEsitle();
}, 60 * 1000);

// ───────── Başlat ─────────

async function basla() {
  c.rota = rotaOku();
  ciz();
  saatEsitle(true);
  try {
    await firebaseBaslat();
  } catch (e) {
    console.error(e);
    c.hata = e?.message === 'yapilandirma-yok' ? 'yapilandirma' : 'baglanti';
    ciz();
    return;
  }
  window.__cengaHazir = true;
  onAuthStateChanged(auth, (u) => {
    kullaniciDegisti(u ?? null).catch((e) => console.error(e));
  });
}

basla();
