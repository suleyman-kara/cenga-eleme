// Uygulama girişi: kimlik, canlı dinleyiciler, yönlendirme ve ekran seçimi.

import {
  firebaseBaslat,
  emulator,
  auth,
  db,
  onAuthStateChanged,
  signInAnonymously,
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  serverTimestamp,
  runTransaction,
} from './firebase.js';
import { saatEsitle } from './clock.js';
import { uyanikTut } from './wake.js';
import { h, temizle } from './ui.js';
import { baslangicDurumu, VARSAYILAN_SURELER } from './bracket.js';
import { hostDurum, hostBaslat, hostDurdur } from './host.js';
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
    const ref = doc(db, 'state', 'current');
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists() && snap.get('status') === 'running') throw new Error('Turnuva zaten sürüyor.');
      tx.set(ref, { ...yeni, paintingCount: idler.length, phaseAt: serverTimestamp(), startedAt: serverTimestamp(), finishedAt: null }, { merge: true });
    });
  },
  async sifirla() {
    await setDoc(
      doc(db, 'state', 'current'),
      { status: 'lobby', runId: null, bracket: null, cur: null, matchKey: null, phase: null, phaseAt: null, paused: false, winner: null, startedAt: null, finishedAt: null },
      { merge: true },
    );
  },
};

// ───────── Yönlendirme ─────────

function rotaOku() {
  const ham = (location.hash || '#/').slice(1) || '/';
  return ham.startsWith('/') ? ham : `/${ham}`;
}

function gorunumSec() {
  const r = c.rota;
  const s = c.oyun;
  if (c.hata) return ['hata', K.hataEkrani, 'sahne'];

  if (r.startsWith('/yonetim')) {
    if (c.user === undefined || (c.user && !c.user.isAnonymous && !c.yoneticiKontrol)) return ['yukleniyor', K.yukleniyorEkrani, 'atolye'];
    if (!c.user || c.user.isAnonymous) return ['giris', Y.girisEkrani, 'atolye'];
    if (!c.yonetici) return ['yetkisiz', Y.yetkisizEkrani, 'atolye'];
    if (s === undefined || Y.yon.sanatcilar === null) return ['yukleniyor', K.yukleniyorEkrani, 'atolye'];
    if (r === '/yonetim/ekle') return ['ekle', Y.ekleEkrani, 'atolye'];
    if (r === '/yonetim/eserler') return ['eserler', Y.eserlerEkrani, 'atolye'];
    if (r === '/yonetim/katilimcilar') return ['katilimcilar', Y.katilimcilarEkrani, 'atolye'];
    if (r === '/yonetim/baslat') return ['baslat', Y.baslatEkrani, 'atolye'];
    if (s?.status === 'running' && s.bracket) return ['canli', Y.canliEkrani, 'atolye'];
    if (s?.status === 'finished') return [`bitti:${s.runId}`, Y.bittiEkrani, 'atolye'];
    return ['panel', Y.panelEkrani, 'atolye'];
  }

  if (c.user === undefined || s === undefined || (c.user && c.ben === undefined)) return ['yukleniyor', K.yukleniyorEkrani, 'sahne'];
  if (r === '/agac') return ['agac', K.agacEkrani, 'sahne'];
  if (s?.status === 'finished' && s.winner) return [`kazanan:${s.runId}`, K.kazananEkrani, 'sahne'];
  if (!c.ben) return ['katil', K.katilEkrani, 'sahne'];
  if (c.ben.banned) return ['cikarildi', K.cikarildiEkrani, 'sahne'];
  if (!s || s.status !== 'running' || !s.bracket || s.cur === null || s.cur === undefined) return ['lobi', K.lobiEkrani, 'sahne'];
  if (s.phase === 'intro') return [`tur:${s.matchKey}`, K.turEkrani, 'sahne'];
  if (s.phase === 'voting') return [`oy:${s.matchKey}`, K.oylamaEkrani, 'sahne'];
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
    const odak = document.activeElement;
    aktif = fabrika(kok, c, eylem) || {};
    if (odak && !kok.contains(odak)) window.scrollTo(0, 0);
  } else {
    aktif?.guncelle?.(c);
  }
  uyanikTut((c.oyun?.status === 'running' && (c.ben || c.yonetici)) || false);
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
  ciz();
});

// ───────── Bağlantı şeridi ─────────

const serit = h('div', { class: 'baglanti-serit', role: 'status', hidden: true }, 'Bağlantı yok. Yeniden bağlanıyor…');
document.body.append(serit);
function baglantiGuncelle(cevrimdisi) {
  serit.hidden = !cevrimdisi;
}
window.addEventListener('online', () => baglantiGuncelle(false));
window.addEventListener('offline', () => baglantiGuncelle(true));

// ───────── Dinleyiciler ─────────

let durumDinleyici = null;
let benDinleyici = null;

function durumuDinle() {
  if (durumDinleyici) return;
  durumDinleyici = onSnapshot(
    doc(db, 'state', 'current'),
    { includeMetadataChanges: true },
    (snap) => {
      const veri = snap.exists() ? snap.data({ serverTimestamps: 'estimate' }) : null;
      c.oyun = veri;
      hostDurum(veri, snap.metadata.hasPendingWrites);
      baglantiGuncelle(snap.metadata.fromCache && !navigator.onLine);
      ciz();
    },
    (e) => {
      console.error('Durum okunamadı', e);
      if (e?.code === 'permission-denied') {
        durumDinleyici = null;
        return;
      }
      c.hata = 'baglanti';
      ciz();
    },
  );
}

function durumuBirak() {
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
      c.ben = null;
      ciz();
    },
  );
}

async function yoneticiMi() {
  try {
    await getDoc(doc(db, 'artists', '__yetki'));
    return true;
  } catch (e) {
    return false;
  }
}

async function kullaniciDegisti(user) {
  c.user = user;
  c.yonetici = false;
  c.yoneticiKontrol = false;
  hostDurdur();
  Y.yoneticiVerisiniBirak();
  durumuBirak();
  if (!user) {
    c.ben = undefined;
    ciz();
    try {
      await signInAnonymously(auth);
    } catch (e) {
      console.error('Anonim giriş başarısız', e);
      c.hata = 'baglanti';
      ciz();
    }
    return;
  }
  beniDinle(user.uid);
  durumuDinle();
  saatEsitle(user.uid, true);
  if (!user.isAnonymous) {
    c.yonetici = await yoneticiMi();
    c.yoneticiKontrol = true;
    if (c.yonetici && auth.currentUser?.uid === user.uid) {
      Y.yoneticiVerisiniDinle(ciz);
      hostBaslat();
    }
  }
  ciz();
}

// Arada bir saati yeniden eşitle (telefon uykudan dönünce vb.).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && c.user) saatEsitle(c.user.uid);
});

// ───────── Başlat ─────────

async function basla() {
  c.rota = rotaOku();
  ciz();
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
    kullaniciDegisti(u).catch((e) => console.error(e));
  });
}

basla();
